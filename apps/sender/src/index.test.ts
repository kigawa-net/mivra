import { afterEach, describe, it, expect, vi } from 'vitest';
import sender from './index.js';
import type { Env } from './index.js';
import type { SendQueueMessage } from '@mivra/domain';
import { queries } from '@mivra/database';

describe('mivra-sender Worker', () => {
  // `message.sent` is delivered under waitUntil; collect it so tests can await it.
  const pending: Promise<unknown>[] = [];
  const mockCtx = {
    waitUntil: vi.fn((promise: Promise<unknown>) => { pending.push(promise); }),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;
  async function settle() {
    while (pending.length > 0) await Promise.all(pending.splice(0));
  }
  afterEach(async () => {
    await settle();
    pending.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('should process outbound send job and record delivery event', async () => {
    const sendJob = {
      id: '018f0000-0000-7000-8000-000000000001',
      tenant_id: '018f0000-0000-7000-8000-000000000002',
      mailbox_id: '018f0000-0000-7000-8000-000000000003',
      status: 'queued',
    };

    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(sendJob),
          run: mockRun,
        }),
      }),
    } as unknown as D1Database;

    const mockEnv: Env = {
      DB: mockDb,
      MAIL_STORAGE: {} as R2Bucket,
      SEND_QUEUE: { send: vi.fn() } as never,
      ENVIRONMENT: 'test',
      AWS_REGION: 'us-east-1',
    };

    const ack = vi.fn();
    const retry = vi.fn();

    const batch = {
      queue: 'mivra-send-queue',
      messages: [
        {
          id: 'send-msg-1',
          timestamp: new Date(),
          body: {
            sendJobId: sendJob.id,
            tenantId: sendJob.tenant_id,
            mailboxId: sendJob.mailbox_id,
            queuedAt: new Date().toISOString(),
          } as SendQueueMessage,
          ack,
          retry,
        },
      ],
      ackAll: vi.fn(),
      retryAll: vi.fn(),
    } as unknown as MessageBatch<SendQueueMessage>;

    await sender.queue(batch, mockEnv, mockCtx);

    expect(mockRun).toHaveBeenCalled();
    expect(ack).toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });

  it('fires a message.sent webhook after SES accepts the send', async () => {
    const sendJob = {
      id: '018f0000-0000-7000-8000-000000000001',
      tenant_id: '018f0000-0000-7000-8000-000000000002',
      mailbox_id: '018f0000-0000-7000-8000-000000000003',
      sent_message_id: 'msg-9',
      status: 'queued',
    };

    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(sendJob),
          run: mockRun,
        }),
      }),
    } as unknown as D1Database;

    const mockEnv: Env = {
      DB: mockDb,
      MAIL_STORAGE: {} as R2Bucket,
      SEND_QUEUE: { send: vi.fn() } as never,
      ENVIRONMENT: 'test',
      PUBLIC_BASE_URL: 'https://mivra.example.com',
      AWS_REGION: 'ap-northeast-1',
    };

    vi.spyOn(queries, 'findMailboxById')
      .mockResolvedValue({ id: sendJob.mailbox_id, address: 'team@example.com' } as never);
    vi.spyOn(queries, 'getSendJobMessageContext')
      .mockResolvedValue({ subject: '\u8acb\u6c42\u66f8', to: ['bob@example.com'] });
    vi.spyOn(queries, 'listEnabledWorkflowSubscriptionsForMailbox').mockResolvedValue([{
      id: 'w-1', tenant_id: sendJob.tenant_id, mailbox_id: sendJob.mailbox_id,
      url: 'https://n8n.example.com/hook', secret: null, events: '["message.sent"]',
      enabled: 1, description: null, failure_count: 0, last_delivery_at: null,
      last_error: null, created_at: '', updated_at: '',
    }] as never);
    vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
    vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const ack = vi.fn();
    const retry = vi.fn();
    const batch = {
      queue: 'mivra-send-queue',
      messages: [{
        id: 'send-msg-1', timestamp: new Date(),
        body: {
          sendJobId: sendJob.id, tenantId: sendJob.tenant_id, mailboxId: sendJob.mailbox_id,
          queuedAt: new Date().toISOString(),
        } as SendQueueMessage,
        ack, retry,
      }],
      ackAll: vi.fn(), retryAll: vi.fn(),
    } as unknown as MessageBatch<SendQueueMessage>;

    await sender.queue(batch, mockEnv, mockCtx);
    await settle();

    // The send itself is unaffected by the webhook.
    expect(ack).toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe('https://n8n.example.com/hook');
    expect((init.headers as Record<string, string>)['X-Mivra-Event']).toBe('message.sent');
    const payload = JSON.parse(String(init.body)) as {
      event: string; test?: boolean; send: Record<string, unknown>;
      message: Record<string, unknown>; links: unknown;
    };
    expect(payload.event).toBe('message.sent');
    expect(payload.test).toBeUndefined();
    expect(payload.send).toMatchObject({
      id: sendJob.id,
      status: 'accepted_by_ses',
      sesMessageId: expect.stringMatching(/^ses-/),
      error: null,
    });
    expect(payload.message).toMatchObject({ id: 'msg-9', subject: '\u8acb\u6c42\u66f8', to: ['bob@example.com'] });
    expect(payload.links).toEqual({ message: 'https://mivra.example.com/api/v1/messages/msg-9' });
  });

  it('enqueues due scheduled jobs from the cron', async () => {
    vi.spyOn(queries, 'listDueScheduledSendJobs').mockResolvedValue([{
      id: 'job-1', tenant_id: 'tenant-1', mailbox_id: 'mailbox-1', client_request_id: 'client-1',
      scheduled_at: '2026-12-04T00:00:00.000Z',
    }] as never);
    const claim = vi.spyOn(queries, 'claimScheduledSendJob').mockResolvedValue(true);
    const send = vi.fn().mockResolvedValue(undefined);
    const mockEnv = { DB: {} as D1Database, SEND_QUEUE: { send } } as unknown as Env;

    await sender.scheduled({} as ScheduledController, mockEnv, mockCtx);

    expect(claim).toHaveBeenCalledWith(expect.anything(), 'job-1', expect.any(String));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      sendJobId: 'job-1', tenantId: 'tenant-1', mailboxId: 'mailbox-1', clientRequestId: 'client-1',
    }));
    vi.restoreAllMocks();
  });

  it('does not enqueue a scheduled job another cron run already claimed', async () => {
    vi.spyOn(queries, 'listDueScheduledSendJobs').mockResolvedValue([{ id: 'job-1' }] as never);
    vi.spyOn(queries, 'claimScheduledSendJob').mockResolvedValue(false);
    const send = vi.fn();
    const mockEnv = { SEND_QUEUE: { send } } as unknown as Env;

    await sender.scheduled({} as ScheduledController, mockEnv, mockCtx);

    expect(send).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
