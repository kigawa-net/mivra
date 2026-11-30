import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionToken } from '@mivra/auth';
import type { ReceiveQueueMessage } from '@mivra/domain';
import worker, { type Env } from './index.js';

const secret = 'admin-test-session-secret-key-1234567890';
const stamp = '2026-11-01T10:00:00.000Z';

function setup() {
  const rows = [
    { id: 'tenant-1', name: 'Example', status: 'active', created_at: stamp, updated_at: stamp },
  ];
  const all = vi.fn().mockResolvedValue({ results: rows });
  const run = vi.fn().mockResolvedValue({ success: true });
  const bind = vi.fn().mockReturnValue({ all, run });
  const prepare = vi.fn().mockReturnValue({ bind });
  const batch = vi.fn().mockResolvedValue([]);
  const put = vi.fn().mockResolvedValue({ key: 'k' });
  const del = vi.fn().mockResolvedValue(undefined);
  const send = vi.fn().mockResolvedValue(undefined);
  const env: Env = {
    DB: { prepare, batch } as unknown as D1Database,
    MAIL_STORAGE: { put, delete: del } as unknown as R2Bucket,
    RECEIVE_QUEUE: { send } as unknown as Queue<ReceiveQueueMessage>,
    IMPORT_TOKEN: 'import-secret',
    ENVIRONMENT: 'test', COOKIE_NAME: 'mivra_session', SESSION_SECRET: secret,
  };
  return { env, rows, all, run, bind, prepare, batch, put, del, send };
}

