import { afterEach, describe, expect, it, vi } from 'vitest';
import { queries } from '@mivra/database';
import { StorageKeys } from '@mivra/storage';
import { handleApiRequest, type Env } from './routes.js';
import { requireAuth } from './middleware/auth.js';

vi.mock('./middleware/auth.js', () => ({
  requireAuth: vi.fn().mockResolvedValue({ userId: 'user', role: 'mailbox_owner', tenantId: 'tenant' }),
}));

afterEach(() => vi.restoreAllMocks());

function setup() {
  vi.mocked(requireAuth).mockResolvedValue({
    userId: 'user', email: 'user@example.com', role: 'mailbox_owner', tenantId: 'tenant', issuedAt: 0, expiresAt: 9999999999,
  });
  vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
  vi.spyOn(queries, 'findMailboxById').mockResolvedValue({
    id: 'mailbox', tenant_id: 'tenant', domain_id: 'domain', address: 'sender@example.com',
    quota_bytes: 1000, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  });
  const insert = vi.spyOn(queries, 'insertSendJob').mockResolvedValue(undefined);
  const countSends = vi.spyOn(queries, 'countSendJobsSince').mockResolvedValue(0);
  vi.spyOn(queries, 'findTenantById').mockResolvedValue({ id: 'tenant', status: 'active' } as never);
  vi.spyOn(queries, 'findUserById').mockResolvedValue({ id: 'user', name: 'Sender Name' } as never);
  const insertMessage = vi.spyOn(queries, 'insertMessage').mockResolvedValue(undefined);
  const insertAddress = vi.spyOn(queries, 'insertMessageAddress').mockResolvedValue(undefined);
  const insertMailboxMessage = vi.spyOn(queries, 'insertMailboxMessage').mockResolvedValue(undefined);
  vi.spyOn(queries, 'setSendJobSentMessage').mockResolvedValue(undefined);
  const increment = vi.spyOn(queries, 'incrementMailboxUsedBytes').mockResolvedValue(undefined);
  const put = vi.fn().mockResolvedValue({ key: 'stored' });
  const send = vi.fn().mockResolvedValue(undefined);
  const env = {
    DB: {}, MAIL_STORAGE: { put }, SEND_QUEUE: { send }, COOKIE_NAME: 'session',
  } as unknown as Env;
  const request = (body: unknown) => new Request('https://example.com/api/v1/messages/send', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  });
  return { env, request, insert, put, send, insertMessage, insertAddress, insertMailboxMessage, increment, countSends };
}

