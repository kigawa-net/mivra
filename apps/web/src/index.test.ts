import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import worker from './index.js';
import type { Env } from './routes.js';
import { queries } from '@mivra/database';
import { createSessionToken } from '@mivra/auth';

describe('mivra-web Worker', () => {
  const secret = 'test-session-secret-key-1234567890';
  const mockEnv: Env = {
    DB: {} as D1Database,
    MAIL_STORAGE: {} as R2Bucket,
    SEND_QUEUE: { send: vi.fn() } as unknown as Queue,
    ENVIRONMENT: 'test',
    KEYCLOAK_ISSUER_URL: 'http://localhost:8080/realms/kigawa-net',
    KEYCLOAK_CLIENT_ID: 'mivra-web',
    COOKIE_NAME: 'mivra_session',
    SESSION_SECRET: secret,
  };
  const mockCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

  beforeEach(() => { vi.spyOn(queries, 'ping').mockResolvedValue(undefined); });
  afterEach(() => vi.restoreAllMocks());

  it('should respond to health check request', async () => {
    const req = new Request('https://mail.example.com/health');
    const res = await worker.fetch(req, mockEnv, mockCtx);

    expect(res.status).toBe(200);
    const data = (await res.json()) as { status: string; service: string };
    expect(data.status).toBe('healthy');
    expect(data.service).toBe('mivra-web');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('reports unhealthy when the database probe fails', async () => {
    vi.mocked(queries.ping).mockRejectedValueOnce(new Error('d1 down'));
    const res = await worker.fetch(new Request('https://mail.example.com/health'), mockEnv, mockCtx);
    expect(res.status).toBe(503);
    const data = (await res.json()) as { status: string; database: string };
    expect(data.status).toBe('unhealthy');
    expect(data.database).toBe('error');
  });

  it('should reject unauthenticated /api/v1/me request with 401', async () => {
    const req = new Request('https://mail.example.com/api/v1/me');
    const res = await worker.fetch(req, mockEnv, mockCtx);

    expect(res.status).toBe(401);
    const data = (await res.json()) as { success: boolean; error: { code: string } };
    expect(data.success).toBe(false);
    expect(data.error.code).toBe('UNAUTHORIZED');
  });

  it('redirects /auth/login to Keycloak and rejects non-GET methods', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      issuer: mockEnv.KEYCLOAK_ISSUER_URL,
      authorization_endpoint: 'http://localhost:8080/auth',
      token_endpoint: 'http://localhost:8080/token',
      userinfo_endpoint: 'http://localhost:8080/userinfo',
      jwks_uri: 'http://localhost:8080/certs',
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await worker.fetch(new Request('https://mail.example.com/auth/login?returnTo=%2Fmailboxes'), mockEnv, mockCtx);
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('client_id=mivra-web');
      const post = await worker.fetch(new Request('https://mail.example.com/auth/login', { method: 'POST' }), mockEnv, mockCtx);
      expect(post.status).toBe(405);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should authenticate valid session cookie on /api/v1/me', async () => {
    const token = await createSessionToken(
      {
        userId: '018f0000-0000-7000-8000-000000000001',
        email: 'user@example.com',
        role: 'mailbox_owner',
      },
      secret
    );

    const mockFirst = vi.fn().mockResolvedValue({
      id: '018f0000-0000-7000-8000-000000000001',
      email: 'user@example.com',
      name: 'User One',
      role: 'mailbox_owner',
      status: 'active',
    });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({ first: mockFirst }),
      }),
    } as unknown as D1Database;

    const envWithDb: Env = { ...mockEnv, DB: mockDb };
    const req = new Request('https://mail.example.com/api/v1/me', {
      headers: { Cookie: `mivra_session=${token}` },
    });

    const res = await worker.fetch(req, envWithDb, mockCtx);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { success: boolean; data: { email: string } };
    expect(data.success).toBe(true);
    expect(data.data.email).toBe('user@example.com');
  });
});

describe('SPA and API routing', () => {
  const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
  function environment() {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const request = input instanceof Request ? input : new Request(input);
      const path = new URL(request.url).pathname;
      if (path === '/index.html') return new Response(request.method === 'HEAD' ? null : '<html><div id="root"></div></html>', { headers: { 'Content-Type': 'text/html' } });
      if (path === '/assets/app.js') return new Response('export {};', { headers: { 'Content-Type': 'application/javascript' } });
      return new Response('Not found', { status: 404 });
    });
    const DB = { prepare: () => ({ first: async () => ({ ok: 1 }) }) } as unknown as D1Database;
    return { ASSETS: { fetch } as unknown as Fetcher, DB, ENVIRONMENT: 'test', COOKIE_NAME: 'mivra_session', fetch };
  }
  for (const path of ['/', '/mailboxes/box-1', '/mailboxes/box-1/messages/message-1']) {
    it(`serves the SPA shell at ${path}`, async () => {
      const env = environment();
      const response = await worker.fetch(new Request(`https://mail.example.com${path}`), env as unknown as Env, ctx);
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toContain('text/html');
      expect(await response.text()).toContain('id="root"');
      expect(env.fetch).toHaveBeenCalledTimes(1);
      expect(env.fetch).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://mail.example.com/index.html' }));
    });
  }
  it('serves JavaScript assets and returns 404 for missing assets', async () => {
    const env = environment() as unknown as Env;
    const response = await worker.fetch(new Request('https://mail.example.com/assets/app.js'), env, ctx);
    expect(response.headers.get('Content-Type')).toContain('javascript');
    expect(await response.text()).toBe('export {};');
    expect((await worker.fetch(new Request('https://mail.example.com/assets/missing.js'), env, ctx)).status).toBe(404);
  });
  it('keeps health, auth errors, and unknown API routes out of the SPA fallback', async () => {
    const env = environment();
    for (const [path, status] of [['/health', 200], ['/api/v1/health', 200], ['/api/v1/me', 401], ['/api/v1/missing', 404]] as const) {
      const response = await worker.fetch(new Request(`https://mail.example.com${path}`), env as unknown as Env, ctx);
      expect(response.status).toBe(status);
      expect(response.headers.get('Content-Type')).toContain('application/json');
    }
    expect(env.fetch).not.toHaveBeenCalled();
  });
  it('handles HEAD and rejects static POST requests', async () => {
    const env = environment() as unknown as Env;
    expect(await (await worker.fetch(new Request('https://mail.example.com/', { method: 'HEAD' }), env, ctx)).text()).toBe('');
    const response = await worker.fetch(new Request('https://mail.example.com/', { method: 'POST' }), env, ctx);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, HEAD');
  });
});
