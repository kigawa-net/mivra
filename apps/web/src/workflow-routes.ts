import { successResponse, jsonResponse } from '@mivra/api';
import { queries } from '@mivra/database';
import { generateUuidV7, NotFoundError, ForbiddenError, ValidationError } from '@mivra/domain';
import type { SessionData } from '@mivra/auth';
import {
  WORKFLOW_EVENTS,
  buildTestEvent,
  deliverAndRecord,
  generateTokenWithHash,
  type WorkflowEvent,
} from '@mivra/workflow';
import type { Env } from './routes.js';

/** Maximum number of webhooks a single mailbox may register. */
const MAX_SUBSCRIPTIONS_PER_MAILBOX = 10;
/** Maximum number of tokens a tenant may hold at once. */
const MAX_TOKENS_PER_TENANT = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse a webhook URL, rejecting non-http(s) and plain http outside development. */
function parseWebhookUrl(value: unknown, env: Env): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError('url', 'url must be a non-empty string');
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ValidationError('url', 'url must be a valid absolute URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ValidationError('url', 'url must use https (http is allowed only in development)');
  }
  if (url.protocol === 'http:' && env.ENVIRONMENT === 'production') {
    throw new ValidationError('url', 'url must use https in production');
  }
  return url.toString();
}

/** What an omitted `events` list means: tell me about new mail, nothing else. */
const DEFAULT_EVENTS: WorkflowEvent[] = ['message.received'];

/**
 * Validate and normalize an event list.
 *
 * A webhook created without a list must not start receiving send/bounce events
 * it never asked for, so the default is the one event that predates the others.
 */
function parseEvents(value: unknown): string {
  if (value === undefined) return JSON.stringify(DEFAULT_EVENTS);
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError('events', 'events must be a non-empty array');
  }
  const allowed = new Set<string>(WORKFLOW_EVENTS);
  const events: WorkflowEvent[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.has(item)) {
      throw new ValidationError('events', `Unknown event: ${String(item)}`);
    }
    if (!events.includes(item as WorkflowEvent)) events.push(item as WorkflowEvent);
  }
  return JSON.stringify(events);
}

/** A secret must be long enough to make brute-forcing the HMAC pointless. */
function parseSecret(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new ValidationError('secret', 'secret must be a string');
  }
  const trimmed = value.trim();
  if (trimmed.length < 16 || trimmed.length > 256) {
    throw new ValidationError('secret', 'secret must be 16-256 characters');
  }
  return trimmed;
}

/** Load a mailbox the caller may manage, or throw 404/403. */
async function loadManageableMailbox(env: Env, session: SessionData, mailboxId: string) {
  const mailbox = await queries.findMailboxById(env.DB, mailboxId);
  if (!mailbox) throw new NotFoundError('Mailbox', mailboxId);
  const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
  // Workflow tokens borrow the tenant admin's authority, so tenant_admin already
  // passes; a mailbox owner must own this mailbox.
  if (session.role !== 'tenant_admin' && session.role !== 'platform_admin' && memberRole !== 'owner') {
    throw new ForbiddenError('You do not have permission to manage workflow integrations for this mailbox.');
  }
  return mailbox;
}

/**
 * Workflow integration endpoints. Returns `null` when the path is not a
 * workflow route so the caller can fall through to the regular API routes.
 *
 * Tokens (tenant scope, issued by a tenant admin):
 *   GET    /api/v1/workflow/tokens
 *   POST   /api/v1/workflow/tokens
 *   DELETE /api/v1/workflow/tokens/:tokenId
 *
 * Webhooks (mailbox scope):
 *   GET    /api/v1/mailboxes/:id/webhooks
 *   POST   /api/v1/mailboxes/:id/webhooks
 *   PATCH  /api/v1/mailboxes/:id/webhooks/:webhookId
 *   DELETE /api/v1/mailboxes/:id/webhooks/:webhookId
 *   POST   /api/v1/mailboxes/:id/webhooks/:webhookId/test
 *   GET    /api/v1/mailboxes/:id/webhooks/:webhookId/deliveries
 */
