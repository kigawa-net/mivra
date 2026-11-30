import {
  beginLogin, CALLBACK_PATH, canManagePlatform, completeLogin, LOGIN_PATH, loginUrl, parseSessionCookie,
  serializeSessionCookie, verifySessionToken, type LoginFlowConfig, type SessionData,
} from '@mivra/auth';
import { decodeCursor, encodeCursor, jsonResponse } from '@mivra/api';
import { queries } from '@mivra/database';
import type { DomainRow, MailboxRow, TenantRow, UserRow } from '@mivra/database';

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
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

const API_PATH = /^\/(tenants|users|domains|mailboxes)(\/|$)/;

/** Serve the built admin UI. The SPA shell is returned for client-side routes; other files pass through. */
async function serveUi(request: Request, assets: Fetcher, shell: boolean): Promise<Response> {
  if (!shell) return assets.fetch(request);
  const response = await assets.fetch(new Request(new URL('/index.html', request.url), request));
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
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
  return completeLogin(request, config, async ({ issuer, subject }) => {
    const user = await queries.findUserByOidc(env.DB, issuer, subject);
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

    // Static UI files (JS/CSS/...) need no session; API-shaped paths never reach the asset binding.
    if (env.ASSETS && (request.method === 'GET' || request.method === 'HEAD') && pathname !== '/' && !API_PATH.test(pathname)) {
      return serveUi(request, env.ASSETS, false);
    }

    const session = await requirePlatformAdmin(request, env, env.COOKIE_NAME);
    if (isResponse(session)) {
      // Browser navigations go to the login screen; API clients keep the JSON 401.
      return wantsHtml(request) ? redirectToLogin(url) : session;
    }

    // Authenticated browser navigation (Accept: text/html) gets the SPA; API clients fall through to JSON.
    if (env.ASSETS && wantsHtml(request) && (pathname === '/' || API_PATH.test(pathname))) return serveUi(request, env.ASSETS, true);

    try {
      if (request.method === 'GET' && pathname === '/tenants') {
        const { limit, beforeCreatedAt } = getPagination(url);
        const results = await queries.listTenants(env.DB, limit, beforeCreatedAt);
        return jsonResponse(page(results, limit));
      }
      if (request.method === 'POST' && pathname === '/tenants') {
        const body: unknown = await request.json();
        if (!validObject(body) || typeof body.name !== 'string' || !body.name.trim()) return jsonResponse({ error: 'name is required' }, 400);
        const { generateUuidV7 } = await import('@mivra/domain');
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
