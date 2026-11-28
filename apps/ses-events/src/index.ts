import type { SendJobRow } from '@mivra/database';
import { generateUuidV7, type DeliveryEventType } from '@mivra/domain';
import type { JsonObject } from './types.js';

export interface Env {
  DB: D1Database;
  ENVIRONMENT: string;
  /** When set, /api/v1/ses/events requires it as a Bearer token or a `token` query parameter. */
  SES_EVENTS_TOKEN?: string;
}

/** Compares two strings without leaking their length through early return. */
function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/**
 * Accepts either `Authorization: Bearer <token>` or `?token=<token>`.
 * SNS subscriptions can only add credentials through the subscription URL,
 * so the query parameter exists as well. Without SES_EVENTS_TOKEN the
 * endpoint stays open (development and older deployments).
 */
function isAuthorized(request: Request, env: Env): boolean {
  const expected = env.SES_EVENTS_TOKEN?.trim();
  if (!expected) return true;
  const header = request.headers.get('Authorization');
  if (header?.startsWith('Bearer ') && timingSafeEqual(header.slice(7).trim(), expected)) return true;
  const token = new URL(request.url).searchParams.get('token');
  return token !== null && timingSafeEqual(token, expected);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health' || url.pathname === '/api/v1/health') {
      return Response.json({ status: 'healthy', service: 'mivra-ses-events' });
    }
    if (url.pathname === '/api/v1/ses/events' && request.method === 'POST') {
      if (!isAuthorized(request, env)) {
        return Response.json({ error: 'Unauthorized' }, { status: 401 });
      }
      return handleSesEvents(request, env);
    }
    return new Response('Not Found', { status: 404 });
  },
};

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Confirms an SNS HTTPS subscription. Only Amazon SNS endpoints are fetched, so a
 * caller cannot turn this into an arbitrary outbound request (SSRF). The caller has
 * already been authenticated with SES_EVENTS_TOKEN, which SNS includes in the
 * subscription URL.
 */
async function confirmSubscription(body: JsonObject): Promise<Response> {
  const subscribeUrl = typeof body.SubscribeURL === 'string' ? body.SubscribeURL : '';
  if (!/^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\//.test(subscribeUrl)) {
    return Response.json({ error: 'Invalid SubscribeURL' }, { status: 400 });
  }
  try {
    const response = await fetch(subscribeUrl);
    if (!response.ok) {
      console.error(JSON.stringify({ event: 'sns_confirm_failed', status: response.status }));
      return Response.json({ error: 'Subscription confirmation failed' }, { status: 502 });
    }
  } catch (error) {
    console.error(JSON.stringify({
      event: 'sns_confirm_error',
      error: error instanceof Error ? error.message : String(error),
    }));
    return Response.json({ error: 'Subscription confirmation failed' }, { status: 502 });
  }
  console.log(JSON.stringify({ event: 'sns_subscription_confirmed', topicArn: body.TopicArn }));
  return Response.json({ status: 'subscription_confirmed' });
}

function mapEventType(eventType: string): DeliveryEventType | null {
  switch (eventType) {
    case 'Delivery': return 'delivered';
    case 'Bounce': return 'bounced';
    case 'Complaint': return 'complained';
    case 'Reject': return 'reject';
    case 'Open': return 'open';
    case 'Click': return 'click';
    default: return null;
  }
}

async function handleSesEvents(request: Request, env: Env): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Empty or invalid JSON body' }, { status: 400 });
  }
  if (!isObject(body)) {
    return Response.json({ error: 'Expected an event object' }, { status: 400 });
  }

  if (body.Type === 'SubscriptionConfirmation') {
    return confirmSubscription(body);
  }

  if (body.Type === 'Notification') {
    // SNS MessageId identifies the envelope, not the SES send job.
    if (typeof body.Message !== 'string') {
      return Response.json({ error: 'Missing SNS Message' }, { status: 400 });
    }
    try {
      body = JSON.parse(body.Message);
    } catch {
      return Response.json({ error: 'Invalid SNS Message JSON' }, { status: 400 });
    }
  }
  if (isObject(body) && 'version' in body && 'event' in body) {
    body = body.event;
  }
  if (!isObject(body) || typeof body.eventType !== 'string' || !body.eventType.trim()) {
    return Response.json({ error: 'Missing eventType' }, { status: 400 });
  }

  try {
    return await processSesEvent(body, env);
  } catch (error) {
    console.error(JSON.stringify({
      event: 'ses_event_processing_error',
      error: error instanceof Error ? error.message : String(error),
    }));
    return Response.json({ error: 'Processing error' }, { status: 500 });
  }
}

async function processSesEvent(event: JsonObject, env: Env): Promise<Response> {
  const eventType = String(event.eventType);
  const type = mapEventType(eventType);
  if (!type) {
    console.warn(JSON.stringify({ event: 'unknown_ses_event_type', eventType }));
    return Response.json({ status: 'ignored', eventType });
  }

  if (!isObject(event.mail) || typeof event.mail.messageId !== 'string' || !event.mail.messageId.trim()) {
    return Response.json({ error: 'Missing mail.messageId' }, { status: 400 });
  }
  const sesMessageId = event.mail.messageId;
  const detail = event[eventType.toLowerCase()];
  // Reject events have no event timestamp; use the SES mail timestamp.
  const timestamp = isObject(detail) ? detail.timestamp ?? event.mail.timestamp : event.mail.timestamp;
  if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) {
    return Response.json({ error: 'Missing or invalid event timestamp' }, { status: 400 });
  }
  const job = await env.DB.prepare('SELECT * FROM send_jobs WHERE ses_message_id = ?')
    .bind(sesMessageId).first<SendJobRow>();
  if (!job) {
    // SES can publish before the sender has saved its SES message ID. Allow retries.
    console.warn(JSON.stringify({ event: 'ses_send_job_not_found', sesMessageId, eventType }));
    return Response.json({ error: 'Send job not found' }, { status: 503 });
  }

  const now = new Date().toISOString();
  const statements = [env.DB.prepare(
    'INSERT INTO delivery_events (id, send_job_id, type, payload_json, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(generateUuidV7(), job.id, type, JSON.stringify(event), timestamp, now)];

  if (type === 'bounced' || type === 'complained' || type === 'reject') {
    const reason = isObject(detail) && typeof detail.reason === 'string' ? detail.reason : `SES ${eventType}`;
    statements.push(env.DB.prepare(
      "UPDATE send_jobs SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?"
    ).bind(reason, now, job.id));
  } else if (type === 'delivered') {
    // Late delivery notifications must not overwrite a bounce or complaint failure.
    statements.push(env.DB.prepare(
      "UPDATE send_jobs SET status = 'accepted_by_ses', error_message = NULL, updated_at = ? WHERE id = ? AND status != 'failed'"
    ).bind(now, job.id));
  }
  // Keep the event and status update atomic if either statement fails.
  await env.DB.batch(statements);
  console.log(JSON.stringify({ event: 'ses_event_processed', sendJobId: job.id, sesMessageId, type }));
  return Response.json({ status: 'processed' });
}
