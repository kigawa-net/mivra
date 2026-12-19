import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionToken } from '@mivra/auth';
import type { ReceiveQueueMessage } from '@mivra/domain';
import { queries } from '@mivra/database';
import worker, { type Env } from './index.js';

const secret = 'admin-test-session-secret-key-1234567890';
const stamp = '2026-11-01T10:00:00.000Z';

function setup() {
  vi.spyOn(queries, 'ping').mockResolvedValue(undefined);
  const rows = [
    { id: 'tenant-1', name: 'Example', status: 'active', created_at: stamp, updated_at: stamp },
  ];
  const all = vi.fn().mockResolvedValue({ results: rows });
  const first = vi.fn().mockResolvedValue({ id: 'tenant-1', name: 'Example', status: 'active', created_at: stamp, updated_at: stamp });
  const run = vi.fn().mockResolvedValue({ success: true });
  const bind = vi.fn().mockReturnValue({ all, run, first });
  const prepare = vi.fn().mockReturnValue({ bind });
  const batch = vi.fn().mockResolvedValue([]);
  vi.spyOn(queries, 'insertAuditLog').mockResolvedValue(undefined);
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
  return { env, rows, all, first, run, bind, prepare, batch, put, del, send };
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
    expect(await response.json()).toEqual({ status: 'healthy', service: 'mivra-admin', database: 'ok' });
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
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

  describe('admin UI (SPA)', () => {
    function withAssets(env: Env) {
      const fetch = vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        if (path === '/index.html') return new Response('<html><div id="root"></div></html>', { headers: { 'Content-Type': 'text/html' } });
        if (path === '/assets/app.js') return new Response('console.log(1)', { headers: { 'Content-Type': 'text/javascript' } });
        return new Response('Not found', { status: 404 });
      });
      return { ...env, ASSETS: { fetch } as unknown as Fetcher };
    }
    async function get(path: string, env: Env, accept: string) {
      const token = await createSessionToken({ userId: 'user-1', email: 'admin@example.com', role: 'platform_admin' }, secret);
      return worker.fetch(new Request(`https://admin.example.com${path}`, { headers: { Cookie: `${env.COOKIE_NAME}=${token}`, Accept: accept } }), env);
    }

    it('serves index.html for authenticated HTML navigations, including API-shaped paths', async () => {
      const { env } = setup();
      const withUi = withAssets(env);
      for (const path of ['/', '/tenants', '/users', '/domains', '/mailboxes']) {
        const response = await get(path, withUi, 'text/html,application/xhtml+xml');
        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toContain('text/html');
        expect(await response.text()).toContain('id="root"');
      }
    });

    it('keeps returning JSON for the same paths when Accept is application/json', async () => {
      const { env } = setup();
      const response = await get('/tenants', withAssets(env), 'application/json');
      expect(response.headers.get('Content-Type')).toContain('application/json');
      expect(await response.json()).toMatchObject({ items: [{ id: 'tenant-1' }] });
    });

    it('serves static assets without a session and still redirects unauthenticated HTML navigations', async () => {
      const { env } = setup();
      const withUi = withAssets(env);
      const asset = await worker.fetch(new Request('https://admin.example.com/assets/app.js', { headers: { Accept: '*/*' } }), withUi);
      expect(asset.status).toBe(200);
      expect(await asset.text()).toBe('console.log(1)');
      const nav = await worker.fetch(new Request('https://admin.example.com/users', { headers: { Accept: 'text/html' } }), withUi);
      expect(nav.status).toBe(302);
      expect(nav.headers.get('Location')).toBe('/auth/login?returnTo=%2Fusers');
    });

    it('does not let POST to an API path fall into the SPA', async () => {
      const { env } = setup();
      const response = await request('/tenants', withAssets(env), { method: 'POST', body: { name: 'X' } });
      expect(response.status).toBe(201);
    });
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
    const update = vi.spyOn(queries, 'updateTenant').mockResolvedValue(undefined);
    const response = await request('/tenants/tenant-1', env, { method: 'PATCH', body: { status: 'suspended' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { id: 'tenant-1' } });
    expect(update).toHaveBeenCalledWith(expect.anything(), 'tenant-1', { status: 'suspended' });
  });

  it('renames a tenant', async () => {
    const { env } = setup();
    const update = vi.spyOn(queries, 'updateTenant').mockResolvedValue(undefined);
    expect((await request('/tenants/tenant-1', env, { method: 'PATCH', body: { name: '  New Name  ' } })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'tenant-1', { name: 'New Name' });
    expect((await request('/tenants/tenant-1', env, { method: 'PATCH', body: { name: '   ' } })).status).toBe(400);
    expect((await request('/tenants/tenant-1', env, { method: 'PATCH', body: {} })).status).toBe(400);
  });

  it('updates a mailbox quota', async () => {
    const { env } = setup();
    const update = vi.spyOn(queries, 'updateMailbox').mockResolvedValue(undefined);
    expect((await request('/mailboxes/mailbox-1', env, { method: 'PATCH', body: { quota_bytes: 2048 } })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'mailbox-1', { quota_bytes: 2048 });
    expect((await request('/mailboxes/mailbox-1', env, { method: 'PATCH', body: { quota_bytes: 0 } })).status).toBe(400);
    expect((await request('/mailboxes/mailbox-1', env, { method: 'PATCH', body: {} })).status).toBe(400);
  });

  it('lists users with an optional tenant filter', async () => {
    const { env, prepare } = setup();
    const response = await request('/users?tenantId=tenant-1', env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: expect.any(Array), nextCursor: null, hasMore: false });
    expect(prepare.mock.calls[0][0]).toContain('tenant_id = ?');

    const all = await request('/users', env);
    expect(all.status).toBe(200);
    expect(prepare.mock.calls[1][0]).not.toContain('tenant_id');
  });

  it('filters users by search text', async () => {
    const { env, prepare } = setup();
    const response = await request('/users?q=aoi', env);
    expect(response.status).toBe(200);
    expect(prepare.mock.calls[0][0]).toContain('email LIKE ?');
    expect(prepare.mock.calls[0][0]).toContain('name LIKE ?');
  });

  it('filters users by status', async () => {
    const { env, prepare } = setup();
    const response = await request('/users?status=suspended', env);
    expect(response.status).toBe(200);
    expect(prepare.mock.calls[0][0]).toContain('status = ?');
  });

  it('lists the mailboxes a user belongs to', async () => {
    const { env } = setup();
    const list = vi.spyOn(queries, 'listUserMailboxes').mockResolvedValue([{
      id: 'mm1', mailbox_id: 'm1', user_id: 'user-1', role: 'owner',
      created_at: stamp, address: 'a@example.com', mailbox_status: 'active', tenant_id: 'tenant-1',
    }]);
    const response = await request('/users/user-1/mailboxes', env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ address: 'a@example.com', role: 'owner' }] });
    expect(list).toHaveBeenCalledWith(expect.anything(), 'user-1');
  });

  it('creates a user', async () => {
    const { env, run, bind } = setup();
    const response = await request('/users', env, { method: 'POST', body: { tenant_id: 'tenant-1', oidc_issuer: 'https://issuer', oidc_subject: 'subject', email: 'u@example.com', role: 'viewer' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ success: true, data: { id: expect.any(String) } });
    expect(bind).toHaveBeenCalledWith(expect.any(String), 'tenant-1', 'https://issuer', 'subject', 'u@example.com', null, 'viewer', 'active', expect.any(String), expect.any(String));
    expect(run).toHaveBeenCalledOnce();
  });

  it('allows a platform_admin without a tenant and rejects an unknown tenant', async () => {
    const { env, first } = setup();
    const admin = await request('/users', env, { method: 'POST', body: { oidc_issuer: 'https://issuer', oidc_subject: 's', email: 'a@example.com', role: 'platform_admin' } });
    expect(admin.status).toBe(201);

    const missing = await request('/users', env, { method: 'POST', body: { oidc_issuer: 'https://issuer', oidc_subject: 's', email: 'a@example.com', role: 'viewer' } });
    expect(missing.status).toBe(400);

    first.mockResolvedValueOnce(null);
    const unknown = await request('/users', env, { method: 'POST', body: { tenant_id: 'nope', oidc_issuer: 'https://issuer', oidc_subject: 's', email: 'a@example.com', role: 'viewer' } });
    expect(unknown.status).toBe(400);
  });

  it('updates user status', async () => {
    const { env } = setup();
    vi.spyOn(queries, 'findUserById').mockResolvedValue({ id: 'user-1', tenant_id: 'tenant-1', role: 'viewer' } as never);
    const update = vi.spyOn(queries, 'updateUser').mockResolvedValue(undefined);
    expect((await request('/users/user-1', env, { method: 'PATCH', body: { status: 'suspended' } })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'user-1', { status: 'suspended' });
  });

  describe('user editing', () => {
    const user = {
      id: 'user-1', tenant_id: 'tenant-1', oidc_issuer: 'i', oidc_subject: 's',
      email: 'u@example.com', name: 'U', role: 'viewer', status: 'active', created_at: stamp, updated_at: stamp,
    };
    const tenant = { id: 'tenant-1', name: 'T', status: 'active', created_at: stamp, updated_at: stamp };

    function mockUser(overrides: Record<string, unknown> = {}) {
      vi.spyOn(queries, 'findUserById').mockResolvedValue({ ...user, ...overrides } as never);
      vi.spyOn(queries, 'findTenantById').mockResolvedValue(tenant as never);
      return vi.spyOn(queries, 'updateUser').mockResolvedValue(undefined);
    }
    const patch = (env: Env, body: unknown) => request('/users/user-1', env, { method: 'PATCH', body });

    it('updates role and tenant and clears the name', async () => {
      const { env } = setup();
      const update = mockUser();
      const response = await patch(env, { role: 'tenant_admin', tenant_id: 'tenant-1', name: null });
      expect(response.status).toBe(200);
      expect(update).toHaveBeenCalledWith(expect.anything(), 'user-1', { role: 'tenant_admin', tenant_id: 'tenant-1', name: null });
    });

    it('allows a platform_admin without a tenant', async () => {
      const { env } = setup();
      const update = mockUser();
      expect((await patch(env, { role: 'platform_admin', tenant_id: null })).status).toBe(200);
      expect(update).toHaveBeenCalledWith(expect.anything(), 'user-1', { role: 'platform_admin', tenant_id: null });
    });

    it('rejects removing the tenant from a non-platform_admin', async () => {
      const { env } = setup();
      mockUser();
      expect((await patch(env, { tenant_id: null })).status).toBe(400);
    });

    it('rejects invalid fields and unknown tenants', async () => {
      const { env } = setup();
      mockUser();
      expect((await patch(env, { role: 'root' })).status).toBe(400);
      expect((await patch(env, {})).status).toBe(400);
      vi.spyOn(queries, 'findTenantById').mockResolvedValue(null);
      expect((await patch(env, { tenant_id: 'nope' })).status).toBe(400);
    });

    it('returns 404 for an unknown user', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findUserById').mockResolvedValue(null);
      expect((await patch(env, { status: 'active' })).status).toBe(404);
    });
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

  it('lists domains across tenants when tenantId is omitted', async () => {
    const { env, prepare } = setup();
    expect((await request('/domains', env)).status).toBe(200);
    expect(prepare).not.toHaveBeenCalledWith(expect.stringContaining('tenant_id = ?'));
  });

  it('creates a domain with a generated verification token', async () => {
    const { env, run, bind } = setup();
    const response = await request('/domains', env, { method: 'POST', body: { tenant_id: 'tenant-1', domain: 'example.com' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ success: true, data: { id: expect.any(String) } });
    expect(bind).toHaveBeenCalledWith(expect.any(String), 'tenant-1', 'example.com', 'pending', expect.stringMatching(/^mivra-verify-/), 0, 0, expect.any(String), expect.any(String));
    expect(run).toHaveBeenCalledOnce();
  });

  it('keeps a caller-supplied verification token', async () => {
    const { env, bind } = setup();
    await request('/domains', env, { method: 'POST', body: { tenant_id: 'tenant-1', domain: 'example.com', verification_token: 'my-token' } });
    expect(bind).toHaveBeenCalledWith(expect.any(String), 'tenant-1', 'example.com', 'pending', 'my-token', 0, 0, expect.any(String), expect.any(String));
  });

  it('updates domain verification fields', async () => {
    const { env } = setup();
    const update = vi.spyOn(queries, 'updateDomain').mockResolvedValue(undefined);
    const response = await request('/domains/domain-1', env, {
      method: 'PATCH',
      body: { status: 'verified', dkim_verified: true, dmarc_verified: 1, verification_token: 't' },
    });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'domain-1', {
      status: 'verified', dkim_verified: 1, dmarc_verified: 1, verification_token: 't',
    });
  });

  it('rejects an empty or invalid domain update', async () => {
    const { env } = setup();
    vi.spyOn(queries, 'updateDomain').mockResolvedValue(undefined);
    expect((await request('/domains/domain-1', env, { method: 'PATCH', body: {} })).status).toBe(400);
    expect((await request('/domains/domain-1', env, { method: 'PATCH', body: { status: 'nope' } })).status).toBe(400);
    expect((await request('/domains/domain-1', env, { method: 'PATCH', body: { dkim_verified: 'yes' } })).status).toBe(400);
  });

  it('lists mailboxes for a tenant', async () => {
    const { env, prepare } = setup();
    expect((await request('/mailboxes?tenantId=tenant-1', env)).status).toBe(200);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('WHERE tenant_id = ?'));
  });

  it('lists mailboxes across tenants when tenantId is omitted', async () => {
    const { env, prepare } = setup();
    expect((await request('/mailboxes', env)).status).toBe(200);
    expect(prepare).not.toHaveBeenCalledWith(expect.stringContaining('tenant_id = ?'));
  });


  describe('mailbox provisioning', () => {
    const tenant = { id: 'tenant-1', name: 'Example', status: 'active', created_at: stamp, updated_at: stamp };
    const domain = {
      id: 'domain-1', tenant_id: 'tenant-1', domain: 'example.com', status: 'verified',
      verification_token: null, dkim_verified: 1, dmarc_verified: 1, created_at: stamp, updated_at: stamp,
    };
    const mailbox = {
      id: 'mailbox-1', tenant_id: 'tenant-1', domain_id: 'domain-1', address: 'user@example.com',
      quota_bytes: 10 * 1024 ** 3, used_bytes: 0, status: 'active', created_at: stamp, updated_at: stamp,
    };

    function mockProvisioning(overrides: { tenant?: unknown; domain?: unknown; existing?: unknown } = {}) {
      vi.spyOn(queries, 'findTenantById').mockResolvedValue((overrides.tenant === undefined ? tenant : overrides.tenant) as never);
      vi.spyOn(queries, 'findDomainByName').mockResolvedValue((overrides.domain === undefined ? domain : overrides.domain) as never);
      vi.spyOn(queries, 'findMailboxByAddress').mockResolvedValue((overrides.existing ?? null) as never);
      return vi.spyOn(queries, 'insertMailbox').mockResolvedValue(undefined);
    }

    it('creates a mailbox when the domain belongs to the tenant', async () => {
      const { env } = setup();
      const insert = mockProvisioning();
      const response = await request('/mailboxes', env, { method: 'POST', body: { tenant_id: 'tenant-1', address: 'user@example.com' } });
      expect(response.status).toBe(201);
      expect(insert).toHaveBeenCalledOnce();
      expect(insert.mock.calls[0][1]).toMatchObject({
        tenant_id: 'tenant-1', domain_id: 'domain-1', address: 'user@example.com',
        quota_bytes: 10 * 1024 ** 3, used_bytes: 0, status: 'active',
      });
    });

    it('accepts a custom quota', async () => {
      const { env } = setup();
      const insert = mockProvisioning();
      const response = await request('/mailboxes', env, { method: 'POST', body: { tenant_id: 'tenant-1', address: 'vip@example.com', quota_bytes: 1024 } });
      expect(response.status).toBe(201);
      expect(insert.mock.calls[0][1]).toMatchObject({ quota_bytes: 1024 });
    });

    it('rejects an invalid address, an unknown tenant, a foreign domain and a duplicate', async () => {
      const { env } = setup();
      mockProvisioning();
      expect((await request('/mailboxes', env, { method: 'POST', body: { tenant_id: 'tenant-1', address: 'not-an-address' } })).status).toBe(400);
      mockProvisioning({ tenant: null });
      expect((await request('/mailboxes', env, { method: 'POST', body: { tenant_id: 'nope', address: 'user@example.com' } })).status).toBe(400);

      mockProvisioning({ domain: { ...domain, tenant_id: 'tenant-2' } });
      expect((await request('/mailboxes', env, { method: 'POST', body: { tenant_id: 'tenant-1', address: 'user@example.com' } })).status).toBe(400);

      mockProvisioning({ existing: mailbox });
      expect((await request('/mailboxes', env, { method: 'POST', body: { tenant_id: 'tenant-1', address: 'user@example.com' } })).status).toBe(409);
    });

    it('lists, adds and removes mailbox members', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
      const list = vi.spyOn(queries, 'listMailboxMembers').mockResolvedValue([
        { id: 'member-1', mailbox_id: 'mailbox-1', user_id: 'user-1', role: 'owner', created_at: stamp, email: 'u@example.com', name: null },
      ]);
      const insert = vi.spyOn(queries, 'insertMailboxMember').mockResolvedValue(undefined);
      const remove = vi.spyOn(queries, 'deleteMailboxMember').mockResolvedValue(undefined);
      vi.spyOn(queries, 'findUserById').mockResolvedValue({ id: 'user-2', tenant_id: 'tenant-1', oidc_issuer: 'i', oidc_subject: 's', email: 'v@example.com', name: null, role: 'mailbox_member', status: 'active', created_at: stamp, updated_at: stamp } as never);
      vi.spyOn(queries, 'findMailboxMember').mockResolvedValue(null);

      const listed = await request('/mailboxes/mailbox-1/members', env);
      expect(listed.status).toBe(200);
      expect(((await listed.json()) as { items: unknown[] }).items).toHaveLength(1);
      expect(list).toHaveBeenCalledWith(expect.anything(), 'mailbox-1');

      const added = await request('/mailboxes/mailbox-1/members', env, { method: 'POST', body: { user_id: 'user-2', role: 'member' } });
      expect(added.status).toBe(201);
      expect(insert.mock.calls[0][1]).toMatchObject({ mailbox_id: 'mailbox-1', user_id: 'user-2', role: 'member' });

      const removed = await request('/mailboxes/mailbox-1/members/user-2', env, { method: 'DELETE' });
      expect(removed.status).toBe(200);
      expect(remove).toHaveBeenCalledWith(expect.anything(), 'mailbox-1', 'user-2');
    });

    it('rejects duplicate members and unknown users or mailboxes', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
      vi.spyOn(queries, 'findUserById').mockResolvedValue({ id: 'user-2' } as never);
      vi.spyOn(queries, 'findMailboxMember').mockResolvedValue({ id: 'member-1' } as never);
      expect((await request('/mailboxes/mailbox-1/members', env, { method: 'POST', body: { user_id: 'user-2', role: 'member' } })).status).toBe(409);

      vi.spyOn(queries, 'findUserById').mockResolvedValue(null);
      expect((await request('/mailboxes/mailbox-1/members', env, { method: 'POST', body: { user_id: 'ghost', role: 'member' } })).status).toBe(400);

      vi.spyOn(queries, 'findMailboxById').mockResolvedValue(null);
      expect((await request('/mailboxes/missing/members', env)).status).toBe(404);
    });

    it('lists aliases that deliver to a mailbox', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findMailboxById').mockImplementation(async (_db, id) => (id === 'mailbox-1' ? mailbox as never : null));
      const list = vi.spyOn(queries, 'listAliasesForMailbox').mockResolvedValue([
        { id: 'alias-1', tenant_id: 'tenant-1', source_address: 'info@example.com', mailbox_id: 'mailbox-1', created_at: stamp },
      ]);

      const response = await request('/mailboxes/mailbox-1/aliases', env);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ items: [{ source_address: 'info@example.com' }] });
      expect(list).toHaveBeenCalledWith(expect.anything(), 'mailbox-1');

      expect((await request('/mailboxes/missing/aliases', env)).status).toBe(404);
    });
  });


  describe('aliases', () => {
    const tenant = { id: 'tenant-1', name: 'Example', status: 'active', created_at: stamp, updated_at: stamp };
    const domain = {
      id: 'domain-1', tenant_id: 'tenant-1', domain: 'example.com', status: 'verified',
      verification_token: null, dkim_verified: 1, dmarc_verified: 1, created_at: stamp, updated_at: stamp,
    };
    const mailbox = {
      id: 'mailbox-1', tenant_id: 'tenant-1', domain_id: 'domain-1', address: 'box@example.com',
      quota_bytes: 1, used_bytes: 0, status: 'active', created_at: stamp, updated_at: stamp,
    };

    function mockAliasProvisioning(overrides: { tenant?: unknown; domain?: unknown; mailbox?: unknown; clash?: unknown } = {}) {
      vi.spyOn(queries, 'findTenantById').mockResolvedValue((overrides.tenant === undefined ? tenant : overrides.tenant) as never);
      vi.spyOn(queries, 'findDomainByName').mockResolvedValue((overrides.domain === undefined ? domain : overrides.domain) as never);
      vi.spyOn(queries, 'findMailboxById').mockResolvedValue((overrides.mailbox === undefined ? mailbox : overrides.mailbox) as never);
      vi.spyOn(queries, 'findMailboxByAddress').mockResolvedValue((overrides.clash ?? null) as never);
      return vi.spyOn(queries, 'insertAlias').mockResolvedValue(undefined);
    }

    it('creates an alias to a mailbox in the same tenant', async () => {
      const { env } = setup();
      const insert = mockAliasProvisioning();
      const response = await request('/aliases', env, { method: 'POST', body: { tenant_id: 'tenant-1', source_address: 'info@example.com', mailbox_id: 'mailbox-1' } });
      expect(response.status).toBe(201);
      expect(insert.mock.calls[0][1]).toMatchObject({
        tenant_id: 'tenant-1', source_address: 'info@example.com', mailbox_id: 'mailbox-1',
      });
    });

    it('rejects invalid input, foreign domain, foreign mailbox and an address clash', async () => {
      const { env } = setup();
      mockAliasProvisioning();
      const post = (body: unknown) => request('/aliases', env, { method: 'POST', body });

      expect((await post({ tenant_id: 'tenant-1', source_address: 'nope', mailbox_id: 'mailbox-1' })).status).toBe(400);
      expect((await post({ tenant_id: 'tenant-1', source_address: 'info@example.com' })).status).toBe(400);

      mockAliasProvisioning({ tenant: null });
      expect((await post({ tenant_id: 'x', source_address: 'info@example.com', mailbox_id: 'mailbox-1' })).status).toBe(400);

      mockAliasProvisioning({ domain: { ...domain, tenant_id: 'tenant-2' } });
      expect((await post({ tenant_id: 'tenant-1', source_address: 'info@example.com', mailbox_id: 'mailbox-1' })).status).toBe(400);

      mockAliasProvisioning({ mailbox: { ...mailbox, tenant_id: 'tenant-2' } });
      expect((await post({ tenant_id: 'tenant-1', source_address: 'info@example.com', mailbox_id: 'mailbox-1' })).status).toBe(400);

      mockAliasProvisioning({ clash: mailbox });
      expect((await post({ tenant_id: 'tenant-1', source_address: 'info@example.com', mailbox_id: 'mailbox-1' })).status).toBe(409);
    });

    it('lists aliases for a tenant and deletes one', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'listAliases').mockResolvedValue([
        { id: 'alias-1', tenant_id: 'tenant-1', source_address: 'info@example.com', mailbox_id: 'mailbox-1', created_at: stamp, mailbox_address: 'box@example.com' },
      ]);
      const remove = vi.spyOn(queries, 'deleteAlias').mockResolvedValue(undefined);

      const listed = await request('/aliases?tenantId=tenant-1', env);
      expect(listed.status).toBe(200);
      expect(((await listed.json()) as { items: unknown[] }).items).toHaveLength(1);

      const removed = await request('/aliases/alias-1', env, { method: 'DELETE' });
      expect(removed.status).toBe(200);
      expect(remove).toHaveBeenCalledWith(expect.anything(), 'alias-1');
    });
    it('passes a search term to the alias list', async () => {
      const { env } = setup();
      const list = vi.spyOn(queries, 'listAliases').mockResolvedValue([]);
      const response = await request('/aliases?tenantId=tenant-1&q=info', env);
      expect(response.status).toBe(200);
      expect(list).toHaveBeenCalledWith(expect.anything(), 'tenant-1', 50, undefined, 'info');
    });
  });

  describe('audit log', () => {
    const entry = {
      id: 'audit-1', actor_user_id: 'user-1', actor_email: 'admin@example.com',
      action: 'tenant.created', target_id: 'tenant-1', created_at: stamp,
    };

    it('records a mutation with the acting admin', async () => {
      const { env } = setup();
      const insert = vi.spyOn(queries, 'insertAuditLog').mockResolvedValue(undefined);
      const response = await request('/tenants', env, { method: 'POST', body: { name: 'Example' } });
      expect(response.status).toBe(201);
      expect(insert).toHaveBeenCalledOnce();
      expect(insert.mock.calls[0][1]).toMatchObject({
        actor_user_id: 'user-1', actor_email: 'admin@example.com', action: 'tenant.created',
      });
    });

    it('records nothing for reads', async () => {
      const { env } = setup();
      const insert = vi.spyOn(queries, 'insertAuditLog').mockResolvedValue(undefined);
      await request('/tenants', env);
      expect(insert).not.toHaveBeenCalled();
    });

    it('does not fail the request when the audit insert fails', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'insertAuditLog').mockRejectedValue(new Error('d1 down'));
      const response = await request('/tenants', env, { method: 'POST', body: { name: 'Example' } });
      expect(response.status).toBe(201);
    });

    it('lists audit entries newest first', async () => {
      const { env } = setup();
      const list = vi.spyOn(queries, 'listAuditLog').mockResolvedValue([entry]);
      const response = await request('/audit?limit=10', env);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { items: typeof entry[] };
      expect(body.items).toHaveLength(1);
      expect(body.items[0].action).toBe('tenant.created');
      expect(list).toHaveBeenCalled();
    });

    it('passes filters to the audit query', async () => {
      const { env } = setup();
      const list = vi.spyOn(queries, 'listAuditLog').mockResolvedValue([]);
      const response = await request('/audit?action=user.&actor=kigawa&targetId=t1&limit=5', env);
      expect(response.status).toBe(200);
      expect(list).toHaveBeenCalledWith(expect.anything(), 5, undefined, expect.objectContaining({
        action: 'user.', actor: 'kigawa', targetId: 't1',
      }));
    });

    it('passes an ISO date range to the audit query', async () => {
      const { env } = setup();
      const list = vi.spyOn(queries, 'listAuditLog').mockResolvedValue([]);
      const response = await request('/audit?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z', env);
      expect(response.status).toBe(200);
      expect(list).toHaveBeenCalledWith(expect.anything(), 50, undefined, expect.objectContaining({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-02T00:00:00.000Z',
      }));
    });
  });


  describe('guarded deletes', () => {
    const domain = {
      id: 'domain-1', tenant_id: 'tenant-1', domain: 'example.com', status: 'verified',
      verification_token: null, dkim_verified: 1, dmarc_verified: 1, created_at: stamp, updated_at: stamp,
    };
    const mailbox = {
      id: 'mailbox-1', tenant_id: 'tenant-1', domain_id: 'domain-1', address: 'box@example.com',
      quota_bytes: 1, used_bytes: 0, status: 'active', created_at: stamp, updated_at: stamp,
    };

    it('deletes a domain that has no mailboxes', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findDomainById').mockResolvedValue(domain as never);
      vi.spyOn(queries, 'countMailboxesForDomain').mockResolvedValue(0);
      const remove = vi.spyOn(queries, 'deleteDomain').mockResolvedValue(undefined);
      const response = await request('/domains/domain-1', env, { method: 'DELETE' });
      expect(response.status).toBe(200);
      expect(remove).toHaveBeenCalledWith(expect.anything(), 'domain-1');
    });

    it('refuses to delete a domain that still has mailboxes', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findDomainById').mockResolvedValue(domain as never);
      vi.spyOn(queries, 'countMailboxesForDomain').mockResolvedValue(2);
      const remove = vi.spyOn(queries, 'deleteDomain').mockResolvedValue(undefined);
      expect((await request('/domains/domain-1', env, { method: 'DELETE' })).status).toBe(409);
      expect(remove).not.toHaveBeenCalled();
    });

    it('deletes an empty mailbox', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
      vi.spyOn(queries, 'countMailboxMessagesByMailbox').mockResolvedValue(0);
      vi.spyOn(queries, 'countAliasesForMailbox').mockResolvedValue(0);
      const remove = vi.spyOn(queries, 'deleteMailbox').mockResolvedValue(undefined);
      const response = await request('/mailboxes/mailbox-1', env, { method: 'DELETE' });
      expect(response.status).toBe(200);
      expect(remove).toHaveBeenCalledWith(expect.anything(), 'mailbox-1');
    });

    it('refuses to delete a mailbox with messages or aliases', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
      const remove = vi.spyOn(queries, 'deleteMailbox').mockResolvedValue(undefined);

      vi.spyOn(queries, 'countMailboxMessagesByMailbox').mockResolvedValue(1);
      vi.spyOn(queries, 'countAliasesForMailbox').mockResolvedValue(0);
      expect((await request('/mailboxes/mailbox-1', env, { method: 'DELETE' })).status).toBe(409);

      vi.spyOn(queries, 'countMailboxMessagesByMailbox').mockResolvedValue(0);
      vi.spyOn(queries, 'countAliasesForMailbox').mockResolvedValue(1);
      expect((await request('/mailboxes/mailbox-1', env, { method: 'DELETE' })).status).toBe(409);
      expect(remove).not.toHaveBeenCalled();
    });

    it('returns 404 for unknown ids', async () => {
      const { env } = setup();
      vi.spyOn(queries, 'findDomainById').mockResolvedValue(null);
      vi.spyOn(queries, 'findMailboxById').mockResolvedValue(null);
      expect((await request('/domains/missing', env, { method: 'DELETE' })).status).toBe(404);
      expect((await request('/mailboxes/missing', env, { method: 'DELETE' })).status).toBe(404);
    });
  });


  describe('audit retention', () => {
    function ctxWith(promises: Promise<unknown>[]) {
      return {
        waitUntil: (promise: Promise<unknown>) => { promises.push(promise); },
        passThroughOnException: () => undefined,
      } as unknown as ExecutionContext;
    }

    it('prunes rows older than the configured window', async () => {
      const { env } = setup();
      const remove = vi.spyOn(queries, 'deleteAuditLogBefore').mockResolvedValue(undefined);
      const waiting: Promise<unknown>[] = [];
      await worker.scheduled({} as ScheduledController, { ...env, AUDIT_RETENTION_DAYS: '30' }, ctxWith(waiting));
      await Promise.all(waiting);
      expect(remove).toHaveBeenCalledOnce();
      const cutoff = remove.mock.calls[0][1] as string;
      const ageDays = (Date.now() - Date.parse(cutoff)) / 86_400_000;
      expect(ageDays).toBeGreaterThan(29.9);
      expect(ageDays).toBeLessThan(30.1);
    });

    it('defaults to 180 days and swallows a D1 failure', async () => {
      const { env } = setup();
      const remove = vi.spyOn(queries, 'deleteAuditLogBefore').mockRejectedValue(new Error('d1 down'));
      const waiting: Promise<unknown>[] = [];
      await worker.scheduled({} as ScheduledController, env, ctxWith(waiting));
      await Promise.all(waiting);
      const cutoff = remove.mock.calls[0][1] as string;
      const ageDays = (Date.now() - Date.parse(cutoff)) / 86_400_000;
      expect(Math.round(ageDays)).toBe(180);
    });
  });


  describe('R2 orphan sweep', () => {
    it('sweeps from the admin endpoint', async () => {
      const { env, del } = setup();
      const list = vi.fn().mockResolvedValue({
        objects: [{ key: 'tenants/t1/messages/m1/raw.eml', uploaded: new Date(Date.now() - 48 * 3_600_000) }],
        truncated: false,
      });
      (env.MAIL_STORAGE as unknown as { list: typeof list }).list = list;
      vi.spyOn(queries, 'messageExists').mockResolvedValue(false);
      const auditLog = vi.spyOn(queries, 'insertAuditLog').mockResolvedValue(undefined);

      const response = await request('/maintenance/r2-sweep', env, { method: 'POST' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ scanned: 1, deleted: 1, kept: 0, failed: 0 });
      expect(del).toHaveBeenCalledWith(['tenants/t1/messages/m1/raw.eml']);
      expect(auditLog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'maintenance.r2_sweep' }));
    });

    it('runs the sweep from the daily cron', async () => {
      const { env, del } = setup();
      const list = vi.fn().mockResolvedValue({
        objects: [{ key: 'tenants/t1/messages/m1/raw.eml', uploaded: new Date(Date.now() - 48 * 3_600_000) }],
        truncated: false,
      });
      (env.MAIL_STORAGE as unknown as { list: typeof list }).list = list;
      vi.spyOn(queries, 'deleteAuditLogBefore').mockResolvedValue(undefined);
      vi.spyOn(queries, 'messageExists').mockResolvedValue(false);
      const waiting: Promise<unknown>[] = [];
      await worker.scheduled({} as ScheduledController, env, {
        waitUntil: (promise: Promise<unknown>) => { waiting.push(promise); },
        passThroughOnException: () => undefined,
      } as unknown as ExecutionContext);
      await Promise.all(waiting);
      expect(list).toHaveBeenCalledOnce();
      expect(del).toHaveBeenCalledWith(['tenants/t1/messages/m1/raw.eml']);
    });
  });

  describe('trash retention', () => {
    function mockExpired(rows: unknown[]) {
      vi.spyOn(queries, 'listExpiredTrash').mockResolvedValue(rows as never);
      vi.spyOn(queries, 'deleteMailboxMessage').mockResolvedValue(undefined);
      const decrement = vi.spyOn(queries, 'decrementMailboxUsedBytes').mockResolvedValue(undefined);
      vi.spyOn(queries, 'countMailboxMessagesForMessage').mockResolvedValue(0);
      vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'm-1', tenant_id: 't1' } as never);
      vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([
        { id: 'att-1', r2_key: 'tenants/t1/messages/m-1/attachments/att-1' },
      ] as never);
      const deleteMessage = vi.spyOn(queries, 'deleteMessage').mockResolvedValue(undefined);
      return { decrement, deleteMessage };
    }

    it('purges expired trash and its R2 objects', async () => {
      const { env, del } = setup();
      const { decrement, deleteMessage } = mockExpired([
        { id: 'mm-1', mailbox_id: 'mb-1', message_id: 'm-1', tenant_id: 't1', size_bytes: 100 },
      ]);

      const auditLog = vi.spyOn(queries, 'insertAuditLog').mockResolvedValue(undefined);
      const response = await request('/maintenance/trash-purge', env, { method: 'POST' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ retentionDays: 30, deleted: 1, messagesDeleted: 1 });
      expect(decrement).toHaveBeenCalledWith(expect.anything(), 'mb-1', 100);
      expect(auditLog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'maintenance.trash_purge' }));
      expect(deleteMessage).toHaveBeenCalledWith(expect.anything(), 't1', 'm-1');
      expect(del).toHaveBeenCalledWith([
        'tenants/t1/messages/m-1/raw.eml',
        'tenants/t1/messages/m-1/body.txt',
        'tenants/t1/messages/m-1/body.html',
        'tenants/t1/messages/m-1/attachments/att-1',
      ]);
    });

    it('keeps the message row while another mailbox still holds it', async () => {
      const { env } = setup();
      const { deleteMessage } = mockExpired([
        { id: 'mm-1', mailbox_id: 'mb-1', message_id: 'm-1', tenant_id: 't1', size_bytes: 100 },
      ]);
      vi.spyOn(queries, 'countMailboxMessagesForMessage').mockResolvedValue(1);

      const response = await request('/maintenance/trash-purge', env, { method: 'POST' });
      expect(await response.json()).toMatchObject({ deleted: 1, messagesDeleted: 0 });
      expect(deleteMessage).not.toHaveBeenCalled();
    });

    it('can be disabled with TRASH_RETENTION_DAYS=0', async () => {
      const { env, del } = setup();
      const list = vi.spyOn(queries, 'listExpiredTrash').mockResolvedValue([]);

      const response = await request('/maintenance/trash-purge', { ...env, TRASH_RETENTION_DAYS: '0' }, { method: 'POST' });
      expect(await response.json()).toMatchObject({ retentionDays: 0, deleted: 0 });
      expect(list).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
    });

    it('runs from the daily cron with the configured window', async () => {
      const { env } = setup();
      const list = vi.spyOn(queries, 'listExpiredTrash').mockResolvedValue([]);
      vi.spyOn(queries, 'deleteAuditLogBefore').mockResolvedValue(undefined);
      (env.MAIL_STORAGE as unknown as { list: ReturnType<typeof vi.fn> }).list = vi.fn().mockResolvedValue({ objects: [], truncated: false });
      const waiting: Promise<unknown>[] = [];
      await worker.scheduled({} as ScheduledController, { ...env, TRASH_RETENTION_DAYS: '7' }, {
        waitUntil: (promise: Promise<unknown>) => { waiting.push(promise); },
        passThroughOnException: () => undefined,
      } as unknown as ExecutionContext);
      await Promise.all(waiting);
      const cutoff = list.mock.calls[0][1] as string;
      const ageDays = (Date.now() - Date.parse(cutoff)) / 86_400_000;
      expect(ageDays).toBeGreaterThan(6.9);
      expect(ageDays).toBeLessThan(7.1);
    });
  });

  describe('dashboard stats', () => {
    it('returns platform-wide counts', async () => {
      const { env } = setup();
      const stats = { tenants: 2, users: 5, suspendedUsers: 1, domains: 3, mailboxes: 7, messages: 42 };
      vi.spyOn(queries, 'getAdminStats').mockResolvedValue(stats);
      const response = await request('/stats', env);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(stats);
    });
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

describe('POST /import/ses', () => {
  const eml = 'From: a@example.com\r\nSubject: hi\r\n\r\nbody';
  const mailbox = { id: 'mb-1', tenant_id: 'tenant-1', status: 'active', quota_bytes: 1000, used_bytes: 0 };

  function notification(overrides: Record<string, unknown> = {}) {
    return {
      Type: 'Notification',
      Message: JSON.stringify({
        notificationType: 'Received',
        mail: { timestamp: '2026-12-07T02:00:00.000Z', messageId: 'ses-msg-1' },
        receipt: {
          action: { type: 'S3', bucketName: 'mivra-ses-ingest', objectKey: 'example.com/ses-msg-1' },
          recipients: ['user@example.com'],
        },
        ...overrides,
      }),
    };
  }

  function ingestSetup() {
    const base = setup();
    const prepare = vi.fn((sql: string) => ({
      bind: (...args: unknown[]) => ({
        args, sql,
        first: async () => (sql.includes('FROM mailboxes') ? { ...mailbox } : null),
      }),
    }));
    (base.env.DB as unknown as { prepare: unknown }).prepare = prepare;
    Object.assign(base.env, {
      SES_INGEST_TOKEN: 'ingest-secret',
      SES_INGEST_REGION: 'ap-northeast-1',
      SES_INGEST_BUCKET: 'mivra-ses-ingest',
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'secret',
    });
    return base;
  }

  function post(env: Env, body: unknown, token: string | null = 'ingest-secret') {
    const query = token === null ? '' : `?token=${token}`;
    return worker.fetch(new Request(`https://admin.example.com/import/ses${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), env);
  }

  function stubS3(status = 200) {
    const fetchMock = vi.fn().mockResolvedValue(new Response(eml, { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  afterEach(() => vi.unstubAllGlobals());

  it('answers 503 until it is configured', async () => {
    const { env } = ingestSetup();
    delete env.SES_INGEST_TOKEN;
    expect((await post(env, notification())).status).toBe(503);
  });

  it('rejects a missing or wrong token', async () => {
    const { env, put } = ingestSetup();
    expect((await post(env, notification(), null)).status).toBe(401);
    expect((await post(env, notification(), 'nope')).status).toBe(401);
    expect(put).not.toHaveBeenCalled();
  });

  it('confirms an SNS subscription on Amazon only', async () => {
    const { env } = ingestSetup();
    const fetchMock = stubS3();
    const response = await post(env, {
      Type: 'SubscriptionConfirmation',
      SubscribeURL: 'https://sns.ap-northeast-1.amazonaws.com/?Action=ConfirmSubscription&Token=x',
    });
    expect(response.status).toBe(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain('sns.ap-northeast-1.amazonaws.com');

    const evil = await post(env, { Type: 'SubscriptionConfirmation', SubscribeURL: 'https://evil.example/x' });
    expect(evil.status).toBe(400);
  });

  it('fetches the stored message and imports it for the recipient', async () => {
    const { env, put, send } = ingestSetup();
    const fetchMock = stubS3();

    const response = await post(env, notification());

    expect(response.status).toBe(200);
    const body = await response.json() as { status: string; results: { recipient: string; status: number }[] };
    expect(body.results).toEqual([{ recipient: 'user@example.com', status: 201 }]);
    expect(String(fetchMock.mock.calls[0][0]))
      .toBe('https://s3.ap-northeast-1.amazonaws.com/mivra-ses-ingest/example.com/ses-msg-1');
    expect(put).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it('refuses a bucket it was not configured for', async () => {
    const { env, put } = ingestSetup();
    stubS3();
    const response = await post(env, notification({
      receipt: { action: { type: 'S3', bucketName: 'someone-elses-bucket', objectKey: 'k' }, recipients: ['u@example.com'] },
    }));
    expect(response.status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });

  it('answers 502 when the message cannot be read, so SNS retries', async () => {
    const { env, put } = ingestSetup();
    stubS3(404);
    expect((await post(env, notification())).status).toBe(502);
    expect(put).not.toHaveBeenCalled();
  });

  it('ignores recipients with no mailbox instead of failing the delivery', async () => {
    const base = ingestSetup();
    const prepare = vi.fn((sql: string) => ({
      bind: (...args: unknown[]) => ({ args, sql, first: async () => null }),
    }));
    (base.env.DB as unknown as { prepare: unknown }).prepare = prepare;
    stubS3();
    const response = await post(base.env, notification());
    expect(response.status).toBe(200);
    const body = await response.json() as { status: string; results: { status: number }[] };
    expect(body.status).toBe('ok');
    expect(body.results[0].status).toBe(404);
  });

  it('rejects a notification whose action is not S3', async () => {
    const { env, put } = ingestSetup();
    expect((await post(env, notification({
      receipt: { action: { type: 'SNS', topicArn: 'arn:aws:sns:ap-northeast-1:1:t' }, recipients: ['u@example.com'] },
    }))).status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });
});
