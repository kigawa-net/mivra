import { afterEach, describe, expect, it, vi } from 'vitest';
import { queries } from '@mivra/database';
import { handleApiRequest, type Env } from './routes.js';
import { requireAuth } from './middleware/auth.js';

vi.mock('./middleware/auth.js', () => ({
  requireAuth: vi.fn(),
  isWorkflowSession: vi.fn(),
}));

afterEach(() => vi.restoreAllMocks());

const env = {
  DB: {}, MAIL_STORAGE: {}, SEND_QUEUE: {}, COOKIE_NAME: 'session', ENVIRONMENT: 'test',
} as unknown as Env;

const mailbox = {
  id: 'box-1', tenant_id: 'tenant-a', domain_id: 'domain', address: 'team@example.com',
  quota_bytes: 1024, used_bytes: 0, status: 'active', created_at: '', updated_at: '',
};

function session(role: string, tenantId?: string) {
  vi.mocked(requireAuth).mockResolvedValue({
    userId: 'user-1',
    email: 'admin@example.com',
    role: role as never,
    tenantId,
    issuedAt: 0,
    expiresAt: 9e12,
  });
}

function call(path: string, init?: RequestInit) {
  return handleApiRequest(new Request(`https://mail.example.com${path}`, init), env);
}

function json(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
}

describe('workflow token endpoints', () => {
  it('requires a tenant admin', async () => {
    session('mailbox_owner', 'tenant-a');
    expect((await call('/api/v1/workflow/tokens')).status).toBe(403);
  });

  it('rejects a session without a tenant claim', async () => {
    session('tenant_admin');
    expect((await call('/api/v1/workflow/tokens')).status).toBe(403);
  });

  it('lists tokens without exposing the hash or secret', async () => {
    vi.spyOn(queries, 'listWorkflowTokens').mockResolvedValue([
      {
        id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: 'mvw_abcd1234',
        token_hash: 'deadbeef', created_by: 'user-1', last_used_at: null,
        expires_at: null, created_at: '2026-12-06T00:00:00.000Z',
      },
    ]);
    session('tenant_admin', 'tenant-a');
    const response = await call('/api/v1/workflow/tokens');
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { items: Record<string, unknown>[] } };
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0].prefix).toBe('mvw_abcd1234');
    expect(body.data.items[0]).not.toHaveProperty('token_hash');
    expect(body.data.items[0]).not.toHaveProperty('token');
  });

  it('creates a token and returns the plaintext exactly once', async () => {
    vi.spyOn(queries, 'listWorkflowTokens').mockResolvedValue([]);
    const insert = vi.spyOn(queries, 'insertWorkflowToken').mockResolvedValue(undefined);
    session('tenant_admin', 'tenant-a');

    const response = await call('/api/v1/workflow/tokens', json('POST', { name: 'n8n 本番' }));
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      data: { token: string; prefix: string; id: string };
      warning: string;
    };
    expect(body.data.token.startsWith('mvw_')).toBe(true);
    expect(body.data.prefix).toBe(body.data.token.slice(0, 12));
    expect(body.warning).toContain('cannot be shown again');
    expect(insert).toHaveBeenCalledOnce();
    // The stored row keeps the hash, never the plaintext.
    const stored = insert.mock.calls[0][1];
    expect(stored.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.token_hash).not.toBe(body.data.token);
  });

  it('validates the token name', async () => {
    vi.spyOn(queries, 'listWorkflowTokens').mockResolvedValue([]);
    session('tenant_admin', 'tenant-a');
    expect((await call('/api/v1/workflow/tokens', json('POST', { name: '' }))).status).toBe(400);
    expect((await call('/api/v1/workflow/tokens', json('POST', { name: 'x'.repeat(81) }))).status).toBe(400);
  });

  it('rejects an expiry in the past', async () => {
    vi.spyOn(queries, 'listWorkflowTokens').mockResolvedValue([]);
    session('tenant_admin', 'tenant-a');
    const response = await call('/api/v1/workflow/tokens', json('POST', {
      name: 'old', expiresAt: '2020-01-01T00:00:00.000Z',
    }));
    expect(response.status).toBe(400);
  });

  it('deletes only a token in the caller tenant', async () => {
    vi.spyOn(queries, 'listWorkflowTokens').mockResolvedValue([
      {
        id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: 'mvw_1',
        token_hash: 'h', created_by: 'user-1', last_used_at: null,
        expires_at: null, created_at: '',
      },
    ]);
    const del = vi.spyOn(queries, 'deleteWorkflowToken').mockResolvedValue(undefined);
    session('tenant_admin', 'tenant-a');
    expect((await call('/api/v1/workflow/tokens/tok-1', { method: 'DELETE' })).status).toBe(200);
    expect(del).toHaveBeenCalledWith(expect.anything(), 'tenant-a', 'tok-1');
  });

  it('404s on a foreign token id', async () => {
    vi.spyOn(queries, 'listWorkflowTokens').mockResolvedValue([]);
    vi.spyOn(queries, 'deleteWorkflowToken').mockResolvedValue(undefined);
    session('tenant_admin', 'tenant-a');
    expect((await call('/api/v1/workflow/tokens/tok-9', { method: 'DELETE' })).status).toBe(404);
  });
});

