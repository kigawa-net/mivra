import { describe, it, expect, vi } from 'vitest';
import worker from './index.js';
import type { Env } from './routes.js';
import { createSessionToken } from '@mivra/auth';

/** Minimal D1 stub dispatching canned results by SQL substring. */
function stubDb(handlers: { match: string; first?: unknown; all?: unknown[]; run?: unknown }[]) {
  return {
    prepare: vi.fn((sql: string) => ({
      bind: vi.fn((..._args: unknown[]) => {
        const handler = handlers.find((entry) => sql.includes(entry.match));
        return {
          first: vi.fn().mockResolvedValue(handler?.first ?? null),
          all: vi.fn().mockResolvedValue({ results: handler?.all ?? [] }),
          run: vi.fn().mockResolvedValue(handler?.run ?? { success: true }),
        };
      }),
    })),
  } as unknown as D1Database;
}

describe('push endpoints', () => {
  const secret = 'test-session-secret-key-1234567890';
  const baseEnv: Env = {
    DB: {} as D1Database,
    MAIL_STORAGE: {} as R2Bucket,
    SEND_QUEUE: { send: vi.fn() } as unknown as Queue,
    ENVIRONMENT: 'test',
    KEYCLOAK_ISSUER_URL: 'http://localhost:8080/realms/kigawa-net',
    KEYCLOAK_CLIENT_ID: 'mivra-web',
    COOKIE_NAME: 'mivra_session',
    SESSION_SECRET: secret,
    VAPID_PUBLIC_KEY: 'BHPUBLICKEY',
  };
  const mockCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

  async function sessionCookie(): Promise<string> {
    const token = await createSessionToken(
      { userId: '018f0000-0000-7000-8000-000000000001', email: 'user@example.com', role: 'mailbox_member' },
      secret
    );
    return `mivra_session=${token}`;
  }

  function userHandlers(extra: { match: string; first?: unknown; all?: unknown[]; run?: unknown }[] = []) {
    return stubDb([
      { match: 'SELECT * FROM users WHERE id = ?', first: { id: '018f0000-0000-7000-8000-000000000001', role: 'mailbox_member', status: 'active' } },
      ...extra,
    ]);
  }

  it('exposes the VAPID public key without authentication', async () => {
    const res = await worker.fetch(
      new Request('https://mail.example.com/api/v1/push/vapid-public-key'),
      baseEnv,
      mockCtx
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { success: boolean; data: { publicKey: string } };
    expect(data.data.publicKey).toBe('BHPUBLICKEY');
  });

  it('registers a push subscription for the session user', async () => {
    const env: Env = { ...baseEnv, DB: userHandlers() };
    const res = await worker.fetch(
      new Request('https://mail.example.com/api/v1/push/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: await sessionCookie() },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          keys: { p256dh: 'p256', auth: 'auth' },
        }),
      }),
      env,
      mockCtx
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as { success: boolean; data: { id: string } };
    expect(data.success).toBe(true);
    expect(typeof data.data.id).toBe('string');
  });

  it('rejects non-https push endpoints', async () => {
    const env: Env = { ...baseEnv, DB: userHandlers() };
    const res = await worker.fetch(
      new Request('https://mail.example.com/api/v1/push/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: await sessionCookie() },
        body: JSON.stringify({ endpoint: 'http://evil.example/push', keys: { p256dh: 'p', auth: 'a' } }),
      }),
      env,
      mockCtx
    );
    expect(res.status).toBe(400);
  });

  it('rejects unauthenticated subscription requests', async () => {
    const env: Env = { ...baseEnv, DB: userHandlers() };
    const res = await worker.fetch(
      new Request('https://mail.example.com/api/v1/push/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }),
      }),
      env,
      mockCtx
    );
    expect(res.status).toBe(401);
  });

  it('removes a push subscription', async () => {
    const env: Env = { ...baseEnv, DB: userHandlers() };
    const res = await worker.fetch(
      new Request('https://mail.example.com/api/v1/push/subscriptions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Cookie: await sessionCookie() },
        body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' }),
      }),
      env,
      mockCtx
    );
    expect(res.status).toBe(200);
  });

  it('returns the newest inbox message across accessible mailboxes', async () => {
    const env: Env = {
      ...baseEnv,
      DB: userHandlers([
        { match: 'INNER JOIN mailbox_members mm ON mm.mailbox_id = m.id', all: [{ id: 'mbx-1', address: 'user@example.com' }] },
        {
          match: 'mm.mailbox_id IN',
          first: {
            mailbox_id: 'mbx-1',
            mailbox_address: 'user@example.com',
            mailbox_message_id: 'mm-1',
            message_id: 'm-1',
            subject: 'Hello',
            from_address: 'boss@example.com',
            created_at: '2026-12-01T00:00:00.000Z',
          },
        },
      ]),
    };
    const res = await worker.fetch(
      new Request('https://mail.example.com/api/v1/push/latest', {
        headers: { Cookie: await sessionCookie() },
      }),
      env,
      mockCtx
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { success: boolean; data: { latest: { subject: string } | null } };
    expect(data.data.latest?.subject).toBe('Hello');
  });
});
