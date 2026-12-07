/**
 * Amazon SES email receiving (receipt rules) → Mivra's import endpoint.
 *
 * SES receives mail for a domain whose DNS lives **anywhere**: the customer adds
 * MX `inbound-smtp.<region>.amazonaws.com` plus the same verification records
 * they already publish for sending, so nothing has to move to Cloudflare.
 *
 * A receipt rule writes the raw message to S3 and publishes a notification to an
 * SNS topic, which POSTs here. This module holds the pure parsing and the signed
 * S3 read; the Worker does the I/O and hands the bytes to `/import/messages`.
 */
import { sha256Hex, signV4 } from '@mivra/aws-sigv4';

export type ParsedSesIngest =
  | { kind: 'confirm'; subscribeUrl: string }
  | {
      kind: 'receipt';
      /** Envelope recipients; only those that resolve to a mailbox are imported. */
      recipients: string[];
      /** SES message id, stable across SNS retries — part of the dedup key. */
      messageId: string;
      /** When SES received the mail (ISO 8601). */
      receivedAt: string;
      bucket: string;
      key: string;
    }
  | { kind: 'invalid'; message: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** SNS only ever confirms over its own endpoints; anything else is an SSRF primitive. */
const SNS_SUBSCRIBE_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\//;

/** Parse the body of a `POST /import/ses`. */
export function parseSesIngest(body: unknown): ParsedSesIngest {
  if (!isObject(body)) return { kind: 'invalid', message: 'Expected an object' };

  const type = typeof body.Type === 'string' ? body.Type : '';
  if (type === 'SubscriptionConfirmation') {
    const subscribeUrl = typeof body.SubscribeURL === 'string' ? body.SubscribeURL : '';
    if (!SNS_SUBSCRIBE_URL.test(subscribeUrl)) {
      return { kind: 'invalid', message: 'Invalid SubscribeURL' };
    }
    return { kind: 'confirm', subscribeUrl };
  }
  if (type !== '' && type !== 'Notification') {
    return { kind: 'invalid', message: `Unsupported Type: ${type}` };
  }

  // SNS wraps the SES notification in `Message`; accept a bare one as well.
  let notification: unknown = body;
  if (typeof body.Message === 'string') {
    try {
      notification = JSON.parse(body.Message);
    } catch {
      return { kind: 'invalid', message: 'Invalid SNS Message JSON' };
    }
  }
  return parseReceipt(notification);
}

function parseReceipt(notification: unknown): ParsedSesIngest {
  if (!isObject(notification)) return { kind: 'invalid', message: 'Expected an object' };
  const receipt = isObject(notification.receipt) ? notification.receipt : null;
  const mail = isObject(notification.mail) ? notification.mail : null;
  if (!receipt || !mail) return { kind: 'invalid', message: 'Missing receipt or mail' };

  const action = isObject(receipt.action) ? receipt.action : null;
  if (!action || action.type !== 'S3') {
    return { kind: 'invalid', message: 'Receipt action is not S3' };
  }
  const bucket = typeof action.bucketName === 'string' ? action.bucketName : '';
  const key = typeof action.objectKey === 'string' ? action.objectKey : '';
  if (!bucket || !key) return { kind: 'invalid', message: 'Missing S3 bucket or object key' };

  const recipients = Array.isArray(receipt.recipients)
    ? receipt.recipients.filter((item): item is string => typeof item === 'string' && item.includes('@'))
    : [];
  if (recipients.length === 0) return { kind: 'invalid', message: 'Missing recipients' };

  const messageId = typeof mail.messageId === 'string' ? mail.messageId.trim() : '';
  if (!messageId) return { kind: 'invalid', message: 'Missing mail.messageId' };

  const rawTimestamp = typeof mail.timestamp === 'string' ? mail.timestamp : '';
  const parsedAt = Date.parse(rawTimestamp);
  const receivedAt = Number.isNaN(parsedAt) ? new Date().toISOString() : new Date(parsedAt).toISOString();

  return { kind: 'receipt', recipients, messageId, receivedAt, bucket, key };
}

/**
 * Percent-encode one path segment the way SigV4 wants it: every byte outside the
 * RFC 3986 unreserved set, upper-case hex, UTF-8. `/` stays as the separator.
 */
function encodeSegment(segment: string): string {
  let out = '';
  for (const byte of new TextEncoder().encode(segment)) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/** Object keys may contain any character; the canonical URI must match the request exactly. */
export function encodeS3Key(key: string): string {
  return key.split('/').map(encodeSegment).join('/');
}

/**
 * GET one object out of S3 with SigV4 (virtual-hosted style, no payload).
 *
 * Throws on a non-2xx response so the caller can let SNS retry instead of
 * silently dropping the message.
 */
export async function fetchS3Object(input: {
  bucket: string;
  key: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  fetchImpl?: typeof fetch;
}): Promise<Uint8Array> {
  const host = `s3.${input.region}.amazonaws.com`;
  const path = `/${encodeSegment(input.bucket)}/${encodeS3Key(input.key)}`;
  const payloadHash = await sha256Hex('');
  const { authorization, xAmzDate } = await signV4({
    method: 'GET',
    path,
    region: input.region,
    service: 's3',
    headers: { host, 'x-amz-content-sha256': payloadHash },
    body: '',
    accessKeyId: input.accessKeyId,
    secretAccessKey: input.secretAccessKey,
  });

  const doFetch = input.fetchImpl ?? fetch;
  const response = await doFetch(`https://${host}${path}`, {
    method: 'GET',
    headers: {
      authorization,
      'x-amz-date': xAmzDate,
      'x-amz-content-sha256': payloadHash,
      host,
    },
  });
  if (!response.ok) {
    const text = (await response.text()).slice(0, 200);
    throw new Error(`S3 GET ${response.status}: ${text}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}
