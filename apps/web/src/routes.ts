import { jsonResponse, successResponse, paginateResults, formatErrorResponse } from '@mivra/api';
import { queries } from '@mivra/database';
import { generateUuidV7, NotFoundError, ForbiddenError, ValidationError, RateLimitError } from '@mivra/domain';
import { canReadMailbox, canSendMailbox, canManageMailbox, canAccessTenant, serializeSessionCookie } from '@mivra/auth';
import { StorageKeys, getR2ObjectText, putR2Object } from '@mivra/storage';
import { requireAuth } from './middleware/auth.js';
import { handleWorkflowRequest } from './workflow-routes.js';
import { buildOutboundMime, parseAttachments } from './send-mime.js';
import { parseEmailAddress, sanitizeEmailHtml, parseSearchQuery } from '@mivra/mail';

/**
 * Authenticate a request with the session cookie, or with a workflow bearer
 * token (`Authorization: Bearer mvw_…`) so n8n / Zapier / Make can call the API.
 * A token reuses its issuer's role and mailbox memberships; no privilege is
 * granted beyond what that user already has.
 */
export function authenticate(request: Request, env: Env) {
  return requireAuth(request, env.COOKIE_NAME, env.SESSION_SECRET, {
    db: env.DB,
    allowWorkflowToken: true,
  });
}

/** Sends allowed per mailbox in a rolling hour. */
const SEND_RATE_LIMIT_PER_HOUR = 100;
/** Queue delay that gives the sender an undo window. */
const SEND_UNDO_SECONDS = 10;
/** Largest accepted draft body (plain text and HTML are each capped by this). */
const MAX_DRAFT_BODY_LENGTH = 512 * 1024;
/** How far ahead a message may be scheduled. */
const MAX_SCHEDULE_DAYS = 365;

/** Validate an optional `scheduledAt` and normalize it to ISO. */
function parseScheduledAt(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new ValidationError('scheduledAt', 'scheduledAt must be an ISO date-time');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError('scheduledAt', 'scheduledAt must be an ISO date-time');
  }
  if (date.getTime() <= Date.now() + 30_000) {
    throw new ValidationError('scheduledAt', 'scheduledAt must be at least 30 seconds in the future');
  }
  if (date.getTime() > Date.now() + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000) {
    throw new ValidationError('scheduledAt', 'scheduledAt is too far in the future');
  }
  return date.toISOString();
}

/** Resolve the From address for a send/draft: mailbox address or one of its aliases. */
async function resolveFromAddress(
  db: D1Database,
  mailbox: { id: string; address: string },
  requested: unknown,
): Promise<string> {
  if (requested === undefined) return mailbox.address;
  if (typeof requested !== 'string' || !requested.trim()) {
    throw new ValidationError('from', 'from must be a non-empty string');
  }
  const trimmed = requested.trim();
  if (!parseEmailAddress(trimmed)) {
    throw new ValidationError('from', 'from must be a valid email address');
  }
  if (trimmed.toLowerCase() === mailbox.address.toLowerCase()) return mailbox.address;
  const aliases = await queries.listAliasesForMailbox(db, mailbox.id);
  const match = aliases.find((alias) => alias.source_address.toLowerCase() === trimmed.toLowerCase());
  if (!match) {
    throw new ForbiddenError('You do not have permission to send from this address.');
  }
  return match.source_address;
}

/** Extract the From header address from a raw MIME string, if present. */
function extractRawFrom(raw: string): string | null {
  const match = raw.match(/^From:\s*(.+?)\s*$/gim);
  if (!match || match.length === 0) return null;
  const last = match[match.length - 1].replace(/^From:\s*/i, '');
  const parsed = parseEmailAddress(last);
  return parsed ? parsed.address : null;
}

export interface Env {
  ASSETS?: Fetcher;
  DB: D1Database;
  MAIL_STORAGE: R2Bucket;
  SEND_QUEUE: Queue;
  ENVIRONMENT: string;
  KEYCLOAK_ISSUER_URL: string;
  KEYCLOAK_CLIENT_ID: string;
  COOKIE_NAME: string;
  SESSION_SECRET?: string;
  KEYCLOAK_CLIENT_SECRET?: string;
  /** Raw uncompressed P-256 VAPID public key (base64url). Empty when push is not configured. */
  VAPID_PUBLIC_KEY?: string;
}

/**
 * Removes one mailbox placement and, when no other mailbox still holds the message,
 * the message row plus its R2 objects. Returns whether the message was purged.
 */
