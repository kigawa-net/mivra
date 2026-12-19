import {
  beginLogin, CALLBACK_PATH, canManagePlatform, completeLogin, LOGIN_PATH, loginUrl, parseSessionCookie,
  serializeSessionCookie, verifyGitHubOidc, verifySessionToken, type LoginFlowConfig, type SessionData,
} from '@mivra/auth';
import { contentSecurityPolicy, decodeCursor, encodeCursor, jsonResponse } from '@mivra/api';
import { queries } from '@mivra/database';
import { generateUuidV7, type ReceiveQueueMessage } from '@mivra/domain';
import { StorageKeys, putR2Object } from '@mivra/storage';
import type { DomainRow, MailboxRow, TenantRow, UserRow } from '@mivra/database';
import { sweepOrphanObjects } from './r2-sweep.js';
import { fetchS3Object, parseSesIngest } from './ses-ingest.js';

/** Default mailbox quota, matching the schema default (10 GiB). */
const DEFAULT_MAILBOX_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  MAIL_STORAGE: R2Bucket;
  RECEIVE_QUEUE: Queue<ReceiveQueueMessage>;
  /** Shared secret for the bulk import endpoint; the endpoint answers 503 when unset. */
  IMPORT_TOKEN?: string;
  /**
   * SES receipt-rule ingest (`POST /import/ses`). SNS cannot set request
   * headers, so the token travels in the subscription URL as `?token=`.
   */
  SES_INGEST_TOKEN?: string;
  /** Region of the SES receipt rule and of the bucket it writes to. */
  SES_INGEST_REGION?: string;
  /** The only bucket the ingest endpoint will read from. */
  SES_INGEST_BUCKET?: string;
  /** Read-only S3 credentials used to fetch the stored message. */
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  /** GitHub Actions OIDC: repository allowed to import (e.g. project-fusha/infra). */
  GITHUB_OIDC_REPOSITORY?: string;
  /** GitHub Actions OIDC: required ref (e.g. refs/heads/main). */
  GITHUB_OIDC_REF?: string;
  /** GitHub Actions OIDC: required audience, when the workflow requests a custom one. */
  GITHUB_OIDC_AUDIENCE?: string;
  ENVIRONMENT: string;
  COOKIE_NAME: string;
  SESSION_SECRET: string;
  /** Days to keep admin_audit_log rows; the scheduled handler prunes older ones. */
  AUDIT_RETENTION_DAYS?: string;
  /** R2 orphan sweep: skip objects younger than this many hours (default 24). */
  R2_SWEEP_MIN_AGE_HOURS?: string;
  /** R2 orphan sweep: list at most this many objects per run (default 500). */
  R2_SWEEP_MAX_OBJECTS?: string;
  /** Days a message may stay in the trash before the daily purge deletes it (default 30, 0 disables). */
  TRASH_RETENTION_DAYS?: string;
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

const API_PATH = /^\/(tenants|users|domains|mailboxes|aliases|audit|stats|maintenance)(\/|$)/;

/** Serve the built admin UI. The SPA shell is returned for client-side routes; other files pass through. */
async function serveUi(request: Request, assets: Fetcher, shell: boolean): Promise<Response> {
  const response = shell
    ? await assets.fetch(new Request(new URL('/index.html', request.url), request))
    : await assets.fetch(request);
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  if (shell) {
    headers.set('Cache-Control', 'no-store');
    headers.set('Content-Security-Policy', contentSecurityPolicy);
  }
  return new Response(response.body, { status: response.status, headers });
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
    return { userId: user.id, email: user.email, role: user.role, tenantId: user.tenant_id ?? undefined };
  });
}

function getPagination(url: URL) {
  const requested = Number.parseInt(url.searchParams.get('limit') ?? '50', 10) || 50;
  const limit = Math.min(Math.max(requested, 1), 100);
  const decoded = decodeCursor(url.searchParams.get('before_cursor'));
  return { limit, beforeCreatedAt: decoded?.createdAt };
}

/** Accepts an ISO timestamp from the client; anything unparsable is ignored. */
function isoParam(value: string | null): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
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

/**
 * Minimal mailbox address check for the admin API. The domain must still match one of
 * the tenant's registered domains (checked separately), so this only rejects obvious junk.
 */
function parseMailboxAddress(address: string): { localPart: string; domain: string } | null {
  if (/\s/.test(address)) return null;
  const at = address.lastIndexOf('@');
  if (at <= 0 || at === address.length - 1) return null;
  const localPart = address.slice(0, at);
  const domain = address.slice(at + 1).toLowerCase();
  if (localPart.length > 64 || domain.length > 255) return null;
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(localPart)) return null;
  if (!/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(domain)) return null;
  return { localPart, domain };
}

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

