import { beginLogin, completeLogin, CALLBACK_PATH, LOGIN_PATH, type LoginFlowConfig } from '@mivra/auth';
import { queries } from '@mivra/database';
import type { Env } from './routes.js';

function flowConfig(env: Env): LoginFlowConfig {
  return {
    issuerUrl: env.KEYCLOAK_ISSUER_URL,
    clientId: env.KEYCLOAK_CLIENT_ID,
    clientSecret: env.KEYCLOAK_CLIENT_SECRET,
    cookieName: env.COOKIE_NAME,
    // Same fallback as requireAuth so local dev sessions stay verifiable.
    sessionSecret: env.SESSION_SECRET ?? 'dev-default-session-secret-key-mivra',
  };
}

export function isAuthPath(path: string): boolean {
  return path === LOGIN_PATH || path === CALLBACK_PATH;
}

/** Browser login endpoints: GET /auth/login and GET /auth/callback. */
export async function handleAuthRequest(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  }
  const config = flowConfig(env);
  const path = new URL(request.url).pathname;
  if (path === LOGIN_PATH) return beginLogin(request, config);

  return completeLogin(request, config, async ({ issuer, subject, email }) => {
    let user = await queries.findUserByOidc(env.DB, issuer, subject);
    // Users provisioned by email before their Keycloak subject was known.
    if (!user && email) {
      user = await queries.findUserByEmail(env.DB, email);
      if (user) await queries.updateUserOidc(env.DB, user.id, issuer, subject);
    }
    if (!user || user.status !== 'active') return null;
    return { userId: user.id, email: user.email, role: user.role, tenantId: user.tenant_id ?? undefined };
  });
}
