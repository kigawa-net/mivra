import { afterEach, describe, expect, it, vi } from 'vitest';
import { queries } from '@mivra/database';
import { handleApiRequest, type Env } from './routes.js';
import { requireAuth } from './middleware/auth.js';

vi.mock('./middleware/auth.js', () => ({
  requireAuth: vi.fn(),
}));

afterEach(() => vi.restoreAllMocks());

const message = {
  message: {
    id: 'message-1', tenant_id: 'tenant-b', r2_raw_key: 'raw', message_id_header: null,
    subject: 'hello', size_bytes: 1, parse_status: 'ready', created_at: '',
  },
  addresses: [],
  attachments: [],
};

const mailbox = {
  id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
  quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
};

const env = { DB: {}, MAIL_STORAGE: {}, SEND_QUEUE: {}, COOKIE_NAME: 'session' } as unknown as Env;

function session(role: string, tenantId?: string) {
  vi.mocked(requireAuth).mockResolvedValue({
    userId: 'user-1', email: 'u@example.com', role: role as never, tenantId, issuedAt: 0, expiresAt: 9e12,
  });
}

function get(path: string) {
  return handleApiRequest(new Request(`https://mail.example.com${path}`), env);
}

describe('tenant boundary', () => {
  it('denies a message from another tenant', async () => {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue(message as never);
    session('mailbox_member', 'tenant-a');
    expect((await get('/api/v1/messages/message-1')).status).toBe(403);
    expect((await get('/api/v1/messages/message-1/body')).status).toBe(403);
  });

  it('allows the same tenant and platform_admin', async () => {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue(message as never);
    session('mailbox_member', 'tenant-b');
    expect((await get('/api/v1/messages/message-1')).status).toBe(200);
    session('platform_admin', undefined);
    expect((await get('/api/v1/messages/message-1')).status).toBe(200);
  });

  it('denies legacy sessions without a tenant claim', async () => {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue(message as never);
    session('mailbox_member');
    expect((await get('/api/v1/messages/message-1')).status).toBe(403);
  });

  it('denies a tenant_admin from reading another tenant mailbox', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue(null);
    session('tenant_admin', 'tenant-a');
    expect((await get('/api/v1/mailboxes/box-1/messages')).status).toBe(403);
  });

  it('denies sending from another tenant mailbox', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    const verify = vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    session('mailbox_owner', 'tenant-a');
    const response = await handleApiRequest(new Request('https://mail.example.com/api/v1/messages/send', {
      method: 'POST',
      body: JSON.stringify({ mailboxId: 'box-1', raw: 'From: a@b\r\n\r\nhi' }),
      headers: { 'Content-Type': 'application/json' },
    }), env);
    expect(response.status).toBe(403);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('mailbox list scoping', () => {
  it('returns every mailbox of the tenant to a tenant_admin', async () => {
    const forTenant = vi.spyOn(queries, 'getMailboxesForTenantUser').mockResolvedValue([
      { id: 'box-1', address: 'a@example.com', member_role: null },
    ] as never);
    const forUser = vi.spyOn(queries, 'getMailboxesForUser').mockResolvedValue([] as never);
    session('tenant_admin', 'tenant-a');
    const response = await get('/api/v1/mailboxes');
    expect(response.status).toBe(200);
    expect(forTenant).toHaveBeenCalledWith(expect.anything(), 'tenant-a', 'user-1');
    expect(forUser).not.toHaveBeenCalled();
  });

  it('keeps the membership list for other roles', async () => {
    const forTenant = vi.spyOn(queries, 'getMailboxesForTenantUser').mockResolvedValue([] as never);
    const forUser = vi.spyOn(queries, 'getMailboxesForUser').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-a');
    expect((await get('/api/v1/mailboxes')).status).toBe(200);
    expect(forUser).toHaveBeenCalledWith(expect.anything(), 'user-1');
    expect(forTenant).not.toHaveBeenCalled();
  });

  it('falls back to memberships when a tenant_admin has no tenant claim', async () => {
    const forTenant = vi.spyOn(queries, 'getMailboxesForTenantUser').mockResolvedValue([] as never);
    const forUser = vi.spyOn(queries, 'getMailboxesForUser').mockResolvedValue([] as never);
    session('tenant_admin');
    expect((await get('/api/v1/mailboxes')).status).toBe(200);
    expect(forUser).toHaveBeenCalled();
    expect(forTenant).not.toHaveBeenCalled();
  });
});