describe('webhook endpoints', () => {
  it('creates a webhook for a manageable mailbox', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([]);
    const insert = vi.spyOn(queries, 'insertWorkflowSubscription').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-a');

    const response = await call('/api/v1/mailboxes/box-1/webhooks', json('POST', {
      url: 'https://n8n.example.com/webhook/mivra',
      events: ['message.received'],
      secret: 'a-very-long-secret-key',
    }));
    expect(response.status).toBe(201);
    const body = (await response.json()) as { data: { id: string; hasSecret: boolean } };
    expect(body.data.hasSecret).toBe(true);
    expect(insert).toHaveBeenCalledOnce();
    expect(insert.mock.calls[0][1].url).toBe('https://n8n.example.com/webhook/mivra');
  });

  it('defaults to message.received when no events are given', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([]);
    const insert = vi.spyOn(queries, 'insertWorkflowSubscription').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-a');

    const response = await call('/api/v1/mailboxes/box-1/webhooks', json('POST', {
      url: 'https://n8n.example.com/webhook/mivra',
    }));
    expect(response.status).toBe(201);
    // A hook that never asked for send events must not start receiving them.
    expect(insert.mock.calls[0][1].events).toBe('["message.received"]');
  });

  it('accepts the send events', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([]);
    const insert = vi.spyOn(queries, 'insertWorkflowSubscription').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-a');

    const response = await call('/api/v1/mailboxes/box-1/webhooks', json('POST', {
      url: 'https://n8n.example.com/webhook/mivra',
      events: ['message.sent', 'message.bounced', 'message.complained'],
    }));
    expect(response.status).toBe(201);
    expect(insert.mock.calls[0][1].events)
      .toBe('["message.sent","message.bounced","message.complained"]');
  });

  it('refuses plain http in production', async () => {
    const prod = { ...env, ENVIRONMENT: 'production' } as unknown as Env;
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([]);
    const insert = vi.spyOn(queries, 'insertWorkflowSubscription').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-a');

    const response = await handleApiRequest(
      new Request('https://mail.example.com/api/v1/mailboxes/box-1/webhooks', json('POST', {
        url: 'http://n8n.example.com/webhook',
      })),
      prod
    );
    expect(response.status).toBe(400);
    expect(insert).not.toHaveBeenCalled();
  });

  it('allows plain http in development', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([]);
    vi.spyOn(queries, 'insertWorkflowSubscription').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box-1/webhooks', json('POST', {
      url: 'http://localhost:5678/webhook/mivra',
    }));
    expect(response.status).toBe(201);
  });

  it('rejects an unknown event name', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([]);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box-1/webhooks', json('POST', {
      url: 'https://n8n.example.com/hook',
      events: ['message.deleted'],
    }));
    expect(response.status).toBe(400);
  });

  it('rejects a short secret', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([]);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box-1/webhooks', json('POST', {
      url: 'https://n8n.example.com/hook',
      secret: 'short',
    }));
    expect(response.status).toBe(400);
  });

  it('enforces the per-mailbox cap', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue(
      Array.from({ length: 10 }, (_, index) => ({ id: `w-${index}` })) as never
    );
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box-1/webhooks', json('POST', {
      url: 'https://n8n.example.com/one-too-many',
    }));
    expect(response.status).toBe(400);
  });

  it('denies managing webhooks for another tenant mailbox', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue(null);
    session('mailbox_owner', 'tenant-b');
    expect((await call('/api/v1/mailboxes/box-1/webhooks')).status).toBe(403);
  });

  it('does not leak the signing secret when listing', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'listWorkflowSubscriptions').mockResolvedValue([
      {
        id: 'w-1', tenant_id: 'tenant-a', mailbox_id: 'box-1', url: 'https://n8n.example.com/hook',
        secret: 'super-secret-value', events: '["message.received"]', enabled: 1,
        description: null, failure_count: 0, last_delivery_at: null, last_error: null,
        created_at: '', updated_at: '',
      },
    ]);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box-1/webhooks');
    const body = (await response.json()) as { data: { items: Record<string, unknown>[] } };
    expect(body.data.items[0].hasSecret).toBe(true);
    expect(body.data.items[0]).not.toHaveProperty('secret');
    expect(JSON.stringify(body)).not.toContain('super-secret-value');
  });

  it('pauses a webhook with enabled:false', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findWorkflowSubscription').mockResolvedValue({
      id: 'w-1', tenant_id: 'tenant-a', mailbox_id: 'box-1', url: 'https://n8n.example.com/hook',
      secret: null, events: '["message.received"]', enabled: 1,
      description: null, failure_count: 0, last_delivery_at: null, last_error: null,
      created_at: '', updated_at: '',
    });
    const update = vi.spyOn(queries, 'updateWorkflowSubscription').mockResolvedValue(undefined);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box-1/webhooks/w-1', json('PATCH', { enabled: false }));
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(
      expect.anything(), 'box-1', 'w-1', 'tenant-a', expect.objectContaining({ enabled: 0 })
    );
  });

  it('returns the delivery log', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findWorkflowSubscription').mockResolvedValue({
      id: 'w-1', tenant_id: 'tenant-a', mailbox_id: 'box-1', url: 'https://n8n.example.com/hook',
      secret: null, events: '["message.received"]', enabled: 1,
      description: null, failure_count: 0, last_delivery_at: null, last_error: null,
      created_at: '', updated_at: '',
    });
    vi.spyOn(queries, 'listWorkflowDeliveries').mockResolvedValue([
      {
        id: 'd-1', subscription_id: 'w-1', tenant_id: 'tenant-a', event: 'message.received',
        status_code: 200, attempt: 1, error: null, duration_ms: 42,
        created_at: '2026-12-06T00:00:00.000Z',
      },
    ]);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box-1/webhooks/w-1/deliveries');
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { items: { statusCode: number }[] } };
    expect(body.data.items[0].statusCode).toBe(200);
  });
});

