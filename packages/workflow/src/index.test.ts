import { describe, it, expect } from 'vitest';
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
