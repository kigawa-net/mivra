import { describe, it, expect, vi } from 'vitest';
import parser, { decodeMimeWords } from './index.js';
import type { Env } from './index.js';
import type { ReceiveQueueMessage } from '@mivra/domain';
import { queries } from '@mivra/database';

describe('mivra-parser Worker', () => {
  const mockCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

  it('should process queue message and extract body parts', async () => {
    const rawEml = 'Subject: Test Notification\r\nFrom: sys@example.com\r\n\r\nHello World Message Body';

    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          run: mockRun,
          all: vi.fn().mockResolvedValue({ results: [] }),
          first: vi.fn().mockResolvedValue(null),
        }),
      }),
    } as unknown as D1Database;

    const mockGet = vi.fn().mockResolvedValue({
      text: vi.fn().mockResolvedValue(rawEml),
    });
    const mockPut = vi.fn().mockResolvedValue({ key: 'sample' });
    const mockStorage = { get: mockGet, put: mockPut } as unknown as R2Bucket;

    const mockEnv: Env = {
      DB: mockDb,
      MAIL_STORAGE: mockStorage,
      ENVIRONMENT: 'test',
    };

    const ack = vi.fn();
    const retry = vi.fn();

    const batch = {
      queue: 'mivra-receive-queue',
      messages: [
        {
          id: 'msg-1',
          timestamp: new Date(),
          body: {
            messageId: '018f0000-0000-7000-8000-000000000001',
            tenantId: '018f0000-0000-7000-8000-000000000002',
            mailboxIds: ['018f0000-0000-7000-8000-000000000003'],
            r2RawKey: 'tenants/018f0000-0000-7000-8000-000000000002/messages/018f0000-0000-7000-8000-000000000001/raw.eml',
            receivedAt: new Date().toISOString(),
          } as ReceiveQueueMessage,
          ack,
          retry,
        },
      ],
      ackAll: vi.fn(),
      retryAll: vi.fn(),
    } as unknown as MessageBatch<ReceiveQueueMessage>;

    await parser.queue(batch, mockEnv, mockCtx);

    expect(mockGet).toHaveBeenCalledWith(
      'tenants/018f0000-0000-7000-8000-000000000002/messages/018f0000-0000-7000-8000-000000000001/raw.eml'
    );
    expect(mockPut).toHaveBeenCalledTimes(2); // body.txt and body.html
    expect(ack).toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });
});

describe('vacation auto-reply', () => {
  const mailboxId = '018f0000-0000-7000-8000-000000000003';
  const tenantId = '018f0000-0000-7000-8000-000000000002';
  const messageId = '018f0000-0000-7000-8000-000000000001';

  function setup(rawEml: string) {
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          run: mockRun,
          all: vi.fn().mockResolvedValue({ results: [] }),
          first: vi.fn().mockResolvedValue(null),
        }),
      }),
    } as unknown as D1Database;
    const mockPut = vi.fn().mockResolvedValue({ key: 'sample' });
    const mockGet = vi.fn().mockResolvedValue({ text: vi.fn().mockResolvedValue(rawEml) });
    const send = vi.fn().mockResolvedValue(undefined);
    const mockEnv: Env = {
      DB: mockDb,
      MAIL_STORAGE: { get: mockGet, put: mockPut } as unknown as R2Bucket,
      SEND_QUEUE: { send } as unknown as Queue<never>,
      ENVIRONMENT: 'test',
    };
    return { mockEnv, mockPut, send };
  }

  function batch() {
    const ack = vi.fn();
    return {
      ack,
      value: {
        queue: 'mivra-receive-queue',
        messages: [{
          id: 'msg-1',
          timestamp: new Date(),
          body: { messageId, tenantId, mailboxIds: [mailboxId], r2RawKey: 'raw', receivedAt: new Date().toISOString() } as ReceiveQueueMessage,
          ack,
          retry: vi.fn(),
        }],
        ackAll: vi.fn(),
        retryAll: vi.fn(),
      } as unknown as MessageBatch<ReceiveQueueMessage>,
    };
  }

  it('queues an auto-reply for an active mailbox and records the sender', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue({ id: mailboxId, tenant_id: tenantId, address: 'me@example.com', status: 'active' } as never);
    vi.spyOn(queries, 'getMailboxAutoReply').mockResolvedValue({ mailbox_id: mailboxId, enabled: 1, subject: null, body: 'Out of office', updated_at: '' } as never);
    vi.spyOn(queries, 'findTenantById').mockResolvedValue({ id: tenantId, status: 'active' } as never);
    vi.spyOn(queries, 'hasRecentAutoReply').mockResolvedValue(false);
    const insertJob = vi.spyOn(queries, 'insertSendJob').mockResolvedValue(undefined);
    const record = vi.spyOn(queries, 'recordAutoReply').mockResolvedValue(undefined);
    const insertMessage = vi.spyOn(queries, 'insertMessage').mockResolvedValue(undefined);
    const insertAddress = vi.spyOn(queries, 'insertMessageAddress').mockResolvedValue(undefined);
    const insertPlacement = vi.spyOn(queries, 'insertMailboxMessage').mockResolvedValue(undefined);
    const increment = vi.spyOn(queries, 'incrementMailboxUsedBytes').mockResolvedValue(undefined);

    const { mockEnv, mockPut, send } = setup('From: Alice <alice@example.com>\r\nSubject: Hello\r\n\r\nbody');
    const b = batch();
    await parser.queue(b.value, mockEnv, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);

    expect(insertJob).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ tenantId, mailboxId }));
    expect(mockPut).toHaveBeenCalledWith(expect.stringContaining('/outbound/'), expect.stringContaining('Auto-Submitted: auto-replied'), expect.anything());
    expect(record).toHaveBeenCalledWith(expect.anything(), mailboxId, 'alice@example.com', expect.any(String));
    // The auto-reply is also stored in Sent.
    expect(insertMessage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      tenant_id: tenantId, subject: 'Re: Hello', parse_status: 'ready',
    }));
    expect(insertAddress.mock.calls.map((call) => call[1].type).slice(-2)).toEqual(['from', 'to']);
    expect(insertPlacement).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ folder: 'sent' }));
    expect(increment).toHaveBeenCalled();
    expect(b.ack).toHaveBeenCalled();
  });

  it('does not answer automated mail or its own address', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue({ id: mailboxId, tenant_id: tenantId, address: 'me@example.com', status: 'active' } as never);
    vi.spyOn(queries, 'getMailboxAutoReply').mockResolvedValue({ mailbox_id: mailboxId, enabled: 1, subject: null, body: 'Out of office', updated_at: '' } as never);
    vi.spyOn(queries, 'findTenantById').mockResolvedValue({ id: tenantId, status: 'active' } as never);
    vi.spyOn(queries, 'hasRecentAutoReply').mockResolvedValue(false);
    vi.spyOn(queries, 'insertSendJob').mockResolvedValue(undefined);

    const automated = setup('From: Alice <alice@example.com>\r\nAuto-Submitted: auto-replied\r\n\r\nbody');
    const b1 = batch();
    await parser.queue(b1.value, automated.mockEnv, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);
    expect(automated.send).not.toHaveBeenCalled();

    const self = setup('From: me@example.com\r\nSubject: hello\r\n\r\nbody');
    const b2 = batch();
    await parser.queue(b2.value, self.mockEnv, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);
    expect(self.send).not.toHaveBeenCalled();
  });
});

