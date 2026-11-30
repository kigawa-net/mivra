import {
  beginLogin, CALLBACK_PATH, canManagePlatform, completeLogin, LOGIN_PATH, loginUrl, parseSessionCookie,
  serializeSessionCookie, verifyGitHubOidc, verifySessionToken, type LoginFlowConfig, type SessionData,
} from '@mivra/auth';
import { decodeCursor, encodeCursor, jsonResponse } from '@mivra/api';
import { queries } from '@mivra/database';
import { generateUuidV7, type ReceiveQueueMessage } from '@mivra/domain';
import { StorageKeys, putR2Object } from '@mivra/storage';
import type { DomainRow, MailboxRow, TenantRow, UserRow } from '@mivra/database';

export interface Env {
  DB: D1Database;
  MAIL_STORAGE: R2Bucket;
  RECEIVE_QUEUE: Queue<ReceiveQueueMessage>;
  /** Shared secret for the bulk import endpoint; the endpoint answers 503 when unset. */
  IMPORT_TOKEN?: string;
  /** GitHub Actions OIDC: repository allowed to import (e.g. project-fusha/infra). */
  GITHUB_OIDC_REPOSITORY?: string;
  /** GitHub Actions OIDC: required ref (e.g. refs/heads/main). */
  GITHUB_OIDC_REF?: string;
  /** GitHub Actions OIDC: required audience, when the workflow requests a custom one. */
  GITHUB_OIDC_AUDIENCE?: string;
  ENVIRONMENT: string;
  COOKIE_NAME: string;
  SESSION_SECRET: string;
  KEYCLOAK_ISSUER_URL?: string;
  KEYCLOAK_CLIENT_ID?: string;
  KEYCLOAK_CLIENT_SECRET?: string;
}

export interface AdminPaginatedResult<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

async function requirePlatformAdmin(
  request: Request,
  env: Env,
  cookieName: string
): Promise<SessionData | Response> {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return jsonResponse({ error: 'Unauthorized' }, 401);
  const token = parseSessionCookie(cookieHeader, cookieName);
  if (!token) return jsonResponse({ error: 'Invalid session' }, 401);
  const session = await verifySessionToken(token, env.SESSION_SECRET);
  if (!session) return jsonResponse({ error: 'Session expired' }, 401);
  if (!canManagePlatform(session.role)) return jsonResponse({ error: 'Forbidden' }, 401);
  return session;
}

function isResponse(value: SessionData | Response): value is Response {
  return value instanceof Response;
}

function wantsHtml(request: Request): boolean {
  return request.method === 'GET' && (request.headers.get('Accept') ?? '').includes('text/html');
}

function redirectToLogin(url: URL): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: loginUrl(`${url.pathname}${url.search}`), 'Cache-Control': 'no-store' },
  });
}

async function handleLogin(request: Request, env: Env, pathname: string): Promise<Response> {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  if (!env.KEYCLOAK_ISSUER_URL || !env.KEYCLOAK_CLIENT_ID) {
    return new Response('Login is not configured.', { status: 503 });
  }
  const config: LoginFlowConfig = {
    issuerUrl: env.KEYCLOAK_ISSUER_URL,
    clientId: env.KEYCLOAK_CLIENT_ID,
    clientSecret: env.KEYCLOAK_CLIENT_SECRET,
    cookieName: env.COOKIE_NAME,
    sessionSecret: env.SESSION_SECRET,
  };
  if (pathname === LOGIN_PATH) return beginLogin(request, config);
  return completeLogin(request, config, async ({ issuer, subject, email }) => {
    let user = await queries.findUserByOidc(env.DB, issuer, subject);
    // Users provisioned by email before their Keycloak subject was known.
    if (!user && email) {
      user = await queries.findUserByEmail(env.DB, email);
      if (user) await queries.updateUserOidc(env.DB, user.id, issuer, subject);
    }
    if (!user || user.status !== 'active' || !canManagePlatform(user.role)) return null;
    return { userId: user.id, email: user.email, role: user.role };
  });
}

function getPagination(url: URL) {
  const requested = Number.parseInt(url.searchParams.get('limit') ?? '50', 10) || 50;
  const limit = Math.min(Math.max(requested, 1), 100);
  const decoded = decodeCursor(url.searchParams.get('before_cursor'));
  return { limit, beforeCreatedAt: decoded?.createdAt };
}

function page<T extends { id: string; created_at: string }>(results: T[], limit: number): AdminPaginatedResult<T> {
  const hasMore = results.length > limit;
  if (hasMore) results.pop();
  return {
    items: results,
    nextCursor: hasMore && results.length ? encodeCursor(results[results.length - 1].created_at, results[results.length - 1].id) : null,
    hasMore,
  };
}

