import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginLogin, completeLogin, sanitizeReturnTo, type LoginFlowConfig } from './login-flow.js';
import { parseSessionCookie, verifySessionToken } from './session.js';

const config: LoginFlowConfig = {
  issuerUrl: 'https://auth.example.com/realms/kigawa-net',
  clientId: 'mivra-web',
  cookieName: 'mivra_session',
  sessionSecret: 'login-flow-test-secret-1234567890',
};
const discovery = {
  issuer: config.issuerUrl,
  authorization_endpoint: 'https://auth.example.com/auth',
  token_endpoint: 'https://auth.example.com/token',
  userinfo_endpoint: 'https://auth.example.com/userinfo',
  jwks_uri: 'https://auth.example.com/certs',
};

function setCookies(response: Response): string[] {
  // Vitest uses Node.js Headers, while this package loads Cloudflare's types.
  const headers = response.headers as Headers & { getSetCookie(): string[] };
  return headers.getSetCookie();
}

function cookieValue(response: Response, name: string): string {
  const header = setCookies(response).find(c => c.startsWith(`${name}=`))!;
  return header.split(';')[0];
}

afterEach(() => vi.unstubAllGlobals());

describe('sanitizeReturnTo', () => {
  it('accepts only same-origin paths', () => {
    expect(sanitizeReturnTo('/mailboxes/1?folder=sent')).toBe('/mailboxes/1?folder=sent');
    for (const bad of ['https://evil.com', '//evil.com', '/\\evil.com', 'mailboxes', '', null, '/auth/login', '/auth/callback?x=1', '/a\nb']) {
      expect(sanitizeReturnTo(bad)).toBe('/');
    }
  });
});

describe('login flow', () => {
  it('redirects to Keycloak with state and an S256 PKCE challenge', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(discovery)));
    const res = await beginLogin(new Request('https://mail.example.com/auth/login?returnTo=%2Fmailboxes%2F1'), config);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('Location')!);
    expect(location.origin + location.pathname).toBe(discovery.authorization_endpoint);
    expect(location.searchParams.get('redirect_uri')).toBe('https://mail.example.com/auth/callback');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('state')).toBeTruthy();
    expect(setCookies(res)[0]).toMatch(/HttpOnly; Secure; SameSite=Lax/);
  });

  it('completes login: sets a session cookie and returns to the original page', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(discovery))
      .mockResolvedValueOnce(Response.json(discovery))
      .mockResolvedValueOnce(Response.json({ access_token: 'at', expires_in: 60, token_type: 'Bearer' }))
      .mockResolvedValueOnce(Response.json({ sub: 'kc-sub', email: 'u@example.com' }));
    vi.stubGlobal('fetch', fetchMock);

    const begin = await beginLogin(new Request('https://mail.example.com/auth/login?returnTo=%2Fmailboxes%2F1'), config);
    const state = new URL(begin.headers.get('Location')!).searchParams.get('state')!;
    const tx = cookieValue(begin, 'mivra_session_oidc');

    const resolve = vi.fn().mockResolvedValue({ userId: 'user-1', email: 'u@example.com', role: 'mailbox_owner', tenantId: 'tenant-1' });
    const res = await completeLogin(
      new Request(`https://mail.example.com/auth/callback?code=abc&state=${state}`, { headers: { Cookie: tx } }),
      config,
      resolve
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/mailboxes/1');
    expect(resolve).toHaveBeenCalledWith({ issuer: config.issuerUrl, subject: 'kc-sub', email: 'u@example.com', name: undefined });
    const session = await verifySessionToken(parseSessionCookie(cookieValue(res, 'mivra_session'), 'mivra_session')!, config.sessionSecret);
    expect(session?.userId).toBe('user-1');
    expect(session?.tenantId).toBe('tenant-1');
    // PKCE verifier is sent to the token endpoint.
    expect(String(fetchMock.mock.calls[2][1].body)).toContain('code_verifier=');
  });

  it('rejects a mismatched state without calling the token endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(discovery));
    vi.stubGlobal('fetch', fetchMock);
    const begin = await beginLogin(new Request('https://mail.example.com/auth/login'), config);
    const tx = cookieValue(begin, 'mivra_session_oidc');
    fetchMock.mockClear();
    const res = await completeLogin(
      new Request('https://mail.example.com/auth/callback?code=abc&state=forged', { headers: { Cookie: tx } }),
      config,
      vi.fn()
    );
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects callbacks without a login transaction cookie', async () => {
    const res = await completeLogin(new Request('https://mail.example.com/auth/callback?code=abc&state=x'), config, vi.fn());
    expect(res.status).toBe(400);
  });

  it('returns 403 and no session when the user is unknown', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(discovery))
      .mockResolvedValueOnce(Response.json(discovery))
      .mockResolvedValueOnce(Response.json({ access_token: 'at', expires_in: 60, token_type: 'Bearer' }))
      .mockResolvedValueOnce(Response.json({ sub: 'nobody', email: 'x@example.com' }));
    vi.stubGlobal('fetch', fetchMock);
    const begin = await beginLogin(new Request('https://mail.example.com/auth/login'), config);
    const state = new URL(begin.headers.get('Location')!).searchParams.get('state')!;
    const res = await completeLogin(
      new Request(`https://mail.example.com/auth/callback?code=abc&state=${state}`, { headers: { Cookie: cookieValue(begin, 'mivra_session_oidc') } }),
      config,
      async () => null
    );
    expect(res.status).toBe(403);
    expect(setCookies(res).some(c => c.startsWith('mivra_session='))).toBe(false);
  });
});
