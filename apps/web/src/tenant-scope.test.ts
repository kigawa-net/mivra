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

describe('message actions', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };
  const row = {
    id: 'mm-1', mailbox_id: 'box-1', message_id: 'message-1', folder: 'inbox',
    is_read: 0, is_starred: 0, deleted_at: null, created_at: '',
  };

  function patch(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/messages/mm-1', {
      method: 'PATCH',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }), env);
  }

  function allowMember() {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue(row as never);
    return vi.spyOn(queries, 'updateMailboxMessage').mockResolvedValue(undefined);
  }

  it('marks a message read and starred', async () => {
    const update = allowMember();
    session('mailbox_member', 'tenant-b');
    const response = await patch({ is_read: 1, is_starred: true });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'mm-1', { is_read: true, is_starred: true });
  });

  it('moves a message to another folder', async () => {
    const update = allowMember();
    session('mailbox_member', 'tenant-b');
    expect((await patch({ folder: 'trash' })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'mm-1', { folder: 'trash' });
  });

  it('snoozes a message and clears the snooze', async () => {
    const update = allowMember();
    session('mailbox_member', 'tenant-b');
    const until = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    expect((await patch({ snoozed_until: until })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'mm-1', { snoozed_until: until });
    expect((await patch({ snoozed_until: null })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'mm-1', { snoozed_until: null });
  });

  it('rejects past, malformed and over-long snoozes', async () => {
    allowMember();
    session('mailbox_member', 'tenant-b');
    expect((await patch({ snoozed_until: '2020-01-01T00:00:00.000Z' })).status).toBe(400);
    expect((await patch({ snoozed_until: 'not-a-date' })).status).toBe(400);
    expect((await patch({ snoozed_until: new Date(Date.now() + 400 * 24 * 3600 * 1000).toISOString() })).status).toBe(400);
  });

  it('rejects another tenant, a missing row, an unknown folder and an empty patch', async () => {
    allowMember();
    session('mailbox_member', 'tenant-a');
    expect((await patch({ is_read: 1 })).status).toBe(403);

    session('mailbox_member', 'tenant-b');
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue(null);
    expect((await patch({ is_read: 1 })).status).toBe(404);

    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue(row as never);
    expect((await patch({ folder: 'nowhere' })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
  });
});

describe('message search', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  it('passes parsed search terms to the query', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    const list = vi.spyOn(queries, 'listMailboxMessages').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-b');
    const response = await get('/api/v1/mailboxes/box-1/messages?q=from:boss%20%20%E8%AB%8B%E6%B1%82');
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(expect.anything(), 'box-1', expect.objectContaining({
      folder: 'inbox', limit: 51,
      searchTerms: [{ field: 'from', value: 'boss' }, { field: 'any', value: '請求' }],
    }));
  });

  it('omits an empty search', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    const list = vi.spyOn(queries, 'listMailboxMessages').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-b');
    await get('/api/v1/mailboxes/box-1/messages?q=%20%20');
    expect(list).toHaveBeenCalledWith(expect.anything(), 'box-1', expect.objectContaining({ folder: 'inbox', limit: 51, searchTerms: [] }));
  });

  it('passes attachment and date filters, and rejects an invalid date', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    const list = vi.spyOn(queries, 'listMailboxMessages').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-b');

    const response = await get('/api/v1/mailboxes/box-1/messages?has_attachment=1&after=2026-11-01T00:00:00.000Z&until=2026-12-01T00:00:00.000Z');
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(expect.anything(), 'box-1', expect.objectContaining({
      hasAttachmentOnly: true,
      after: '2026-11-01T00:00:00.000Z',
      until: '2026-12-01T00:00:00.000Z',
    }));

    expect((await get('/api/v1/mailboxes/box-1/messages?after=not-a-date')).status).toBe(400);
  });
});

describe('permanent delete', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1000, used_bytes: 100, status: 'active', created_at: '', updated_at: '',
  };
  const trashed = {
    id: 'mm-1', mailbox_id: 'box-1', message_id: 'message-1', folder: 'trash',
    is_read: 1, is_starred: 0, deleted_at: null, created_at: '',
  };
  const message = {
    id: 'message-1', tenant_id: 'tenant-b', r2_raw_key: 'raw', message_id_header: null,
    subject: 'hello', size_bytes: 10, parse_status: 'ready', created_at: '',
  };

  function storageEnv(calls: ReturnType<typeof vi.fn>) {
    return { ...env, MAIL_STORAGE: { delete: calls } } as unknown as Env;
  }

  function del(envWithStorage: Env) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/messages/mm-1', {
      method: 'DELETE',
    }), envWithStorage);
  }

  function allow() {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue(trashed as never);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue(message as never);
    vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([{ id: 'att-1' }] as never);
    vi.spyOn(queries, 'deleteMailboxMessage').mockResolvedValue(undefined);
    vi.spyOn(queries, 'decrementMailboxUsedBytes').mockResolvedValue(undefined);
  }

  it('purges the message and its objects when no mailbox references it', async () => {
    allow();
    vi.spyOn(queries, 'countMailboxMessagesForMessage').mockResolvedValue(0);
    const deleteMessage = vi.spyOn(queries, 'deleteMessage').mockResolvedValue(undefined);
    const storageDelete = vi.fn().mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    const response = await del(storageEnv(storageDelete));
    expect(response.status).toBe(200);
    expect(deleteMessage).toHaveBeenCalledWith(expect.anything(), 'tenant-b', 'message-1');
    expect(storageDelete).toHaveBeenCalledOnce();
    expect(storageDelete.mock.calls[0][0]).toEqual([
      'tenants/tenant-b/messages/message-1/raw.eml',
      'tenants/tenant-b/messages/message-1/body.txt',
      'tenants/tenant-b/messages/message-1/body.html',
      'tenants/tenant-b/messages/message-1/attachments/att-1',
    ]);
  });

  it('keeps the shared message when another mailbox still holds it', async () => {
    allow();
    vi.spyOn(queries, 'countMailboxMessagesForMessage').mockResolvedValue(1);
    const deleteMessage = vi.spyOn(queries, 'deleteMessage').mockResolvedValue(undefined);
    const storageDelete = vi.fn().mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    expect((await del(storageEnv(storageDelete))).status).toBe(200);
    expect(deleteMessage).not.toHaveBeenCalled();
    expect(storageDelete).not.toHaveBeenCalled();
  });

  it('refuses to purge a message that is not in the trash', async () => {
    allow();
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ ...trashed, folder: 'inbox' } as never);
    const remove = vi.spyOn(queries, 'deleteMailboxMessage').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');
    expect((await del(storageEnv(vi.fn()))).status).toBe(400);
    expect(remove).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown row', async () => {
    allow();
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue(null);
    session('mailbox_member', 'tenant-b');
    expect((await del(storageEnv(vi.fn()))).status).toBe(404);
  });
});