/** Deletes old R2 objects whose message / send-job rows no longer exist in D1. */
async function runR2Sweep(env: Env) {
  const minAgeHours = Number.parseInt(env.R2_SWEEP_MIN_AGE_HOURS ?? '', 10);
  const maxScanned = Number.parseInt(env.R2_SWEEP_MAX_OBJECTS ?? '', 10);
  return sweepOrphanObjects({
    bucket: env.MAIL_STORAGE,
    isMessageReferenced: (id) => queries.messageExists(env.DB, id),
    isSendJobReferenced: (id) => queries.sendJobExists(env.DB, id),
    minAgeMs: (Number.isFinite(minAgeHours) && minAgeHours > 0 ? minAgeHours : 24) * 3_600_000,
    maxScanned: Number.isFinite(maxScanned) && maxScanned > 0 ? maxScanned : 500,
    onError: (error, key) => console.error(JSON.stringify({
      event: 'r2_sweep_delete_failed',
      key,
      error: error instanceof Error ? error.message : String(error),
    })),
  });
}

/** Deletes trash placements older than TRASH_RETENTION_DAYS and frees their messages/R2 objects. */
async function runTrashPurge(env: Env) {
  const days = Number.parseInt(env.TRASH_RETENTION_DAYS ?? '', 10);
  const retentionDays = Number.isFinite(days) && days >= 0 ? days : 30;
  if (retentionDays === 0) {
    return { retentionDays, deleted: 0, messagesDeleted: 0 };
  }

  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  const rows = await queries.listExpiredTrash(env.DB, cutoff, 200);
  const objectKeys = new Set<string>();
  let messagesDeleted = 0;

  for (const row of rows) {
    await queries.deleteMailboxMessage(env.DB, row.id);
    await queries.decrementMailboxUsedBytes(env.DB, row.mailbox_id, row.size_bytes);

    const remaining = await queries.countMailboxMessagesForMessage(env.DB, row.message_id);
    if (remaining > 0) continue;
    const message = await queries.findMessageById(env.DB, row.message_id, row.tenant_id);
    if (!message) continue;
    const attachments = await queries.findMessageAttachments(env.DB, message.id);
    await queries.deleteMessage(env.DB, row.tenant_id, message.id);
    objectKeys.add(StorageKeys.rawMessage(row.tenant_id, message.id));
    objectKeys.add(StorageKeys.messageBodyText(row.tenant_id, message.id));
    objectKeys.add(StorageKeys.messageBodyHtml(row.tenant_id, message.id));
    for (const attachment of attachments) objectKeys.add(attachment.r2_key);
    messagesDeleted += 1;
  }

  if (objectKeys.size > 0) {
    try {
      await env.MAIL_STORAGE.delete([...objectKeys]);
    } catch (error) {
      // Rows are gone; the daily R2 orphan sweep picks the objects up later.
      console.error(JSON.stringify({
        event: 'trash_retention_r2_failed',
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }

  return { retentionDays, deleted: rows.length, messagesDeleted };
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

/**
 * Turn an SES receipt notification into one import per envelope recipient.
 *
 * The raw message lives in S3: an SNS action only carries messages up to 150 KB
 * and bounces anything larger, which a mailbox cannot accept. The bytes are
 * fetched here and fed to the same handler the external-domain relay uses, so
 * quota, dedup, R2 and the parser all behave identically. Everything is keyed on
 * the SES message id, so an SNS redelivery is a no-op rather than a duplicate.
 */
async function handleSesIngest(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.SES_INGEST_TOKEN) return jsonResponse({ error: 'SES ingest is not configured' }, 503);
  const header = request.headers.get('Authorization') ?? '';
  const presented = url.searchParams.get('token')
    ?? (header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null);
  if (!presented || !timingSafeEqual(presented, env.SES_INGEST_TOKEN)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = parseSesIngest(body);
  if (parsed.kind === 'invalid') return jsonResponse({ error: parsed.message }, 400);

  if (parsed.kind === 'confirm') {
    try {
      const response = await fetch(parsed.subscribeUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      log('ses_ingest_confirm_failed', { error: error instanceof Error ? error.message : String(error) });
      return jsonResponse({ error: 'Subscription confirmation failed' }, 502);
    }
    return jsonResponse({ status: 'subscription_confirmed' });
  }

  if (!env.SES_INGEST_REGION || !env.SES_INGEST_BUCKET || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    return jsonResponse({ error: 'SES ingest is not configured' }, 503);
  }
  if (parsed.bucket !== env.SES_INGEST_BUCKET) return jsonResponse({ error: 'Unexpected bucket' }, 400);

  let raw: Uint8Array;
  try {
    raw = await fetchS3Object({
      bucket: parsed.bucket,
      key: parsed.key,
      region: env.SES_INGEST_REGION,
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    });
  } catch (error) {
    // 5xx so SNS redelivers instead of losing the message.
    log('ses_ingest_s3_failed', { error: error instanceof Error ? error.message : String(error) });
    return jsonResponse({ error: 'Could not read the stored message' }, 502);
  }

  const results: { recipient: string; status: number }[] = [];
  for (const recipient of parsed.recipients) {
    const importUrl = new URL('/import/messages', url.origin);
    importUrl.searchParams.set('address', recipient);
    importUrl.searchParams.set('dedupKey', `ses:${parsed.messageId}:${recipient}`);
    importUrl.searchParams.set('folder', 'inbox');
    importUrl.searchParams.set('isRead', '0');
    importUrl.searchParams.set('isStarred', '0');
    importUrl.searchParams.set('receivedAt', parsed.receivedAt);
    const synthetic = new Request(importUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'message/rfc822' },
      body: raw,
    });
    results.push({ recipient, status: (await handleImportMessage(synthetic, env, importUrl)).status });
  }

  log('ses_ingest', { messageId: parsed.messageId, results });
  // A 5xx means at least one recipient needs a retry; the rest are deduplicated.
  if (results.some((item) => item.status >= 500)) return jsonResponse({ status: 'error', results }, 500);
  return jsonResponse({ status: 'ok', results });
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

/**
 * Durable record of a platform-admin mutation. Failures are swallowed (and logged) so an
 * audit problem never turns a completed change into an error for the caller.
 */
async function audit(env: Env, session: SessionData, action: string, targetId?: string | null): Promise<void> {
  try {
    await queries.insertAuditLog(env.DB, {
      id: generateUuidV7(),
      actor_user_id: session.userId,
      actor_email: session.email,
      action,
      target_id: targetId ?? null,
      created_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: 'audit_log_failed',
      action,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

export default {
  /** Cron (see [triggers] in wrangler.toml): drop audit rows older than the retention window. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const days = Number.parseInt(env.AUDIT_RETENTION_DAYS ?? '', 10);
    const retention = Number.isFinite(days) && days > 0 ? days : 180;
    const cutoff = new Date(Date.now() - retention * 86_400_000).toISOString();
    ctx.waitUntil(
      queries.deleteAuditLogBefore(env.DB, cutoff)
        .then(() => log('admin_audit_pruned', { cutoff, retentionDays: retention }))
        .catch((error: unknown) => {
          console.error(JSON.stringify({
            event: 'admin_audit_prune_failed',
            error: error instanceof Error ? error.message : String(error),
          }));
        })
    );
    // Backstop for R2 deletes that failed after their D1 rows were removed.
    ctx.waitUntil(
      runR2Sweep(env)
        .then((result) => log('admin_r2_sweep', { ...result }))
        .catch((error: unknown) => {
          console.error(JSON.stringify({
            event: 'admin_r2_sweep_failed',
            error: error instanceof Error ? error.message : String(error),
          }));
        })
    );
    // Trash retention: delete what has been in the trash longer than the configured window.
    ctx.waitUntil(
      runTrashPurge(env)
        .then((result) => log('admin_trash_purged', { ...result }))
        .catch((error: unknown) => {
          console.error(JSON.stringify({
            event: 'admin_trash_purge_failed',
            error: error instanceof Error ? error.message : String(error),
          }));
        })
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    if (request.method === 'GET' && pathname === '/health') {
      let database = 'ok';
      try {
        await queries.ping(env.DB);
      } catch {
        database = 'error';
      }
      return jsonResponse(
        { status: database === 'ok' ? 'healthy' : 'unhealthy', service: 'mivra-admin', database },
        database === 'ok' ? 200 : 503
      );
    }

    if (pathname === LOGIN_PATH || pathname === CALLBACK_PATH) return handleLogin(request, env, pathname);
    if (request.method === 'POST' && pathname === '/auth/logout') {
      return new Response(null, {
        status: 302,
        headers: { Location: `${LOGIN_PATH}?prompt=login`, 'Set-Cookie': serializeSessionCookie(env.COOKIE_NAME, '', 0) },
      });
    }

    // SES receipt rules end here (SNS POSTs the notification). Own auth, because
    // SNS cannot set headers and no admin session exists.
    if (request.method === 'POST' && pathname === '/import/ses') return handleSesIngest(request, env, url);

    // Static UI files (JS/CSS/...) need no session; API-shaped paths never reach the asset binding.
    if (env.ASSETS && (request.method === 'GET' || request.method === 'HEAD') && pathname !== '/' && !API_PATH.test(pathname)) {
      return serveUi(request, env.ASSETS, false);
    }

    // Bulk import: shared-secret token / GitHub OIDC for relays and CI; a platform_admin session is also accepted.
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
    if (!session && !importAuthorized) return jsonResponse({ error: 'Unauthorized' }, 401);

    // Authenticated browser navigation (Accept: text/html) gets the SPA; API clients fall through to JSON.
    if (env.ASSETS && wantsHtml(request) && (pathname === '/' || API_PATH.test(pathname))) return serveUi(request, env.ASSETS, true);

    const adminSession = session as SessionData;

    try {
      if (request.method === 'POST' && pathname === '/import/messages') return await handleImportMessage(request, env, url);
      if (request.method === 'GET' && pathname === '/stats') {
        return jsonResponse(await queries.getAdminStats(env.DB));
      }
      if (request.method === 'POST' && pathname === '/maintenance/r2-sweep') {
        const result = await runR2Sweep(env);
        log('admin_r2_sweep', { ...result, trigger: 'manual' });
        await audit(env, adminSession, 'maintenance.r2_sweep', null);
        return jsonResponse(result);
      }
      if (request.method === 'POST' && pathname === '/maintenance/trash-purge') {
        const result = await runTrashPurge(env);
        log('admin_trash_purged', { ...result, trigger: 'manual' });
        await audit(env, adminSession, 'maintenance.trash_purge', null);
        return jsonResponse(result);
      }
      if (request.method === 'GET' && pathname === '/audit') {
        const { limit, beforeCreatedAt } = getPagination(url);
        const results = await queries.listAuditLog(env.DB, limit, beforeCreatedAt, {
          action: url.searchParams.get('action') ?? undefined,
          actor: url.searchParams.get('actor') ?? undefined,
          targetId: url.searchParams.get('targetId') ?? undefined,
          from: isoParam(url.searchParams.get('from')),
          to: isoParam(url.searchParams.get('to')),
        });
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'GET' && pathname === '/tenants') {
        const { limit, beforeCreatedAt } = getPagination(url);
        const search = url.searchParams.get('q')?.trim() || undefined;
        const status = url.searchParams.get('status')?.trim() || undefined;
        const results = await queries.listTenants(env.DB, limit, beforeCreatedAt, search, status);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/tenants') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.name !== 'string' || !body.name.trim()) return jsonResponse({ error: 'name is required' }, 400);
        const now = new Date().toISOString();
        const tenant: TenantRow = { id: generateUuidV7(), name: body.name.trim(), status: 'active', created_at: now, updated_at: now };
        await queries.insertTenant(env.DB, tenant);
        log('admin_tenant_created', { id: tenant.id });
        await audit(env, adminSession, 'tenant.created', tenant.id);
        return jsonResponse({ success: true, data: { id: tenant.id } }, 201);
      }

      const tenantMatch = pathname.match(/^\/tenants\/([^/]+)$/);
      if (request.method === 'PATCH' && tenantMatch) {
        const body: unknown = await request.json();
        if (!validObject(body)) return jsonResponse({ error: 'Invalid body' }, 400);
        const updates: { name?: string; status?: TenantRow['status'] } = {};
        if (body.status !== undefined) {
          if (!['active', 'suspended', 'deleted'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
          updates.status = body.status as TenantRow['status'];
        }
        if (body.name !== undefined) {
          if (typeof body.name !== 'string' || !body.name.trim()) return jsonResponse({ error: 'Invalid name' }, 400);
          updates.name = body.name.trim();
        }
        if (Object.keys(updates).length === 0) return jsonResponse({ error: 'No updatable fields' }, 400);
        await queries.updateTenant(env.DB, tenantMatch[1], updates);
        log('admin_tenant_updated', { id: tenantMatch[1], fields: Object.keys(updates) });
        await audit(env, adminSession, 'tenant.updated', tenantMatch[1]);
        return jsonResponse({ success: true, data: { id: tenantMatch[1] } });
      }

      if (request.method === 'GET' && pathname === '/users') {
        const { limit, beforeCreatedAt } = getPagination(url);
        const search = url.searchParams.get('q')?.trim() || undefined;
        const status = url.searchParams.get('status')?.trim() || undefined;
        const results = await queries.listUsers(env.DB, url.searchParams.get('tenantId') ?? undefined, limit, beforeCreatedAt, search, status);
        return jsonResponse(page(results, limit));
      }
      const userMailboxesMatch = pathname.match(/^\/users\/([^/]+)\/mailboxes$/);
      if (request.method === 'GET' && userMailboxesMatch) {
        const items = await queries.listUserMailboxes(env.DB, userMailboxesMatch[1]);
        return jsonResponse({ items });
      }
      if (request.method === 'POST' && pathname === '/users') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.oidc_issuer !== 'string' || typeof body.oidc_subject !== 'string' || typeof body.email !== 'string' || !['platform_admin', 'tenant_admin', 'mailbox_owner', 'mailbox_member', 'viewer'].includes(String(body.role))) return jsonResponse({ error: 'Invalid user fields' }, 400);
        const tenantId = typeof body.tenant_id === 'string' && body.tenant_id ? body.tenant_id : null;
        if (!tenantId && body.role !== 'platform_admin') return jsonResponse({ error: 'tenant_id is required unless role is platform_admin' }, 400);
        if (tenantId && !(await queries.findTenantById(env.DB, tenantId))) return jsonResponse({ error: 'Unknown tenant_id' }, 400);
        const user: Omit<UserRow, 'id' | 'created_at' | 'updated_at'> = {
          tenant_id: tenantId,
          oidc_issuer: body.oidc_issuer, oidc_subject: body.oidc_subject, email: body.email,
          name: typeof body.name === 'string' ? body.name : null,
          role: body.role as UserRow['role'], status: body.status === 'suspended' ? 'suspended' : 'active',
        };
        const id = await queries.createUser(env.DB, user);
        log('admin_user_created', { id });
        await audit(env, adminSession, 'user.created', id);
        return jsonResponse({ success: true, data: { id } }, 201);
      }
      const userMatch = pathname.match(/^\/users\/([^/]+)$/);
      if (request.method === 'PATCH' && userMatch) {
        const body: unknown = await request.json();
        if (!validObject(body)) return jsonResponse({ error: 'Invalid body' }, 400);

        const user = await queries.findUserById(env.DB, userMatch[1]);
        if (!user) return jsonResponse({ error: 'User not found' }, 404);

        const updates: { name?: string | null; role?: UserRow['role']; tenant_id?: string | null; status?: UserRow['status'] } = {};
        if (body.status !== undefined) {
          if (!['active', 'suspended', 'deleted'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
          updates.status = body.status as UserRow['status'];
        }
        if (body.role !== undefined) {
          if (!['platform_admin', 'tenant_admin', 'mailbox_owner', 'mailbox_member', 'viewer'].includes(String(body.role))) return jsonResponse({ error: 'Invalid role' }, 400);
          updates.role = body.role as UserRow['role'];
        }
        if (body.name !== undefined) {
          if (body.name !== null && typeof body.name !== 'string') return jsonResponse({ error: 'Invalid name' }, 400);
          updates.name = typeof body.name === 'string' ? body.name : null;
        }
        if (body.tenant_id !== undefined) {
          if (body.tenant_id !== null && typeof body.tenant_id !== 'string') return jsonResponse({ error: 'Invalid tenant_id' }, 400);
          const tenantId = typeof body.tenant_id === 'string' && body.tenant_id ? body.tenant_id : null;
          if (tenantId && !(await queries.findTenantById(env.DB, tenantId))) return jsonResponse({ error: 'Unknown tenant_id' }, 400);
          updates.tenant_id = tenantId;
        }
        if (Object.keys(updates).length === 0) return jsonResponse({ error: 'No updatable fields' }, 400);

        // Keep the invariant used at creation time: only platform_admin may be tenant-less.
        const effectiveRole = updates.role ?? user.role;
        const effectiveTenant = updates.tenant_id !== undefined ? updates.tenant_id : user.tenant_id;
        if (effectiveRole !== 'platform_admin' && !effectiveTenant) {
          return jsonResponse({ error: 'tenant_id is required unless role is platform_admin' }, 400);
        }

        await queries.updateUser(env.DB, user.id, updates);
        log('admin_user_updated', { id: user.id, fields: Object.keys(updates) });
        await audit(env, adminSession, 'user.updated', user.id);
        return jsonResponse({ success: true, data: { id: user.id } });
      }
      if (request.method === 'DELETE' && userMatch) {
        await queries.deleteUser(env.DB, userMatch[1]);
        log('admin_user_deleted', { id: userMatch[1] });
        await audit(env, adminSession, 'user.deleted', userMatch[1]);
        return jsonResponse({ success: true, data: { id: userMatch[1] } });
      }

      if (request.method === 'GET' && pathname === '/domains') {
        const tenantId = url.searchParams.get('tenantId') ?? undefined;
        const { limit, beforeCreatedAt } = getPagination(url);
        const search = url.searchParams.get('q')?.trim() || undefined;
        const status = url.searchParams.get('status')?.trim() || undefined;
        const results = await queries.listDomains(env.DB, tenantId, limit, beforeCreatedAt, search, status);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/domains') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.tenant_id !== 'string' || typeof body.domain !== 'string' || !body.domain) return jsonResponse({ error: 'tenant_id and domain are required' }, 400);
        const domain: Omit<DomainRow, 'id' | 'created_at' | 'updated_at'> = {
          tenant_id: body.tenant_id, domain: body.domain,
          status: body.status === 'verified' || body.status === 'failed' || body.status === 'disabled' ? body.status : 'pending',
          // Generated so the operator has a TXT value to publish right away.
          verification_token: typeof body.verification_token === 'string' && body.verification_token ? body.verification_token : `mivra-verify-${generateUuidV7()}`,
          dkim_verified: body.dkim_verified === 1 ? 1 : 0, dmarc_verified: body.dmarc_verified === 1 ? 1 : 0,
        };
        const id = await queries.createDomain(env.DB, domain);
        log('admin_domain_created', { id });
        await audit(env, adminSession, 'domain.created', id);
        return jsonResponse({ success: true, data: { id } }, 201);
      }
      const domainMatch = pathname.match(/^\/domains\/([^/]+)$/);
      if (request.method === 'PATCH' && domainMatch) {
        const body: unknown = await request.json();
        if (!validObject(body)) return jsonResponse({ error: 'Invalid body' }, 400);

        const updates: { status?: DomainRow['status']; verification_token?: string | null; dkim_verified?: 0 | 1; dmarc_verified?: 0 | 1 } = {};
        if (body.status !== undefined) {
          if (!['pending', 'verified', 'failed', 'disabled'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
          updates.status = body.status as DomainRow['status'];
        }
        if (body.verification_token !== undefined) {
          if (body.verification_token !== null && typeof body.verification_token !== 'string') return jsonResponse({ error: 'Invalid verification_token' }, 400);
          updates.verification_token = typeof body.verification_token === 'string' ? body.verification_token : null;
        }
        for (const flag of ['dkim_verified', 'dmarc_verified'] as const) {
          const value = body[flag];
          if (value === undefined) continue;
          if (value === true || value === 1 || value === '1') updates[flag] = 1;
          else if (value === false || value === 0 || value === '0') updates[flag] = 0;
          else return jsonResponse({ error: `Invalid ${flag}` }, 400);
        }
        if (Object.keys(updates).length === 0) return jsonResponse({ error: 'No updatable fields' }, 400);

        await queries.updateDomain(env.DB, domainMatch[1], updates);
        log('admin_domain_updated', { id: domainMatch[1], fields: Object.keys(updates) });
        await audit(env, adminSession, 'domain.updated', domainMatch[1]);
        return jsonResponse({ success: true, data: { id: domainMatch[1] } });
      }
      if (request.method === 'DELETE' && domainMatch) {
        const domain = await queries.findDomainById(env.DB, domainMatch[1]);
        if (!domain) return jsonResponse({ error: 'Domain not found' }, 404);
        // Deleting a domain cascades its mailboxes (FK), so require them to be gone first.
        const mailboxes = await queries.countMailboxesForDomain(env.DB, domain.id);
        if (mailboxes > 0) return jsonResponse({ error: 'Domain still has mailboxes' }, 409);
        await queries.deleteDomain(env.DB, domain.id);
        log('admin_domain_deleted', { id: domain.id });
        await audit(env, adminSession, 'domain.deleted', domain.id);
        return jsonResponse({ success: true, data: { id: domain.id } });
      }

      if (request.method === 'GET' && pathname === '/mailboxes') {
        const tenantId = url.searchParams.get('tenantId') ?? undefined;
        const { limit, beforeCreatedAt } = getPagination(url);
        const search = url.searchParams.get('q')?.trim() || undefined;
        const status = url.searchParams.get('status')?.trim() || undefined;
        const results = await queries.listMailboxes(env.DB, tenantId, limit, beforeCreatedAt, search, status);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/mailboxes') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.tenant_id !== 'string' || typeof body.address !== 'string' || !body.address.trim()) {
          return jsonResponse({ error: 'tenant_id and address are required' }, 400);
        }
        const address = body.address.trim();
        const parsed = parseMailboxAddress(address);
        if (!parsed) return jsonResponse({ error: 'Invalid address' }, 400);

        const tenant = await queries.findTenantById(env.DB, body.tenant_id);
        if (!tenant) return jsonResponse({ error: 'Unknown tenant_id' }, 400);

        // The address must use a domain that is registered to the same tenant.
        const domain = await queries.findDomainByName(env.DB, parsed.domain);
        if (!domain || domain.tenant_id !== tenant.id) {
          return jsonResponse({ error: 'The address domain is not registered to this tenant' }, 400);
        }

        const existing = await queries.findMailboxByAddress(env.DB, address);
        if (existing) return jsonResponse({ error: 'Mailbox already exists' }, 409);

        const quotaBytes = typeof body.quota_bytes === 'number' && Number.isFinite(body.quota_bytes) && body.quota_bytes > 0
          ? Math.floor(body.quota_bytes)
          : DEFAULT_MAILBOX_QUOTA_BYTES;
        const now = new Date().toISOString();
        const mailbox: MailboxRow = {
          id: generateUuidV7(), tenant_id: tenant.id, domain_id: domain.id, address,
          quota_bytes: quotaBytes, used_bytes: 0,
          status: body.status === 'disabled' ? 'disabled' : 'active',
          created_at: now, updated_at: now,
        };
        await queries.insertMailbox(env.DB, mailbox);
        log('admin_mailbox_created', { id: mailbox.id, tenantId: tenant.id });
        await audit(env, adminSession, 'mailbox.created', mailbox.id);
        return jsonResponse({ success: true, data: { id: mailbox.id } }, 201);
      }

      const mailboxAliasMatch = pathname.match(/^\/mailboxes\/([^/]+)\/aliases$/);
      if (request.method === 'GET' && mailboxAliasMatch) {
        const mailboxId = mailboxAliasMatch[1];
        const mailbox = await queries.findMailboxById(env.DB, mailboxId);
        if (!mailbox) return jsonResponse({ error: 'Mailbox not found' }, 404);
        return jsonResponse({ items: await queries.listAliasesForMailbox(env.DB, mailboxId) });
      }

      const mailboxMemberMatch = pathname.match(/^\/mailboxes\/([^/]+)\/members$/);
      if (mailboxMemberMatch) {
        const mailboxId = mailboxMemberMatch[1];
        const mailbox = await queries.findMailboxById(env.DB, mailboxId);
        if (!mailbox) return jsonResponse({ error: 'Mailbox not found' }, 404);

        if (request.method === 'GET') {
          return jsonResponse({ items: await queries.listMailboxMembers(env.DB, mailboxId) });
        }
        if (request.method === 'POST') {
          const body: unknown = await request.json();
          if (!validObject(body) || typeof body.user_id !== 'string' || !['owner', 'member', 'viewer'].includes(String(body.role))) {
            return jsonResponse({ error: 'user_id and role (owner|member|viewer) are required' }, 400);
          }
          const user = await queries.findUserById(env.DB, body.user_id);
          if (!user) return jsonResponse({ error: 'Unknown user_id' }, 400);
          const existing = await queries.findMailboxMember(env.DB, mailboxId, user.id);
          if (existing) return jsonResponse({ error: 'User is already a member' }, 409);
          const member = { id: generateUuidV7(), mailbox_id: mailboxId, user_id: user.id, role: body.role as 'owner' | 'member' | 'viewer', created_at: new Date().toISOString() };
          await queries.insertMailboxMember(env.DB, member);
          log('admin_mailbox_member_added', { mailboxId, userId: user.id, role: member.role });
          await audit(env, adminSession, 'mailbox.member_added', mailboxId);
          return jsonResponse({ success: true, data: { id: member.id } }, 201);
        }
        return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST' } });
      }

      const mailboxMemberDeleteMatch = pathname.match(/^\/mailboxes\/([^/]+)\/members\/([^/]+)$/);
      if (request.method === 'DELETE' && mailboxMemberDeleteMatch) {
        const [, mailboxId, userId] = mailboxMemberDeleteMatch;
        await queries.deleteMailboxMember(env.DB, mailboxId, userId);
        log('admin_mailbox_member_removed', { mailboxId, userId });
        await audit(env, adminSession, 'mailbox.member_removed', mailboxId);
        return jsonResponse({ success: true, data: { mailboxId, userId } });
      }

      if (request.method === 'GET' && pathname === '/aliases') {
        const tenantId = url.searchParams.get('tenantId');
        if (!tenantId) return jsonResponse({ error: 'tenantId is required' }, 400);
        const { limit, beforeCreatedAt } = getPagination(url);
        const search = url.searchParams.get('q')?.trim() || undefined;
        const results = await queries.listAliases(env.DB, tenantId, limit, beforeCreatedAt, search);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/aliases') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.tenant_id !== 'string' || typeof body.source_address !== 'string' || typeof body.mailbox_id !== 'string') {
          return jsonResponse({ error: 'tenant_id, source_address and mailbox_id are required' }, 400);
        }
        const sourceAddress = body.source_address.trim();
        const parsed = parseMailboxAddress(sourceAddress);
        if (!parsed) return jsonResponse({ error: 'Invalid source_address' }, 400);

        const tenant = await queries.findTenantById(env.DB, body.tenant_id);
        if (!tenant) return jsonResponse({ error: 'Unknown tenant_id' }, 400);

        const domain = await queries.findDomainByName(env.DB, parsed.domain);
        if (!domain || domain.tenant_id !== tenant.id) {
          return jsonResponse({ error: 'The source domain is not registered to this tenant' }, 400);
        }

        const mailbox = await queries.findMailboxById(env.DB, body.mailbox_id);
        if (!mailbox || mailbox.tenant_id !== tenant.id) {
          return jsonResponse({ error: 'Unknown mailbox_id' }, 400);
        }

        // One address cannot be both a mailbox and an alias.
        const clash = await queries.findMailboxByAddress(env.DB, sourceAddress);
        if (clash) return jsonResponse({ error: 'Address is already in use' }, 409);

        const alias = { id: generateUuidV7(), tenant_id: tenant.id, source_address: sourceAddress, mailbox_id: mailbox.id, created_at: new Date().toISOString() };
        await queries.insertAlias(env.DB, alias);
        log('admin_alias_created', { id: alias.id, tenantId: tenant.id, mailboxId: mailbox.id });
        await audit(env, adminSession, 'alias.created', alias.id);
        return jsonResponse({ success: true, data: { id: alias.id } }, 201);
      }
      const aliasMatch = pathname.match(/^\/aliases\/([^/]+)$/);
      if (request.method === 'DELETE' && aliasMatch) {
        await queries.deleteAlias(env.DB, aliasMatch[1]);
        log('admin_alias_deleted', { id: aliasMatch[1] });
        await audit(env, adminSession, 'alias.deleted', aliasMatch[1]);
        return jsonResponse({ success: true, data: { id: aliasMatch[1] } });
      }

      const mailboxMatch = pathname.match(/^\/mailboxes\/([^/]+)$/);
      if (request.method === 'PATCH' && mailboxMatch) {
        const body: unknown = await request.json();
        if (!validObject(body)) return jsonResponse({ error: 'Invalid body' }, 400);
        const updates: { status?: MailboxRow['status']; quota_bytes?: number } = {};
        if (body.status !== undefined) {
          if (!['active', 'disabled'].includes(String(body.status))) return jsonResponse({ error: 'Invalid status' }, 400);
          updates.status = body.status as MailboxRow['status'];
        }
        if (body.quota_bytes !== undefined) {
          const quota = body.quota_bytes;
          if (typeof quota !== 'number' || !Number.isFinite(quota) || quota <= 0) return jsonResponse({ error: 'Invalid quota_bytes' }, 400);
          updates.quota_bytes = Math.floor(quota);
        }
        if (Object.keys(updates).length === 0) return jsonResponse({ error: 'No updatable fields' }, 400);
        await queries.updateMailbox(env.DB, mailboxMatch[1], updates);
        log('admin_mailbox_updated', { id: mailboxMatch[1], fields: Object.keys(updates) });
        await audit(env, adminSession, 'mailbox.updated', mailboxMatch[1]);
        return jsonResponse({ success: true, data: { id: mailboxMatch[1] } });
      }
      if (request.method === 'DELETE' && mailboxMatch) {
        const mailbox = await queries.findMailboxById(env.DB, mailboxMatch[1]);
        if (!mailbox) return jsonResponse({ error: 'Mailbox not found' }, 404);
        // Refuse while data still points at the mailbox (delivery would silently break).
        const [messages, aliases] = await Promise.all([
          queries.countMailboxMessagesByMailbox(env.DB, mailbox.id),
          queries.countAliasesForMailbox(env.DB, mailbox.id),
        ]);
        if (messages > 0) return jsonResponse({ error: 'Mailbox still has messages' }, 409);
        if (aliases > 0) return jsonResponse({ error: 'Mailbox still has aliases' }, 409);
        await queries.deleteMailbox(env.DB, mailbox.id);
        log('admin_mailbox_deleted', { id: mailbox.id });
        await audit(env, adminSession, 'mailbox.deleted', mailbox.id);
        return jsonResponse({ success: true, data: { id: mailbox.id } });
      }
      return jsonResponse({ error: 'Not found' }, 404);
    } catch (error) {
      console.error(JSON.stringify({ event: 'admin_request_error', error: error instanceof Error ? error.message : String(error) }));
      return jsonResponse({ error: 'Internal server error' }, 500);
    }
  },
};
