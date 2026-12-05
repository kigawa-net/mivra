/**
 * Workflow integration primitives shared by the web and parser Workers.
 *
 * The same token is used two ways, which is the point of the feature:
 *   1. Outbound: the parser POSTs a `message.received` event to each subscriber.
 *   2. Inbound: the workflow tool calls the normal REST API with
 *      `Authorization: Bearer <token>` to read the body or act on the message.
 *
 * Tokens are opaque (prefixed `mvw_`), 32 random bytes, and stored only as a
 * SHA-256 hash. A D1 dump therefore cannot be replayed against the API.
 */

/** Prefix every token shares, so it is recognizable in logs and leak scanners. */
export const TOKEN_PREFIX = 'mvw_';
/** Bytes of entropy in a token. 32 bytes = 256 bits, far beyond guessing. */
const TOKEN_BYTES = 32;
/** How much of the token is kept readable for identification (`mvw_` + 8 chars). */
const DISPLAY_PREFIX_LENGTH = 12;

export interface GeneratedToken {
  /** Shown to the tenant admin exactly once. */
  token: string;
  /** Stored in D1; also returned by `hashToken`. */
  hash: string;
  /** First 12 characters, stored so tokens can be listed without the secret. */
  prefix: string;
}

/** Cryptographically random, URL-safe token. */
export function generateToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return TOKEN_PREFIX + base64url(bytes);
}

/** SHA-256 of the token, hex-encoded. Deterministic and safe to index. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Derive the stored prefix (`mvw_xxxxxxxx`) from a token. */
export function tokenPrefix(token: string): string {
  return token.slice(0, DISPLAY_PREFIX_LENGTH);
}

/** Create a token and its stored form in one step. */
export async function generateTokenWithHash(): Promise<GeneratedToken> {
  const token = generateToken();
  return { token, hash: await hashToken(token), prefix: tokenPrefix(token) };
}

/** Extract a bearer token from an `Authorization` header. */
export function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
  return token;
}

/**
 * Timing-safe comparison of two hex-encoded digests. Tokens themselves are
 * looked up by hash, so this guards the HMAC signature path.
 */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** HMAC-SHA256 of the raw request body, hex-encoded, for `X-Mivra-Signature`. */
export async function signPayload(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Verify an `X-Mivra-Signature: sha256=<hex>` header against the body. */
export async function verifySignature(
  secret: string,
  body: string,
  header: string | null
): Promise<boolean> {
  if (!header) return false;
  const value = /^sha256=([0-9a-f]{64})$/i.exec(header.trim())?.[1];
  if (!value) return false;
  return timingSafeEqualHex(await signPayload(secret, body), value);
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Event names a subscription can ask for. */
export const WORKFLOW_EVENTS = ['message.received'] as const;
export type WorkflowEvent = (typeof WORKFLOW_EVENTS)[number];

export interface MessageReceivedEvent {
  event: 'message.received';
  version: 1;
  /** When Mivra emitted the event (ISO 8601). */
  deliveredAt: string;
  tenant: { id: string };
  mailbox: { id: string; address: string };
  message: {
    id: string;
    /** Placement id, needed to act on the message through the REST API. */
    mailboxMessageId: string;
    subject: string | null;
    /** Sender address (empty string when the header could not be parsed). */
    from: string | null;
    fromName: string | null;
    to: string[];
    cc: string[];
    receivedAt: string;
    sizeBytes: number;
    attachmentCount: number;
    /** Always true here; filters that archive/junk a message do not emit. */
    folder: 'inbox';
  };
  /** Absolute URLs the workflow can call with the same token. */
  links: {
    message: string;
    body: string;
    raw: string;
  };
}

/** Whether a subscription's stored `events` JSON includes the given event. */
export function subscriptionListensTo(eventsJson: string, event: WorkflowEvent): boolean {
  try {
    const parsed: unknown = JSON.parse(eventsJson);
    return Array.isArray(parsed) && parsed.includes(event);
  } catch {
    return false;
  }
}

/**
 * Webhook bodies must be small and deterministic. Metadata only; the workflow
 * fetches the body over the API so a large attachment never inflates the hook.
 */
export interface WebhookDeliveryResult {
  ok: boolean;
  statusCode: number;
  error: string | null;
  durationMs: number;
}

/** POST one event to a subscriber, with an optional HMAC signature. */
export async function deliverWebhook(input: {
  url: string;
  secret: string | null;
  event: WorkflowEvent;
  payload: unknown;
  /** Allow plain http for local testing; production callers pass false. */
  allowInsecure?: boolean;
  timeoutMs?: number;
}): Promise<WebhookDeliveryResult> {
  const started = Date.now();

  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    return { ok: false, statusCode: 0, error: 'Invalid webhook URL', durationMs: Date.now() - started };
  }
  const secure = url.protocol === 'https:';
  const insecureAllowed = input.allowInsecure === true && url.protocol === 'http:';
  if (!secure && !insecureAllowed) {
    return {
      ok: false,
      statusCode: 0,
      error: 'Webhook URL must use https',
      durationMs: Date.now() - started,
    };
  }

  const body = JSON.stringify(input.payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'Mivra-Webhook/1',
    'X-Mivra-Event': input.event,
  };
  if (input.secret) {
    headers['X-Mivra-Signature'] = `sha256=${await signPayload(input.secret, body)}`;
  }

  try {
    const response = await fetch(url.toString(), {
      method: 'POST',
      headers,
      body,
      // AbortSignal.timeout is available in Workers; a slow endpoint must not
      // stall the queue consumer.
      signal: AbortSignal.timeout(input.timeoutMs ?? 8_000),
    });
    return {
      ok: response.status >= 200 && response.status < 300,
      statusCode: response.status,
      error: response.ok ? null : `Webhook responded ${response.status}`,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      statusCode: 0,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  }
}