describe('empty trash', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1000, used_bytes: 100, status: 'active', created_at: '', updated_at: '',
  };
  const row = (id: string, messageId: string, size: number) => ({
    id, mailbox_id: 'box-1', message_id: messageId, folder: 'trash',
    is_read: 1, is_starred: 0, deleted_at: null, created_at: '', size_bytes: size,
  });

  function post(envWithStorage: Env) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/trash/empty', {
      method: 'POST',
    }), envWithStorage);
  }

  it('deletes placements, frees quota and purges orphaned messages', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'listTrashMessages').mockResolvedValue([row('mm-1', 'm-1', 10), row('mm-2', 'm-2', 5)] as never);
    const removePlacement = vi.spyOn(queries, 'deleteMailboxMessage').mockResolvedValue(undefined);
    const decrement = vi.spyOn(queries, 'decrementMailboxUsedBytes').mockResolvedValue(undefined);
    vi.spyOn(queries, 'countMailboxMessagesForMessage').mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'm-1', tenant_id: 'tenant-b', size_bytes: 10 } as never);
    vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([{ id: 'att-1' }] as never);
    const deleteMessage = vi.spyOn(queries, 'deleteMessage').mockResolvedValue(undefined);
    vi.spyOn(queries, 'countTrashMessages').mockResolvedValue(0);
    const storageDelete = vi.fn().mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    const response = await post({ ...env, MAIL_STORAGE: { delete: storageDelete } } as unknown as Env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { deleted: 2, remaining: 0 } });
    expect(removePlacement).toHaveBeenCalledTimes(2);
    expect(decrement).toHaveBeenCalledWith(expect.anything(), 'box-1', 15);
    expect(deleteMessage).toHaveBeenCalledOnce();
    expect(deleteMessage).toHaveBeenCalledWith(expect.anything(), 'tenant-b', 'm-1');
    expect(storageDelete.mock.calls[0][0]).toContain('tenants/tenant-b/messages/m-1/raw.eml');
  });

  it('rejects another tenant', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'listTrashMessages').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-a');
    expect((await post({ ...env, MAIL_STORAGE: { delete: vi.fn() } } as unknown as Env)).status).toBe(403);
  });
});

describe('attachment download', () => {
  const message = {
    id: 'message-1', tenant_id: 'tenant-b', r2_raw_key: 'raw', message_id_header: null,
    subject: 'hello', size_bytes: 10, parse_status: 'ready', created_at: '',
  };
  const attachment = {
    id: 'att-1', message_id: 'message-1', r2_key: 'tenants/tenant-b/messages/message-1/attachments/att-1',
    filename: 'report.pdf', content_type: 'application/pdf', size_bytes: 3,
    content_id: null, is_inline: 0, created_at: '',
  };

  function storageEnv(get: ReturnType<typeof vi.fn>) {
    return { ...env, MAIL_STORAGE: { get } } as unknown as Env;
  }

  function getFile(envWithStorage: Env, id = 'att-1') {
    return handleApiRequest(new Request(`https://mail.example.com/api/v1/messages/message-1/attachments/${id}`), envWithStorage);
  }

  function allow(attachments: unknown[] = [attachment]) {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue({ message, addresses: [], attachments } as never);
  }

  it('streams the attachment with a download filename', async () => {
    allow();
    const get = vi.fn().mockResolvedValue({ body: new Response('abc').body });
    session('mailbox_member', 'tenant-b');

    const response = await getFile(storageEnv(get));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('Content-Disposition')).toContain('filename="report.pdf"');
    expect(get).toHaveBeenCalledWith('tenants/tenant-b/messages/message-1/attachments/att-1');
  });

  it('uses inline disposition for previews', async () => {
    allow();
    const get = vi.fn().mockResolvedValue({ body: new Response('abc').body });
    session('mailbox_member', 'tenant-b');

    const response = await handleApiRequest(
      new Request('https://mail.example.com/api/v1/messages/message-1/attachments/att-1?inline=1'),
      storageEnv(get),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toMatch(/^inline; filename="report\.pdf"/);
  });

  it('rejects another tenant, an unknown attachment and a missing object', async () => {
    allow();
    session('mailbox_member', 'tenant-a');
    expect((await getFile(storageEnv(vi.fn()))).status).toBe(403);

    session('mailbox_member', 'tenant-b');
    expect((await getFile(storageEnv(vi.fn()), 'nope')).status).toBe(404);

    const get = vi.fn().mockResolvedValue(null);
    expect((await getFile(storageEnv(get))).status).toBe(404);
  });

  it('returns 404 when the message does not exist', async () => {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue(null);
    session('mailbox_member', 'tenant-b');
    expect((await getFile(storageEnv(vi.fn()))).status).toBe(404);
  });
});

