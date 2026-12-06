/**
 * Workflow integration primitives shared by the web, parser, sender and
 * ses-events Workers.
 *
 * The same token is used two ways, which is the point of the feature:
 *   1. Outbound: Mivra POSTs an event (`message.received`, `message.sent`,
 *      `message.bounced`, `message.complained`) to each subscriber.
 *   2. Inbound: the workflow tool calls the normal REST API with
 *      `Authorization: Bearer <token>` to read the body or act on the message.
 *
 * Tokens are opaque (prefixed `mvw_`), 32 random bytes, and stored only as a
 * SHA-256 hash. A D1 dump therefore cannot be replayed against the API.
 */
import { queries, type WorkflowSubscriptionRow } from '@mivra/database';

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

/**
 * Event names a subscription can ask for.
 *
 * `message.received` is inbound mail; the other three describe a send Mivra
 * performed. A subscription may listen to any combination.
 */
export const WORKFLOW_EVENTS = [
  'message.received',
  'message.sent',
  'message.bounced',
  'message.complained',
] as const;
export type WorkflowEvent = (typeof WORKFLOW_EVENTS)[number];

/** Events that describe a send rather than a received message. */
export type SendEventName = Exclude<WorkflowEvent, 'message.received'>;

export interface MessageReceivedEvent {
  event: 'message.received';
  version: 1;
  /**
   * Present only on a manual test delivery. A test has no message behind it, so
   * `message.id` and `links` are null; branch on this before acting.
   */
  test?: true;
  /** When Mivra emitted the event (ISO 8601). */
  deliveredAt: string;
  tenant: { id: string };
  mailbox: { id: string; address: string };
  message: {
    /** `null` on a test delivery, where no message exists. */
    id: string | null;
    /** Placement id, needed to act on the message through the REST API. */
    mailboxMessageId: string | null;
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
  /** Absolute URLs the workflow can call with the same token. `null` on a test. */
  links: {
    message: string;
    body: string;
    raw: string;
  } | null;
}

/**
 * Payload for a send Mivra performed: accepted by SES, bounced, or complained.
 *
 * `message.received` carries the inbound message; this carries the outbound one.
 * There is no body link because a send's raw MIME is the outbound copy — fetch
 * `links.message` with the same token if the workflow needs more than metadata.
 */
export interface SendEvent {
  event: SendEventName;
  version: 1;
  /**
   * Present only on a manual test delivery. `send.id`, `message.id` and `links`
   * are `null`; branch on this before acting.
   */
  test?: true;
  /** When Mivra emitted the event (ISO 8601). */
  deliveredAt: string;
  tenant: { id: string };
  mailbox: { id: string; address: string };
  send: {
    /** `null` on a test delivery, where no send exists. */
    id: string | null;
    /** `send_jobs.status` at the time of the event. */
    status: string;
    /** SES message id; `null` until SES accepted the send. */
    sesMessageId: string | null;
    /** Bounce/complaint reason. `null` on `message.sent`. */
    error: string | null;
  };
  message: {
    /** Sent-folder copy of the message; `null` on a test or when not linked yet. */
    id: string | null;
    subject: string | null;
    to: string[];
    /** When the send was queued (`send_jobs.created_at`). */
    queuedAt: string;
  };
  /** Absolute URL of the sent message. `null` on a test or when unlinked. */
  links: { message: string } | null;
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

/** Absolute origin used to build the `links` in a real payload. */
export type WebhookBaseUrl = string;

export interface RealMessageInput {
  tenantId: string;
  mailbox: { id: string; address: string };
  message: {
    id: string;
    mailboxMessageId: string;
    subject: string | null;
    from: string | null;
    fromName: string | null;
    to: string[];
    cc: string[];
    receivedAt: string;
    sizeBytes: number;
    attachmentCount: number;
  };
  baseUrl: WebhookBaseUrl;
  deliveredAt?: string;
}

/**
 * Payload for a message that actually landed in an inbox.
 *
 * The parser and the manual test both build through here so a workflow written
 * against the test payload keeps working when real mail arrives.
 */
export function buildMessageReceivedEvent(input: RealMessageInput): MessageReceivedEvent {
  const { baseUrl, message } = input;
  return {
    event: 'message.received',
    version: 1,
    deliveredAt: input.deliveredAt ?? new Date().toISOString(),
    tenant: { id: input.tenantId },
    mailbox: { id: input.mailbox.id, address: input.mailbox.address },
    message: {
      id: message.id,
      mailboxMessageId: message.mailboxMessageId,
      subject: message.subject,
      from: message.from,
      fromName: message.fromName,
      to: message.to,
      cc: message.cc,
      receivedAt: message.receivedAt,
      sizeBytes: message.sizeBytes,
      attachmentCount: message.attachmentCount,
      folder: 'inbox',
    },
    links: {
      message: `${baseUrl}/api/v1/messages/${message.id}`,
      body: `${baseUrl}/api/v1/messages/${message.id}/body`,
      raw: `${baseUrl}/api/v1/mailboxes/${input.mailbox.id}/messages/${message.mailboxMessageId}/raw`,
    },
  };
}

/**
 * Payload for the manual "send a test" action.
 *
 * It carries `test: true` and null `id` / `links` because no message exists
 * behind it, so a workflow can branch on `test` and never act on a test by
 * mistake.
 */
export function buildTestMessageReceivedEvent(input: {
  tenantId: string;
  mailbox: { id: string; address: string };
  deliveredAt?: string;
}): MessageReceivedEvent {
  const now = input.deliveredAt ?? new Date().toISOString();
  return {
    event: 'message.received',
    version: 1,
    test: true,
    deliveredAt: now,
    tenant: { id: input.tenantId },
    mailbox: { id: input.mailbox.id, address: input.mailbox.address },
    message: {
      id: null,
      mailboxMessageId: null,
      subject: 'Mivra webhook test',
      from: null,
      fromName: null,
      to: [input.mailbox.address],
      cc: [],
      receivedAt: now,
      sizeBytes: 0,
      attachmentCount: 0,
      folder: 'inbox',
    },
    links: null,
  };
}

export interface SendEventInput {
  event: SendEventName;
  tenantId: string;
  mailbox: { id: string; address: string };
  send: { id: string; status: string; sesMessageId: string | null; error: string | null };
  message: { id: string | null; subject: string | null; to: string[]; queuedAt: string };
  baseUrl: WebhookBaseUrl;
  deliveredAt?: string;
}

/**
 * Payload for a send Mivra performed.
 *
 * Built once per event and shared by every subscription, so a workflow written
 * against a `message.sent` payload keeps working when the same mailbox also
 * reports a bounce.
 */
export function buildSendEvent(input: SendEventInput): SendEvent {
  return {
    event: input.event,
    version: 1,
    deliveredAt: input.deliveredAt ?? new Date().toISOString(),
    tenant: { id: input.tenantId },
    mailbox: { id: input.mailbox.id, address: input.mailbox.address },
    send: {
      id: input.send.id,
      status: input.send.status,
      sesMessageId: input.send.sesMessageId,
      error: input.send.error,
    },
    message: {
      id: input.message.id,
      subject: input.message.subject,
      to: input.message.to,
      queuedAt: input.message.queuedAt,
    },
    links: input.message.id ? { message: `${input.baseUrl}/api/v1/messages/${input.message.id}` } : null,
  };
}

/**
 * Payload for the manual "send a test" action, for a send-related event.
 *
 * Same contract as `buildTestMessageReceivedEvent`: `test: true` with null
 * `send.id`, `message.id` and `links`, so a workflow can branch on `test` and
 * never act on a test by mistake.
 */
export function buildTestSendEvent(input: {
  event: SendEventName;
  tenantId: string;
  mailbox: { id: string; address: string };
  deliveredAt?: string;
}): SendEvent {
  const now = input.deliveredAt ?? new Date().toISOString();
  return {
    event: input.event,
    version: 1,
    test: true,
    deliveredAt: now,
    tenant: { id: input.tenantId },
    mailbox: { id: input.mailbox.id, address: input.mailbox.address },
    send: { id: null, status: 'accepted_by_ses', sesMessageId: null, error: null },
    message: { id: null, subject: 'Mivra webhook test', to: [input.mailbox.address], queuedAt: now },
    links: null,
  };
}

/** Test payload for whichever event the subscription actually listens to. */
export function buildTestEvent(
  event: WorkflowEvent,
  input: { tenantId: string; mailbox: { id: string; address: string }; deliveredAt?: string }
): MessageReceivedEvent | SendEvent {
  return event === 'message.received'
    ? buildTestMessageReceivedEvent(input)
    : buildTestSendEvent({ ...input, event });
}

/**
 * POST a send-related event to every subscription on the mailbox that listens
 * for it. Best effort: it looks up the subscriptions, builds one payload and
 * delivers it, and never throws — a broken workflow must not fail a send or make
 * an SNS notification retry.
 */
export async function notifySendEvent(input: {
  db: D1Database;
  event: SendEventName;
  tenantId: string;
  mailbox: { id: string; address: string };
  send: { id: string; status: string; sesMessageId: string | null; error: string | null };
  message: { id: string | null; subject: string | null; to: string[]; queuedAt: string };
  baseUrl: string;
  allowInsecure?: boolean;
  disableAt?: number;
}): Promise<void> {
  let subscriptions: WorkflowSubscriptionRow[];
  try {
    subscriptions = await queries.listEnabledWorkflowSubscriptionsForMailbox(input.db, input.mailbox.id);
  } catch (error) {
    console.error(JSON.stringify({
      event: 'workflow_subscriptions_lookup_failed',
      mailboxId: input.mailbox.id,
      error: error instanceof Error ? error.message : String(error),
    }));
    return;
  }
  if (subscriptions.length === 0) return;

  const payload = buildSendEvent({
    event: input.event,
    tenantId: input.tenantId,
    mailbox: input.mailbox,
    send: input.send,
    message: input.message,
    baseUrl: input.baseUrl,
  });

  for (const subscription of subscriptions) {
    if (!subscriptionListensTo(subscription.events, input.event)) continue;
    try {
      const result = await deliverAndRecord({
        db: input.db,
        subscription,
        event: input.event,
        payload,
        allowInsecure: input.allowInsecure,
        disableAt: input.disableAt,
      });
      if (!result.recorded) {
        console.error(JSON.stringify({
          event: 'workflow_delivery_record_failed',
          subscriptionId: subscription.id,
          error: result.recordError ?? 'unknown',
        }));
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: 'workflow_delivery_failed',
        subscriptionId: subscription.id,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }
}

export interface DeliverAndRecordResult extends WebhookDeliveryResult {
  /** False when the delivery log could not be written (the send still happened). */
  recorded: boolean;
  /** Why the log write failed, when `recorded` is false. */
  recordError?: string;
}

/**
 * POST one event and persist the outcome.
 *
 * Failure accounting matches the parser: a success resets the streak, a failure
 * increments it and disables the subscription at the caller's threshold. A
 * logging failure never fails the request — the delivery is what matters.
 */
export async function deliverAndRecord(input: {
  db: D1Database;
  subscription: Pick<WorkflowSubscriptionRow, 'id' | 'tenant_id' | 'url' | 'secret'>;
  event: WorkflowEvent;
  payload: unknown;
  allowInsecure?: boolean;
  /** Consecutive failures before the subscription disables itself. */
  disableAt?: number;
}): Promise<DeliverAndRecordResult> {
  const result = await deliverWebhook({
    url: input.subscription.url,
    secret: input.subscription.secret,
    event: input.event,
    payload: input.payload,
    allowInsecure: input.allowInsecure,
  });

  const now = new Date().toISOString();
  let recorded = true;
  try {
    await queries.recordWorkflowDelivery(input.db, {
      id: crypto.randomUUID(),
      subscription_id: input.subscription.id,
      tenant_id: input.subscription.tenant_id,
      event: input.event,
      status_code: result.statusCode,
      attempt: 1,
      error: result.error,
      duration_ms: result.durationMs,
      created_at: now,
    });
    if (result.ok) {
      await queries.resetWorkflowSubscriptionFailure(input.db, input.subscription.id, now);
    } else {
      await queries.markWorkflowSubscriptionFailure(
        input.db,
        input.subscription.id,
        result.error ?? 'Webhook failed',
        now,
        input.disableAt ?? 10,
      );
    }
  } catch (error) {
    recorded = false;
    return {
      ...result,
      recorded,
      recordError: error instanceof Error ? error.message : String(error),
    };
  }

  return { ...result, recorded };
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
