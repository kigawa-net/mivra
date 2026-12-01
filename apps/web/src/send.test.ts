import { afterEach, describe, expect, it, vi } from 'vitest';
import { queries } from '@mivra/database';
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
  const put = vi.fn().mockResolvedValue({ key: 'stored' });
  const send = vi.fn().mockResolvedValue(undefined);
  const env = {
    DB: {}, MAIL_STORAGE: { put }, SEND_QUEUE: { send }, COOKIE_NAME: 'session',
  } as unknown as Env;
  const request = (body: unknown) => new Request('https://example.com/api/v1/messages/send', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  });
  return { env, request, insert, put, send };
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
    expect(put.mock.invocationCallOrder[0]).toBeLessThan(insert.mock.invocationCallOrder[0]);
    expect(insert.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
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