describe('unread counts', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  function getCounts() {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/counts'), env);
  }

  it('returns unread counts per folder', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'countUnreadByFolder').mockResolvedValue([
      { folder: 'inbox', count: 3 },
      { folder: 'junk', count: 1 },
    ] as never);
    vi.spyOn(queries, 'countScheduledSendJobs').mockResolvedValue(2);
    session('mailbox_member', 'tenant-b');
    const response = await getCounts();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { inbox: 3, junk: 1, scheduled: 2 } });
  });

  it('lists scheduled sends and keeps them tenant-scoped', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    const list = vi.spyOn(queries, 'listScheduledSendJobs').mockResolvedValue([
      { id: 'job-1', scheduled_at: '2026-12-05T00:00:00.000Z', subject: 'later', recipients: 'a@example.com' },
    ] as never);
    session('mailbox_member', 'tenant-b');

    const response = await handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/scheduled'), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { items: [{ id: 'job-1', subject: 'later', recipients: 'a@example.com' }] },
    });
    expect(list).toHaveBeenCalledWith(expect.anything(), 'box-1', 'tenant-b');

    session('mailbox_member', 'tenant-a');
    expect((await handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/scheduled'), env)).status).toBe(403);
  });

  it('rejects another tenant', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    session('mailbox_member', 'tenant-a');
    expect((await getCounts()).status).toBe(403);
  });
});