async function request(path: string, env: Env, options: { method?: string; body?: unknown; role?: 'platform_admin' | 'tenant_admin' } = {}) {
  const role = options.role ?? 'platform_admin';
  const token = await createSessionToken({ userId: 'user-1', email: 'admin@example.com', role }, secret);
  return worker.fetch(new Request(`https://admin.example.com${path}`, {
    method: options.method ?? 'GET',
    headers: { Cookie: `${env.COOKIE_NAME}=${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  }), env);
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('mivra-admin Worker', () => {
  it('returns health status without authentication', async () => {
    const { env } = setup();
    const response = await worker.fetch(new Request('https://admin.example.com/health'), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'healthy', service: 'mivra-admin' });
  });

  it('rejects unauthenticated requests', async () => {
    const { env } = setup();
    expect((await worker.fetch(new Request('https://admin.example.com/tenants'), env)).status).toBe(401);
  });

  it('redirects unauthenticated browser navigations to the login screen', async () => {
    const { env } = setup();
    const response = await worker.fetch(new Request('https://admin.example.com/tenants?limit=5', { headers: { Accept: 'text/html' } }), env);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/auth/login?returnTo=%2Ftenants%3Flimit%3D5');
  });

  it('clears the session cookie and returns to login on logout', async () => {
    const { env } = setup();
    const response = await worker.fetch(new Request('https://admin.example.com/auth/logout', { method: 'POST' }), env);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/auth/login?prompt=login');
    expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });

  it('rejects non-platform-admin sessions', async () => {
    const { env } = setup();
    expect((await request('/tenants', env, { role: 'tenant_admin' })).status).toBe(401);
  });

  it('returns paginated tenants and logs structured JSON', async () => {
    const { env, all, prepare } = setup();
    const response = await request('/tenants?limit=1', env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [{ id: 'tenant-1', name: 'Example', status: 'active', created_at: stamp, updated_at: stamp }], nextCursor: null, hasMore: false });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('LIMIT ?'));
    expect(all).toHaveBeenCalledOnce();
    // Mutating operations log JSON strings; make one below and validate its log format.
    const created = await request('/tenants', env, { method: 'POST', body: { name: 'New tenant' } });
    expect(created.status).toBe(201);
    const logged = vi.mocked(console.log).mock.calls.map(([value]) => value);
    expect(logged.some((value) => typeof value === 'string' && JSON.parse(value).event === 'admin_tenant_created')).toBe(true);
  });

  it('creates a tenant', async () => {
    const { env, run, bind } = setup();
    const response = await request('/tenants', env, { method: 'POST', body: { name: 'Acme' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ success: true, data: { id: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
    expect(bind).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/), 'Acme', 'active', expect.any(String), expect.any(String));
    expect(run).toHaveBeenCalledOnce();
  });

  it('updates tenant status', async () => {
    const { env } = setup();
    const response = await request('/tenants/tenant-1', env, { method: 'PATCH', body: { status: 'suspended' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { id: 'tenant-1' } });
  });

  it('lists users with optional tenant filtering', async () => {
    const { env, prepare } = setup();
    const response = await request('/users?tenantId=tenant-1', env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: expect.any(Array), nextCursor: null, hasMore: false });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('WHERE tenant_id = ?'));
  });

  it('creates a user', async () => {
    const { env, run, bind } = setup();
    const response = await request('/users', env, { method: 'POST', body: { oidc_issuer: 'https://issuer', oidc_subject: 'subject', email: 'u@example.com', role: 'viewer' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ success: true, data: { id: expect.any(String) } });
    expect(bind).toHaveBeenCalledWith(expect.any(String), 'https://issuer', 'subject', 'u@example.com', null, 'viewer', 'active', expect.any(String), expect.any(String));
    expect(run).toHaveBeenCalledOnce();
  });

  it('updates user status', async () => {
    const { env } = setup();
    expect((await request('/users/user-1', env, { method: 'PATCH', body: { status: 'suspended' } })).status).toBe(200);
  });

  it('soft deletes a user', async () => {
    const { env, prepare, bind } = setup();
    const response = await request('/users/user-1', env, { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { id: 'user-1' } });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining("status != 'deleted'"));
    expect(bind).toHaveBeenCalledWith('deleted', expect.any(String), 'user-1');
  });

  it('lists domains for a tenant', async () => {
    const { env, prepare } = setup();
    expect((await request('/domains?tenantId=tenant-1', env)).status).toBe(200);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('WHERE tenant_id = ?'));
  });

  it('creates a domain', async () => {
    const { env, run, bind } = setup();
    const response = await request('/domains', env, { method: 'POST', body: { tenant_id: 'tenant-1', domain: 'example.com' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ success: true, data: { id: expect.any(String) } });
    expect(bind).toHaveBeenCalledWith(expect.any(String), 'tenant-1', 'example.com', 'pending', null, 0, 0, expect.any(String), expect.any(String));
    expect(run).toHaveBeenCalledOnce();
  });

  it('lists mailboxes for a tenant', async () => {
    const { env, prepare } = setup();
    expect((await request('/mailboxes?tenantId=tenant-1', env)).status).toBe(200);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('WHERE tenant_id = ?'));
  });

  it('returns 404 for unknown routes', async () => {
    const { env } = setup();
    expect((await request('/missing', env)).status).toBe(404);
  });
});

describe('POST /import/messages', () => {
  const eml = 'From: a@example.com\r\nSubject: hi\r\n\r\nbody';
  const mailbox = { id: 'mb-1', tenant_id: 'tenant-1', status: 'active', quota_bytes: 1000, used_bytes: 0 };

  function importSetup(opts: { mailbox?: Partial<typeof mailbox> | null; existing?: { message_id: string } | null } = {}) {
    const base = setup();
    const first = vi.fn(async () => null);
    const prepare = vi.fn((sql: string) => ({
      bind: (...args: unknown[]) => ({
        args, sql,
        first: async () => {
          if (sql.includes('FROM mailboxes')) return opts.mailbox === null ? null : { ...mailbox, ...opts.mailbox };
          if (sql.includes('FROM import_records')) return opts.existing ?? null;
          return first();
        },
      }),
    }));
    (base.env.DB as unknown as { prepare: unknown }).prepare = prepare;
    return { ...base, prepare };
  }

  function importRequest(env: Env, query = 'mailboxId=mb-1&dedupKey=imap:1:2', init: { token?: string; body?: BodyInit; type?: string } = {}) {
    return worker.fetch(new Request(`https://admin.example.com/import/messages?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': init.type ?? 'message/rfc822', ...(init.token ? { 'X-Import-Token': init.token } : {}) },
      body: init.body ?? eml,
    }), env);
  }

  it('rejects unauthenticated requests', async () => {
    const { env, put } = importSetup();
    expect((await importRequest(env)).status).toBe(401);
    expect(put).not.toHaveBeenCalled();
  });

  it('rejects a wrong token and answers 503 when IMPORT_TOKEN is unset', async () => {
    const { env } = importSetup();
    expect((await importRequest(env, undefined, { token: 'nope' })).status).toBe(401);
    delete env.IMPORT_TOKEN;
    expect((await importRequest(env, undefined, { token: 'anything' })).status).toBe(503);
  });

  it('imports a message with a valid token', async () => {
    const { env, put, send, batch } = importSetup();
    const response = await importRequest(env, 'mailboxId=mb-1&dedupKey=imap:1:2&folder=sent&isRead=1&isStarred=1&receivedAt=2020-01-02T03:04:05Z', { token: 'import-secret' });
    expect(response.status).toBe(201);
    const json = await response.json() as { status: string; messageId: string };
    expect(json.status).toBe('imported');
    const rawKey = `tenants/tenant-1/messages/${json.messageId}/raw.eml`;
    expect(put).toHaveBeenCalledWith(rawKey, expect.any(ArrayBuffer), expect.anything());
    expect(batch).toHaveBeenCalledOnce();
    const statements = batch.mock.calls[0][0] as { sql: string; args: unknown[] }[];
    expect(statements.map((x) => x.sql.split(' ').slice(0, 3).join(' '))).toEqual(['INSERT INTO messages', 'INSERT INTO mailbox_messages', 'UPDATE mailboxes SET', 'INSERT INTO import_records']);
    expect(statements[1].args).toEqual(expect.arrayContaining(['sent', 1, '2020-01-02T03:04:05.000Z']));
    expect(statements[2].args[0]).toBe(new TextEncoder().encode(eml).byteLength);
    expect(send).toHaveBeenCalledWith({ messageId: json.messageId, tenantId: 'tenant-1', mailboxIds: ['mb-1'], r2RawKey: rawKey, receivedAt: '2020-01-02T03:04:05.000Z' });
  });

  it('resolves the mailbox from the envelope address', async () => {
    const { env, send } = importSetup();
    const response = await importRequest(env, 'address=Ruriko@Kigawa.net&dedupKey=ext:1', { token: 'import-secret' });
    expect(response.status).toBe(201);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-1', mailboxIds: ['mb-1'] }));
  });

  it('rejects mailboxId and address together', async () => {
    const { env } = importSetup();
    const response = await importRequest(env, 'mailboxId=mb-1&address=ruriko@kigawa.net&dedupKey=ext:2', { token: 'import-secret' });
    expect(response.status).toBe(400);
  });

  it('accepts a platform_admin session', async () => {
    const { env } = importSetup();
    const sessionToken = await createSessionToken({ userId: 'user-1', email: 'admin@example.com', role: 'platform_admin' }, secret);
    const response = await worker.fetch(new Request('https://admin.example.com/import/messages?mailboxId=mb-1&dedupKey=k', {
      method: 'POST', headers: { Cookie: `${env.COOKIE_NAME}=${sessionToken}`, 'Content-Type': 'application/octet-stream' }, body: eml,
    }), env);
    expect(response.status).toBe(201);
  });

  it('returns duplicate without touching R2 or the queue', async () => {
    const { env, put, send, batch } = importSetup({ existing: { message_id: 'msg-old' } });
    const response = await importRequest(env, undefined, { token: 'import-secret' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'duplicate', messageId: 'msg-old' });
    expect(put).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('returns 413 when the quota would be exceeded', async () => {
    const { env, put } = importSetup({ mailbox: { quota_bytes: 10, used_bytes: 5 } });
    expect((await importRequest(env, undefined, { token: 'import-secret' })).status).toBe(413);
    expect(put).not.toHaveBeenCalled();
  });

  it('validates parameters and content type', async () => {
    const { env } = importSetup();
    const t = { token: 'import-secret' };
    expect((await importRequest(env, 'dedupKey=k', t)).status).toBe(400);
    expect((await importRequest(env, 'mailboxId=mb-1', t)).status).toBe(400);
    expect((await importRequest(env, `mailboxId=mb-1&dedupKey=${'x'.repeat(201)}`, t)).status).toBe(400);
    expect((await importRequest(env, 'mailboxId=mb-1&dedupKey=k&folder=spam', t)).status).toBe(400);
    expect((await importRequest(env, 'mailboxId=mb-1&dedupKey=k&isRead=2', t)).status).toBe(400);
    expect((await importRequest(env, 'mailboxId=mb-1&dedupKey=k&receivedAt=yesterday', t)).status).toBe(400);
    expect((await importRequest(env, undefined, { ...t, type: 'text/plain' })).status).toBe(415);
  });

  it('returns 404 / 409 for a missing or disabled mailbox', async () => {
    expect((await importRequest(importSetup({ mailbox: null }).env, undefined, { token: 'import-secret' })).status).toBe(404);
    expect((await importRequest(importSetup({ mailbox: { status: 'disabled' } }).env, undefined, { token: 'import-secret' })).status).toBe(409);
  });

  it('removes the R2 object when the D1 batch fails', async () => {
    const { env, batch, del, send } = importSetup();
    batch.mockRejectedValueOnce(new Error('d1 down'));
    expect((await importRequest(env, undefined, { token: 'import-secret' })).status).toBe(500);
    expect(del).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it('rolls back D1 and R2 when enqueueing fails', async () => {
    const { env, batch, del, send } = importSetup();
    send.mockRejectedValueOnce(new Error('queue down'));
    expect((await importRequest(env, undefined, { token: 'import-secret' })).status).toBe(502);
    expect(batch).toHaveBeenCalledTimes(2);
    expect(del).toHaveBeenCalledOnce();
  });
});
