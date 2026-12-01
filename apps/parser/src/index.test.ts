import { describe, it, expect, vi } from 'vitest';
import parser, { decodeMimeWords } from './index.js';
import type { Env } from './index.js';
import type { ReceiveQueueMessage } from '@mivra/domain';

describe('mivra-parser Worker', () => {
  const mockCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

  it('should process queue message and extract body parts', async () => {
    const rawEml = 'Subject: Test Notification\r\nFrom: sys@example.com\r\n\r\nHello World Message Body';

    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({ run: mockRun }),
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