describe('drafts', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'me@example.com',
    quota_bytes: 1000, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  function draftEnv() {
    return {
      ...env,
      MAIL_STORAGE: {
        put: vi.fn().mockResolvedValue({ key: 'k' }),
        delete: vi.fn().mockResolvedValue(undefined),
      },
    } as unknown as Env;
  }

  function create(body: unknown, requestEnv: Env = draftEnv()) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/drafts', {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), requestEnv);
  }

  function update(id: string, body: unknown) {
    return handleApiRequest(new Request(`https://mail.example.com/api/v1/mailboxes/box-1/drafts/${id}`, {
      method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), draftEnv());
  }

  function allowDraftAccess() {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    return {
      insertMessage: vi.spyOn(queries, 'insertMessage').mockResolvedValue(undefined),
      insertAddress: vi.spyOn(queries, 'insertMessageAddress').mockResolvedValue(undefined),
      insertPlacement: vi.spyOn(queries, 'insertMailboxMessage').mockResolvedValue(undefined),
      increment: vi.spyOn(queries, 'incrementMailboxUsedBytes').mockResolvedValue(undefined),
      decrement: vi.spyOn(queries, 'decrementMailboxUsedBytes').mockResolvedValue(undefined),
    };
  }

  it('creates a draft in the drafts folder', async () => {
    const spies = allowDraftAccess();
    session('mailbox_owner', 'tenant-b');

    const response = await create({ to: ['a@example.com'], cc: ['b@example.com'], bcc: ['hidden@example.com'], subject: 'hello', text: 'body' });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { data: { id: string; mailboxMessageId: string } };
    expect(body.data.id).toBeTruthy();

    expect(spies.insertMessage.mock.calls[0][1]).toMatchObject({ subject: 'hello', size_bytes: 4 });
    expect(spies.insertPlacement.mock.calls[0][1]).toMatchObject({ folder: 'drafts', is_read: 1 });
    expect(spies.insertAddress.mock.calls.map((call) => call[1].type)).toEqual(['from', 'to', 'cc', 'bcc']);
    expect(spies.increment).toHaveBeenCalledWith(expect.anything(), 'box-1', 4);
  });

  it('stores sanitized HTML on a draft and counts it toward the quota', async () => {
    const spies = allowDraftAccess();
    const requestEnv = draftEnv();
    const storage = requestEnv.MAIL_STORAGE as unknown as { put: ReturnType<typeof vi.fn> };
    session('mailbox_owner', 'tenant-b');

    const response = await create({
      to: ['a@example.com'], subject: 'rich', text: 'hi',
      html: '<p onclick="alert(1)">hi</p><script>alert(2)</script>',
    }, requestEnv);
    expect(response.status).toBe(201);
    // Sanitized HTML is <p>hi</p> (9 bytes); the text part is 2 bytes.
    expect(spies.insertMessage.mock.calls[0][1]).toMatchObject({ size_bytes: 2 + 9 });
    expect(spies.increment).toHaveBeenCalledWith(expect.anything(), 'box-1', 2 + 9);
    const htmlPut = storage.put.mock.calls.find((call) => String(call[0]).endsWith('body.html'));
    expect(htmlPut?.[1]).toBe('<p>hi</p>');
  });

  it('updates a draft and adjusts the used bytes', async () => {
    const spies = allowDraftAccess();
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'mm-1', message_id: 'm-1', folder: 'drafts' } as never);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'm-1', tenant_id: 'tenant-b', size_bytes: 4 } as never);
    vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([] as never);
    const updateMessage = vi.spyOn(queries, 'updateMessageSubjectAndSize').mockResolvedValue(undefined);
    const clearAddresses = vi.spyOn(queries, 'deleteMessageAddresses').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-b');

    const response = await update('mm-1', { to: ['a@example.com'], cc: ['c@example.com'], bcc: ['d@example.com'], subject: 'edited', text: 'longer body' });
    expect(response.status).toBe(200);
    expect(updateMessage).toHaveBeenCalledWith(expect.anything(), 'm-1', 'edited', 11, null);
    expect(clearAddresses).toHaveBeenCalledWith(expect.anything(), 'm-1');
    expect(spies.insertAddress.mock.calls.map((call) => call[1].type)).toEqual(['from', 'to', 'cc', 'bcc']);
    expect(spies.increment).toHaveBeenCalledWith(expect.anything(), 'box-1', 7);
  });

  it('stores the reply target on a draft and validates it', async () => {
    const spies = allowDraftAccess();
    session('mailbox_owner', 'tenant-b');

    const response = await create({ to: ['a@example.com'], subject: 're', text: 'body', inReplyTo: '<parent@example.com>' });
    expect(response.status).toBe(201);
    expect(spies.insertMessage.mock.calls[0][1]).toMatchObject({ in_reply_to: '<parent@example.com>' });

    const invalid = await create({ to: ['a@example.com'], subject: 're', text: 'body', inReplyTo: 'not-a-message-id' });
    expect(invalid.status).toBe(400);
  });

  it('updates the reply target when a draft is edited', async () => {
    const spies = allowDraftAccess();
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'mm-1', message_id: 'm-1', folder: 'drafts' } as never);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'm-1', tenant_id: 'tenant-b', size_bytes: 4 } as never);
    vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([] as never);
    const updateMessage = vi.spyOn(queries, 'updateMessageSubjectAndSize').mockResolvedValue(undefined);
    vi.spyOn(queries, 'deleteMessageAddresses').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-b');

    const response = await update('mm-1', {
      to: ['a@example.com'], subject: 're', text: 'body', inReplyTo: '<parent@example.com>',
    });
    expect(response.status).toBe(200);
    expect(updateMessage).toHaveBeenCalledWith(expect.anything(), 'm-1', 're', 4, '<parent@example.com>');
    expect(spies.insertMessage).not.toHaveBeenCalled();
  });

  it('stores draft attachments and counts them toward the quota', async () => {
    const spies = allowDraftAccess();
    const insertAttachment = vi.spyOn(queries, 'insertAttachment').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-b');
    const data = Buffer.from('hello attachment').toString('base64');

    const response = await create({
      to: ['a@example.com'], subject: 'with file', text: 'body',
      attachments: [{ filename: 'a.txt', contentType: 'text/plain', data }],
    });
    expect(response.status).toBe(201);
    expect(insertAttachment).toHaveBeenCalledTimes(1);
    expect(insertAttachment.mock.calls[0][1]).toMatchObject({
      filename: 'a.txt', content_type: 'text/plain', size_bytes: 16, is_inline: 0,
    });
    expect(spies.insertMessage.mock.calls[0][1]).toMatchObject({ size_bytes: 4 + 16 });
    expect(spies.increment).toHaveBeenCalledWith(expect.anything(), 'box-1', 4 + 16);
  });

  it('replaces draft attachments on update', async () => {
    const spies = allowDraftAccess();
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'mm-1', message_id: 'm-1', folder: 'drafts' } as never);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'm-1', tenant_id: 'tenant-b', size_bytes: 20 } as never);
    vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([
      { id: 'old-attachment', message_id: 'm-1', r2_key: 'tenants/tenant-b/messages/m-1/attachments/old-attachment' },
    ] as never);
    const deleteAttachments = vi.spyOn(queries, 'deleteAttachmentsForMessage').mockResolvedValue(undefined);
    const insertAttachment = vi.spyOn(queries, 'insertAttachment').mockResolvedValue(undefined);
    vi.spyOn(queries, 'updateMessageSubjectAndSize').mockResolvedValue(undefined);
    vi.spyOn(queries, 'deleteMessageAddresses').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-b');
    const data = Buffer.from('new file').toString('base64');

    const response = await update('mm-1', {
      to: ['a@example.com'], subject: 'edited', text: 'body',
      attachments: [{ filename: 'new.txt', contentType: 'text/plain', data }],
    });
    expect(response.status).toBe(200);
    expect(deleteAttachments).toHaveBeenCalledWith(expect.anything(), 'm-1');
    expect(insertAttachment).toHaveBeenCalledTimes(1);
    expect(spies.insertMessage).not.toHaveBeenCalled();
    expect(spies.decrement).toHaveBeenCalledWith(expect.anything(), 'box-1', 8);
  });

  it('rejects non-drafts and non-members', async () => {
    allowDraftAccess();
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'mm-1', message_id: 'm-1', folder: 'inbox' } as never);
    session('mailbox_owner', 'tenant-b');
    expect((await update('mm-1', { text: 'x' })).status).toBe(404);

    session('mailbox_member', 'tenant-b');
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('viewer');
    expect((await create({ text: 'x' })).status).toBe(403);
  });
});

