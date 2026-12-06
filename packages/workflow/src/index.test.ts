import { describe, it, expect, vi } from 'vitest';
import { queries } from '@mivra/database';
import {
  TOKEN_PREFIX,
  generateToken,
  generateTokenWithHash,
  hashToken,
  tokenPrefix,
  parseBearerToken,
  signPayload,
  verifySignature,
  subscriptionListensTo,
  deliverWebhook,
  buildMessageReceivedEvent,
  buildTestMessageReceivedEvent,
  buildSendEvent,
  buildTestSendEvent,
  buildTestEvent,
  notifySendEvent,
  deliverAndRecord,
  WORKFLOW_EVENTS,
} from './index.js';

describe('workflow tokens', () => {
  it('generates prefixed, high-entropy tokens', () => {
    const token = generateToken();
    expect(token.startsWith(TOKEN_PREFIX)).toBe(true);
    // 32 random bytes base64url ≈ 43 characters after the prefix.
    expect(token.length).toBeGreaterThan(TOKEN_PREFIX.length + 40);
    expect(generateToken()).not.toBe(token);
  });

  it('stores only a stable hash and a readable prefix', async () => {
    const generated = await generateTokenWithHash();
    expect(generated.prefix).toBe(tokenPrefix(generated.token));
    expect(generated.prefix.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(generated.prefix.length).toBe(12);
    expect(generated.hash).toMatch(/^[0-9a-f]{64}$/);
    // The hash must be deterministic and never equal the token itself.
    expect(await hashToken(generated.token)).toBe(generated.hash);
    expect(generated.hash).not.toBe(generated.token);
  });

  it('hashes different tokens differently', async () => {
    const a = await generateTokenWithHash();
    const b = await generateTokenWithHash();
    expect(a.hash).not.toBe(b.hash);
  });
});

describe('parseBearerToken', () => {
  it('accepts a prefixed bearer token', () => {
    const token = generateToken();
    expect(parseBearerToken(`Bearer ${token}`)).toBe(token);
    expect(parseBearerToken(`bearer ${token}`)).toBe(token);
    expect(parseBearerToken(`  Bearer   ${token}  `)).toBe(token);
  });

  it('rejects other schemes and unprefixed tokens', () => {
    expect(parseBearerToken(null)).toBeNull();
    expect(parseBearerToken('Basic abc')).toBeNull();
    expect(parseBearerToken('Bearer some-other-token')).toBeNull();
    expect(parseBearerToken(`Token ${generateToken()}`)).toBeNull();
  });
});

describe('webhook signing', () => {
  it('produces a stable hex HMAC and verifies it', async () => {
    const signature = await signPayload('super-secret-key-1234', '{"hello":"world"}');
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifySignature('super-secret-key-1234', '{"hello":"world"}', `sha256=${signature}`)).toBe(true);
  });

  it('rejects tampered bodies, wrong secrets and malformed headers', async () => {
    const signature = await signPayload('super-secret-key-1234', '{"hello":"world"}');
    expect(await verifySignature('super-secret-key-1234', '{"hello":"tampered"}', `sha256=${signature}`)).toBe(false);
    expect(await verifySignature('another-secret-key-99', '{"hello":"world"}', `sha256=${signature}`)).toBe(false);
    expect(await verifySignature('super-secret-key-1234', '{"hello":"world"}', signature)).toBe(false);
    expect(await verifySignature('super-secret-key-1234', '{"hello":"world"}', null)).toBe(false);
  });
});

describe('subscriptionListensTo', () => {
  it('reads the stored events JSON', () => {
    expect(subscriptionListensTo('["message.received"]', 'message.received')).toBe(true);
    expect(subscriptionListensTo('[]', 'message.received')).toBe(false);
    expect(subscriptionListensTo('not json', 'message.received')).toBe(false);
  });
});

