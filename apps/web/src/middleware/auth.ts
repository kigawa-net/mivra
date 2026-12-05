import {
  parseSessionCookie,
  verifySessionToken,
  type SessionData,
} from '@mivra/auth';
import { queries } from '@mivra/database';
import { UnauthorizedError } from '@mivra/domain';
import { hashToken, parseBearerToken } from '@mivra/workflow';

export interface AuthenticatedContext {
  session: SessionData;
}

export interface AuthOptions {
  /**
   * When set, a `Authorization: Bearer mvw_…` token is accepted in addition to
   * the session cookie. The token is scoped to a tenant and borrowed by a
   * workflow tool (n8n / Zapier / Make), never by a browser.
   */
  db?: D1Database;
  allowWorkflowToken?: boolean;
}

/**
 * Resolve the caller from either the session cookie or a workflow bearer token.
 * A token reuses the issuer's identity (role + mailbox memberships), so no
 * privilege is granted beyond what that user already has. Every endpoint still
 * enforces the tenant boundary through `canAccessTenant`.
 */
export async function requireAuth(
  request: Request,
  cookieName: string,
  sessionSecret?: string,
  options: AuthOptions = {}
): Promise<SessionData> {
  const token = options.allowWorkflowToken && options.db
    ? parseBearerToken(request.headers.get('Authorization'))
    : null;

  if (token) {
    return await sessionFromWorkflowToken(options.db!, token);
  }

  const secret = sessionSecret ?? 'dev-default-session-secret-key-mivra';
  const cookieHeader = request.headers.get('Cookie');
  const sessionToken = parseSessionCookie(cookieHeader, cookieName);

  if (!sessionToken) {
    throw new UnauthorizedError('Session cookie is missing or invalid.');
  }

  const session = await verifySessionToken(sessionToken, secret);
  if (!session) {
    throw new UnauthorizedError('Session has expired or signature is invalid.');
  }

  return session;
}

/** Look up a workflow token and turn it into a session for its issuer. */
async function sessionFromWorkflowToken(db: D1Database, token: string): Promise<SessionData> {
  const row = await queries.findWorkflowTokenByHash(db, await hashToken(token));
  if (!row) {
    throw new UnauthorizedError('Workflow token is invalid.');
  }
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
    throw new UnauthorizedError('Workflow token has expired.');
  }

  const tenant = await queries.findTenantById(db, row.tenant_id);
  if (!tenant) {
    throw new UnauthorizedError('Workflow token tenant no longer exists.');
  }
  if (tenant.status !== 'active') {
    throw new UnauthorizedError('Workflow token tenant is suspended.');
  }

  // Borrow the issuer's real role so mailbox-level checks (send, manage) still
  // apply. A deleted or suspended issuer cannot act through an old token.
  const issuer = await queries.findUserById(db, row.created_by);
  if (!issuer || issuer.status !== 'active') {
    throw new UnauthorizedError('Workflow token owner is no longer active.');
  }
  if (issuer.tenant_id !== row.tenant_id) {
    throw new UnauthorizedError('Workflow token owner no longer belongs to this tenant.');
  }

  // Best-effort usage stamp; never fail a request because the update did.
  const now = new Date().toISOString();
  try {
    await queries.touchWorkflowToken(db, row.id, now);
  } catch {
    // Ignore: usage tracking is observability, not authorization.
  }

  return {
    userId: issuer.id,
    email: issuer.email,
    role: issuer.role,
    tenantId: row.tenant_id,
    issuedAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
}

/** True when the session was minted from a workflow bearer token, not a browser login. */
export function isWorkflowSession(session: SessionData): boolean {
  // Workflow sessions are short-lived (60s) and minted per request; the browser
  // session TTL is days. This is a diagnostic helper, not an authorization gate.
  return session.expiresAt - session.issuedAt <= 60_000;
}