describe('mark all read', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  function post(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/read-all', {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), env);
  }

  it('marks the folder read', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    const mark = vi.spyOn(queries, 'markFolderRead').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    const response = await post({ folder: 'inbox' });
    expect(response.status).toBe(200);
    expect(mark).toHaveBeenCalledWith(expect.anything(), 'box-1', 'inbox');
  });

  it('rejects an unknown folder and another tenant', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    session('mailbox_member', 'tenant-b');
    expect((await post({ folder: 'nowhere' })).status).toBe(400);
    expect((await post({})).status).toBe(400);

    session('mailbox_member', 'tenant-a');
    expect((await post({ folder: 'inbox' })).status).toBe(403);
  });
});

describe('bulk mark read', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  function patch(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/messages', {
      method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), env);
  }

  function allowMember() {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    return vi.spyOn(queries, 'markMessagesRead').mockResolvedValue(2);
  }

  it('marks the selected messages read and returns the updated count', async () => {
    const mark = allowMember();
    session('mailbox_member', 'tenant-b');
    const response = await patch({ ids: ['mm-1', 'mm-2'], is_read: 1 });
    expect(response.status).toBe(200);
    expect(mark).toHaveBeenCalledWith(expect.anything(), 'box-1', ['mm-1', 'mm-2'], true);
    expect(await response.json()).toMatchObject({ success: true, data: { updated: 2 } });
  });

  it('marks the selected messages unread', async () => {
    const mark = allowMember();
    session('mailbox_member', 'tenant-b');
    const response = await patch({ ids: ['mm-1'], is_read: false });
    expect(response.status).toBe(200);
    expect(mark).toHaveBeenCalledWith(expect.anything(), 'box-1', ['mm-1'], false);
  });

  it('rejects another tenant, an empty selection and a non-boolean flag', async () => {
    allowMember();
    session('mailbox_member', 'tenant-a');
    expect((await patch({ ids: ['mm-1'], is_read: 1 })).status).toBe(403);

    session('mailbox_member', 'tenant-b');
    expect((await patch({ ids: [], is_read: 1 })).status).toBe(400);
    expect((await patch({ ids: 'mm-1', is_read: 1 })).status).toBe(400);
    expect((await patch({ ids: ['mm-1'] })).status).toBe(400);
  });
});

describe('unread-only list', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'box@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  it('passes the unread flag to the query', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    const list = vi.spyOn(queries, 'listMailboxMessages').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-b');
    const response = await get('/api/v1/mailboxes/box-1/messages?unread=1');
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(expect.anything(), 'box-1', expect.objectContaining({ folder: 'inbox', limit: 51, unreadOnly: true }));
  });

  it('passes the starred flag to the query', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    const list = vi.spyOn(queries, 'listMailboxMessages').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-b');
    const response = await get('/api/v1/mailboxes/box-1/messages?starred=1');
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(expect.anything(), 'box-1', expect.objectContaining({ folder: 'inbox', limit: 51, starredOnly: true }));
  });
});

describe('contact suggestions', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'me@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  function contacts(query = '') {
    return handleApiRequest(new Request(`https://mail.example.com/api/v1/mailboxes/box-1/contacts?q=${encodeURIComponent(query)}`), env);
  }

  it('returns matching addresses for a tenant user', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listContacts').mockResolvedValue([] as never);
    const search = vi.spyOn(queries, 'searchContacts').mockResolvedValue([
      { address: 'alice@example.com', display_name: 'Alice' },
    ] as never);
    session('mailbox_owner', 'tenant-b');

    const response = await contacts('alice');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: [{ address: 'alice@example.com' }] });
    expect(search).toHaveBeenCalledWith(expect.anything(), 'tenant-b', 'alice', 20);
  });

  it('returns nothing for a blank query and rejects other tenants', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    const search = vi.spyOn(queries, 'searchContacts').mockResolvedValue([] as never);
    vi.spyOn(queries, 'listContacts').mockResolvedValue([] as never);
    session('mailbox_owner', 'tenant-b');

    expect(await (await contacts('   ')).json()).toMatchObject({ success: true, data: [] });
    expect(search).not.toHaveBeenCalled();

    session('mailbox_owner', 'tenant-a');
    expect((await contacts('alice')).status).toBe(403);
  });
});

describe('thread view', () => {
  const message = {
    id: 'message-1', tenant_id: 'tenant-b', r2_raw_key: 'raw', message_id_header: '<root@example.com>',
    thread_key: '<root@example.com>', subject: 'hello', size_bytes: 1, parse_status: 'ready', created_at: '',
  };

  it('lists the other messages in the conversation', async () => {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue({ message, addresses: [], attachments: [] } as never);
    const list = vi.spyOn(queries, 'listThreadMessages').mockResolvedValue([
      { id: 'message-2', subject: 'Re: hello', created_at: '', from_address: 'a@example.com' },
    ] as never);
    session('mailbox_member', 'tenant-b');

    const response = await handleApiRequest(new Request('https://mail.example.com/api/v1/messages/message-1/thread'), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: [{ id: 'message-2' }] });
    expect(list).toHaveBeenCalledWith(expect.anything(), 'tenant-b', '<root@example.com>');
  });

  it('rejects another tenant and unknown messages', async () => {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue({ message, addresses: [], attachments: [] } as never);
    session('mailbox_member', 'tenant-a');
    expect((await handleApiRequest(new Request('https://mail.example.com/api/v1/messages/message-1/thread'), env)).status).toBe(403);

    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue(null);
    session('mailbox_member', 'tenant-b');
    expect((await handleApiRequest(new Request('https://mail.example.com/api/v1/messages/nope/thread'), env)).status).toBe(404);
  });
});