function validObject(body: unknown): body is Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const IMPORT_FOLDERS = ['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive'] as const;
const IMPORT_CONTENT_TYPES = ['message/rfc822', 'application/octet-stream'];

function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function parseFlag(value: string | null): 0 | 1 | null {
  if (value === null) return 0;
  return value === '1' ? 1 : value === '0' ? 0 : null;
}

async function handleImportMessage(request: Request, env: Env, url: URL): Promise<Response> {
  const params = url.searchParams;

  const mailboxId = params.get('mailboxId');
  const address = params.get('address')?.trim().toLowerCase();
  const dedupKey = params.get('dedupKey');
  const folder = params.get('folder') ?? 'inbox';
  const isRead = parseFlag(params.get('isRead'));
  const isStarred = parseFlag(params.get('isStarred'));
  const receivedParam = params.get('receivedAt');
  const receivedMs = receivedParam === null ? Date.now() : Date.parse(receivedParam);

  if (!mailboxId && !address) return jsonResponse({ error: 'mailboxId or address is required' }, 400);
  if (mailboxId && address) return jsonResponse({ error: 'Specify either mailboxId or address, not both' }, 400);
  if (!dedupKey || dedupKey.length > 200) return jsonResponse({ error: 'dedupKey is required (1-200 characters)' }, 400);
  if (!(IMPORT_FOLDERS as readonly string[]).includes(folder)) return jsonResponse({ error: 'Invalid folder' }, 400);
  if (isRead === null || isStarred === null) return jsonResponse({ error: 'isRead and isStarred must be 1 or 0' }, 400);
  if (Number.isNaN(receivedMs)) return jsonResponse({ error: 'receivedAt must be an ISO 8601 date' }, 400);
  const contentType = (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  if (!IMPORT_CONTENT_TYPES.includes(contentType)) return jsonResponse({ error: 'Content-Type must be message/rfc822 or application/octet-stream' }, 415);
  const declared = Number.parseInt(request.headers.get('Content-Length') ?? '', 10);
  if (declared > MAX_IMPORT_BYTES) return jsonResponse({ error: 'Message too large' }, 413);

  // External-domain relays resolve the mailbox from the envelope recipient.
  const mailbox = mailboxId
    ? await queries.findMailboxById(env.DB, mailboxId)
    : await queries.findMailboxByAddress(env.DB, address as string);
  if (!mailbox) return jsonResponse({ error: 'Mailbox not found' }, 404);
  if (mailbox.status !== 'active') return jsonResponse({ error: 'Mailbox is not active' }, 409);

  const raw = await request.arrayBuffer();
  const size = raw.byteLength;
  if (size === 0) return jsonResponse({ error: 'Body is empty' }, 400);
  if (size > MAX_IMPORT_BYTES) return jsonResponse({ error: 'Message too large' }, 413);
  if (mailbox.used_bytes + size > mailbox.quota_bytes) return jsonResponse({ error: 'Mailbox quota exceeded' }, 413);

  const existing = await queries.findImportRecord(env.DB, mailbox.tenant_id, dedupKey);
  if (existing) return jsonResponse({ status: 'duplicate', messageId: existing.message_id }, 200);

  const messageId = generateUuidV7();
  const receivedAt = new Date(receivedMs).toISOString();
  const input = {
    messageId,
    mailboxMessageId: generateUuidV7(),
    importRecordId: generateUuidV7(),
    tenantId: mailbox.tenant_id,
    mailboxId: mailbox.id,
    r2RawKey: StorageKeys.rawMessage(mailbox.tenant_id, messageId),
    sizeBytes: size,
    folder: folder as (typeof IMPORT_FOLDERS)[number],
    isRead,
    isStarred,
    receivedAt,
    dedupKey,
    importedAt: new Date().toISOString(),
  };

  // 1. Raw object first: D1 rows must never point at a missing object.
  await putR2Object(env.MAIL_STORAGE, input.r2RawKey, raw, {
    contentType: 'message/rfc822',
    customMetadata: { tenantId: mailbox.tenant_id, mailboxId: mailbox.id, source: 'import' },
  });

  // 2. All D1 writes in one atomic batch. A concurrent import of the same dedupKey fails
  //    on UNIQUE(tenant_id, dedup_key); then the R2 object is orphaned and removed.
  try {
    await env.DB.batch(queries.buildImportStatements(env.DB, input));
  } catch (error) {
    await env.MAIL_STORAGE.delete(input.r2RawKey).catch(() => undefined);
    const raced = await queries.findImportRecord(env.DB, mailbox.tenant_id, dedupKey).catch(() => null);
    if (raced) return jsonResponse({ status: 'duplicate', messageId: raced.message_id }, 200);
    throw error;
  }

  // 3. Hand off to the parser. If that fails, compensate so the client can retry cleanly.
  const payload: ReceiveQueueMessage = {
    messageId,
    tenantId: mailbox.tenant_id,
    mailboxIds: [mailbox.id],
    r2RawKey: input.r2RawKey,
    receivedAt,
  };
  try {
    await env.RECEIVE_QUEUE.send(payload);
  } catch (error) {
    await env.DB.batch(queries.buildImportRollbackStatements(env.DB, input)).catch((e) => console.error(JSON.stringify({ event: 'admin_import_rollback_failed', messageId, error: String(e) })));
    await env.MAIL_STORAGE.delete(input.r2RawKey).catch(() => undefined);
    console.error(JSON.stringify({ event: 'admin_import_enqueue_failed', messageId, error: error instanceof Error ? error.message : String(error) }));
    return jsonResponse({ error: 'Failed to enqueue message for parsing' }, 502);
  }

  log('admin_message_imported', { messageId, mailboxId: mailbox.id, folder, size });
  return jsonResponse({ status: 'imported', messageId }, 201);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    if (request.method === 'GET' && pathname === '/health') {
      return jsonResponse({ status: 'healthy', service: 'mivra-admin' });
    }

    if (pathname === LOGIN_PATH || pathname === CALLBACK_PATH) return handleLogin(request, env, pathname);
    if (request.method === 'POST' && pathname === '/auth/logout') {
      return new Response(null, {
        status: 302,
        headers: { Location: `${LOGIN_PATH}?prompt=login`, 'Set-Cookie': serializeSessionCookie(env.COOKIE_NAME, '', 0) },
      });
    }

    // Bulk import: shared-secret token for the CLI; a platform_admin session is also accepted.
    let importAuthorized = false;
    if (request.method === 'POST' && pathname === '/import/messages') {
      const presented = request.headers.get('X-Import-Token') ?? url.searchParams.get('token');
      if (presented !== null) {
        if (!env.IMPORT_TOKEN) return jsonResponse({ error: 'Import is not configured' }, 503);
        if (!timingSafeEqual(presented, env.IMPORT_TOKEN)) return jsonResponse({ error: 'Unauthorized' }, 401);
        importAuthorized = true;
      } else {
        // GitHub Actions can present its OIDC token instead of the shared secret.
        const authorization = request.headers.get('Authorization') ?? '';
        if (authorization.startsWith('Bearer ') && env.GITHUB_OIDC_REPOSITORY) {
          const claims = await verifyGitHubOidc(authorization.slice('Bearer '.length), {
            repository: env.GITHUB_OIDC_REPOSITORY,
            ref: env.GITHUB_OIDC_REF,
            audience: env.GITHUB_OIDC_AUDIENCE,
          });
          if (claims) importAuthorized = true;
        }
      }
    }

    const session = importAuthorized ? null : await requirePlatformAdmin(request, env, env.COOKIE_NAME);
    if (session && isResponse(session)) {
      // Browser navigations go to the login screen; API clients keep the JSON 401.
      return wantsHtml(request) ? redirectToLogin(url) : session;
    }

    try {
      if (request.method === 'POST' && pathname === '/import/messages') return await handleImportMessage(request, env, url);
      if (request.method === 'GET' && pathname === '/tenants') {
        const { limit, beforeCreatedAt } = getPagination(url);
        const results = await queries.listTenants(env.DB, limit, beforeCreatedAt);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/tenants') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.name !== 'string' || !body.name.trim()) return jsonResponse({ error: 'name is required' }, 400);
        const now = new Date().toISOString();
        const tenant: TenantRow = { id: generateUuidV7(), name: body.name.trim(), status: 'active', created_at: now, updated_at: now };
        await queries.insertTenant(env.DB, tenant);
        log('admin_tenant_created', { id: tenant.id });
        return jsonResponse({ success: true, data: { id: tenant.id } }, 201);
      }

      const tenantMatch = pathname.match(/^\/tenants\/([^/]+)$/);
      if (request.method === 'PATCH' && tenantMatch) {
        const body: unknown = await request.json();
        if (!validObject(body) || !['active', 'suspended', 'deleted'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
        await queries.updateTenantStatus(env.DB, tenantMatch[1], body.status as TenantRow['status']);
        log('admin_tenant_status_updated', { id: tenantMatch[1], status: body.status });
        return jsonResponse({ success: true, data: { id: tenantMatch[1] } });
      }

      if (request.method === 'GET' && pathname === '/users') {
        const { limit, beforeCreatedAt } = getPagination(url);
        const results = await queries.listUsers(env.DB, url.searchParams.get('tenantId') ?? undefined, limit, beforeCreatedAt);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/users') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.oidc_issuer !== 'string' || typeof body.oidc_subject !== 'string' || typeof body.email !== 'string' || !['platform_admin', 'tenant_admin', 'mailbox_owner', 'mailbox_member', 'viewer'].includes(String(body.role))) return jsonResponse({ error: 'Invalid user fields' }, 400);
        const user: Omit<UserRow, 'id' | 'created_at' | 'updated_at'> = {
          oidc_issuer: body.oidc_issuer, oidc_subject: body.oidc_subject, email: body.email,
          name: typeof body.name === 'string' ? body.name : null,
          role: body.role as UserRow['role'], status: body.status === 'suspended' ? 'suspended' : 'active',
        };
        const id = await queries.createUser(env.DB, user);
        log('admin_user_created', { id });
        return jsonResponse({ success: true, data: { id } }, 201);
      }
      const userMatch = pathname.match(/^\/users\/([^/]+)$/);
      if (request.method === 'PATCH' && userMatch) {
        const body: unknown = await request.json();
        if (!validObject(body) || !['active', 'suspended', 'deleted'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
        await queries.updateUserStatus(env.DB, userMatch[1], body.status as UserRow['status']);
        log('admin_user_status_updated', { id: userMatch[1], status: body.status });
        return jsonResponse({ success: true, data: { id: userMatch[1] } });
      }
      if (request.method === 'DELETE' && userMatch) {
        await queries.deleteUser(env.DB, userMatch[1]);
        log('admin_user_deleted', { id: userMatch[1] });
        return jsonResponse({ success: true, data: { id: userMatch[1] } });
      }

      if (request.method === 'GET' && pathname === '/domains') {
        const tenantId = url.searchParams.get('tenantId');
        if (!tenantId) return jsonResponse({ error: 'tenantId is required' }, 400);
        const { limit, beforeCreatedAt } = getPagination(url);
        const results = await queries.listDomains(env.DB, tenantId, limit, beforeCreatedAt);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/domains') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.tenant_id !== 'string' || typeof body.domain !== 'string' || !body.domain) return jsonResponse({ error: 'tenant_id and domain are required' }, 400);
        const domain: Omit<DomainRow, 'id' | 'created_at' | 'updated_at'> = {
          tenant_id: body.tenant_id, domain: body.domain,
          status: body.status === 'verified' || body.status === 'failed' || body.status === 'disabled' ? body.status : 'pending',
          verification_token: typeof body.verification_token === 'string' ? body.verification_token : null,
          dkim_verified: body.dkim_verified === 1 ? 1 : 0, dmarc_verified: body.dmarc_verified === 1 ? 1 : 0,
        };
        const id = await queries.createDomain(env.DB, domain);
        log('admin_domain_created', { id });
        return jsonResponse({ success: true, data: { id } }, 201);
      }
      const domainMatch = pathname.match(/^\/domains\/([^/]+)$/);
      if (request.method === 'PATCH' && domainMatch) {
        const body: unknown = await request.json();
        if (!validObject(body) || !['pending', 'verified', 'failed', 'disabled'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
        await queries.updateDomainStatus(env.DB, domainMatch[1], body.status as DomainRow['status']);
        log('admin_domain_status_updated', { id: domainMatch[1], status: body.status });
        return jsonResponse({ success: true, data: { id: domainMatch[1] } });
      }

      if (request.method === 'GET' && pathname === '/mailboxes') {
        const tenantId = url.searchParams.get('tenantId');
        if (!tenantId) return jsonResponse({ error: 'tenantId is required' }, 400);
        const { limit, beforeCreatedAt } = getPagination(url);
        const results = await queries.listMailboxes(env.DB, tenantId, limit, beforeCreatedAt);
        return jsonResponse(page(results, limit));
      }
      const mailboxMatch = pathname.match(/^\/mailboxes\/([^/]+)$/);
      if (request.method === 'PATCH' && mailboxMatch) {
        const body: unknown = await request.json();
        if (!validObject(body) || !['active', 'disabled'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
        await queries.updateMailboxStatus(env.DB, mailboxMatch[1], body.status as MailboxRow['status']);
        log('admin_mailbox_status_updated', { id: mailboxMatch[1], status: body.status });
        return jsonResponse({ success: true, data: { id: mailboxMatch[1] } });
      }
      return jsonResponse({ error: 'Not found' }, 404);
    } catch (error) {
      console.error(JSON.stringify({ event: 'admin_request_error', error: error instanceof Error ? error.message : String(error) }));
      return jsonResponse({ error: 'Internal server error' }, 500);
    }
  },
};
