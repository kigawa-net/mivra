import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendJobRow } from '@mivra/database';
import worker, { type Env } from './index.js';

const mailTimestamp = '2026-10-30T01:00:00.000Z';
const eventTimestamp = '2026-10-30T01:01:00.000Z';
const job: SendJobRow = {
  id: 'job-1', tenant_id: 'tenant-1', mailbox_id: 'mailbox-1',
  client_request_id: null, status: 'accepted_by_ses', ses_message_id: 'ses-1',
  retry_count: 0, error_message: null, created_at: mailTimestamp, updated_at: mailTimestamp,
};

function setup() {
  const first = vi.fn().mockResolvedValue(job);
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const prepare = vi.fn((sql: string) => ({
    bind: (...values: unknown[]) => {
      const statement = { sql, values, first };
      statements.push(statement);
      return statement;
    },
  }));
  const batch = vi.fn().mockResolvedValue([]);
  const env: Env = { DB: { prepare, batch } as unknown as D1Database, ENVIRONMENT: 'test' };
  return { env, first, prepare, batch, statements };
}

function event(eventType = 'Delivery') {
  return {
    eventType,
    mail: { messageId: 'ses-1', timestamp: mailTimestamp, source: 'sender@example.com', destination: ['to@example.com'] },
    [eventType.toLowerCase()]: { timestamp: eventTimestamp },
  };
}