describe('address book', () => {
  function get() {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/contacts'), env);
  }
  function post(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/contacts', {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), env);
  }

  it('lists the current user contacts', async () => {
    const list = vi.spyOn(queries, 'listContacts').mockResolvedValue([
      { id: 'c1', owner_user_id: 'user-1', email: 'a@example.com', name: 'A', created_at: '', updated_at: '' },
    ] as never);
    session('mailbox_member', 'tenant-b');
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: [{ email: 'a@example.com' }] });
    expect(list).toHaveBeenCalledWith(expect.anything(), 'user-1', undefined, 100);
  });

  it('adds a contact and rejects duplicates or bad input', async () => {
    vi.spyOn(queries, 'findContactByEmail').mockResolvedValue(null);
    const insert = vi.spyOn(queries, 'insertContact').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    expect((await post({ email: 'new@example.com', name: 'New' })).status).toBe(201);
    expect(insert.mock.calls[0][1]).toMatchObject({ owner_user_id: 'user-1', email: 'new@example.com', name: 'New' });

    vi.spyOn(queries, 'findContactByEmail').mockResolvedValue({ id: 'c1' } as never);
    expect((await post({ email: 'new@example.com' })).status).toBe(400);
    expect((await post({ email: 'not-an-email' })).status).toBe(400);
  });

  it('deletes a contact for the current user only', async () => {
    const remove = vi.spyOn(queries, 'deleteContact').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');
    const response = await handleApiRequest(new Request('https://mail.example.com/api/v1/contacts/c1', { method: 'DELETE' }), env);
    expect(response.status).toBe(200);
    expect(remove).toHaveBeenCalledWith(expect.anything(), 'c1', 'user-1');
  });
});

describe('contact editing', () => {
  function patch(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/contacts/c1', {
      method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), env);
  }

  it('updates the name and email', async () => {
    vi.spyOn(queries, 'findContactById').mockResolvedValue({ id: 'c1', owner_user_id: 'user-1', email: 'old@example.com', name: null } as never);
    vi.spyOn(queries, 'findContactByEmail').mockResolvedValue(null);
    const update = vi.spyOn(queries, 'updateContact').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    expect((await patch({ email: 'new@example.com', name: 'New' })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'c1', 'user-1', { email: 'new@example.com', name: 'New' });
  });

  it('rejects unknown contacts, duplicates and bad input', async () => {
    vi.spyOn(queries, 'findContactById').mockResolvedValue(null);
    session('mailbox_member', 'tenant-b');
    expect((await patch({ name: 'x' })).status).toBe(404);

    vi.spyOn(queries, 'findContactById').mockResolvedValue({ id: 'c1', owner_user_id: 'user-1', email: 'old@example.com', name: null } as never);
    vi.spyOn(queries, 'findContactByEmail').mockResolvedValue({ id: 'c2' } as never);
    expect((await patch({ email: 'dup@example.com' })).status).toBe(400);
    expect((await patch({ email: 'not-an-email' })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
  });
});

describe('signature', () => {
  function patch(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/me', {
      method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), env);
  }

  it('stores and clears the signature', async () => {
    const update = vi.spyOn(queries, 'updateUserSignature').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    expect((await patch({ signature: '-- \nMe' })).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'user-1', '-- \nMe');

    expect((await patch({ signature: null })).status).toBe(200);
    expect(update).toHaveBeenLastCalledWith(expect.anything(), 'user-1', null);
  });

  it('rejects invalid signatures', async () => {
    const update = vi.spyOn(queries, 'updateUserSignature').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');
    expect((await patch({ signature: 42 })).status).toBe(400);
    expect((await patch({ signature: 'x'.repeat(2001) })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});

describe('auto-reply settings', () => {
  const mailbox = {
    id: 'box-1', tenant_id: 'tenant-b', domain_id: 'domain', address: 'me@example.com',
    quota_bytes: 1000, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  };

  function allow(memberRole: 'owner' | 'member' | null = 'owner') {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue(memberRole as never);
    vi.spyOn(queries, 'getMailboxAutoReply').mockResolvedValue(null);
  }

  function getSettings() {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/auto-reply'), env);
  }

  function patchSettings(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/auto-reply', {
      method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    }), env);
  }

  it('returns defaults when nothing is configured', async () => {
    allow();
    vi.spyOn(queries, 'getMailboxAutoReply').mockResolvedValue(null);
    session('mailbox_owner', 'tenant-b');
    const response = await getSettings();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { enabled: false, subject: '', body: '' } });
  });

  it('saves settings for the mailbox owner', async () => {
    allow('owner');
    vi.spyOn(queries, 'getMailboxAutoReply').mockResolvedValue(null);
    const upsert = vi.spyOn(queries, 'upsertMailboxAutoReply').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-b');

    const response = await patchSettings({ enabled: true, subject: 'Out of office', body: 'Back tomorrow.' });
    expect(response.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      mailbox_id: 'box-1', enabled: 1, subject: 'Out of office', body: 'Back tomorrow.',
    }));
  });

  it('rejects a member, an enabled empty body and another tenant', async () => {
    allow('member');
    session('mailbox_owner', 'tenant-b');
    expect((await patchSettings({ enabled: true, body: 'x' })).status).toBe(403);

    allow('owner');
    session('mailbox_owner', 'tenant-b');
    expect((await patchSettings({ enabled: true, body: '   ' })).status).toBe(400);

    session('mailbox_member', 'tenant-a');
    expect((await getSettings()).status).toBe(403);
  });
});

