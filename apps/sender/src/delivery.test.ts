import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queries, type SendJobRow } from '@mivra/database';
import type { SendQueueMessage } from '@mivra/domain';
import sender, { type Env } from './index.js';

const job: SendJobRow = {
  id: 'job-1', tenant_id: 'tenant-from-db', mailbox_id: 'mailbox-1',
  client_request_id: null, status: 'queued', ses_message_id: null,
  retry_count: 0, error_message: null, created_at: '', updated_at: '',
};
const rawMime = 'From: sender@example.com\r\nTo: recipient@example.com\r\n\r\n日本語';

/** `message.sent` is delivered under waitUntil; run it without letting it reject. */
const testCtx = {
  waitUntil: (promise: Promise<unknown>) => { void promise.catch(() => {}); },
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

function setup(raw: string | null = rawMime) {
  const get = vi.fn().mockResolvedValue(raw === null ? null : { text: async () => raw });
  const env: Env = {
    DB: {} as D1Database, MAIL_STORAGE: { get } as unknown as R2Bucket,
    SEND_QUEUE: { send: vi.fn() } as never,
    ENVIRONMENT: 'test', AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'test-access', AWS_SECRET_ACCESS_KEY: 'test-secret',
    SES_CONFIGURATION_SET: 'outbound',
  };
  const ack = vi.fn();
  const retry = vi.fn();
  const batch = {
    messages: [{ body: { sendJobId: job.id, tenantId: 'untrusted-tenant' }, ack, retry }],
  } as unknown as MessageBatch<SendQueueMessage>;
  return { env, get, ack, retry, batch };
}

beforeEach(() => {
  vi.spyOn(queries, 'findSendJobById').mockResolvedValue(job);
  vi.spyOn(queries, 'updateSendJobStatus').mockResolvedValue();
  vi.spyOn(queries, 'insertDeliveryEvent').mockResolvedValue();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SES delivery with credentials', () => {
  it('loads the DB tenant MIME, signs the real request and records the returned message ID', async () => {
    const { env, get, ack, retry, batch } = setup();
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ MessageId: 'aws-message-1' }));
    vi.stubGlobal('fetch', fetchMock);
    await sender.queue(batch, env, testCtx);
    expect(get).toHaveBeenCalledWith('tenants/tenant-from-db/outbound/job-1/raw.eml');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://email.us-east-1.amazonaws.com/v2/email/outbound-emails');
    expect(JSON.parse(init.body).ConfigurationSetName).toBe('outbound');
    expect(init.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
    expect(init.headers.authorization).toContain('Credential=test-access/');
    expect(init.headers.authorization).toContain('content-type;host;x-amz-content-sha256;x-amz-date');
    expect(queries.updateSendJobStatus).toHaveBeenCalledWith(env.DB, job.id, 'accepted_by_ses', 'aws-message-1');
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });

  it('retries missing MIME without calling SES', async () => {
    const { env, ack, retry, batch } = setup(null);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sender.queue(batch, env, testCtx);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(queries.updateSendJobStatus).toHaveBeenCalledWith(
      env.DB, job.id, 'failed', null, expect.stringContaining('Outbound raw MIME not found'),
    );
    expect(retry).toHaveBeenCalledOnce();
    expect(ack).not.toHaveBeenCalled();
  });

  it.each([
    [new Response('rejected', { status: 403 }), 'SES API error 403: rejected'],
    [Response.json({}), 'SES API response missing MessageId'],
    [Response.json({ MessageId: 123 }), 'SES API response missing MessageId'],
  ])('retries SES errors and invalid responses', async (response, message) => {
    const { env, ack, retry, batch } = setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await sender.queue(batch, env, testCtx);
    expect(queries.updateSendJobStatus).toHaveBeenCalledWith(
      env.DB, job.id, 'failed', null, expect.stringContaining(message),
    );
    expect(retry).toHaveBeenCalledOnce();
    expect(ack).not.toHaveBeenCalled();
  });

  it('acknowledges accepted jobs without loading MIME or sending again', async () => {
    vi.mocked(queries.findSendJobById).mockResolvedValue({ ...job, status: 'accepted_by_ses' });
    const { env, get, ack, retry, batch } = setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sender.queue(batch, env, testCtx);
    expect(get).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });
});
