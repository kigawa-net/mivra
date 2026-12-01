import { describe, it, expect, vi } from 'vitest';
import receiver from './index.js';
import type { Env } from './index.js';
import { queries } from '@mivra/database';

describe('mivra-receiver Worker', () => {
  const mockCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

  it('should reject email if recipient mailbox is not found', async () => {
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({ first: vi.fn().mockResolvedValue(null) }),
      }),
    } as unknown as D1Database;

    const mockEnv: Env = {
      DB: mockDb,
      MAIL_STORAGE: {} as R2Bucket,
      RECEIVE_QUEUE: { send: vi.fn() } as unknown as Queue,
      ENVIRONMENT: 'test',
    };

    const setReject = vi.fn();
    const mockEmailMsg = {
      from: 'sender@external.com',
      to: 'unknown@example.com',
      headers: new Headers(),
      raw: new Response('From: a@example.com\r\n\r\nbody').body as ReadableStream,
      rawSize: 1024,
      setReject,
    } as unknown as ForwardableEmailMessage;

    await receiver.email(mockEmailMsg, mockEnv, mockCtx);

    expect(setReject).toHaveBeenCalledWith(expect.stringContaining('Recipient address not found'));
  });

  it('should store raw email and enqueue parse job for valid recipient', async () => {
    const mailbox = {
      id: '018f0000-0000-7000-8000-000000000001',
      tenant_id: '018f0000-0000-7000-8000-000000000002',
      address: 'user@example.com',
      quota_bytes: 10000000,
      used_bytes: 0,
      status: 'active',
    };

    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(mailbox),
          run: vi.fn().mockResolvedValue({ success: true }),
        }),
      }),
    } as unknown as D1Database;

    const mockPut = vi.fn().mockResolvedValue({ key: 'test-key' });
    const mockStorage = { put: mockPut } as unknown as R2Bucket;

    const mockSend = vi.fn().mockResolvedValue(undefined);
    const mockQueue = { send: mockSend } as unknown as Queue;

    const mockEnv: Env = {
      DB: mockDb,
      MAIL_STORAGE: mockStorage,
      RECEIVE_QUEUE: mockQueue,
      ENVIRONMENT: 'test',
    };

    const headers = new Headers();
    headers.set('subject', 'Hello Mivra');
    headers.set('message-id', '<test@external.com>');

    const mockEmailMsg = {
      from: 'sender@external.com',
      to: 'User <user@example.com>',
      headers,
      raw: new Response('From: a@example.com\r\n\r\nbody').body as ReadableStream,
      rawSize: 2048,
      setReject: vi.fn(),
    } as unknown as ForwardableEmailMessage;

    await receiver.email(mockEmailMsg, mockEnv, mockCtx);

    expect(mockPut).toHaveBeenCalledWith(
      expect.stringContaining('tenants/018f0000-0000-7000-8000-000000000002/messages/'),
      expect.anything(),
      expect.objectContaining({
        httpMetadata: { contentType: 'message/rfc822' },
        customMetadata: expect.objectContaining({
          from: 'sender@external.com',
          to: 'User <user@example.com>',
        }),
      })
    );

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: mailbox.tenant_id,
        mailboxIds: [mailbox.id],
      })
    );
  });

  it('should reject email for a disabled mailbox', async () => {
    const mailbox = {
      id: '018f0000-0000-7000-8000-000000000001',
      tenant_id: '018f0000-0000-7000-8000-000000000002',
      address: 'user@example.com',
      quota_bytes: 10000000,
      used_bytes: 0,
      status: 'disabled',
    };
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({ first: vi.fn().mockResolvedValue(mailbox), run: vi.fn() }),
      }),
    } as unknown as D1Database;
    const mockEnv: Env = {
      DB: mockDb, MAIL_STORAGE: {} as R2Bucket,
      RECEIVE_QUEUE: { send: vi.fn() } as unknown as Queue, ENVIRONMENT: 'test',
    };
    const setReject = vi.fn();
    const email = {
      from: 'sender@external.com', to: 'user@example.com', headers: new Headers(),
      raw: new Response('From: a@example.com\r\n\r\nbody').body as ReadableStream,
      rawSize: 1024, setReject,
    } as unknown as ForwardableEmailMessage;

    await receiver.email(email, mockEnv, mockCtx);
    expect(setReject).toHaveBeenCalledWith(expect.stringContaining('mailbox is disabled'));
  });

  it('should reject email for a suspended tenant', async () => {
    const mailbox = {
      id: '018f0000-0000-7000-8000-000000000001',
      tenant_id: '018f0000-0000-7000-8000-000000000002',
      address: 'user@example.com',
      quota_bytes: 10000000,
      used_bytes: 0,
      status: 'active',
    };
    const first = vi.fn()
      .mockResolvedValueOnce(mailbox)
      .mockResolvedValueOnce({ id: mailbox.tenant_id, status: 'suspended' });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ first, run: vi.fn() }) }),
    } as unknown as D1Database;
    const mockEnv: Env = {
      DB: mockDb, MAIL_STORAGE: {} as R2Bucket,
      RECEIVE_QUEUE: { send: vi.fn() } as unknown as Queue, ENVIRONMENT: 'test',
    };
    const setReject = vi.fn();
    const email = {
      from: 'sender@external.com', to: 'user@example.com', headers: new Headers(),
      raw: new Response('From: a@example.com\r\n\r\nbody').body as ReadableStream,
      rawSize: 1024, setReject,
    } as unknown as ForwardableEmailMessage;

    await receiver.email(email, mockEnv, mockCtx);
    expect(setReject).toHaveBeenCalledWith(expect.stringContaining('tenant is not active'));
  });

  it('keeps threading headers from the incoming message', async () => {
    const mailbox = {
      id: '018f0000-0000-7000-8000-000000000001',
      tenant_id: '018f0000-0000-7000-8000-000000000002',
      address: 'user@example.com',
      quota_bytes: 10000000,
      used_bytes: 0,
      status: 'active',
    };
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValueOnce(mailbox).mockResolvedValueOnce({ id: mailbox.tenant_id, status: 'active' }),
          run: vi.fn().mockResolvedValue({ success: true }),
        }),
      }),
    } as unknown as D1Database;
    const mockEnv: Env = {
      DB: mockDb,
      MAIL_STORAGE: { put: vi.fn().mockResolvedValue({ key: 'k' }) } as unknown as R2Bucket,
      RECEIVE_QUEUE: { send: vi.fn() } as unknown as Queue,
      ENVIRONMENT: 'test',
    };
    const insert = vi.spyOn(queries, 'insertMessage').mockResolvedValue(undefined);
    const headers = new Headers({
      'message-id': '<m-1@example.com>',
      'in-reply-to': '<m-0@example.com>',
      references: '<m-0@example.com>',
    });
    const email = {
      from: 'sender@external.com', to: 'user@example.com', headers,
      raw: new Response('From: a@example.com\r\n\r\nbody').body as ReadableStream,
      rawSize: 1024, setReject: vi.fn(),
    } as unknown as ForwardableEmailMessage;

    await receiver.email(email, mockEnv, mockCtx);

    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      message_id_header: '<m-1@example.com>',
      in_reply_to: '<m-0@example.com>',
      references_header: '<m-0@example.com>',
    }));
  });
});