async function purgePlacement(
  env: Env,
  mailbox: { id: string; tenant_id: string },
  row: { id: string; message_id: string }
): Promise<boolean> {
  const message = await queries.findMessageById(env.DB, row.message_id, mailbox.tenant_id);
  const attachments = message ? await queries.findMessageAttachments(env.DB, message.id) : [];

  await queries.deleteMailboxMessage(env.DB, row.id);
  if (message) {
    await queries.decrementMailboxUsedBytes(env.DB, mailbox.id, message.size_bytes);
  }

  const remaining = await queries.countMailboxMessagesForMessage(env.DB, row.message_id);
  const purged = remaining === 0 && Boolean(message);
  if (purged && message) {
    await queries.deleteMessage(env.DB, mailbox.tenant_id, message.id);
    const keys = [
      StorageKeys.rawMessage(mailbox.tenant_id, message.id),
      StorageKeys.messageBodyText(mailbox.tenant_id, message.id),
      StorageKeys.messageBodyHtml(mailbox.tenant_id, message.id),
      ...attachments.map((attachment) => StorageKeys.attachment(mailbox.tenant_id, message.id, attachment.id)),
    ];
    try {
      await env.MAIL_STORAGE.delete(keys);
    } catch (error) {
      // The database rows are already gone; log so the orphaned objects can be swept later.
      console.error(JSON.stringify({
        event: 'message_purge_r2_failed',
        messageId: message.id,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }
  return purged;
}

/** Validates the shape of a draft payload. Recipients may be empty for a draft. */
function draftFields(body: Record<string, unknown>): { to: string[]; cc: string[]; bcc: string[]; subject: string; text: string; html?: string } {
  const list = (value: unknown, field: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
      throw new ValidationError(field, `${field} must be an array of non-empty strings`);
    }
    return (value as string[]).map((item) => item.trim());
  };
  const subject = body.subject ?? '';
  const text = body.text ?? '';
  if (typeof subject !== 'string' || subject.length > 998) {
    throw new ValidationError('subject', 'subject must be a string of at most 998 characters');
  }
  if (typeof text !== 'string') {
    throw new ValidationError('text', 'text must be a string');
  }
  if (text.length > MAX_DRAFT_BODY_LENGTH) {
    throw new ValidationError('text', 'text is too large');
  }
  const rawHtml = body.html;
  if (rawHtml !== undefined && typeof rawHtml !== 'string') {
    throw new ValidationError('html', 'html must be a string');
  }
  if (typeof rawHtml === 'string' && rawHtml.length > MAX_DRAFT_BODY_LENGTH) {
    throw new ValidationError('html', 'html is too large');
  }
  const sanitized = rawHtml === undefined ? undefined : sanitizeEmailHtml(rawHtml);
  const html = sanitized && sanitized.trim() ? sanitized : undefined;
  return { to: list(body.to, 'to'), cc: list(body.cc, 'cc'), bcc: list(body.bcc, 'bcc'), subject, text, html };
}

/** Draft threading: keep the Message-ID a reply targets, when the composer sends one. */
function draftInReplyTo(body: Record<string, unknown>): string | null {
  const value = body.inReplyTo;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^<[^<>\s]+>$/.test(value)) {
    throw new ValidationError('inReplyTo', 'inReplyTo must be a single Message-ID like <id@example.com>');
  }
  return value;
}

async function insertDraftAddresses(env: Env, messageId: string, from: string, to: string[], cc: string[], bcc: string[]): Promise<void> {
  const rows = [
    { type: 'from' as const, address: from },
    ...to.map((address) => ({ type: 'to' as const, address })),
    ...cc.map((address) => ({ type: 'cc' as const, address })),
    ...bcc.map((address) => ({ type: 'bcc' as const, address })),
  ];
  for (const row of rows) {
    await queries.insertMessageAddress(env.DB, {
      id: generateUuidV7(),
      message_id: messageId,
      type: row.type,
      address: row.address,
      display_name: null,
    });
  }
}

interface DecodedAttachment {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

/** Decodes and validates the base64 `attachments` field shared with send requests. */
function decodeAttachments(value: unknown): DecodedAttachment[] {
  return parseAttachments(value).map((attachment) => ({
    filename: attachment.filename,
    contentType: attachment.contentType,
    bytes: Uint8Array.from(atob(attachment.data), (char) => char.charCodeAt(0)),
  }));
}

/** Stores draft attachments in R2 and D1; returns the total byte size. */
async function storeDraftAttachments(
  env: Env,
  tenantId: string,
  messageId: string,
  attachments: DecodedAttachment[],
  now: string,
): Promise<number> {
  let total = 0;
  for (const attachment of attachments) {
    const attachmentId = generateUuidV7();
    const key = StorageKeys.attachment(tenantId, messageId, attachmentId);
    await putR2Object(env.MAIL_STORAGE, key, attachment.bytes, { contentType: attachment.contentType });
    await queries.insertAttachment(env.DB, {
      id: attachmentId,
      message_id: messageId,
      r2_key: key,
      filename: attachment.filename,
      content_type: attachment.contentType,
      size_bytes: attachment.bytes.length,
      content_id: null,
      is_inline: 0,
      created_at: now,
    });
    total += attachment.bytes.length;
  }
  return total;
}

/** Drops every attachment of a draft (rows first, then best-effort R2 cleanup). */
async function clearDraftAttachments(env: Env, tenantId: string, messageId: string): Promise<void> {
  const existing = await queries.findMessageAttachments(env.DB, messageId);
  if (existing.length === 0) return;
  await queries.deleteAttachmentsForMessage(env.DB, messageId);
  try {
    await env.MAIL_STORAGE.delete(existing.map((attachment) => StorageKeys.attachment(tenantId, messageId, attachment.id)));
  } catch (error) {
    console.error(JSON.stringify({
      event: 'draft_attachment_r2_cleanup_failed',
      messageId,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

export async function handleApiRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  try {
    // Health check. A D1 probe catches a broken binding before users hit it.
    if (path === '/health' || path === '/api/v1/health') {
      let database = 'ok';
      try {
        await queries.ping(env.DB);
      } catch {
        database = 'error';
      }
      return jsonResponse({
        status: database === 'ok' ? 'healthy' : 'unhealthy',
        service: 'mivra-web',
        environment: env.ENVIRONMENT,
        database,
        timestamp: new Date().toISOString(),
      }, database === 'ok' ? 200 : 503);
    }

    // Workflow integrations (n8n / Zapier / Make): tokens and webhooks.
    {
      const workflowResponse = await handleWorkflowRequest(request, env, authenticate);
      if (workflowResponse) return workflowResponse;
    }

    // 1. Current user profile: GET /api/v1/me
    if (path === '/api/v1/me' && method === 'GET') {
      const session = await authenticate(request, env);
      const user = await queries.findUserById(env.DB, session.userId);
      if (!user) {
        throw new NotFoundError('User', session.userId);
      }
      return successResponse({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        tenantId: user.tenant_id,
        status: user.status,
        signature: user.signature ?? null,
      });
    }
    if (path === '/api/v1/me' && method === 'PATCH') {
      const session = await authenticate(request, env);
      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const signature = (payload as Record<string, unknown>).signature;
      if (signature !== null && (typeof signature !== 'string' || signature.length > 2000)) {
        throw new ValidationError('signature', 'signature must be a string of at most 2000 characters');
      }
      await queries.updateUserSignature(env.DB, session.userId, signature);
      return successResponse({ signature });
    }

    // 2. User accessible mailboxes: GET /api/v1/mailboxes
    //    A tenant_admin sees every mailbox of their tenant (same-tenant access is already
    //    allowed by canReadMailbox), everyone else sees only their memberships.
    if (path === '/api/v1/mailboxes' && method === 'GET') {
      const session = await authenticate(request, env);
      const mailboxes = session.role === 'tenant_admin' && session.tenantId
        ? await queries.getMailboxesForTenantUser(env.DB, session.tenantId, session.userId)
        : await queries.getMailboxesForUser(env.DB, session.userId);
      return successResponse(mailboxes);
    }

    // 3. Mailbox messages list: GET /api/v1/mailboxes/:id/messages
    const mailboxMessagesMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/messages$/);
    if (mailboxMessagesMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const mailboxId = mailboxMessagesMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const folder = url.searchParams.get('folder') ?? 'inbox';
      const limit = Math.min(parseInt(url.searchParams.get('limit') ?? '50', 10), 100);
      const before = url.searchParams.get('before') ?? undefined;
      // Parse `q` into field terms (`from:`, `to:`, `cc:`, `subject:` + free text).
      // The parser caps term count/length so a pathological query stays bounded.
      const searchTerms = parseSearchQuery(url.searchParams.get('q') ?? '');
      const requestedLabel = (url.searchParams.get('label') ?? '').trim() || undefined;
      const labelId = requestedLabel
        ? (await queries.findLabel(env.DB, mailboxId, requestedLabel, mailbox.tenant_id))?.id
        : undefined;
      if (requestedLabel && !labelId) {
        throw new ValidationError('label', 'Unknown label');
      }
      const unreadOnly = url.searchParams.get('unread') === '1';
      const starredOnly = url.searchParams.get('starred') === '1';
      const hasAttachmentOnly = url.searchParams.get('has_attachment') === '1';
      // Date-range filter: ISO timestamps, inclusive `after` and exclusive `until`.
      const dateParam = (name: string): string | undefined => {
        const raw = url.searchParams.get(name);
        if (!raw) return undefined;
        const parsed = new Date(raw);
        if (Number.isNaN(parsed.getTime())) {
          throw new ValidationError(name, `${name} must be an ISO date-time`);
        }
        return parsed.toISOString();
      };
      const after = dateParam('after');
      const until = dateParam('until');

      const items = await queries.listMailboxMessages(env.DB, mailboxId, {
        folder,
        limit: limit + 1,
        beforeCreatedAt: before,
        searchTerms,
        labelId,
        unreadOnly,
        starredOnly,
        hasAttachmentOnly,
        after,
        until,
      });
      const paginated = paginateResults(items, limit);

      return successResponse(paginated);
    }

    // 3a0. Bulk mark messages read/unread: PATCH /api/v1/mailboxes/:id/messages
    if (mailboxMessagesMatch && method === 'PATCH') {
      const session = await authenticate(request, env);
      const mailboxId = mailboxMessagesMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const body = payload as Record<string, unknown>;
      if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 100
        || body.ids.some((id) => typeof id !== 'string' || !id.trim())) {
        throw new ValidationError('ids', 'ids must be an array of 1 to 100 message IDs');
      }
      let isRead: boolean;
      if (body.is_read === true || body.is_read === 1) isRead = true;
      else if (body.is_read === false || body.is_read === 0) isRead = false;
      else throw new ValidationError('is_read', 'must be a boolean');

      const updated = await queries.markMessagesRead(env.DB, mailboxId, [...new Set(body.ids as string[])], isRead);
      return successResponse({ updated });
    }

    // 3a. Unread counts per folder: GET /api/v1/mailboxes/:id/counts
    const countsMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/counts$/);
    if (countsMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const mailboxId = countsMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const counts: Record<string, number> = {};
      for (const row of await queries.countUnreadByFolder(env.DB, mailboxId)) {
        counts[row.folder] = row.count;
      }
      const scheduled = await queries.countScheduledSendJobs(env.DB, mailboxId, mailbox.tenant_id);
      if (scheduled > 0) counts.scheduled = scheduled;
      return successResponse(counts);
    }

    // 3a1. Scheduled sends: GET /api/v1/mailboxes/:id/scheduled
    const scheduledMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/scheduled$/);
    if (scheduledMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const mailboxId = scheduledMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const items = await queries.listScheduledSendJobs(env.DB, mailboxId, mailbox.tenant_id);
      return successResponse({ items });
    }

    // 3a2. Labels: GET/POST /api/v1/mailboxes/:id/labels
    const labelsMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/labels$/);
    if (labelsMatch && (method === 'GET' || method === 'POST')) {
      const session = await authenticate(request, env);
      const mailboxId = labelsMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      if (method === 'GET') {
        return successResponse({ items: await queries.listLabels(env.DB, mailboxId, mailbox.tenant_id) });
      }

      if (!canManageMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to manage labels.');
      }
      const payload: unknown = await request.json().catch(() => null);
      const body = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : {};
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 50) {
        throw new ValidationError('name', 'name must be 1-50 characters');
      }
      const color = typeof body.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.color)
        ? body.color
        : '#4f7cff';
      const existing = await queries.listLabels(env.DB, mailboxId, mailbox.tenant_id);
      if (existing.some((label) => label.name.toLowerCase() === name.toLowerCase())) {
        throw new ValidationError('name', 'This label already exists');
      }
      const id = generateUuidV7();
      const now = new Date().toISOString();
      await queries.insertLabel(env.DB, {
        id, tenant_id: mailbox.tenant_id, mailbox_id: mailboxId, name, color, created_at: now,
      });
      return successResponse({ id, name, color, message_count: 0 }, 201);
    }

    // 3a3. Edit a label: PATCH /api/v1/mailboxes/:id/labels/:labelId
    const labelMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/labels\/([^/]+)$/);
    if (labelMatch && method === 'PATCH') {
      const session = await authenticate(request, env);
      const [, mailboxId, labelId] = labelMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canManageMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to manage labels.');
      }
      const existing = await queries.findLabel(env.DB, mailboxId, labelId, mailbox.tenant_id);
      if (!existing) {
        throw new NotFoundError('Label', labelId);
      }

      const payload: unknown = await request.json().catch(() => null);
      const body = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : {};
      const updates: { name?: string; color?: string } = {};
      if (body.name !== undefined) {
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 50) {
          throw new ValidationError('name', 'name must be 1-50 characters');
        }
        const labels = await queries.listLabels(env.DB, mailboxId, mailbox.tenant_id);
        if (labels.some((label) => label.id !== labelId && label.name.toLowerCase() === name.toLowerCase())) {
          throw new ValidationError('name', 'This label already exists');
        }
        updates.name = name;
      }
      if (body.color !== undefined) {
        if (typeof body.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(body.color)) {
          throw new ValidationError('color', 'color must be a hex value like #4f7cff');
        }
        updates.color = body.color;
      }
      if (Object.keys(updates).length === 0) {
        throw new ValidationError('body', 'No updatable fields');
      }
      await queries.updateLabel(env.DB, mailboxId, labelId, mailbox.tenant_id, updates);
      return successResponse({ id: labelId, ...updates });
    }

    // 3a3. Delete a label: DELETE /api/v1/mailboxes/:id/labels/:labelId
    if (labelMatch && method === 'DELETE') {
      const session = await authenticate(request, env);
      const [, mailboxId, labelId] = labelMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canManageMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to manage labels.');
      }
      if (!await queries.findLabel(env.DB, mailboxId, labelId, mailbox.tenant_id)) {
        throw new NotFoundError('Label', labelId);
      }
      await queries.deleteLabel(env.DB, mailboxId, labelId, mailbox.tenant_id);
      return successResponse({ id: labelId });
    }

    // 3a4. Replace the labels of one message: PUT /api/v1/mailboxes/:id/messages/:messageId/labels
    const messageLabelsMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/messages\/([^/]+)\/labels$/);
    if (messageLabelsMatch && method === 'PUT') {
      const session = await authenticate(request, env);
      const [, mailboxId, messageRowId] = messageLabelsMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const row = await queries.findMailboxMessage(env.DB, mailboxId, messageRowId);
      if (!row) {
        throw new NotFoundError('Message', messageRowId);
      }

      const payload: unknown = await request.json().catch(() => null);
      const body = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : {};
      if (!Array.isArray(body.labelIds) || body.labelIds.length > 50) {
        throw new ValidationError('labelIds', 'labelIds must be an array of at most 50 ids');
      }
      const labelIds = Array.from(new Set(body.labelIds.filter((value): value is string => typeof value === 'string')));
      for (const labelId of labelIds) {
        if (!await queries.findLabel(env.DB, mailboxId, labelId, mailbox.tenant_id)) {
          throw new ValidationError('labelIds', 'Unknown label');
        }
      }
      await queries.setMessageLabels(env.DB, row.id, labelIds, new Date().toISOString());
      return successResponse({ id: row.id, labelIds });
    }

    // 3a5. Simple inbound filters: GET/POST /api/v1/mailboxes/:id/filters
    const filtersMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/filters$/);
    if (filtersMatch && (method === 'GET' || method === 'POST')) {
      const session = await authenticate(request, env);
      const mailboxId = filtersMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canManageMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to manage filters.');
      }

      if (method === 'GET') {
        return successResponse({ items: await queries.listMailFilters(env.DB, mailboxId, mailbox.tenant_id) });
      }

      const payload: unknown = await request.json().catch(() => null);
      const body = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : {};
      const field = body.field;
      if (field !== 'from' && field !== 'to' && field !== 'subject') {
        throw new ValidationError('field', 'field must be from, to or subject');
      }
      const value = typeof body.value === 'string' ? body.value.trim() : '';
      if (!value || value.length > 200) {
        throw new ValidationError('value', 'value must be 1-200 characters');
      }
      let labelId: string | null = null;
      if (body.labelId !== undefined && body.labelId !== null) {
        if (typeof body.labelId !== 'string' || !await queries.findLabel(env.DB, mailboxId, body.labelId, mailbox.tenant_id)) {
          throw new ValidationError('labelId', 'Unknown label');
        }
        labelId = body.labelId;
      }
      let moveTo: 'inbox' | 'archive' | 'junk' | null = null;
      if (body.moveTo !== undefined && body.moveTo !== null) {
        if (body.moveTo !== 'inbox' && body.moveTo !== 'archive' && body.moveTo !== 'junk') {
          throw new ValidationError('moveTo', 'moveTo must be inbox, archive or junk');
        }
        moveTo = body.moveTo;
      }
      const isStarred = body.isStarred === true || body.isStarred === 1 ? 1 : 0;
      const isRead = body.isRead === true || body.isRead === 1 ? 1 : 0;
      if (!labelId && !moveTo && !isStarred && !isRead) {
        throw new ValidationError('body', 'A filter needs at least one action');
      }
      const id = generateUuidV7();
      const createdAt = new Date().toISOString();
      await queries.insertMailFilter(env.DB, {
        id, tenant_id: mailbox.tenant_id, mailbox_id: mailboxId, field, value,
        label_id: labelId, move_to: moveTo, is_starred: isStarred, is_read: isRead,
        enabled: 1, created_at: createdAt,
      });
      return successResponse({ id }, 201);
    }

    // 3a6. Edit a filter: PATCH /api/v1/mailboxes/:id/filters/:filterId
    const filterUpdateMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/filters\/([^/]+)$/);
    if (filterUpdateMatch && method === 'PATCH') {
      const session = await authenticate(request, env);
      const [, mailboxId, filterId] = filterUpdateMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canManageMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to manage filters.');
      }
      const existing = (await queries.listMailFilters(env.DB, mailboxId, mailbox.tenant_id))
        .find((filter) => filter.id === filterId);
      if (!existing) {
        throw new NotFoundError('Filter', filterId);
      }

      const payload: unknown = await request.json().catch(() => null);
      const body = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : {};
      const updates: {
        field?: 'from' | 'to' | 'subject';
        value?: string;
        label_id?: string | null;
        move_to?: 'inbox' | 'archive' | 'junk' | null;
        is_starred?: number;
        is_read?: number;
        enabled?: number;
      } = {};
      const merged = { ...existing };

      if (body.field !== undefined) {
        if (body.field !== 'from' && body.field !== 'to' && body.field !== 'subject') {
          throw new ValidationError('field', 'field must be from, to or subject');
        }
        updates.field = body.field;
        merged.field = body.field;
      }
      if (body.value !== undefined) {
        if (typeof body.value !== 'string' || !body.value.trim() || body.value.trim().length > 200) {
          throw new ValidationError('value', 'value must be 1-200 characters');
        }
        updates.value = body.value.trim();
        merged.value = updates.value;
      }
      if (body.labelId !== undefined) {
        if (body.labelId === null) {
          updates.label_id = null;
          merged.label_id = null;
        } else if (typeof body.labelId === 'string' && await queries.findLabel(env.DB, mailboxId, body.labelId, mailbox.tenant_id)) {
          updates.label_id = body.labelId;
          merged.label_id = body.labelId;
        } else {
          throw new ValidationError('labelId', 'Unknown label');
        }
      }
      if (body.moveTo !== undefined) {
        if (body.moveTo === null) {
          updates.move_to = null;
          merged.move_to = null;
        } else if (body.moveTo === 'inbox' || body.moveTo === 'archive' || body.moveTo === 'junk') {
          updates.move_to = body.moveTo;
          merged.move_to = body.moveTo;
        } else {
          throw new ValidationError('moveTo', 'moveTo must be inbox, archive or junk');
        }
      }
      for (const flag of ['isStarred', 'isRead'] as const) {
        const raw = body[flag];
        if (raw === undefined) continue;
        if (raw !== true && raw !== false && raw !== 1 && raw !== 0) {
          throw new ValidationError(flag, 'must be a boolean');
        }
        const column = flag === 'isStarred' ? 'is_starred' : 'is_read';
        const value = raw === true || raw === 1 ? 1 : 0;
        updates[column] = value;
        merged[column] = value;
      }
      if (body.enabled !== undefined) {
        if (body.enabled !== true && body.enabled !== false && body.enabled !== 1 && body.enabled !== 0) {
          throw new ValidationError('enabled', 'must be a boolean');
        }
        updates.enabled = body.enabled === true || body.enabled === 1 ? 1 : 0;
        merged.enabled = updates.enabled;
      }
      if (Object.keys(updates).length === 0) {
        throw new ValidationError('body', 'No updatable fields');
      }
      if (!merged.label_id && !merged.move_to && !merged.is_starred && !merged.is_read) {
        throw new ValidationError('body', 'A filter needs at least one action');
      }

      await queries.updateMailFilter(env.DB, mailboxId, filterId, mailbox.tenant_id, updates);
      return successResponse({ id: filterId });
    }

    // 3a6. Delete a filter: DELETE /api/v1/mailboxes/:id/filters/:filterId
    const filterMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/filters\/([^/]+)$/);
    if (filterMatch && method === 'DELETE') {
      const session = await authenticate(request, env);
      const [, mailboxId, filterId] = filterMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canManageMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to manage filters.');
      }
      const existing = await queries.listMailFilters(env.DB, mailboxId, mailbox.tenant_id);
      if (!existing.some((filter) => filter.id === filterId)) {
        throw new NotFoundError('Filter', filterId);
      }
      await queries.deleteMailFilter(env.DB, mailboxId, filterId, mailbox.tenant_id);
      return successResponse({ id: filterId });
    }

    // 3a1. Aliases usable as From: GET /api/v1/mailboxes/:id/aliases
    const mailboxAliasesMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/aliases$/);
    if (mailboxAliasesMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const mailboxId = mailboxAliasesMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      return successResponse(await queries.listAliasesForMailbox(env.DB, mailboxId));
    }

    // 3a2. Mark every unread message in a folder as read: POST /api/v1/mailboxes/:id/read-all
    const readAllMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/read-all$/);
    if (readAllMatch && method === 'POST') {
      const session = await authenticate(request, env);
      const mailboxId = readAllMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const payload: unknown = await request.json().catch(() => null);
      const folder = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>).folder
        : undefined;
      if (typeof folder !== 'string' || !['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive'].includes(folder)) {
        throw new ValidationError('folder', 'Unknown folder');
      }

      await queries.markFolderRead(env.DB, mailboxId, folder);
      return successResponse({ folder });
    }

    // 3a3. Recipient suggestions from the tenant's mail history: GET /api/v1/mailboxes/:id/contacts?q=
    const contactsMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/contacts$/);
    if (contactsMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const mailboxId = contactsMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canSendMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to send mail from this mailbox.');
      }

      const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
      if (!query) {
        return successResponse([]);
      }
      const [addressBook, history] = await Promise.all([
        queries.listContacts(env.DB, session.userId, query, 20),
        queries.searchContacts(env.DB, mailbox.tenant_id, query, 20),
      ]);
      const seen = new Set<string>();
      const merged = [
        ...addressBook.map((contact) => ({ address: contact.email, display_name: contact.name })),
        ...history,
      ].filter((item) => {
        const key = item.address.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 20);
      return successResponse(merged);
    }

    // 2b. Personal address book: GET/POST /api/v1/contacts, DELETE /api/v1/contacts/:id
    if (path === '/api/v1/contacts' && (method === 'GET' || method === 'POST')) {
      const session = await authenticate(request, env);
      if (method === 'GET') {
        const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100) || undefined;
        return successResponse(await queries.listContacts(env.DB, session.userId, query, 100));
      }
      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const body = payload as Record<string, unknown>;
      const email = typeof body.email === 'string' ? body.email.trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new ValidationError('email', 'A valid email address is required');
      }
      const name = body.name === undefined || body.name === null ? null : body.name;
      if (name !== null && (typeof name !== 'string' || name.length > 200)) {
        throw new ValidationError('name', 'name must be a string of at most 200 characters');
      }
      const existing = await queries.findContactByEmail(env.DB, session.userId, email);
      if (existing) {
        throw new ValidationError('email', 'This contact already exists');
      }
      const now = new Date().toISOString();
      const contact = {
        id: generateUuidV7(),
        owner_user_id: session.userId,
        email,
        name: name ? name.trim() || null : null,
        created_at: now,
        updated_at: now,
      };
      await queries.insertContact(env.DB, contact);
      return jsonResponse({ success: true, data: { id: contact.id } }, 201);
    }
    const contactMatch = path.match(/^\/api\/v1\/contacts\/([^/]+)$/);
    if (contactMatch && method === 'DELETE') {
      const session = await authenticate(request, env);
      await queries.deleteContact(env.DB, contactMatch[1], session.userId);
      return successResponse({ id: contactMatch[1] });
    }
    if (contactMatch && method === 'PATCH') {
      const session = await authenticate(request, env);
      const existing = await queries.findContactById(env.DB, contactMatch[1], session.userId);
      if (!existing) {
        throw new NotFoundError('Contact', contactMatch[1]);
      }
      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const body = payload as Record<string, unknown>;
      const updates: { email?: string; name?: string | null } = {};
      if (body.email !== undefined) {
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw new ValidationError('email', 'A valid email address is required');
        }
        if (email !== existing.email && await queries.findContactByEmail(env.DB, session.userId, email)) {
          throw new ValidationError('email', 'This contact already exists');
        }
        updates.email = email;
      }
      if (body.name !== undefined) {
        if (body.name !== null && (typeof body.name !== 'string' || body.name.length > 200)) {
          throw new ValidationError('name', 'name must be a string of at most 200 characters');
        }
        updates.name = typeof body.name === 'string' ? body.name.trim() || null : null;
      }
      if (Object.keys(updates).length === 0) {
        throw new ValidationError('body', 'No updatable fields');
      }
      await queries.updateContact(env.DB, existing.id, session.userId, updates);
      return successResponse({ id: existing.id });
    }

    // 3b. Update a message inside a mailbox: PATCH /api/v1/mailboxes/:mailboxId/messages/:id
    const mailboxMessageMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/messages\/([^/]+)$/);
    if (mailboxMessageMatch && method === 'PATCH') {
      const session = await authenticate(request, env);
      const [, mailboxId, messageRowId] = mailboxMessageMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const row = await queries.findMailboxMessage(env.DB, mailboxId, messageRowId);
      if (!row) {
        throw new NotFoundError('Message', messageRowId);
      }

      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const body = payload as Record<string, unknown>;
      const updates: { is_read?: boolean; is_starred?: boolean; folder?: string; snoozed_until?: string | null } = {};
      for (const flag of ['is_read', 'is_starred'] as const) {
        if (body[flag] === undefined) continue;
        if (body[flag] === true || body[flag] === 1) updates[flag] = true;
        else if (body[flag] === false || body[flag] === 0) updates[flag] = false;
        else throw new ValidationError(flag, 'must be a boolean');
      }
      if (body.folder !== undefined) {
        const folders = ['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive'];
        if (typeof body.folder !== 'string' || !folders.includes(body.folder)) {
          throw new ValidationError('folder', 'Unknown folder');
        }
        updates.folder = body.folder;
      }
      if (body.snoozed_until !== undefined) {
        if (body.snoozed_until === null) {
          updates.snoozed_until = null;
        } else {
          if (typeof body.snoozed_until !== 'string') {
            throw new ValidationError('snoozed_until', 'snoozed_until must be an ISO date-time or null');
          }
          const until = new Date(body.snoozed_until);
          if (Number.isNaN(until.getTime())) {
            throw new ValidationError('snoozed_until', 'snoozed_until must be an ISO date-time');
          }
          if (until.getTime() <= Date.now()) {
            throw new ValidationError('snoozed_until', 'snoozed_until must be in the future');
          }
          if (until.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
            throw new ValidationError('snoozed_until', 'snoozed_until is too far in the future');
          }
          if (row.folder === 'drafts' || row.folder === 'trash') {
            throw new ValidationError('snoozed_until', 'Drafts and trashed messages cannot be snoozed');
          }
          updates.snoozed_until = until.toISOString();
        }
      }
      if (Object.keys(updates).length === 0) {
        throw new ValidationError('body', 'No updatable fields');
      }

      await queries.updateMailboxMessage(env.DB, row.id, updates);
      return successResponse({ id: row.id, ...updates });
    }

    // 3c. Permanently delete a trashed message: DELETE /api/v1/mailboxes/:mailboxId/messages/:id
    if (mailboxMessageMatch && method === 'DELETE') {
      const session = await authenticate(request, env);
      const [, mailboxId, messageRowId] = mailboxMessageMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const row = await queries.findMailboxMessage(env.DB, mailboxId, messageRowId);
      if (!row) {
        throw new NotFoundError('Message', messageRowId);
      }
      // Only trashed messages can be purged; a stray click must not destroy mail.
      if (row.folder !== 'trash') {
        throw new ValidationError('folder', 'Move the message to trash first.');
      }

      const purged = await purgePlacement(env, mailbox, row);
      return successResponse({ id: row.id, purged });
    }

    // 3d. Empty the trash of one mailbox: POST /api/v1/mailboxes/:mailboxId/trash/empty
    const trashEmptyMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/trash\/empty$/);
    if (trashEmptyMatch && method === 'POST') {
      const session = await authenticate(request, env);
      const mailboxId = trashEmptyMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      // Bounded per call so one request cannot run for minutes; the client can call again.
      const rows = await queries.listTrashMessages(env.DB, mailboxId, 100);
      let freedBytes = 0;
      const touchedMessages = new Set<string>();
      for (const row of rows) {
        await queries.deleteMailboxMessage(env.DB, row.id);
        freedBytes += row.size_bytes;
        touchedMessages.add(row.message_id);
      }
      if (freedBytes > 0) {
        await queries.decrementMailboxUsedBytes(env.DB, mailboxId, freedBytes);
      }

      const objectKeys: string[] = [];
      for (const messageId of touchedMessages) {
        const remainingPlacements = await queries.countMailboxMessagesForMessage(env.DB, messageId);
        if (remainingPlacements > 0) continue;
        const message = await queries.findMessageById(env.DB, messageId, mailbox.tenant_id);
        if (!message) continue;
        const attachments = await queries.findMessageAttachments(env.DB, message.id);
        await queries.deleteMessage(env.DB, mailbox.tenant_id, message.id);
        objectKeys.push(
          StorageKeys.rawMessage(mailbox.tenant_id, message.id),
          StorageKeys.messageBodyText(mailbox.tenant_id, message.id),
          StorageKeys.messageBodyHtml(mailbox.tenant_id, message.id),
          ...attachments.map((attachment) => StorageKeys.attachment(mailbox.tenant_id, message.id, attachment.id)),
        );
      }
      if (objectKeys.length) {
        try {
          await env.MAIL_STORAGE.delete(objectKeys);
        } catch (error) {
          console.error(JSON.stringify({
            event: 'trash_empty_r2_failed',
            error: error instanceof Error ? error.message : String(error),
          }));
        }
      }

      return successResponse({ deleted: rows.length, remaining: await queries.countTrashMessages(env.DB, mailboxId) });
    }

    // 3d2. Vacation auto-reply settings: GET/PATCH /api/v1/mailboxes/:id/auto-reply
    const autoReplyMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/auto-reply$/);
    if (autoReplyMatch && (method === 'GET' || method === 'PATCH')) {
      const session = await authenticate(request, env);
      const mailboxId = autoReplyMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }

      const current = await queries.getMailboxAutoReply(env.DB, mailbox.id);
      if (method === 'GET') {
        return successResponse({
          enabled: Boolean(current?.enabled),
          subject: current?.subject ?? '',
          body: current?.body ?? '',
        });
      }

      if (!canManageMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to change this setting.');
      }
      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const body = payload as Record<string, unknown>;
      if (typeof body.enabled !== 'boolean') {
        throw new ValidationError('enabled', 'enabled must be a boolean');
      }
      const subject = body.subject === undefined || body.subject === null ? null : body.subject;
      if (subject !== null && (typeof subject !== 'string' || subject.length > 200)) {
        throw new ValidationError('subject', 'subject must be a string of at most 200 characters');
      }
      const text = body.body;
      if (typeof text !== 'string' || text.length > 5000) {
        throw new ValidationError('body', 'body must be a string of at most 5000 characters');
      }
      if (body.enabled && !text.trim()) {
        throw new ValidationError('body', 'body must not be empty while auto-reply is enabled');
      }

      await queries.upsertMailboxAutoReply(env.DB, {
        mailbox_id: mailbox.id,
        enabled: body.enabled ? 1 : 0,
        subject: typeof subject === 'string' && subject.trim() ? subject.trim() : null,
        body: text,
        updated_at: new Date().toISOString(),
      });
      return successResponse({ enabled: body.enabled, subject: subject ?? '', body: text });
    }

    // 3e. Drafts: POST /api/v1/mailboxes/:id/drafts (create), PATCH .../drafts/:mailboxMessageId (update)
    const draftCreateMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/drafts$/);
    if (draftCreateMatch && method === 'POST') {
      const session = await authenticate(request, env);
      const mailboxId = draftCreateMatch[1];

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canSendMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to save drafts in this mailbox.');
      }

      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const fields = draftFields(payload as Record<string, unknown>);
      const fromAddress = await resolveFromAddress(env.DB, mailbox, (payload as Record<string, unknown>).from);
      const inReplyTo = draftInReplyTo(payload as Record<string, unknown>);
      const draftAttachments = decodeAttachments((payload as Record<string, unknown>).attachments);
      const attachmentBytes = draftAttachments.reduce((total, attachment) => total + attachment.bytes.length, 0);
      const id = generateUuidV7();
      const mailboxMessageId = generateUuidV7();
      const now = new Date().toISOString();
      const size = new TextEncoder().encode(fields.text).length
        + new TextEncoder().encode(fields.html ?? '').length
        + attachmentBytes;

      await putR2Object(
        env.MAIL_STORAGE,
        StorageKeys.messageBodyText(mailbox.tenant_id, id),
        fields.text,
        { contentType: 'text/plain; charset=utf-8' }
      );
      if (fields.html) {
        await putR2Object(
          env.MAIL_STORAGE,
          StorageKeys.messageBodyHtml(mailbox.tenant_id, id),
          fields.html,
          { contentType: 'text/html; charset=utf-8' }
        );
      }
      await queries.insertMessage(env.DB, {
        id,
        tenant_id: mailbox.tenant_id,
        r2_raw_key: StorageKeys.rawMessage(mailbox.tenant_id, id),
        message_id_header: null,
        in_reply_to: inReplyTo,
        subject: fields.subject || null,
        size_bytes: size,
        parse_status: 'ready',
        created_at: now,
      });
      await storeDraftAttachments(env, mailbox.tenant_id, id, draftAttachments, now);
      await insertDraftAddresses(env, id, fromAddress, fields.to, fields.cc, fields.bcc);
      await queries.insertMailboxMessage(env.DB, {
        id: mailboxMessageId,
        mailbox_id: mailbox.id,
        message_id: id,
        folder: 'drafts',
        is_read: 1,
        is_starred: 0,
        deleted_at: null,
        created_at: now,
      });
      await queries.incrementMailboxUsedBytes(env.DB, mailbox.id, size);
      return jsonResponse({ success: true, data: { id, mailboxMessageId } }, 201);
    }

    const draftUpdateMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/drafts\/([^/]+)$/);
    if (draftUpdateMatch && method === 'PATCH') {
      const session = await authenticate(request, env);
      const [, mailboxId, draftId] = draftUpdateMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canSendMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to save drafts in this mailbox.');
      }

      const row = await queries.findMailboxMessage(env.DB, mailboxId, draftId);
      if (!row || row.folder !== 'drafts') {
        throw new NotFoundError('Draft', draftId);
      }
      const message = await queries.findMessageById(env.DB, row.message_id, mailbox.tenant_id);
      if (!message) {
        throw new NotFoundError('Draft', draftId);
      }

      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const fields = draftFields(payload as Record<string, unknown>);
      const fromAddress = await resolveFromAddress(env.DB, mailbox, (payload as Record<string, unknown>).from);
      const inReplyTo = draftInReplyTo(payload as Record<string, unknown>);
      const draftAttachments = decodeAttachments((payload as Record<string, unknown>).attachments);
      const attachmentBytes = draftAttachments.reduce((total, attachment) => total + attachment.bytes.length, 0);
      const size = new TextEncoder().encode(fields.text).length
        + new TextEncoder().encode(fields.html ?? '').length
        + attachmentBytes;

      await putR2Object(
        env.MAIL_STORAGE,
        StorageKeys.messageBodyText(mailbox.tenant_id, message.id),
        fields.text,
        { contentType: 'text/plain; charset=utf-8' }
      );
      const draftHtmlKey = StorageKeys.messageBodyHtml(mailbox.tenant_id, message.id);
      if (fields.html) {
        await putR2Object(
          env.MAIL_STORAGE,
          draftHtmlKey,
          fields.html,
          { contentType: 'text/html; charset=utf-8' }
        );
      } else {
        await env.MAIL_STORAGE.delete(draftHtmlKey);
      }
      await queries.updateMessageSubjectAndSize(env.DB, message.id, fields.subject || null, size, inReplyTo);
      await clearDraftAttachments(env, mailbox.tenant_id, message.id);
      await storeDraftAttachments(env, mailbox.tenant_id, message.id, draftAttachments, new Date().toISOString());
      await queries.deleteMessageAddresses(env.DB, message.id);
      await insertDraftAddresses(env, message.id, fromAddress, fields.to, fields.cc, fields.bcc);

      const delta = size - message.size_bytes;
      if (delta > 0) await queries.incrementMailboxUsedBytes(env.DB, mailbox.id, delta);
      else if (delta < 0) await queries.decrementMailboxUsedBytes(env.DB, mailbox.id, -delta);

      return successResponse({ id: message.id, mailboxMessageId: row.id });
    }

    // 4. Message details: GET /api/v1/messages/:id
    const messageDetailsMatch = path.match(/^\/api\/v1\/messages\/([^/]+)$/);
    if (messageDetailsMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const messageId = messageDetailsMatch[1];

      const details = await queries.getMessageDetails(env.DB, messageId);
      if (!details) {
        throw new NotFoundError('Message', messageId);
      }

      if (!canAccessTenant(session.role, session.tenantId, details.message.tenant_id)) {
        throw new ForbiddenError('You do not have access to this message.');
      }

      return successResponse(details);
    }

    // 4a. Raw RFC 5322 message for export: GET /api/v1/mailboxes/:id/messages/:id/raw
    const rawMessageMatch = path.match(/^\/api\/v1\/mailboxes\/([^/]+)\/messages\/([^/]+)\/raw$/);
    if (rawMessageMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const [, mailboxId, messageRowId] = rawMessageMatch;

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canReadMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const row = await queries.findMailboxMessage(env.DB, mailboxId, messageRowId);
      if (!row) {
        throw new NotFoundError('Message', messageRowId);
      }
      const message = await queries.findMessageById(env.DB, row.message_id, mailbox.tenant_id);
      if (!message) {
        throw new NotFoundError('Message', row.message_id);
      }
      const object = await env.MAIL_STORAGE.get(message.r2_raw_key);
      if (!object) {
        throw new NotFoundError('Message body', row.message_id);
      }

      // Keep the subject in the download name, with an ASCII fallback for old clients.
      const subject = (message.subject ?? '').trim() || 'message';
      const asciiBase = subject
        .replace(/[^\x20-\x7E]/g, '_')
        .replace(/["\\/\r\n]/g, '_')
        .slice(0, 80) || 'message';
      return new Response(object.body, {
        headers: {
          'Content-Type': 'message/rfc822',
          'Content-Disposition': `attachment; filename="${asciiBase}.eml"; filename*=UTF-8''${encodeURIComponent(`${subject}.eml`)}`,
          'Content-Length': String(object.size ?? message.size_bytes),
          'Cache-Control': 'private, no-store',
        },
      });
    }

    // 5. Message body text / HTML: GET /api/v1/messages/:id/body
    const messageBodyMatch = path.match(/^\/api\/v1\/messages\/([^/]+)\/body$/);
    if (messageBodyMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const messageId = messageBodyMatch[1];

      const details = await queries.getMessageDetails(env.DB, messageId);
      if (!details) {
        throw new NotFoundError('Message', messageId);
      }

      if (!canAccessTenant(session.role, session.tenantId, details.message.tenant_id)) {
        throw new ForbiddenError('You do not have access to this message.');
      }

      const format = url.searchParams.get('format') === 'text' ? 'text' : 'html';
      const key = format === 'text'
        ? StorageKeys.messageBodyText(details.message.tenant_id, messageId)
        : StorageKeys.messageBodyHtml(details.message.tenant_id, messageId);

      const content = await getR2ObjectText(env.MAIL_STORAGE, key);
      return successResponse({
        messageId,
        format,
        content: content ?? '',
      });
    }

    // 5a2. Other messages in the same conversation: GET /api/v1/messages/:id/thread
    const threadMatch = path.match(/^\/api\/v1\/messages\/([^/]+)\/thread$/);
    if (threadMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const messageId = threadMatch[1];

      const details = await queries.getMessageDetails(env.DB, messageId);
      if (!details) {
        throw new NotFoundError('Message', messageId);
      }
      if (!canAccessTenant(session.role, session.tenantId, details.message.tenant_id)) {
        throw new ForbiddenError('You do not have access to this message.');
      }
      const threadKey = details.message.thread_key ?? null;
      const items = threadKey
        ? await queries.listThreadMessages(env.DB, details.message.tenant_id, threadKey)
        : [];
      return successResponse(items);
    }

    // 5a3. Raw header block: GET /api/v1/messages/:id/headers (diagnostics)
    const messageHeadersMatch = path.match(/^\/api\/v1\/messages\/([^/]+)\/headers$/);
    if (messageHeadersMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const messageId = messageHeadersMatch[1];

      const details = await queries.getMessageDetails(env.DB, messageId);
      if (!details) {
        throw new NotFoundError('Message', messageId);
      }
      if (!canAccessTenant(session.role, session.tenantId, details.message.tenant_id)) {
        throw new ForbiddenError('You do not have access to this message.');
      }
      const raw = await getR2ObjectText(env.MAIL_STORAGE, details.message.r2_raw_key);
      if (raw === null) {
        throw new NotFoundError('Message headers', messageId);
      }
      // The header block is everything before the first blank line; cap it for the UI.
      const headers = (raw.split(/\r?\n\r?\n/, 1)[0] ?? '').slice(0, 32 * 1024);
      return successResponse({ headers });
    }

    // 5b. Attachment download: GET /api/v1/messages/:id/attachments/:attachmentId
    const attachmentMatch = path.match(/^\/api\/v1\/messages\/([^/]+)\/attachments\/([^/]+)$/);
    if (attachmentMatch && method === 'GET') {
      const session = await authenticate(request, env);
      const [, messageId, attachmentId] = attachmentMatch;

      const details = await queries.getMessageDetails(env.DB, messageId);
      if (!details) {
        throw new NotFoundError('Message', messageId);
      }
      if (!canAccessTenant(session.role, session.tenantId, details.message.tenant_id)) {
        throw new ForbiddenError('You do not have access to this message.');
      }

      const attachment = details.attachments.find((item) => item.id === attachmentId);
      if (!attachment) {
        throw new NotFoundError('Attachment', attachmentId);
      }
      const object = await env.MAIL_STORAGE.get(attachment.r2_key);
      if (!object) {
        throw new NotFoundError('Attachment', attachmentId);
      }

      // Strip characters that would break the quoted filename; keep the UTF-8 form for real names.
      const fallbackName = attachment.filename.replace(/["\\\r\n]/g, '_');
      // `inline=1` lets the reader preview images in place; downloads keep `attachment`.
      const disposition = url.searchParams.get('inline') === '1' ? 'inline' : 'attachment';
      return new Response(object.body, {
        headers: {
          'Content-Type': attachment.content_type || 'application/octet-stream',
          'Content-Disposition': `${disposition}; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(attachment.filename)}`,
          'Content-Length': String(attachment.size_bytes),
          'Cache-Control': 'private, no-store',
        },
      });
    }

    // 6. Send email request: POST /api/v1/messages/send
    if (path === '/api/v1/messages/send' && method === 'POST') {
      const session = await authenticate(request, env);
      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const body = payload as Record<string, unknown>;

      const mailboxId = body.mailboxId;
      if (typeof mailboxId !== 'string' || !mailboxId.trim()) {
        throw new ValidationError('mailboxId', 'Missing required field: mailboxId');
      }

      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', mailboxId);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have permission to send mail from this mailbox.');
      }

      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailboxId);
      if (!canSendMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to send mail from this mailbox.');
      }
      // A disabled mailbox or suspended tenant must not send.
      if (mailbox.status !== 'active') {
        throw new ForbiddenError('This mailbox is disabled.');
      }
      const tenant = await queries.findTenantById(env.DB, mailbox.tenant_id);
      if (!tenant || tenant.status !== 'active') {
        throw new ForbiddenError('This tenant is not active.');
      }
      // The Sent-folder copy counts toward the quota, so a full mailbox cannot send.
      if (mailbox.quota_bytes > 0 && mailbox.used_bytes >= mailbox.quota_bytes) {
        throw new ForbiddenError('Mailbox storage is full. Delete some mail before sending.');
      }

      // Simple abuse guard: cap sends per mailbox per rolling hour.
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const recentSends = await queries.countSendJobsSince(env.DB, mailbox.id, oneHourAgo);
      if (recentSends >= SEND_RATE_LIMIT_PER_HOUR) {
        throw new RateLimitError(0, 3600);
      }

      const sendJobId = generateUuidV7();
      if (body.clientRequestId !== undefined && typeof body.clientRequestId !== 'string') {
        throw new ValidationError('clientRequestId', 'clientRequestId must be a string');
      }
      const clientRequestId = body.clientRequestId ?? null;
      const now = new Date().toISOString();
      const scheduledAt = parseScheduledAt(body.scheduledAt);
      let fromAddress = await resolveFromAddress(env.DB, mailbox, body.from);

      // When sending from a draft without an explicit `from`, keep the draft's From.
      if (body.from === undefined && typeof body.draftMailboxMessageId === 'string' && body.raw === undefined) {
        try {
          const draftRow = await queries.findMailboxMessage(env.DB, mailbox.id, body.draftMailboxMessageId);
          if (draftRow) {
            const draftAddresses = await queries.findMessageAddresses(env.DB, draftRow.message_id);
            const draftFrom = draftAddresses.find((item) => item.type === 'from')?.address;
            if (draftFrom && draftFrom.toLowerCase() !== mailbox.address.toLowerCase()) {
              fromAddress = await resolveFromAddress(env.DB, mailbox, draftFrom);
            }
          }
        } catch {
          // Fall back to the mailbox address; the send itself is still validated below.
          fromAddress = mailbox.address;
        }
      }

      // A raw MIME payload carries its own From header: it must match the mailbox or an alias.
      if (typeof body.raw === 'string') {
        const rawFrom = extractRawFrom(body.raw);
        if (rawFrom) {
          fromAddress = await resolveFromAddress(env.DB, mailbox, rawFrom);
        }
      }

      // Use the sender's profile name in the From header; a lookup failure must not block mail.
      const sender = await queries.findUserById(env.DB, session.userId).catch(() => null);
      const rawMime = buildOutboundMime(body, fromAddress, sender?.name ?? null);

      // A queued job must always have its MIME available to the sender.
      await putR2Object(
        env.MAIL_STORAGE,
        StorageKeys.outboundRawMessage(mailbox.tenant_id, sendJobId),
        rawMime,
        { contentType: 'message/rfc822' }
      );

      await queries.insertSendJob(env.DB, {
        id: sendJobId,
        tenant_id: mailbox.tenant_id,
        mailbox_id: mailbox.id,
        client_request_id: clientRequestId,
        status: 'queued',
        ses_message_id: null,
        retry_count: 0,
        error_message: null,
        scheduled_at: scheduledAt,
        enqueued_at: scheduledAt ? null : now,
        created_at: now,
        updated_at: now,
      });

      if (!scheduledAt) {
        try {
          await env.SEND_QUEUE.send({
            sendJobId,
            tenantId: mailbox.tenant_id,
            mailboxId: mailbox.id,
            clientRequestId,
            queuedAt: now,
          }, { delaySeconds: SEND_UNDO_SECONDS });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown queue error';
          console.error({ event: 'send_enqueue_failed', sendJobId, error: message });
          await queries.updateSendJobStatus(env.DB, sendJobId, 'failed', null, message);
          throw error;
        }
      }

      // Keep a copy in this mailbox's Sent folder. The message is already queued, so a
      // failure here is logged and must not turn a successful send into an error.
      try {
        const messageId = generateUuidV7();
        const rawKey = StorageKeys.rawMessage(mailbox.tenant_id, messageId);
        const sizeBytes = new TextEncoder().encode(rawMime).length;
        await putR2Object(env.MAIL_STORAGE, rawKey, rawMime, { contentType: 'message/rfc822' });
        await putR2Object(
          env.MAIL_STORAGE,
          StorageKeys.messageBodyText(mailbox.tenant_id, messageId),
          typeof body.text === 'string' ? body.text : '',
          { contentType: 'text/plain; charset=utf-8' }
        );
        // The HTML part too, so the reader can show it and a draft copy keeps the formatting.
        const sentHtml = typeof body.html === 'string' ? sanitizeEmailHtml(body.html) : '';
        if (sentHtml.trim()) {
          await putR2Object(
            env.MAIL_STORAGE,
            StorageKeys.messageBodyHtml(mailbox.tenant_id, messageId),
            sentHtml,
            { contentType: 'text/html; charset=utf-8' }
          );
        }
        // Keep the Message-ID of the sent copy so later threading can match replies.
        const sentMessageId = /^Message-ID:\s*(<[^>]+>)/mi.exec(rawMime)?.[1] ?? null;
        await queries.insertMessage(env.DB, {
          id: messageId,
          tenant_id: mailbox.tenant_id,
          r2_raw_key: rawKey,
          message_id_header: sentMessageId,
          in_reply_to: typeof body.inReplyTo === 'string' ? body.inReplyTo : null,
          references_header: typeof body.inReplyTo === 'string' ? body.inReplyTo : null,
          subject: typeof body.subject === 'string' ? body.subject : null,
          size_bytes: sizeBytes,
          parse_status: 'ready',
          created_at: now,
        });
        for (const attachment of parseAttachments(body.attachments)) {
          const attachmentId = generateUuidV7();
          const bytes = Uint8Array.from(atob(attachment.data), (char) => char.charCodeAt(0));
          const key = StorageKeys.attachment(mailbox.tenant_id, messageId, attachmentId);
          await putR2Object(env.MAIL_STORAGE, key, bytes, { contentType: attachment.contentType });
          await queries.insertAttachment(env.DB, {
            id: attachmentId,
            message_id: messageId,
            r2_key: key,
            filename: attachment.filename,
            content_type: attachment.contentType,
            size_bytes: bytes.length,
            content_id: null,
            is_inline: 0,
            created_at: now,
          });
        }
        const asList = (value: unknown): string[] => Array.isArray(value)
          ? value.filter((item): item is string => typeof item === 'string')
          : typeof value === 'string' ? [value] : [];
        const addresses: { type: 'from' | 'to' | 'cc'; address: string }[] = [
          { type: 'from', address: fromAddress },
          ...asList(body.to).map((address) => ({ type: 'to' as const, address })),
          ...asList(body.cc).map((address) => ({ type: 'cc' as const, address })),
        ];
        for (const item of addresses) {
          await queries.insertMessageAddress(env.DB, {
            id: generateUuidV7(),
            message_id: messageId,
            type: item.type,
            address: item.address,
            display_name: null,
          });
        }
        await queries.insertMailboxMessage(env.DB, {
          id: generateUuidV7(),
          mailbox_id: mailbox.id,
          message_id: messageId,
          folder: 'sent',
          is_read: 1,
          is_starred: 0,
          deleted_at: null,
          created_at: now,
        });
        await queries.incrementMailboxUsedBytes(env.DB, mailbox.id, sizeBytes);
        // Remember the copy so an undo can remove it before the queue fires.
        await queries.setSendJobSentMessage(env.DB, sendJobId, messageId);
      } catch (error) {
        console.error(JSON.stringify({
          event: 'sent_copy_failed',
          sendJobId,
          error: error instanceof Error ? error.message : String(error),
        }));
      }

      // The draft this mail was sent from is no longer needed.
      const draftId = typeof body.draftMailboxMessageId === 'string' ? body.draftMailboxMessageId : null;
      if (draftId) {
        try {
          const draft = await queries.findMailboxMessage(env.DB, mailbox.id, draftId);
          if (draft) await purgePlacement(env, mailbox, draft);
        } catch (error) {
          console.error(JSON.stringify({
            event: 'draft_cleanup_failed',
            sendJobId,
            error: error instanceof Error ? error.message : String(error),
          }));
        }
      }

      return jsonResponse(
        {
          success: true,
          data: {
            sendJobId,
            status: scheduledAt ? 'scheduled' : 'queued',
            undoSeconds: scheduledAt ? undefined : SEND_UNDO_SECONDS,
            scheduledAt: scheduledAt ?? undefined,
          },
        },
        202
      );
    }

    // 6b. Undo a queued send: POST /api/v1/messages/send/:sendJobId/cancel
    const cancelMatch = path.match(/^\/api\/v1\/messages\/send\/([^/]+)\/cancel$/);
    if (cancelMatch && method === 'POST') {
      const session = await authenticate(request, env);
      const sendJobId = cancelMatch[1];

      const job = await queries.findSendJobById(env.DB, sendJobId);
      if (!job) {
        throw new NotFoundError('Send job', sendJobId);
      }
      const mailbox = await queries.findMailboxById(env.DB, job.mailbox_id);
      if (!mailbox) {
        throw new NotFoundError('Mailbox', job.mailbox_id);
      }
      if (!canAccessTenant(session.role, session.tenantId, mailbox.tenant_id)) {
        throw new ForbiddenError('You do not have access to this mailbox.');
      }
      const memberRole = await queries.verifyUserMailboxAccess(env.DB, session.userId, mailbox.id);
      if (!canSendMailbox(session.role, memberRole)) {
        throw new ForbiddenError('You do not have permission to cancel this send.');
      }
      if (job.status !== 'queued') {
        throw new ValidationError('status', 'This message is already being sent and can no longer be cancelled.');
      }

      // Remove the Sent-folder copy first so an undo does not leave a phantom message.
      if (job.sent_message_id) {
        const placement = await queries.findMailboxMessageByMessage(env.DB, mailbox.id, job.sent_message_id);
        if (placement) await purgePlacement(env, mailbox, placement);
      }
      try {
        await env.MAIL_STORAGE.delete(StorageKeys.outboundRawMessage(job.tenant_id, job.id));
      } catch (error) {
        console.error(JSON.stringify({
          event: 'send_cancel_r2_failed',
          sendJobId: job.id,
          error: error instanceof Error ? error.message : String(error),
        }));
      }
      await queries.deleteSendJob(env.DB, job.id);
      return successResponse({ sendJobId: job.id, cancelled: true });
    }

    // 7. Logout: POST /api/v1/auth/logout
    if (path === '/api/v1/auth/logout' && method === 'POST') {
      const expiredCookie = serializeSessionCookie(env.COOKIE_NAME, '', 0);
      return new Response(JSON.stringify({ success: true, message: 'Logged out successfully' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Set-Cookie': expiredCookie,
        },
      });
    }

    // 8. Web Push: VAPID public key (public by design; the page needs it to subscribe)
    if (path === '/api/v1/push/vapid-public-key' && method === 'GET') {
      return successResponse({ publicKey: env.VAPID_PUBLIC_KEY ?? null });
    }

    // 9. Web Push: register the current browser/device endpoint
    if (path === '/api/v1/push/subscriptions' && method === 'POST') {
      const session = await authenticate(request, env);
      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const body = payload as Record<string, unknown>;
      const endpoint = body.endpoint;
      const keys = body.keys as { p256dh?: unknown; auth?: unknown } | undefined;
      if (typeof endpoint !== 'string' || !/^https:\/\//.test(endpoint) || endpoint.length > 2000) {
        throw new ValidationError('endpoint', 'endpoint must be an https URL');
      }
      if (!keys || typeof keys.p256dh !== 'string' || !keys.p256dh
        || typeof keys.auth !== 'string' || !keys.auth
        || keys.p256dh.length > 500 || keys.auth.length > 500) {
        throw new ValidationError('keys', 'keys.p256dh and keys.auth are required');
      }
      const user = await queries.findUserById(env.DB, session.userId);
      if (!user) {
        throw new NotFoundError('User', session.userId);
      }
      const now = new Date().toISOString();
      const existing = await queries.listPushSubscriptionsForUser(env.DB, session.userId);
      const row = existing.find((item) => item.endpoint === endpoint);
      const id = row?.id ?? generateUuidV7();
      await queries.upsertPushSubscription(env.DB, {
        id,
        user_id: session.userId,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        created_at: now,
      });
      return jsonResponse({ success: true, data: { id } }, 201);
    }

    // 10. Web Push: remove the current browser/device endpoint
    if (path === '/api/v1/push/subscriptions' && method === 'DELETE') {
      const session = await authenticate(request, env);
      const payload: unknown = await request.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ValidationError('body', 'Request body must be a JSON object');
      }
      const endpoint = (payload as Record<string, unknown>).endpoint;
      if (typeof endpoint !== 'string' || !endpoint) {
        throw new ValidationError('endpoint', 'endpoint must be a non-empty string');
      }
      await queries.deletePushSubscription(env.DB, session.userId, endpoint);
      return successResponse({ deleted: true });
    }

    // 11. Web Push: newest inbox message across accessible mailboxes.
    // The service worker calls this when a push wakes it up (cookies included).
    if (path === '/api/v1/push/latest' && method === 'GET') {
      const session = await authenticate(request, env);
      const mailboxes = session.role === 'tenant_admin' && session.tenantId
        ? await queries.getMailboxesForTenantUser(env.DB, session.tenantId, session.userId)
        : await queries.getMailboxesForUser(env.DB, session.userId);
      const latest = await queries.findLatestInboxInMailboxes(env.DB, mailboxes.map((mailbox) => mailbox.id));
      return successResponse({ latest });
    }

    // 404 for unmatched API routes
    return jsonResponse(
      {
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: `Endpoint ${method} ${path} does not exist.`,
        },
      },
      404
    );
  } catch (err) {
    return formatErrorResponse(err);
  }
}

/** Serve built files and fall back to the shell only for client-side UI routes. */
export async function handleStaticRequest(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  if (!env.ASSETS) {
    return new Response('SPA assets are unavailable. Build web-ui before starting the Worker.', { status: 503 });
  }
  const path = new URL(request.url).pathname;
  if (path === '/' || path === '/mailboxes' || path.startsWith('/mailboxes/')) {
    const indexUrl = new URL('/index.html', request.url);
    return env.ASSETS.fetch(new Request(indexUrl, request));
  }
  return env.ASSETS.fetch(request);
}
