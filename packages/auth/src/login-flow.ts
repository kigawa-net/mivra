/**
 * Browser login flow (OIDC authorization code + PKCE) shared by the web and admin Workers.
 *
 * - beginLogin: generates state + PKCE, stores them in a short-lived encrypted cookie and
 *   redirects to the Keycloak authorization endpoint.
 * - completeLogin: validates state, exchanges the code, resolves the user through the
 *   caller-supplied lookup and establishes the session cookie.
 */
import type { UserRole } from './roles.js';
import { openJson, parseSessionCookie, sealJson, createSessionToken, serializeSessionCookie } from './session.js';
import {
  buildAuthorizationUrl,
  discoverOidcEndpoints,
  exchangeCodeForTokens,
  fetchUserInfo,
  generatePkcePair,
  type OidcConfig,
} from './oidc.js';

export const LOGIN_PATH = '/auth/login';
export const CALLBACK_PATH = '/auth/callback';
const TX_TTL_SECONDS = 600;

export interface LoginFlowConfig {
  issuerUrl: string;
  clientId: string;
  clientSecret?: string;
  /** Session cookie name; the transaction cookie is derived from it. */
  cookieName: string;
  sessionSecret: string;
}

export interface ResolvedUser {
  userId: string;
  email: string;
  role: UserRole;
  tenantId?: string;
}

export type UserResolver = (identity: {
  issuer: string;
  subject: string;
  email: string;
  name?: string;
}) => Promise<ResolvedUser | null>;

interface LoginTransaction {
  state: string;
  codeVerifier: string;
  returnTo: string;
  expiresAt: number;
}

const txCookieName = (cookieName: string) => `${cookieName}_oidc`;

/** Only same-origin absolute paths are allowed (prevents open redirects). */
export function sanitizeReturnTo(value: string | null | undefined, fallback = '/'): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  // Control characters are rejected on purpose; they never appear in a legitimate path.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(value)) return fallback;
  if (value === LOGIN_PATH || value.startsWith(`${LOGIN_PATH}?`) || value.startsWith(CALLBACK_PATH)) return fallback;
  return value;
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function errorPage(status: number, message: string, cookies: string[] = []): Response {
  const headers = new Headers({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(message, { status, headers });
}

function oidcConfig(config: LoginFlowConfig, request: Request): OidcConfig {
  return {
    issuerUrl: config.issuerUrl,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: new URL(CALLBACK_PATH, request.url).toString(),
  };
}

/** Builds the login URL that sends the browser back to `returnTo` afterwards. */
export function loginUrl(returnTo: string): string {
  return `${LOGIN_PATH}?returnTo=${encodeURIComponent(sanitizeReturnTo(returnTo))}`;
}

export async function beginLogin(request: Request, config: LoginFlowConfig): Promise<Response> {
  const url = new URL(request.url);
  const returnTo = sanitizeReturnTo(url.searchParams.get('returnTo'));
  const { codeVerifier, codeChallenge } = await generatePkcePair();
  const stateBytes = new Uint8Array(24);
  crypto.getRandomValues(stateBytes);
  const state = btoa(String.fromCharCode(...stateBytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const tx: LoginTransaction = { state, codeVerifier, returnTo, expiresAt: Date.now() + TX_TTL_SECONDS * 1000 };
  const token = await sealJson(tx, config.sessionSecret);

  let discovery;
  try {
    discovery = await discoverOidcEndpoints(config.issuerUrl);
  } catch (error) {
    console.error(JSON.stringify({ event: 'oidc_discovery_failed', error: error instanceof Error ? error.message : String(error) }));
    return errorPage(502, 'Authentication service is unavailable.');
  }

  const authUrl = new URL(buildAuthorizationUrl(discovery.authorization_endpoint, oidcConfig(config, request), state, codeChallenge));
  // After an explicit logout, force Keycloak to show the login form instead of silently re-using its SSO session.
  if (url.searchParams.get('prompt') === 'login') authUrl.searchParams.set('prompt', 'login');

  return redirect(authUrl.toString(), [
    serializeSessionCookie(txCookieName(config.cookieName), token, TX_TTL_SECONDS, CALLBACK_PATH),
  ]);
}

export async function completeLogin(
  request: Request,
  config: LoginFlowConfig,
  resolveUser: UserResolver
): Promise<Response> {
  const url = new URL(request.url);
  const txName = txCookieName(config.cookieName);
  const clearTx = serializeSessionCookie(txName, '', 0, CALLBACK_PATH);

  const txToken = parseSessionCookie(request.headers.get('Cookie'), txName);
  const tx = txToken ? await openJson<LoginTransaction>(txToken, config.sessionSecret) : null;
  if (!tx || Date.now() > tx.expiresAt) {
    return errorPage(400, 'Login session expired. Please start again.', [clearTx]);
  }

  const state = url.searchParams.get('state');
  if (!state || state !== tx.state) {
    return errorPage(400, 'Invalid login state.', [clearTx]);
  }
  if (url.searchParams.get('error')) {
    return errorPage(401, 'Login was not completed.', [clearTx]);
  }
  const code = url.searchParams.get('code');
  if (!code) return errorPage(400, 'Missing authorization code.', [clearTx]);

  try {
    const discovery = await discoverOidcEndpoints(config.issuerUrl);
    const tokens = await exchangeCodeForTokens(discovery.token_endpoint, oidcConfig(config, request), code, tx.codeVerifier);
    const info = await fetchUserInfo(discovery.userinfo_endpoint, tokens.access_token);
    const user = await resolveUser({
      issuer: config.issuerUrl.replace(/\/+$/, ''),
      subject: info.sub,
      email: info.email,
      name: info.name,
    });
    if (!user) {
      return errorPage(403, 'Your account is not allowed to use this application.', [clearTx]);
    }
    const sessionToken = await createSessionToken(user, config.sessionSecret);
    return redirect(sanitizeReturnTo(tx.returnTo), [serializeSessionCookie(config.cookieName, sessionToken), clearTx]);
  } catch (error) {
    console.error(JSON.stringify({ event: 'oidc_callback_failed', error: error instanceof Error ? error.message : String(error) }));
    return errorPage(502, 'Login failed. Please try again.', [clearTx]);
  }
}