export async function handleWorkflowRequest(
  request: Request,
  env: Env,
  authenticate: (request: Request, env: Env) => Promise<SessionData>
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // --- Tokens -------------------------------------------------------------
  if (path === '/api/v1/workflow/tokens' && (method === 'GET' || method === 'POST')) {
    const session = await authenticate(request, env);
    if (session.role !== 'platform_admin' && session.role !== 'tenant_admin') {
      throw new ForbiddenError('Only a tenant admin can manage workflow tokens.');
    }
    const tenantId = session.tenantId;
    if (!tenantId) {
      throw new ForbiddenError('A tenant-scoped user is required.');
    }

    if (method === 'GET') {
      const rows = await queries.listWorkflowTokens(env.DB, tenantId);
      return successResponse({
        items: rows.map((row) => ({
          id: row.id,
          name: row.name,
          prefix: row.prefix,
          lastUsedAt: row.last_used_at,
          expiresAt: row.expires_at,
          createdAt: row.created_at,
        })),
      });
    }

    const payload: unknown = await request.json().catch(() => null);
    if (!isPlainObject(payload)) {
      throw new ValidationError('body', 'Request body must be a JSON object');
    }
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    if (!name || name.length > 80) {
      throw new ValidationError('name', 'name must be 1-80 characters');
    }
    let expiresAt: string | null = null;
    if (payload.expiresAt !== undefined && payload.expiresAt !== null && payload.expiresAt !== '') {
      const parsed = new Date(String(payload.expiresAt));
      if (Number.isNaN(parsed.getTime())) {
        throw new ValidationError('expiresAt', 'expiresAt must be an ISO date-time');
      }
      if (parsed.getTime() <= Date.now()) {
        throw new ValidationError('expiresAt', 'expiresAt must be in the future');
      }
      expiresAt = parsed.toISOString();
    }

    const existing = await queries.listWorkflowTokens(env.DB, tenantId);
    if (existing.length >= MAX_TOKENS_PER_TENANT) {
      throw new ValidationError('tokens', `At most ${MAX_TOKENS_PER_TENANT} tokens are allowed per tenant`);
    }

    const generated = await generateTokenWithHash();
    const id = generateUuidV7();
    const now = new Date().toISOString();
    await queries.insertWorkflowToken(env.DB, {
      id,
      tenant_id: tenantId,
      name,
      prefix: generated.prefix,
      token_hash: generated.hash,
      created_by: session.userId,
      last_used_at: null,
      expires_at: expiresAt,
      created_at: now,
    });

    // The plaintext token is returned exactly once; it is never recoverable.
    return jsonResponse(
      {
        success: true,
        data: {
          id,
          name,
          prefix: generated.prefix,
          expiresAt,
          createdAt: now,
          token: generated.token,
        },
        warning: 'Store this token now. It is hashed on the server and cannot be shown again.',
      },
      201
    );
  }

  const tokenMatch = path.match(/^\/api\/v1\/workflow\/tokens\/([^/]+)$/);
  if (tokenMatch && method === 'DELETE') {
    const session = await authenticate(request, env);
    if (session.role !== 'platform_admin' && session.role !== 'tenant_admin') {
      throw new ForbiddenError('Only a tenant admin can manage workflow tokens.');
    }
    if (!session.tenantId) {
      throw new ForbiddenError('A tenant-scoped user is required.');
    }
    const rows = await queries.listWorkflowTokens(env.DB, session.tenantId);
    if (!rows.some((row) => row.id === tokenMatch[1])) {
      throw new NotFoundError('Workflow token', tokenMatch[1]);
    }
    await queries.deleteWorkflowToken(env.DB, session.tenantId, tokenMatch[1]);
    return successResponse({ id: tokenMatch[1], deleted: true });
  }

  // --- Webhooks -----------------------------------------------------------
  const webhooksMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/webhooks$/);
  if (webhooksMatch && (method === 'GET' || method === 'POST')) {
    const session = await authenticate(request, env);
    const mailboxId = webhooksMatch[1];
    const mailbox = await loadManageableMailbox(env, session, mailboxId);

    if (method === 'GET') {
      const rows = await queries.listWorkflowSubscriptions(env.DB, mailboxId, mailbox.tenant_id);
      return successResponse({
        items: rows.map((row) => ({
          id: row.id,
          mailboxId: row.mailbox_id,
          url: row.url,
          events: safeEvents(row.events),
          enabled: row.enabled === 1,
          hasSecret: row.secret !== null,
          description: row.description,
          failureCount: row.failure_count,
          lastDeliveryAt: row.last_delivery_at,
          lastError: row.last_error,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        })),
      });
    }

    const payload: unknown = await request.json().catch(() => null);
    if (!isPlainObject(payload)) {
      throw new ValidationError('body', 'Request body must be a JSON object');
    }
    const existing = await queries.listWorkflowSubscriptions(env.DB, mailboxId, mailbox.tenant_id);
    if (existing.length >= MAX_SUBSCRIPTIONS_PER_MAILBOX) {
      throw new ValidationError('webhooks', `At most ${MAX_SUBSCRIPTIONS_PER_MAILBOX} webhooks are allowed per mailbox`);
    }
    const webhookUrl = parseWebhookUrl(payload.url, env);
    const secret = parseSecret(payload.secret);
    const events = parseEvents(payload.events);
    const description = typeof payload.description === 'string'
      ? payload.description.trim().slice(0, 200) || null
      : null;

    const id = generateUuidV7();
    const now = new Date().toISOString();
    await queries.insertWorkflowSubscription(env.DB, {
      id,
      tenant_id: mailbox.tenant_id,
      mailbox_id: mailboxId,
      url: webhookUrl,
      secret,
      events,
      enabled: 1,
      description,
      failure_count: 0,
      last_delivery_at: null,
      last_error: null,
      created_at: now,
      updated_at: now,
    });
    return successResponse(
      { id, mailboxId, url: webhookUrl, events: safeEvents(events), enabled: true, hasSecret: secret !== null, description, createdAt: now },
      201
    );
  }

  const webhookMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/webhooks\/([^/]+)$/);
  if (webhookMatch && (method === 'PATCH' || method === 'DELETE')) {
    const session = await authenticate(request, env);
    const [, mailboxId, webhookId] = webhookMatch;
    const mailbox = await loadManageableMailbox(env, session, mailboxId);

    const row = await queries.findWorkflowSubscription(env.DB, mailboxId, webhookId, mailbox.tenant_id);
    if (!row) throw new NotFoundError('Webhook', webhookId);

    if (method === 'DELETE') {
      await queries.deleteWorkflowSubscription(env.DB, mailboxId, webhookId, mailbox.tenant_id);
      return successResponse({ id: webhookId, deleted: true });
    }

    const payload: unknown = await request.json().catch(() => null);
    if (!isPlainObject(payload)) {
      throw new ValidationError('body', 'Request body must be a JSON object');
    }
    const updates: Parameters<typeof queries.updateWorkflowSubscription>[4] = {};
    if (payload.url !== undefined) updates.url = parseWebhookUrl(payload.url, env);
    if (payload.secret !== undefined) updates.secret = parseSecret(payload.secret);
    if (payload.events !== undefined) updates.events = parseEvents(payload.events);
    if (payload.description !== undefined) {
      updates.description = typeof payload.description === 'string'
        ? payload.description.trim().slice(0, 200) || null
        : null;
    }
    if (payload.enabled !== undefined) {
      if (typeof payload.enabled !== 'boolean') {
        throw new ValidationError('enabled', 'enabled must be a boolean');
      }
      updates.enabled = payload.enabled ? 1 : 0;
    }
    await queries.updateWorkflowSubscription(env.DB, mailboxId, webhookId, mailbox.tenant_id, updates);

    const updated = await queries.findWorkflowSubscription(env.DB, mailboxId, webhookId, mailbox.tenant_id);
    return successResponse({
      id: webhookId,
      mailboxId,
      url: updated?.url ?? row.url,
      events: safeEvents(updated?.events ?? row.events),
      enabled: (updated?.enabled ?? row.enabled) === 1,
      hasSecret: (updated?.secret ?? row.secret) !== null,
      description: updated?.description ?? row.description,
      failureCount: updated?.failure_count ?? row.failure_count,
      lastDeliveryAt: updated?.last_delivery_at ?? row.last_delivery_at,
      lastError: updated?.last_error ?? row.last_error,
      createdAt: updated?.created_at ?? row.created_at,
      updatedAt: updated?.updated_at ?? row.updated_at,
    });
  }

  const deliveryMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/webhooks\/([^/]+)\/deliveries$/);
  if (deliveryMatch && method === 'GET') {
    const session = await authenticate(request, env);
    const [, mailboxId, webhookId] = deliveryMatch;
    const mailbox = await loadManageableMailbox(env, session, mailboxId);
    const row = await queries.findWorkflowSubscription(env.DB, mailboxId, webhookId, mailbox.tenant_id);
    if (!row) throw new NotFoundError('Webhook', webhookId);
    const items = await queries.listWorkflowDeliveries(env.DB, webhookId, 20);
    return successResponse({
      items: items.map((item) => ({
        id: item.id,
        event: item.event,
        statusCode: item.status_code,
        attempt: item.attempt,
        error: item.error,
        durationMs: item.duration_ms,
        createdAt: item.created_at,
      })),
    });
  }

  const testMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/webhooks\/([^/]+)\/test$/);
  if (testMatch && method === 'POST') {
    const session = await authenticate(request, env);
    const [, mailboxId, webhookId] = testMatch;
    const mailbox = await loadManageableMailbox(env, session, mailboxId);
    const row = await queries.findWorkflowSubscription(env.DB, mailboxId, webhookId, mailbox.tenant_id);
    if (!row) throw new NotFoundError('Webhook', webhookId);

    // A test is an explicit request, so it is sent whatever `events` says and
    // even when the subscription is paused: the point is to verify connectivity
    // before re-enabling it. It uses the first event the subscription listens to,
    // so a `message.sent`-only hook is tested with the payload it will receive.
    const subscribed = safeEvents(row.events);
    const testEvent: WorkflowEvent = subscribed.find(isWorkflowEvent) ?? 'message.received';
    const payload = buildTestEvent(testEvent, {
      tenantId: mailbox.tenant_id,
      mailbox: { id: mailbox.id, address: mailbox.address },
    });
    const result = await deliverAndRecord({
      db: env.DB,
      subscription: row,
      event: testEvent,
      payload,
      allowInsecure: env.ENVIRONMENT !== 'production',
    });
    return successResponse({
      ok: result.ok,
      statusCode: result.statusCode,
      error: result.error,
      durationMs: result.durationMs,
      recorded: result.recorded,
      event: testEvent,
      note: 'This was a test delivery: the payload carried test: true and null links.',
    });
  }

  return null;
}

/** Parse the stored events JSON into a string array, tolerating bad data. */
function safeEvents(eventsJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(eventsJson);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Narrow a stored event name to one this build still knows about. */
function isWorkflowEvent(value: string): value is WorkflowEvent {
  return (WORKFLOW_EVENTS as readonly string[]).includes(value);
}