function post(body: unknown, env: Env) {
  return worker.fetch(new Request('https://example.com/api/v1/ses/events', {
    method: 'POST', body: JSON.stringify(body),
  }), env);
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('SES events Worker', () => {
  it.each(['/health', '/api/v1/health'])('serves health at %s', async (path) => {
    const { env, prepare } = setup();
    const response = await worker.fetch(new Request(`https://example.com${path}`), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'healthy', service: 'mivra-ses-events' });
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each([
    ['Delivery', 'delivered'], ['Bounce', 'bounced'], ['Complaint', 'complained'],
    ['Reject', 'reject'], ['Open', 'open'], ['Click', 'click'],
  ])('records %s with the SES message ID and event timestamp', async (eventType, type) => {
    const { env, statements, batch } = setup();
    const payload = event(eventType);
    const response = await post(payload, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'processed' });
    expect(statements[0]).toMatchObject({ sql: 'SELECT * FROM send_jobs WHERE ses_message_id = ?', values: ['ses-1'] });
    expect(statements[1].values).toEqual([
      expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/), job.id, type,
      JSON.stringify(payload), eventTimestamp, expect.any(String),
    ]);
    expect(batch).toHaveBeenCalledOnce();
    if (eventType === 'Open' || eventType === 'Click') {
      expect(batch.mock.calls[0][0]).toHaveLength(1);
    } else {
      expect(batch.mock.calls[0][0]).toHaveLength(2);
      expect(statements[2].sql).toContain(eventType === 'Delivery' ? "status = 'accepted_by_ses'" : "status = 'failed'");
    }
  });

  it('uses the SNS Message payload rather than the envelope MessageId', async () => {
    const { env, statements } = setup();
    const response = await post({
      Type: 'Notification', MessageId: 'sns-not-ses', TopicArn: 'arn:aws:sns:us-east-1:123456789012:events',
      Message: JSON.stringify(event()),
    }, env);
    expect(response.status).toBe(200);
    expect(statements[0].values).toEqual(['ses-1']);
  });

  it('accepts a versioned webhook wrapper', async () => {
    const { env } = setup();
    expect((await post({ version: '1', event: event() }, env)).status).toBe(200);
  });

  it('records a reject reason and falls back to the mail timestamp', async () => {
    const { env, statements } = setup();
    const response = await post({ ...event('Reject'), reject: { reason: 'Bad content' } }, env);
    expect(response.status).toBe(200);
    expect(statements[1].values[4]).toBe(mailTimestamp);
    expect(statements[2].values[0]).toBe('Bad content');
  });

  it('guards against late delivery overwriting a failure', async () => {
    const { env, statements } = setup();
    await post(event(), env);
    expect(statements[2].sql).toContain("AND status != 'failed'");
  });

  it('ignores unknown types without querying D1', async () => {
    const { env, prepare } = setup();
    const response = await post({ eventType: 'Send' }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ignored', eventType: 'Send' });
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each(['', '{', 'null', '[]', '42'])('rejects empty or invalid body %j', async (body) => {
    const { env, prepare } = setup();
    const response = await worker.fetch(new Request('https://example.com/api/v1/ses/events', { method: 'POST', body }), env);
    expect(response.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each([
    {}, { eventType: 1 }, { eventType: 'Delivery' },
    { ...event(), mail: { messageId: '' } },
    { ...event(), delivery: { timestamp: 'bad' } },
    { Type: 'Notification' }, { Type: 'Notification', Message: '{' },
    { Type: 'Notification', Message: 'null' },
  ])('rejects malformed event %j', async (payload) => {
    const { env, prepare } = setup();
    expect((await post(payload, env)).status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('returns 503 for an unmatched message so SNS can retry', async () => {
    const { env, first, batch } = setup();
    first.mockResolvedValue(null);
    expect((await post(event(), env)).status).toBe(503);
    expect(batch).not.toHaveBeenCalled();
  });

  it.each(['lookup', 'batch'])('returns 500 and logs a structured error on %s failure', async (operation) => {
    const { env, first, batch } = setup();
    (operation === 'lookup' ? first : batch).mockRejectedValue(new Error('D1 unavailable'));
    const response = await post(event(), env);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Processing error' });
    expect(console.error).toHaveBeenCalledWith(JSON.stringify({ event: 'ses_event_processing_error', error: 'D1 unavailable' }));
  });

  it.each([['/missing', 'POST'], ['/api/v1/ses/events', 'GET']])('returns 404 for %s %s', async (path, method) => {
    const { env } = setup();
    expect((await worker.fetch(new Request(`https://example.com${path}`, { method }), env)).status).toBe(404);
  });
});

describe('SES events authentication', () => {
  const tokenEnv = (token: string) => {
    const s = setup();
    return { ...s, env: { ...s.env, SES_EVENTS_TOKEN: token } };
  };

  it.each([
    ['no credentials', 'https://example.com/api/v1/ses/events', undefined],
    ['wrong query token', 'https://example.com/api/v1/ses/events?token=nope', undefined],
    ['wrong bearer token', 'https://example.com/api/v1/ses/events', 'Bearer nope'],
    ['bearer with wrong scheme', 'https://example.com/api/v1/ses/events', 'Basic secret'],
  ])('rejects %s', async (_label, url, authorization) => {
    const { env, prepare, batch } = tokenEnv('secret');
    const headers = authorization ? { Authorization: authorization } : undefined;
    const response = await worker.fetch(new Request(url, { method: 'POST', body: JSON.stringify(event()), headers }), env);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(prepare).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
  });

  it.each([
    ['query token', 'https://example.com/api/v1/ses/events?token=secret', undefined],
    ['bearer token', 'https://example.com/api/v1/ses/events', 'Bearer secret'],
    ['bearer token with whitespace', 'https://example.com/api/v1/ses/events', 'Bearer  secret '],
  ])('accepts %s', async (_label, url, authorization) => {
    const { env, batch } = tokenEnv('secret');
    const headers = authorization ? { Authorization: authorization } : undefined;
    const response = await worker.fetch(new Request(url, { method: 'POST', body: JSON.stringify(event()), headers }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'processed' });
    expect(batch).toHaveBeenCalled();
  });

  it('serves health without credentials even when a token is configured', async () => {
    const { env } = tokenEnv('secret');
    expect((await worker.fetch(new Request('https://example.com/health'), env)).status).toBe(200);
  });
});

describe('SNS subscription confirmation', () => {
  const confirm = (subscribeUrl: unknown, env: Env) =>
    worker.fetch(new Request('https://example.com/api/v1/ses/events', {
      method: 'POST',
      body: JSON.stringify({ Type: 'SubscriptionConfirmation', TopicArn: 'arn:aws:sns:ap-northeast-1:1:mivra', SubscribeURL: subscribeUrl }),
    }), env);

  it('fetches an SNS SubscribeURL and reports success', async () => {
    const { env, prepare, batch } = setup();
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await confirm('https://sns.ap-northeast-1.amazonaws.com/?Action=ConfirmSubscription&Token=x', env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'subscription_confirmed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(prepare).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it.each([
    ['missing', undefined],
    ['not a string', 42],
    ['plain http', 'http://sns.ap-northeast-1.amazonaws.com/?Action=ConfirmSubscription'],
    ['foreign host', 'https://evil.example.com/?Action=ConfirmSubscription'],
    ['lookalike host', 'https://sns.ap-northeast-1.amazonaws.com.evil.example/?x=1'],
  ])('rejects a %s SubscribeURL without fetching it', async (_label, url) => {
    const { env } = setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const response = await confirm(url, env);
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('returns 502 when the SNS confirmation request fails', async () => {
    const { env } = setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 403 })));
    const response = await confirm('https://sns.ap-northeast-1.amazonaws.com/?Action=ConfirmSubscription', env);
    expect(response.status).toBe(502);
    vi.unstubAllGlobals();
  });

  it('returns 502 when the network call throws', async () => {
    const { env } = setup();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    const response = await confirm('https://sns.ap-northeast-1.amazonaws.com/?Action=ConfirmSubscription', env);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'Subscription confirmation failed' });
    vi.unstubAllGlobals();
  });

  it('requires the token before confirming a subscription', async () => {
    const { env } = setup();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const guarded: Env = { ...env, SES_EVENTS_TOKEN: 'secret' };
    const response = await worker.fetch(new Request('https://example.com/api/v1/ses/events', {
      method: 'POST',
      body: JSON.stringify({ Type: 'SubscriptionConfirmation', SubscribeURL: 'https://sns.ap-northeast-1.amazonaws.com/?x=1' }),
    }), guarded);
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
