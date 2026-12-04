import { describe, it, expect, vi } from 'vitest';
import sender from './index.js';
import type { Env } from './index.js';
import type { SendQueueMessage } from '@mivra/domain';
import { queries } from '@mivra/database';

describe('mivra-sender Worker', () => {
  const mockCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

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
