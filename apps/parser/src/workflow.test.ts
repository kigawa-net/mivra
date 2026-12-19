import { afterEach, describe, expect, it, vi } from 'vitest';
import parser from './index.js';
import type { Env } from './index.js';
import type { ReceiveQueueMessage } from '@mivra/domain';
import { queries } from '@mivra/database';
import { signPayload } from '@mivra/workflow';

afterEach(() => vi.restoreAllMocks());

/**
 * Drive the parser once with a minimal inbox message. `folder` simulates what a
 * mail filter decided before the webhook fan-out.
 */
async function runParser(options: {
  subscriptions: Array<{
    id: string;
    url: string;
    secret: string | null;
    events?: string;
    enabled?: number;
  }>;
  folder?: string;
  fetchImpl?: typeof fetch;
}) {
  const rawEml = [
    'Message-ID: <abc@example.com>',
    'Subject: =?UTF-8?B?44GT44KT44Gr44Gh44Gv?=',
    'From: "Alice Example" <alice@example.com>',
    'To: team@example.com',
    'Cc: cc@example.com',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Hello from the test.',
  ].join('\r\n');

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
    put: vi.fn().mockResolvedValue({ key: 'k' }),
    delete: vi.fn().mockResolvedValue(undefined),
  } as unknown as R2Bucket;

  vi.spyOn(queries, 'updateMessageParseStatus').mockResolvedValue(undefined);
  vi.spyOn(queries, 'insertMessageAddress').mockResolvedValue(undefined);
  vi.spyOn(queries, 'insertAttachment').mockResolvedValue(undefined);
  vi.spyOn(queries, 'listEnabledMailFilters').mockResolvedValue([]);
  vi.spyOn(queries, 'findMailboxMessageByMessage').mockResolvedValue({
    id: 'placement-1',
    mailbox_id: 'box-1',
    message_id: 'msg-1',
    folder: (options.folder ?? 'inbox') as never,
    is_read: 0,
    is_starred: 0,
    deleted_at: null,
    created_at: '',
  });
  vi.spyOn(queries, 'findMailboxById').mockResolvedValue({
    id: 'box-1', tenant_id: 'tenant-1', domain_id: 'd', address: 'team@example.com',
    quota_bytes: 1, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
  });
  vi.spyOn(queries, 'listEnabledWorkflowSubscriptionsForMailbox').mockResolvedValue(
    options.subscriptions.map((subscription) => ({
      id: subscription.id,
      tenant_id: 'tenant-1',
      mailbox_id: 'box-1',
      url: subscription.url,
      secret: subscription.secret,
      events: subscription.events ?? '["message.received"]',
      enabled: subscription.enabled ?? 1,
      description: null,
      failure_count: 0,
      last_delivery_at: null,
      last_error: null,
      created_at: '',
      updated_at: '',
    }))
  );
  vi.spyOn(queries, 'listPushSubscriptionsForMailbox').mockResolvedValue([]);
  const record = vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
  const reset = vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
  const fail = vi.spyOn(queries, 'markWorkflowSubscriptionFailure').mockResolvedValue(undefined);

  const originalFetch = globalThis.fetch;
  const fetchCalls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (options.fetchImpl ?? (async (url: string, init: RequestInit) => {
    fetchCalls.push({ url, init });
    return new Response('ok', { status: 200 });
  })) as unknown as typeof fetch;

  const ack = vi.fn();
  const retry = vi.fn();
  const batch = {
    queue: 'q',
    messages: [
      {
        id: 'msg-1',
        timestamp: new Date(),
        body: {
          messageId: 'msg-1',
          tenantId: 'tenant-1',
          mailboxIds: ['box-1'],
          r2RawKey: 'raw/msg-1.eml',
          receivedAt: '2026-12-06T00:00:00.000Z',
        } as ReceiveQueueMessage,
        ack,
        retry,
      },
    ],
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  } as unknown as MessageBatch<ReceiveQueueMessage>;

  const env: Env = {
    DB: mockDb,
    MAIL_STORAGE: mockStorage,
    ENVIRONMENT: 'test',
    PUBLIC_BASE_URL: 'https://mail.example.com',
  };
  const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

  await parser.queue(batch, env, ctx);
  // waitUntil receives the best-effort promises; await them so assertions are stable.
  for (const call of (ctx.waitUntil as unknown as { mock: { calls: [Promise<unknown>][] } }).mock.calls) {
    await call[0];
  }

  globalThis.fetch = originalFetch;
  return { fetchCalls, record, reset, fail, ack, retry };
}

