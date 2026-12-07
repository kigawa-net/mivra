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

describe('hourly send-health report', () => {
  // `waitUntil` is how the report reaches the webhook; collect it so tests can await it.
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise); },
    passThroughOnException: () => {},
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

  const onTheHour = Date.parse('2026-12-07T00:00:00.000Z');
  const fivePast = Date.parse('2026-12-07T00:05:00.000Z');

  function setup(failed: unknown[], stuck: unknown[], webhook = 'https://discord.example/api/webhooks/abc') {
    const all = vi.fn()
      .mockResolvedValueOnce({ results: failed })
      .mockResolvedValueOnce({ results: stuck });
    const prepare = vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ all }) });
    const env = {
      DB: { prepare } as unknown as D1Database,
      SEND_QUEUE: { send: vi.fn() } as never,
      ENVIRONMENT: 'test',
      NOTIFY_WEBHOOK: webhook,
    } as unknown as Env;
    vi.spyOn(queries, 'listDueScheduledSendJobs').mockResolvedValue([]);
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return { env, fetchMock };
  }

  async function run(scheduledTime: number, env: Env) {
    await sender.scheduled({ scheduledTime, cron: '* * * * *' } as ScheduledController, env, ctx);
    await settle();
  }

  it('reports a failure once, in the hour it happened', async () => {
    const { env, fetchMock } = setup([{
      id: 'job-1', error_message: 'SES API error 403: not authorized to perform SendRawEmail',
      updated_at: '2026-12-07T00:10:00.000Z',
    }], []);

    await run(onTheHour, env);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { content: string };
    expect(body.content).toContain('1 件失敗');
    expect(body.content).toContain('SendRawEmail');
    expect(body.content).toContain('Recovering from a send failure');
  });

  it('reports a job stuck in queued/sending', async () => {
    const { env, fetchMock } = setup([], [{ id: 'job-2', status: 'sending', updated_at: '2026-12-06T23:00:00.000Z' }]);

    await run(onTheHour, env);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((JSON.parse(String(init.body)) as { content: string }).content).toContain('30 分以上');
  });

  it('stays quiet when nothing failed', async () => {
    const { env, fetchMock } = setup([], []);

    await run(onTheHour, env);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not run outside the top of the hour', async () => {
    const { env, fetchMock } = setup([{ id: 'job-1', error_message: 'boom', updated_at: '' }], []);

    await run(fivePast, env);

    expect(fetchMock).not.toHaveBeenCalled();
    // The every-minute enqueue still ran.
    expect(queries.listDueScheduledSendJobs).toHaveBeenCalled();
  });

  it('does nothing without a configured webhook', async () => {
    const { env, fetchMock } = setup([{ id: 'job-1', error_message: 'boom', updated_at: '' }], [], '');

    await run(onTheHour, env);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never lets an unreachable webhook fail the cron', async () => {
    const { env } = setup([{ id: 'job-1', error_message: 'boom', updated_at: '' }], []);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));

    await expect(run(onTheHour, env)).resolves.toBeUndefined();
  });
});