describe('test delivery', () => {
  const hook = (enabled = 1) => ({
    id: 'w-1', tenant_id: 'tenant-a', mailbox_id: 'box-1', url: 'https://n8n.example.com/hook',
    secret: 'a-long-enough-secret', events: '["message.received"]', enabled,
    description: null, failure_count: 0, last_delivery_at: null, last_error: null,
    created_at: '', updated_at: '',
  });

  function stubHook() {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findWorkflowSubscription').mockResolvedValue(hook() as never);
    vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
    vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    vi.spyOn(queries, 'markWorkflowSubscriptionFailure').mockResolvedValue(undefined);
  }

  afterEach(() => vi.unstubAllGlobals());

  it('POSTs a test payload and reports the outcome', async () => {
    stubHook();
    let sent: { url: string; init: RequestInit } | null = null;
    vi.stubGlobal('fetch', (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch);
    session('mailbox_owner', 'tenant-a');

    const response = await call('/api/v1/mailboxes/box1/webhooks/w-1/test', { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { ok: boolean; statusCode: number } };
    expect(body.data).toMatchObject({ ok: true, statusCode: 200 });

    expect(sent).not.toBeNull();
    expect(sent!.url).toBe('https://n8n.example.com/hook');
    const headers = sent!.init.headers as Record<string, string>;
    expect(headers['X-Mivra-Event']).toBe('message.received');
    expect(headers['X-Mivra-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    const payload = JSON.parse(String(sent!.init.body)) as { test?: boolean; links: unknown; message: { id: string | null } };
    expect(payload.test).toBe(true);
    expect(payload.links).toBeNull();
    expect(payload.message.id).toBeNull();
  });

  it('tests the first event the subscription listens to', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findWorkflowSubscription')
      .mockResolvedValue({ ...hook(), events: '["message.sent"]' } as never);
    vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
    vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    let sent: { init: RequestInit } | null = null;
    vi.stubGlobal('fetch', (async (_url: string, init: RequestInit) => {
      sent = { init };
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch);
    session('mailbox_owner', 'tenant-a');

    const response = await call('/api/v1/mailboxes/box1/webhooks/w-1/test', { method: 'POST' });
    expect(response.status).toBe(200);

    expect(sent).not.toBeNull();
    const headers = sent!.init.headers as Record<string, string>;
    expect(headers['X-Mivra-Event']).toBe('message.sent');
    const payload = JSON.parse(String(sent!.init.body)) as {
      event: string; test?: boolean; send: { id: string | null }; links: unknown;
    };
    expect(payload.event).toBe('message.sent');
    expect(payload.test).toBe(true);
    expect(payload.send.id).toBeNull();
    expect(payload.links).toBeNull();
  });

  it('sends even when the subscription is paused', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findWorkflowSubscription').mockResolvedValue(hook(0) as never);
    vi.spyOn(queries, 'recordWorkflowDelivery').mockResolvedValue(undefined);
    vi.spyOn(queries, 'resetWorkflowSubscriptionFailure').mockResolvedValue(undefined);
    const fetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    session('mailbox_owner', 'tenant-a');

    const response = await call('/api/v1/mailboxes/box1/webhooks/w-1/test', { method: 'POST' });
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('returns a failed status instead of throwing when the endpoint is down', async () => {
    stubHook();
    vi.stubGlobal('fetch', (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch);
    session('mailbox_owner', 'tenant-a');

    const response = await call('/api/v1/mailboxes/box1/webhooks/w-1/test', { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { ok: boolean; statusCode: number; error: string } };
    expect(body.data.ok).toBe(false);
    expect(body.data.statusCode).toBe(0);
    expect(body.data.error).toContain('ECONNREFUSED');
  });

  it('404s for an unknown webhook', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue('owner');
    vi.spyOn(queries, 'findWorkflowSubscription').mockResolvedValue(null);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box1/webhooks/nope/test', { method: 'POST' });
    expect(response.status).toBe(404);
  });

  it('403s for a mailbox the caller cannot manage', async () => {
    vi.spyOn(queries, 'findMailboxById').mockResolvedValue(mailbox as never);
    vi.spyOn(queries, 'verifyUserMailboxAccess').mockResolvedValue(null);
    session('mailbox_owner', 'tenant-a');
    const response = await call('/api/v1/mailboxes/box1/webhooks/w-1/test', { method: 'POST' });
    expect(response.status).toBe(403);
  });
});