describe('send endpoint MIME persistence', () => {
  it('stores the MIME under the tenant key before inserting and enqueueing the job', async () => {
    const { env, request, insert, put, send } = setup();
    const raw = 'From: sender@example.com\r\nTo: user@example.com\r\n\r\nhello';
    const response = await handleApiRequest(request({ mailboxId: 'mailbox', raw }), env);
    expect(response.status).toBe(202);
    const job = insert.mock.calls[0][1];
    expect(put).toHaveBeenCalledWith(`tenants/tenant/outbound/${job.id}/raw.eml`, raw, {
      httpMetadata: { contentType: 'message/rfc822' }, customMetadata: undefined, sha256: undefined,
    });
    expect(send.mock.calls[0][0]).toMatchObject({ sendJobId: job.id, tenantId: 'tenant', mailboxId: 'mailbox' });
    expect(send.mock.calls[0][1]).toEqual({ delaySeconds: 10 });
    expect(((await response.clone().json()) as { data: { undoSeconds: number } }).data.undoSeconds).toBe(10);
    expect(put.mock.invocationCallOrder[0]).toBeLessThan(insert.mock.invocationCallOrder[0]);
    expect(insert.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
  });

  it('schedules a send without enqueueing it', async () => {
    const { env, request, insert, send } = setup();
    const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const response = await handleApiRequest(request({
      mailboxId: 'mailbox', to: ['user@example.com'], subject: 'later', text: 'hello', scheduledAt,
    }), env);
    expect(response.status).toBe(202);
    expect(insert.mock.calls[0][1]).toMatchObject({ status: 'queued', scheduled_at: scheduledAt, enqueued_at: null });
    expect(send).not.toHaveBeenCalled();
    const data = ((await response.json()) as { data: { status: string; scheduledAt: string; undoSeconds?: number } }).data;
    expect(data.status).toBe('scheduled');
    expect(data.scheduledAt).toBe(scheduledAt);
    expect(data.undoSeconds).toBeUndefined();
  });

  it('rejects a scheduledAt in the past', async () => {
    const { env, request, insert, send } = setup();
    const response = await handleApiRequest(request({
      mailboxId: 'mailbox', to: ['user@example.com'], text: 'hello',
      scheduledAt: new Date(Date.now() - 1000).toISOString(),
    }), env);
    expect(response.status).toBe(400);
    expect(insert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('puts the sender profile name in the From header', async () => {
    const { env, request, put } = setup();
    const response = await handleApiRequest(request({ mailboxId: 'mailbox', to: ['user@example.com'], subject: 'hi', text: 'body' }), env);
    expect(response.status).toBe(202);
    const raw = put.mock.calls[0][1] as string;
    expect(raw).toContain('From: "Sender Name" <sender@example.com>');
  });

  it('does not create or enqueue a job when R2 persistence fails', async () => {
    const { env, request, insert, put, send } = setup();
    put.mockRejectedValue(new Error('R2 unavailable'));
    const response = await handleApiRequest(request({ mailboxId: 'mailbox', to: ['user@example.com'], text: 'hello' }), env);
    expect(response.status).toBe(500);
    expect(insert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects header injection without persisting or queueing', async () => {
    const { env, request, insert, put, send } = setup();
    const response = await handleApiRequest(request({ mailboxId: 'mailbox', to: ['user@example.com'], subject: 'test\r\nBcc: bad@example.com' }), env);
    expect(response.status, await response.text()).toBe(400);
    expect(put).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses to send when the mailbox storage is full', async () => {
    const { env, request, insert, put, send } = setup();
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue({
      id: 'mailbox', tenant_id: 'tenant', domain_id: 'domain', address: 'sender@example.com',
      quota_bytes: 1000, used_bytes: 1000, status: 'active', created_at: '', updated_at: '',
    });
    const response = await handleApiRequest(request({ mailboxId: 'mailbox', to: ['user@example.com'], text: 'hello' }), env);
    expect(response.status).toBe(403);
    expect(insert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('marks the persisted job failed if queue submission fails', async () => {
    const { env, request, insert, send } = setup();
    const update = vi.spyOn(queries, 'updateSendJobStatus').mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    send.mockRejectedValue(new Error('Queue unavailable'));
    const response = await handleApiRequest(request({ mailboxId: 'mailbox', to: ['user@example.com'], text: 'hello' }), env);
    expect(response.status).toBe(500);
    expect(update).toHaveBeenCalledWith(env.DB, insert.mock.calls[0][1].id, 'failed', null, 'Queue unavailable');
  });
});

describe('sent folder copy', () => {
  const mail = { mailboxId: 'mailbox', to: ['a@example.com'], cc: ['b@example.com'], subject: 'hi', text: 'hello' };

  it('stores the sent message in the mailbox Sent folder', async () => {
    const { env, request, insertMessage, insertAddress, insertMailboxMessage, increment } = setup();
    const response = await handleApiRequest(request(mail), env);
    expect(response.status).toBe(202);

    expect(insertMessage).toHaveBeenCalledOnce();
    const stored = insertMessage.mock.calls[0][1];
    expect(stored).toMatchObject({ tenant_id: 'tenant', subject: 'hi', parse_status: 'ready' });
    // The generated Message-ID is kept on the sent copy for threading.
    expect(stored.message_id_header).toMatch(/^<.+@example\.com>$/);

    const addressTypes = insertAddress.mock.calls.map(call => call[1].type);
    expect(addressTypes).toEqual(['from', 'to', 'cc']);
    expect(insertMailboxMessage.mock.calls[0][1]).toMatchObject({
      mailbox_id: 'mailbox', message_id: stored.id, folder: 'sent', is_read: 1,
    });
    expect(increment).toHaveBeenCalledWith(expect.anything(), 'mailbox', stored.size_bytes);
  });

  it('does not fail the send when the Sent copy cannot be written', async () => {
    const { env, request, insertMessage } = setup();
    insertMessage.mockRejectedValue(new Error('d1 down'));
    const response = await handleApiRequest(request(mail), env);
    expect(response.status).toBe(202);
  });

  it('stores the HTML body of the Sent copy so it can be read back', async () => {
    const { env, request, insertMessage, put } = setup();
    const response = await handleApiRequest(request({ ...mail, html: '<p>hi <strong>there</strong></p>' }), env);
    expect(response.status).toBe(202);

    const messageId = insertMessage.mock.calls[0][1].id;
    expect(put).toHaveBeenCalledWith(
      StorageKeys.messageBodyHtml('tenant', messageId),
      '<p>hi <strong>there</strong></p>',
      { httpMetadata: { contentType: 'text/html; charset=utf-8' }, customMetadata: undefined, sha256: undefined },
    );
  });
});

describe('draft cleanup on send', () => {
  it('deletes the draft that was sent', async () => {
    const { env, request, insertMessage, insertAddress, insertMailboxMessage, increment } = setup();
    vi.spyOn(queries, 'findMailboxMessage').mockResolvedValue({ id: 'mm-draft', message_id: 'm-draft', folder: 'drafts' } as never);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'm-draft', tenant_id: 'tenant', size_bytes: 5 } as never);
    vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([] as never);
    const removePlacement = vi.spyOn(queries, 'deleteMailboxMessage').mockResolvedValue(undefined);
    vi.spyOn(queries, 'decrementMailboxUsedBytes').mockResolvedValue(undefined);
    vi.spyOn(queries, 'countMailboxMessagesForMessage').mockResolvedValue(0);
    vi.spyOn(queries, 'deleteMessage').mockResolvedValue(undefined);

    const response = await handleApiRequest(request({
      mailboxId: 'mailbox', to: ['a@example.com'], subject: 'hi', text: 'hello', draftMailboxMessageId: 'mm-draft',
    }), env);
    expect(response.status).toBe(202);
    expect(removePlacement).toHaveBeenCalledWith(expect.anything(), 'mm-draft');
    // The Sent copy still happens.
    expect(insertMessage).toHaveBeenCalled();
    expect(insertMailboxMessage).toHaveBeenCalled();
    expect(insertAddress).toHaveBeenCalled();
    expect(increment).toHaveBeenCalled();
  });
});

describe('sent copy with attachments', () => {
  it('stores each attachment and its row', async () => {
    const { env, request } = setup();
    const insertAttachment = vi.spyOn(queries, 'insertAttachment').mockResolvedValue(undefined);
    const response = await handleApiRequest(request({
      mailboxId: 'mailbox', to: ['a@example.com'], subject: 'hi', text: 'hello',
      attachments: [{ filename: 'a.txt', contentType: 'text/plain', data: btoa('abc') }],
    }), env);
    expect(response.status).toBe(202);
    expect(insertAttachment).toHaveBeenCalledOnce();
    expect(insertAttachment.mock.calls[0][1]).toMatchObject({
      filename: 'a.txt', content_type: 'text/plain', size_bytes: 3,
    });
  });
});

describe('send as alias', () => {
  it('accepts the mailbox address itself as from', async () => {
    const { env, request, put } = setup();
    vi.spyOn(queries, 'listAliasesForMailbox').mockResolvedValue([]);
    const response = await handleApiRequest(request({
      mailboxId: 'mailbox', from: 'sender@example.com', to: ['a@example.com'], subject: 'hi', text: 'hello',
    }), env);
    expect(response.status).toBe(202);
    expect(String(put.mock.calls[0][1])).toContain('<sender@example.com>');
  });

  it('accepts an alias of the mailbox as from', async () => {
    const { env, request, put, insertAddress } = setup();
    vi.spyOn(queries, 'listAliasesForMailbox').mockResolvedValue([
      { id: 'alias-1', tenant_id: 'tenant', source_address: 'info@example.com', mailbox_id: 'mailbox', created_at: '' },
    ]);
    const response = await handleApiRequest(request({
      mailboxId: 'mailbox', from: 'info@example.com', to: ['a@example.com'], subject: 'hi', text: 'hello',
    }), env);
    expect(response.status).toBe(202);
    expect(String(put.mock.calls[0][1])).toContain('<info@example.com>');
    expect(insertAddress.mock.calls[0][1]).toMatchObject({ type: 'from', address: 'info@example.com' });
  });

  it('rejects an address that is neither the mailbox nor its alias', async () => {
    const { env, request, put, insert } = setup();
    vi.spyOn(queries, 'listAliasesForMailbox').mockResolvedValue([]);
    const response = await handleApiRequest(request({
      mailboxId: 'mailbox', from: 'other@example.com', to: ['a@example.com'], subject: 'hi', text: 'hello',
    }), env);
    expect(response.status).toBe(403);
    expect(put).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('lists aliases for the mailbox', async () => {
    const { env } = setup();
    vi.spyOn(queries, 'listAliasesForMailbox').mockResolvedValue([
      { id: 'alias-1', tenant_id: 'tenant', source_address: 'info@example.com', mailbox_id: 'mailbox', created_at: '' },
    ]);
    const response = await handleApiRequest(new Request('https://example.com/api/v1/mailboxes/mailbox/aliases'), env);
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { source_address: string }[] };
    expect(body.data.map((a) => a.source_address)).toEqual(['info@example.com']);
  });
});

describe('send rate limit', () => {
  it('rejects the 101st send within an hour', async () => {
    const { env, request, countSends, insert } = setup();
    countSends.mockResolvedValue(100);
    const response = await handleApiRequest(request({ mailboxId: 'mailbox', to: ['a@example.com'], subject: 'hi', text: 'hello' }), env);
    expect(response.status).toBe(429);
    expect(insert).not.toHaveBeenCalled();
  });

  it('allows a send below the limit', async () => {
    const { env, request, countSends } = setup();
    countSends.mockResolvedValue(99);
    expect((await handleApiRequest(request({ mailboxId: 'mailbox', to: ['a@example.com'], subject: 'hi', text: 'hello' }), env)).status).toBe(202);
  });
});

describe('status enforcement on send', () => {
  const mail = { mailboxId: 'mailbox', to: ['a@example.com'], subject: 'hi', text: 'hello' };

  it('rejects a disabled mailbox', async () => {
    const { env, request } = setup();
    vi.mocked(queries.findMailboxById).mockResolvedValue({
      id: 'mailbox', tenant_id: 'tenant', domain_id: 'domain', address: 'sender@example.com',
      quota_bytes: 1000, used_bytes: 0, status: 'disabled', created_at: '', updated_at: '',
    } as never);
    expect((await handleApiRequest(request(mail), env)).status).toBe(403);
  });

  it('rejects a suspended tenant', async () => {
    const { env, request } = setup();
    vi.mocked(queries.findTenantById).mockResolvedValue({ id: 'tenant', status: 'suspended' } as never);
    expect((await handleApiRequest(request(mail), env)).status).toBe(403);
  });
});

describe('sent copy threading headers', () => {
  it('stores In-Reply-To on the sent copy', async () => {
    const { env, request, insertMessage } = setup();
    await handleApiRequest(request({
      mailboxId: 'mailbox', to: ['a@example.com'], subject: 'Re: hi', text: 'hello',
      inReplyTo: '<orig@example.com>',
    }), env);
    expect(insertMessage.mock.calls[0][1]).toMatchObject({
      in_reply_to: '<orig@example.com>', references_header: '<orig@example.com>',
    });
  });
});

describe('undo send', () => {
  function cancelRequest(env: Env) {
    return handleApiRequest(new Request('https://example.com/api/v1/messages/send/job-1/cancel', { method: 'POST' }), env);
  }

  it('cancels a queued job and removes the sent copy and outbound object', async () => {
    const { env } = setup();
    vi.spyOn(queries, 'findSendJobById').mockResolvedValue({
      id: 'job-1', tenant_id: 'tenant', mailbox_id: 'mailbox', status: 'queued', sent_message_id: 'm-1',
    } as never);
    vi.spyOn(queries, 'findMailboxMessageByMessage').mockResolvedValue({ id: 'mm-1', message_id: 'm-1' } as never);
    vi.spyOn(queries, 'countMailboxMessagesForMessage').mockResolvedValue(0);
    vi.spyOn(queries, 'findMessageById').mockResolvedValue({ id: 'm-1', tenant_id: 'tenant', size_bytes: 10 } as never);
    vi.spyOn(queries, 'findMessageAttachments').mockResolvedValue([] as never);
    const deletePlacement = vi.spyOn(queries, 'deleteMailboxMessage').mockResolvedValue(undefined);
    const decrement = vi.spyOn(queries, 'decrementMailboxUsedBytes').mockResolvedValue(undefined);
    const deleteMessage = vi.spyOn(queries, 'deleteMessage').mockResolvedValue(undefined);
    const deleteJob = vi.spyOn(queries, 'deleteSendJob').mockResolvedValue(undefined);
    const r2delete = vi.fn().mockResolvedValue(undefined);

    const response = await cancelRequest({ ...env, MAIL_STORAGE: { put: vi.fn(), delete: r2delete } } as unknown as Env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { sendJobId: 'job-1', cancelled: true } });
    expect(deletePlacement).toHaveBeenCalledWith(expect.anything(), 'mm-1');
    expect(decrement).toHaveBeenCalledWith(expect.anything(), 'mailbox', 10);
    expect(deleteMessage).toHaveBeenCalledWith(expect.anything(), 'tenant', 'm-1');
    expect(r2delete).toHaveBeenCalledWith('tenants/tenant/outbound/job-1/raw.eml');
    expect(deleteJob).toHaveBeenCalledWith(expect.anything(), 'job-1');
  });

  it('refuses a job that is already sending', async () => {
    const { env } = setup();
    vi.spyOn(queries, 'findSendJobById').mockResolvedValue({
      id: 'job-1', tenant_id: 'tenant', mailbox_id: 'mailbox', status: 'sending', sent_message_id: null,
    } as never);
    const deleteJob = vi.spyOn(queries, 'deleteSendJob').mockResolvedValue(undefined);

    const response = await cancelRequest(env);
    expect(response.status).toBe(400);
    expect(deleteJob).not.toHaveBeenCalled();
  });

  it('refuses another tenant', async () => {
    const { env } = setup();
    vi.mocked(requireAuth).mockResolvedValue({
      userId: 'user', email: 'user@example.com', role: 'mailbox_owner', tenantId: 'other', issuedAt: 0, expiresAt: 9999999999,
    });
    vi.spyOn(queries, 'findSendJobById').mockResolvedValue({
      id: 'job-1', tenant_id: 'tenant', mailbox_id: 'mailbox', status: 'queued', sent_message_id: null,
    } as never);

    expect((await cancelRequest(env)).status).toBe(403);
  });
});