describe('decodeMimeWords', () => {
  it('decodes ISO-2022-JP base64', () => {
    expect(decodeMimeWords('=?ISO-2022-JP?B?GyRCRnxLXDhsGyhC?=')).toBe('日本語');
  });

  it('decodes UTF-8 base64 and Q encoding', () => {
    expect(decodeMimeWords('=?UTF-8?B?44GT44KT44Gr44Gh44Gv?=')).toBe('こんにちは');
    expect(decodeMimeWords('=?UTF-8?Q?Hello_World?=')).toBe('Hello World');
  });

  it('joins adjacent encoded-words and leaves plain text alone', () => {
    expect(decodeMimeWords('=?UTF-8?B?5pel5pys?= =?UTF-8?B?6Kqe?=')).toBe('日本語');
    expect(decodeMimeWords('Plain subject')).toBe('Plain subject');
    expect(decodeMimeWords(null)).toBeNull();
  });

  it('leaves malformed encoded-words unchanged', () => {
    expect(decodeMimeWords('=?NO-SUCH?B?AAA?=')).toBe('=?NO-SUCH?B?AAA?=');
  });
});

describe('inbound filters', () => {
  it('applies a matching rule and skips a non-matching one', async () => {
    const rawEml = 'Subject: Invoice 42\r\nFrom: Billing <billing@example.com>\r\n\r\nbody';
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          run: vi.fn().mockResolvedValue({ success: true }),
          all: vi.fn().mockResolvedValue({ results: [] }),
          first: vi.fn().mockResolvedValue(null),
        }),
      }),
    } as unknown as D1Database;
    const mockStorage = {
      get: vi.fn().mockResolvedValue({ text: vi.fn().mockResolvedValue(rawEml) }),
      put: vi.fn().mockResolvedValue({ key: 'sample' }),
    } as unknown as R2Bucket;
    const env = { DB: mockDb, MAIL_STORAGE: mockStorage, ENVIRONMENT: 'test' } as Env;

    vi.spyOn(queries, 'listEnabledMailFilters').mockResolvedValue([
      { id: 'f1', mailbox_id: 'mbx', field: 'from', value: '@example.com', label_id: 'label-1', move_to: 'archive', is_starred: 1, is_read: 0, enabled: 1 },
      { id: 'f2', mailbox_id: 'mbx', field: 'subject', value: 'nope', label_id: 'label-2', move_to: null, is_starred: 0, is_read: 0, enabled: 1 },
    ] as never);
    vi.spyOn(queries, 'findMailboxMessageByMessage').mockResolvedValue({ id: 'row-1' } as never);
    const addLabel = vi.spyOn(queries, 'addMessageLabel').mockResolvedValue(undefined);
    const update = vi.spyOn(queries, 'updateMailboxMessage').mockResolvedValue(undefined);

    const ack = vi.fn();
    const retry = vi.fn();
    const batch = {
      messages: [{
        id: 'msg-1', timestamp: new Date(),
        body: { messageId: 'm1', tenantId: 't1', mailboxIds: ['mbx'], r2RawKey: 'raw.eml', receivedAt: new Date().toISOString() } as ReceiveQueueMessage,
        ack, retry,
      }],
      ackAll: vi.fn(), retryAll: vi.fn(),
    } as unknown as MessageBatch<ReceiveQueueMessage>;

    await parser.queue(batch, env, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);

    expect(ack).toHaveBeenCalled();
    expect(addLabel).toHaveBeenCalledWith(expect.anything(), 'row-1', 'label-1', expect.any(String));
    expect(addLabel).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'row-1', { folder: 'archive', is_starred: true });
  });
});
