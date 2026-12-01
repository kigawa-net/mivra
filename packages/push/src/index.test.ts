import { describe, expect, it } from 'vitest';
import {
  base64urlDecode,
  base64urlEncode,
  buildVapidAuthorization,
  isSubscriptionGone,
} from './index.js';

describe('base64url', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 255, 16, 32, 64, 128]);
    expect(base64urlDecode(base64urlEncode(bytes))).toEqual(bytes);
  });

  it('produces unpadded url-safe output', () => {
    expect(base64urlEncode(Uint8Array.from([255, 255]))).toBe('__8');
  });
});

describe('buildVapidAuthorization', () => {
  it('builds a vapid header with a three-part JWT for the endpoint origin', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const rawPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    const publicKey = base64urlEncode(rawPublic);

    const header = await buildVapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', {
      subject: 'mailto:admin@example.com',
      publicKey,
      privateJwk,
    });
    expect(header.startsWith('vapid t=')).toBe(true);
    expect(header).toContain(`k=${publicKey}`);
    const jwt = header.slice('vapid t='.length).split(', k=')[0];
    expect(jwt.split('.')).toHaveLength(3);
  });
});

describe('isSubscriptionGone', () => {
  it('flags 404 and 410 only', () => {
    expect(isSubscriptionGone(404)).toBe(true);
    expect(isSubscriptionGone(410)).toBe(true);
    expect(isSubscriptionGone(201)).toBe(false);
    expect(isSubscriptionGone(500)).toBe(false);
  });
});