describe('deliverWebhook', () => {
  const payload = { event: 'message.received', version: 1 };

  it('POSTs JSON and reports 2xx as ok', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const result = await deliverWebhook({
        url: 'https://example.com/hook',
        secret: null,
        event: 'message.received',
        payload,
      });
      expect(result.ok).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe('https://example.com/hook');
      expect(calls[0].init.method).toBe('POST');
      const headers = calls[0].init.headers as Record<string, string>;
      expect(headers['X-Mivra-Event']).toBe('message.received');
      expect(headers['X-Mivra-Signature']).toBeUndefined();
      expect(calls[0].init.body).toBe(JSON.stringify(payload));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('adds the signature header when a secret is set', async () => {
    let captured: Record<string, string> = {};
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      captured = init.headers as Record<string, string>;
      return new Response('ok', { status: 204 });
    }) as unknown as typeof fetch;
    try {
      await deliverWebhook({
        url: 'https://example.com/hook',
        secret: 'super-secret-key-1234',
        event: 'message.received',
        payload,
      });
      const expected = await signPayload('super-secret-key-1234', JSON.stringify(payload));
      expect(captured['X-Mivra-Signature']).toBe(`sha256=${expected}`);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('treats non-2xx as a failure and captures the status', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;
    try {
      const result = await deliverWebhook({
        url: 'https://example.com/hook',
        secret: null,
        event: 'message.received',
        payload,
      });
      expect(result.ok).toBe(false);
      expect(result.statusCode).toBe(500);
      expect(result.error).toContain('500');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('refuses plain http unless explicitly allowed', async () => {
    const blocked = await deliverWebhook({
      url: 'http://example.com/hook',
      secret: null,
      event: 'message.received',
      payload,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.statusCode).toBe(0);
    expect(blocked.error).toContain('https');

    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch;
    try {
      const allowed = await deliverWebhook({
        url: 'http://localhost:5678/webhook',
        secret: null,
        event: 'message.received',
        payload,
        allowInsecure: true,
      });
      expect(allowed.ok).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('reports network errors as status 0', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    try {
      const result = await deliverWebhook({
        url: 'https://example.com/hook',
        secret: null,
        event: 'message.received',
        payload,
      });
      expect(result.ok).toBe(false);
      expect(result.statusCode).toBe(0);
      expect(result.error).toContain('ECONNREFUSED');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('rejects a malformed URL without calling fetch', async () => {
    const original = globalThis.fetch;
    let called = false;
    globalThis.fetch = (async () => { called = true; return new Response(''); }) as unknown as typeof fetch;
    try {
      const result = await deliverWebhook({
        url: 'not a url',
        secret: null,
        event: 'message.received',
        payload,
      });
      expect(result.ok).toBe(false);
      expect(called).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('payload builders', () => {
  const mailbox = { id: 'box-1', address: 'team@example.com' };
  const real = {
    tenantId: 'tenant-1',
    mailbox,
    message: {
      id: 'msg-1',
      mailboxMessageId: 'placement-1',
      subject: '請求書',
      from: 'alice@example.com',
      fromName: 'Alice',
      to: ['team@example.com'],
      cc: ['cc@example.com'],
      receivedAt: '2026-12-06T00:00:00.000Z',
      sizeBytes: 4213,
      attachmentCount: 1,
    },
    baseUrl: 'https://mivra.example.com',
  };

  it('builds links from the base url for a real message', () => {
    const event = buildMessageReceivedEvent({ ...real, deliveredAt: '2026-12-06T01:02:03.000Z' });
    expect(event.event).toBe('message.received');
    expect(event.version).toBe(1);
    expect(event.test).toBeUndefined();
    expect(event.deliveredAt).toBe('2026-12-06T01:02:03.000Z');
    expect(event.message).toMatchObject({
      id: 'msg-1', mailboxMessageId: 'placement-1', folder: 'inbox', attachmentCount: 1,
    });
    expect(event.links).toEqual({
      message: 'https://mivra.example.com/api/v1/messages/msg-1',
      body: 'https://mivra.example.com/api/v1/messages/msg-1/body',
      raw: 'https://mivra.example.com/api/v1/mailboxes/box-1/messages/placement-1/raw',
    });
  });

  it('builds a test payload that cannot be mistaken for real mail', () => {
    const event = buildTestMessageReceivedEvent({ tenantId: 'tenant-1', mailbox });
    expect(event.test).toBe(true);
    expect(event.message.id).toBeNull();
    expect(event.message.mailboxMessageId).toBeNull();
    expect(event.links).toBeNull();
    expect(event.message.subject).toBe('Mivra webhook test');
    expect(event.mailbox).toEqual(mailbox);
    expect(event.tenant.id).toBe('tenant-1');
    expect(new Date(event.deliveredAt).getTime()).not.toBeNaN();
  });

  it('keeps the same shape for real and test payloads', () => {
    const realEvent = buildMessageReceivedEvent(real);
    const testEvent = buildTestMessageReceivedEvent({ tenantId: 'tenant-1', mailbox });
    // Identical apart from the `test` marker, so a mapping built against one
    // works for the other.
    expect(Object.keys(testEvent).filter((key) => key !== 'test').sort())
      .toEqual(Object.keys(realEvent).sort());
    expect(Object.keys(testEvent.message).sort()).toEqual(Object.keys(realEvent.message).sort());
  });
});

describe('deliverAndRecord', () => {
  const subscription = {
    id: 'w-1', tenant_id: 'tenant-1', url: 'https://n8n.example.com/hook', secret: null,
  };
  const db = {} as D1Database;
  const payload = { event: 'message.received' };

  function mockFetch(status: number) {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response('x', { status })) as unknown as typeof fetch;
    return () => { globalThis.fetch = original; };
  }

  it('records a success and resets the failure streak', async () => {
    const restore = mockFetch(200);
    const record = vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
    const reset = vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    const mark = vi.spyOn(queries, 'markWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    try {
      const result = await deliverAndRecord({ db, subscription, event: 'message.received', payload });
      expect(result.ok).toBe(true);
      expect(result.statusCode).toBe(200);
      expect(result.recorded).toBe(true);
      expect(record.mock.calls[0][1]).toMatchObject({ status_code: 200, attempt: 1, subscription_id: 'w-1' });
      expect(reset).toHaveBeenCalledWith(db, 'w-1', expect.any(String));
      expect(mark).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('records a failure and counts it toward the disable threshold', async () => {
    const restore = mockFetch(503);
    vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
    vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    const mark = vi.spyOn(queries, 'markWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    try {
      const result = await deliverAndRecord({ db, subscription, event: 'message.received', payload, disableAt: 3 });
      expect(result.ok).toBe(false);
      expect(result.statusCode).toBe(503);
      expect(mark).toHaveBeenCalledWith(db, 'w-1', expect.stringContaining('503'), expect.any(String), 3);
    } finally {
      restore();
    }
  });

  it('still reports the delivery when the log write fails', async () => {
    const restore = mockFetch(200);
    vi.spyOn(queries, 'recordWorkflowDelivery').mockRejectedValue(new Error('d1 busy'));
    try {
      const result = await deliverAndRecord({ db, subscription, event: 'message.received', payload });
      expect(result.ok).toBe(true);
      expect(result.recorded).toBe(false);
      expect(result.recordError).toBe('d1 busy');
    } finally {
      restore();
    }
  });
});

describe('send event payloads', () => {
  const mailbox = { id: 'box-1', address: 'team@example.com' };
  const send = { id: 'job-1', status: 'accepted_by_ses', sesMessageId: 'ses-abc', error: null };
  const message = { id: 'msg-9', subject: '請求書', to: ['bob@example.com'], queuedAt: '2026-12-06T00:00:00.000Z' };

  it('exposes the send events alongside message.received', () => {
    expect([...WORKFLOW_EVENTS]).toEqual([
      'message.received', 'message.sent', 'message.bounced', 'message.complained',
    ]);
    expect(subscriptionListensTo('["message.sent"]', 'message.bounced')).toBe(false);
    expect(subscriptionListensTo('["message.sent","message.bounced"]', 'message.bounced')).toBe(true);
  });

  it('builds a real payload with a link to the sent message', () => {
    const event = buildSendEvent({
      event: 'message.sent',
      tenantId: 'tenant-1',
      mailbox,
      send,
      message,
      baseUrl: 'https://mivra.example.com',
      deliveredAt: '2026-12-06T01:02:03.000Z',
    });
    expect(event.event).toBe('message.sent');
    expect(event.version).toBe(1);
    expect(event.test).toBeUndefined();
    expect(event.deliveredAt).toBe('2026-12-06T01:02:03.000Z');
    expect(event.send).toEqual(send);
    expect(event.message).toEqual(message);
    expect(event.links).toEqual({ message: 'https://mivra.example.com/api/v1/messages/msg-9' });
  });

  it('carries the bounce reason and the failed status', () => {
    const event = buildSendEvent({
      event: 'message.bounced',
      tenantId: 'tenant-1',
      mailbox,
      send: { ...send, status: 'failed', error: 'Permanent failure' },
      message,
      baseUrl: 'https://mivra.example.com',
    });
    expect(event.event).toBe('message.bounced');
    expect(event.send.status).toBe('failed');
    expect(event.send.error).toBe('Permanent failure');
  });

  it('has no link when the send has no Sent-folder copy', () => {
    const event = buildSendEvent({
      event: 'message.sent',
      tenantId: 'tenant-1',
      mailbox,
      send,
      message: { ...message, id: null },
      baseUrl: 'https://mivra.example.com',
    });
    expect(event.links).toBeNull();
  });

  it('builds a test payload that cannot be mistaken for a real send', () => {
    const event = buildTestSendEvent({ event: 'message.complained', tenantId: 'tenant-1', mailbox });
    expect(event.event).toBe('message.complained');
    expect(event.test).toBe(true);
    expect(event.send.id).toBeNull();
    expect(event.message.id).toBeNull();
    expect(event.links).toBeNull();
    expect(event.mailbox).toEqual(mailbox);
    expect(new Date(event.deliveredAt).getTime()).not.toBeNaN();
  });

  it('keeps the same shape for real and test payloads', () => {
    const realEvent = buildSendEvent({ event: 'message.sent', tenantId: 'tenant-1', mailbox, send, message, baseUrl: 'https://mivra.example.com' });
    const testEvent = buildTestSendEvent({ event: 'message.sent', tenantId: 'tenant-1', mailbox });
    expect(Object.keys(testEvent).filter((key) => key !== 'test').sort())
      .toEqual(Object.keys(realEvent).sort());
    expect(Object.keys(testEvent.send).sort()).toEqual(Object.keys(realEvent.send).sort());
    expect(Object.keys(testEvent.message).sort()).toEqual(Object.keys(realEvent.message).sort());
  });

  it('builds a test payload for whichever event is being tested', () => {
    const received = buildTestEvent('message.received', { tenantId: 'tenant-1', mailbox });
    const sent = buildTestEvent('message.sent', { tenantId: 'tenant-1', mailbox });
    expect(received.event).toBe('message.received');
    expect(sent.event).toBe('message.sent');
    expect(sent.test).toBe(true);
  });
});

describe('notifySendEvent', () => {
  const base = {
    db: {} as D1Database,
    event: 'message.sent' as const,
    tenantId: 'tenant-1',
    mailbox: { id: 'box-1', address: 'team@example.com' },
    send: { id: 'job-1', status: 'accepted_by_ses', sesMessageId: 'ses-abc', error: null },
    message: { id: 'msg-9', subject: '請求書', to: ['bob@example.com'], queuedAt: '2026-12-06T00:00:00.000Z' },
    baseUrl: 'https://mivra.example.com',
  };

  function subscription(id: string, events: string) {
    return {
      id, tenant_id: 'tenant-1', mailbox_id: 'box-1', url: `https://n8n.example.com/${id}`,
      secret: null, events, enabled: 1, description: null, failure_count: 0,
      last_delivery_at: null, last_error: null, created_at: '2026-12-06T00:00:00.000Z',
      updated_at: '2026-12-06T00:00:00.000Z',
    };
  }

  function mockFetch() {
    const original = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    return { urls, restore: () => { globalThis.fetch = original; } };
  }

  it('delivers only to subscriptions that listen for the event', async () => {
    const lookup = vi.spyOn(queries, 'listEnabledWorkflowSubscriptionsForMailbox').mockResolvedValue([
      subscription('w-1', '["message.sent"]'),
      subscription('w-2', '["message.received"]'),
      subscription('w-3', '["message.sent","message.bounced"]'),
    ] as never);
    vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
    vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    vi.spyOn(queries, 'markWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    const { urls, restore } = mockFetch();
    try {
      await notifySendEvent(base);
      expect(urls.sort()).toEqual(['https://n8n.example.com/w-1', 'https://n8n.example.com/w-3']);
    } finally {
      restore();
      lookup.mockRestore();
    }
  });

  it('resolves without delivering when there are no subscriptions', async () => {
    const lookup = vi.spyOn(queries, 'listEnabledWorkflowSubscriptionsForMailbox').mockResolvedValue([] as never);
    const { urls, restore } = mockFetch();
    try {
      await notifySendEvent(base);
      expect(urls).toEqual([]);
    } finally {
      restore();
      lookup.mockRestore();
    }
  });

  it('never rejects when the subscription lookup fails', async () => {
    const lookup = vi.spyOn(queries, 'listEnabledWorkflowSubscriptionsForMailbox')
      .mockRejectedValue(new Error('d1 busy'));
    try {
      await expect(notifySendEvent(base)).resolves.toBeUndefined();
    } finally {
      lookup.mockRestore();
    }
  });
});