describe('message headers', () => {
  const message = {
    id: 'message-1', tenant_id: 'tenant-b', r2_raw_key: 'tenants/tenant-b/messages/message-1/raw.eml',
    message_id_header: null, subject: 'hello', size_bytes: 10, parse_status: 'ready', created_at: '',
  };

  function headersRequest(get: ReturnType<typeof vi.fn>) {
    vi.spyOn(queries, 'getMessageDetails').mockResolvedValue({ message, addresses: [], attachments: [] } as never);
    return handleApiRequest(
      new Request('https://mail.example.com/api/v1/messages/message-1/headers'),
      { ...env, MAIL_STORAGE: { get } } as unknown as Env,
    );
  }

  it('returns the raw header block without the body', async () => {
    const getObject = vi.fn().mockResolvedValue({ text: async () => 'From: a@example.com\r\nSubject: hi\r\nX-Test: 1\r\n\r\nbody text' });
    session('mailbox_member', 'tenant-b');
    const response = await headersRequest(getObject);
    expect(response.status).toBe(200);
    const data = (await response.json()) as { data: { headers: string } };
    expect(data.data.headers).toContain('X-Test: 1');
    expect(data.data.headers).not.toContain('body text');
    expect(getObject).toHaveBeenCalledWith('tenants/tenant-b/messages/message-1/raw.eml');
  });

  it('denies another tenant', async () => {
    session('mailbox_member', 'tenant-a');
    expect((await headersRequest(vi.fn())).status).toBe(403);
  });
});

