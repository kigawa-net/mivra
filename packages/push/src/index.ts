/**
 * Minimal Web Push helpers for Cloudflare Workers.
 *
 * Mivra sends empty (payload-free) pushes: the push only wakes the service
 * worker, which then fetches the latest message over the authenticated API.
 * This avoids ECDH content encryption entirely; only the VAPID JWT (ES256)
 * needs WebCrypto.
 */

export interface VapidKeys {
  /** `mailto:` contact address placed in the JWT `sub` claim. */
  subject: string;
  /** Raw uncompressed P-256 public key, base64url-encoded (65 bytes). */
  publicKey: string;
  /** P-256 private key as JWK (must contain `d`). */
  privateJwk: JsonWebKey;
}

export function base64urlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64urlDecode(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function encodeJson(value: unknown): string {
  return base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

/**
 * Builds the `Authorization` header value for a push request to `endpoint`
 * (`vapid t=<jwt>, k=<publicKey>`), signing with the VAPID private key.
 */
export async function buildVapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  expiresInSeconds = 12 * 60 * 60
): Promise<string> {
  const url = new URL(endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const header = { typ: 'JWT', alg: 'ES256' };
  const payload = {
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
    sub: keys.subject,
  };
  const unsigned = `${encodeJson(header)}.${encodeJson(payload)}`;
  const key = await crypto.subtle.importKey(
    'jwk',
    keys.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      new TextEncoder().encode(unsigned)
    )
  );
  return `vapid t=${unsigned}.${base64urlEncode(signature)}, k=${keys.publicKey}`;
}

/**
 * Sends an empty push (no body, so no encryption is needed). Returns the
 * HTTP status from the push service. 404/410 mean the subscription is gone
 * and the stored row should be deleted.
 */
export async function sendEmptyPush(endpoint: string, vapidAuthorization: string): Promise<number> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidAuthorization,
      TTL: '86400',
      Urgency: 'normal',
    },
  });
  return response.status;
}

export function isSubscriptionGone(status: number): boolean {
  return status === 404 || status === 410;
}