describe('workflow webhooks from the parser', () => {
  it('POSTs message.received with decoded headers and links', async () => {
    const { fetchCalls, record, reset, ack } = await runParser({
      subscriptions: [{ id: 'w-1', url: 'https://n8n.example.com/webhook/mivra', secret: null }],
    });

    expect(ack).toHaveBeenCalled();
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('https://n8n.example.com/webhook/mivra');

    const body = JSON.parse(String(fetchCalls[0].init.body)) as {
      event: string;
      version: number;
      tenant: { id: string };
      mailbox: { id: string; address: string };
      message: {
        id: string;
        mailboxMessageId: string;
        subject: string;
        from: string;
        fromName: string;
        to: string[];
        cc: string[];
        folder: string;
        attachmentCount: number;
      };
      links: { message: string; body: string; raw: string };
    };

    expect(body.event).toBe('message.received');
    expect(body.version).toBe(1);
    expect(body.tenant.id).toBe('tenant-1');
    expect(body.mailbox).toEqual({ id: 'box-1', address: 'team@example.com' });
    expect(body.message.id).toBe('msg-1');
    expect(body.message.mailboxMessageId).toBe('placement-1');
    // RFC 2047 subject must arrive decoded, not as =?UTF-8?B?…?=.
    expect(body.message.subject).toBe('こんにちは');
    expect(body.message.from).toBe('alice@example.com');
    expect(body.message.fromName).toBe('Alice Example');
    expect(body.message.to).toEqual(['team@example.com']);
    expect(body.message.cc).toEqual(['cc@example.com']);
    expect(body.message.folder).toBe('inbox');
    expect(body.links.message).toBe('https://mail.example.com/api/v1/messages/msg-1');
    expect(body.links.raw).toBe('https://mail.example.com/api/v1/mailboxes/box-1/messages/placement-1/raw');

    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0][1]).toMatchObject({ status_code: 200, attempt: 1 });
    expect(reset).toHaveBeenCalledOnce();
  });

  it('signs the body when a secret is configured', async () => {
    const { fetchCalls } = await runParser({
      subscriptions: [
        { id: 'w-1', url: 'https://n8n.example.com/webhook/mivra', secret: 'long-enough-secret-value' },
      ],
    });
    const headers = fetchCalls[0].init.headers as Record<string, string>;
    const expected = await signPayload('long-enough-secret-value', String(fetchCalls[0].init.body));
    expect(headers['X-Mivra-Signature']).toBe(`sha256=${expected}`);
  });

  it('skips a subscription that did not ask for message.received', async () => {
    const { fetchCalls, record } = await runParser({
      subscriptions: [{ id: 'w-1', url: 'https://n8n.example.com/hook', secret: null, events: '[]' }],
    });
    expect(fetchCalls).toHaveLength(0);
    expect(record).not.toHaveBeenCalled();
  });

  it('skips webhooks when a filter archived the message', async () => {
    const { fetchCalls } = await runParser({
      subscriptions: [{ id: 'w-1', url: 'https://n8n.example.com/hook', secret: null }],
      folder: 'archive',
    });
    expect(fetchCalls).toHaveLength(0);
  });

  it('skips webhooks when a filter moved the message to junk', async () => {
    const { fetchCalls } = await runParser({
      subscriptions: [{ id: 'w-1', url: 'https://n8n.example.com/hook', secret: null }],
      folder: 'junk',
    });
    expect(fetchCalls).toHaveLength(0);
  });

  it('records a failure and never fails the parse when the endpoint errors', async () => {
    const { record, fail, ack, retry } = await runParser({
      subscriptions: [{ id: 'w-1', url: 'https://n8n.example.com/hook', secret: null }],
      fetchImpl: (async () => new Response('boom', { status: 503 })) as unknown as typeof fetch,
    });
    expect(ack).toHaveBeenCalled();
    // A dead workflow must not retry (and duplicate) the inbound message.
    expect(retry).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0][1]).toMatchObject({ status_code: 503 });
    expect(fail).toHaveBeenCalledOnce();
  });

  it('does not call fetch when no webhook is registered', async () => {
    const { fetchCalls, ack } = await runParser({ subscriptions: [] });
    expect(fetchCalls).toHaveLength(0);
    expect(ack).toHaveBeenCalled();
  });
});