describe('labels and filters', () => {
  function call(path: string, method: string, body?: unknown) {
    return handleApiRequest(new Request(`https://mail.example.com${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
  }

  it('lists labels for a readable mailbox', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'listLabels').mockResolvedValue([
      { id: 'label-1', tenant_id: 'tenant-b', mailbox_id: 'box-1', name: '顧客', color: '#4f7cff', created_at: '', message_count: 2 },
    ] as never);
    session('mailbox_member', 'tenant-b');
    const response = await call('/api/v1/mailboxes/box-1/labels', 'GET');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { items: [{ id: 'label-1', name: '顧客', message_count: 2 }] } });
  });

  it('lets an owner create and delete a label', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listLabels').mockResolvedValue([] as never);
    const insert = vi.spyOn(queries, 'insertLabel').mockResolvedValue(undefined);
    const remove = vi.spyOn(queries, 'deleteLabel').mockResolvedValue(undefined);
    vi.spyOn(queries, 'findLabel').mockResolvedValue({ id: 'label-1' } as never);
    session('mailbox_member', 'tenant-b');

    const created = await call('/api/v1/mailboxes/box-1/labels', 'POST', { name: ' 顧客 ', color: '#2fa36b' });
    expect(created.status).toBe(201);
    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: '顧客', color: '#2fa36b', mailbox_id: 'box-1' }));

    expect((await call('/api/v1/mailboxes/box-1/labels/label-1', 'DELETE')).status).toBe(200);
    expect(remove).toHaveBeenCalledWith(expect.anything(), 'box-1', 'label-1', 'tenant-b');
  });

  it('does not let a plain member manage labels', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    session('mailbox_member', 'tenant-b');
    expect((await call('/api/v1/mailboxes/box-1/labels', 'POST', { name: 'x' })).status).toBe(403);
  });

  it('replaces the labels of one message after checking the mailbox', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'row-1', mailbox_id: 'box-1' } as never);
    vi.spyOn(queries, 'findLabel').mockImplementation(async (_db, _mailboxId, id) => ({ id } as never));
    const set = vi.spyOn(queries, 'setMessageLabels').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    const response = await call('/api/v1/mailboxes/box-1/messages/row-1/labels', 'PUT', { labelIds: ['label-1', 'label-1', 'label-2'] });
    expect(response.status).toBe(200);
    expect(set).toHaveBeenCalledWith(expect.anything(), 'row-1', ['label-1', 'label-2'], expect.any(String));
  });

  it('filters the message list by label', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'findLabel').mockResolvedValue({ id: 'label-1' } as never);
    const list = vi.spyOn(queries, 'listMailboxMessages').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-b');

    expect((await call('/api/v1/mailboxes/box-1/messages?label=label-1', 'GET')).status).toBe(200);
    expect(list).toHaveBeenCalledWith(expect.anything(), 'box-1', expect.objectContaining({ labelId: 'label-1' }));
  });

  it('creates and deletes an inbound filter for an owner', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findLabel').mockResolvedValue({ id: 'label-1' } as never);
    const insert = vi.spyOn(queries, 'insertMailFilter').mockResolvedValue(undefined);
    vi.spyOn(queries, 'listMailFilters').mockResolvedValue([{ id: 'filter-1' }] as never);
    const remove = vi.spyOn(queries, 'deleteMailFilter').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    const created = await call('/api/v1/mailboxes/box-1/filters', 'POST', {
      field: 'from', value: '@example.com', labelId: 'label-1', moveTo: 'archive', isStarred: true,
    });
    expect(created.status).toBe(201);
    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      field: 'from', value: '@example.com', label_id: 'label-1', move_to: 'archive', is_starred: 1,
    }));

    expect((await call('/api/v1/mailboxes/box-1/filters/filter-1', 'DELETE')).status).toBe(200);
    expect(remove).toHaveBeenCalledWith(expect.anything(), 'box-1', 'filter-1', 'tenant-b');
  });

  it('rejects a filter without any action', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    session('mailbox_member', 'tenant-b');
    expect((await call('/api/v1/mailboxes/box-1/filters', 'POST', { field: 'subject', value: 'hi' })).status).toBe(400);
  });
});

describe('raw message export', () => {
  function rawRequest(get: ReturnType<typeof vi.fn>) {
    const localEnv = { ...env, MAIL_STORAGE: { get } } as unknown as Env;
    return handleApiRequest(
      new Request('https://mail.example.com/api/v1/mailboxes/box-1/messages/row-1/raw'),
      localEnv,
    );
  }

  it('downloads the raw RFC 5322 message for a mailbox reader', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'row-1', mailbox_id: 'box-1', message_id: 'message-1' } as never);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({
      id: 'message-1', tenant_id: 'tenant-b', subject: '四半期のご報告', r2_raw_key: 'raw-key', size_bytes: 20,
    } as never);
    const get = vi.fn().mockResolvedValue({ body: 'Subject: hi\r\n\r\nbody', size: 20 });
    session('mailbox_member', 'tenant-b');

    const response = await rawRequest(get);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('message/rfc822');
    expect(response.headers.get('Content-Disposition')).toContain('.eml');
    expect(await response.text()).toContain('Subject: hi');
    expect(get).toHaveBeenCalledWith('raw-key');
  });

  it('denies another tenant', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    session('mailbox_member', 'tenant-a');
    expect((await rawRequest(vi.fn())).status).toBe(403);
  });

  it('returns 404 when the raw object is missing', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'row-1', mailbox_id: 'box-1', message_id: 'message-1' } as never);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'message-1', r2_raw_key: 'raw-key' } as never);
    session('mailbox_member', 'tenant-b');
    expect((await rawRequest(vi.fn().mockResolvedValue(null))).status).toBe(404);
  });
});

describe('filter editing', () => {
  const existing = {
    id: 'filter-1', tenant_id: 'tenant-b', mailbox_id: 'box-1', field: 'from', value: '@example.com',
    label_id: 'label-1', move_to: 'archive', is_starred: 0, is_read: 0, enabled: 1, created_at: '',
  };

  function patch(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/filters/filter-1', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), env);
  }

  it('updates conditions and disables a rule', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listMailFilters').mockResolvedValue([existing] as never);
    const update = vi.spyOn(queries, 'updateMailFilter').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    const response = await patch({ value: ' @new.example ', enabled: false });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'box-1', 'filter-1', 'tenant-b', {
      value: '@new.example', enabled: 0,
    });
  });

  it('rejects removing the last action', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listMailFilters').mockResolvedValue([{ ...existing, move_to: null }] as never);
    session('mailbox_member', 'tenant-b');
    expect((await patch({ labelId: null })).status).toBe(400);
  });

  it('does not let a member edit filters', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    session('mailbox_member', 'tenant-b');
    expect((await patch({ value: 'x' })).status).toBe(403);
  });

  it('returns 404 for a filter in another mailbox', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listMailFilters').mockResolvedValue([] as never);
    session('mailbox_member', 'tenant-b');
    expect((await patch({ value: 'x' })).status).toBe(404);
  });
});

describe('label editing', () => {
  function patchLabel(body: unknown) {
    return handleApiRequest(new Request('https://mail.example.com/api/v1/mailboxes/box-1/labels/label-1', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), env);
  }

  it('renames and recolors a label', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findLabel').mockResolvedValue({ id: 'label-1', name: '顧客' } as never);
    vi.spyOn(queries, 'listLabels').mockResolvedValue([
      { id: 'label-1', name: '顧客' },
      { id: 'label-2', name: '重要' },
    ] as never);
    const update = vi.spyOn(queries, 'updateLabel').mockResolvedValue(undefined);
    session('mailbox_member', 'tenant-b');

    const response = await patchLabel({ name: ' 取引先 ', color: '#d98324' });
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'box-1', 'label-1', 'tenant-b', {
      name: '取引先', color: '#d98324',
    });
  });

  it('rejects a duplicate name and invalid colors', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findLabel').mockResolvedValue({ id: 'label-1', name: '顧客' } as never);
    vi.spyOn(queries, 'listLabels').mockResolvedValue([
      { id: 'label-1', name: '顧客' },
      { id: 'label-2', name: '重要' },
    ] as never);
    session('mailbox_member', 'tenant-b');

    expect((await patchLabel({ name: '重要' })).status).toBe(400);
    expect((await patchLabel({ color: 'red' })).status).toBe(400);
  });

  it('does not let a member rename labels', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('member');
    session('mailbox_member', 'tenant-b');
    expect((await patchLabel({ name: 'x' })).status).toBe(403);
  });
});
