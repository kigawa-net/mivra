import { queries, type MessageAddressRow } from '@mivra/database';
import { generateUuidV7, type ReceiveQueueMessage, type SendQueueMessage } from '@mivra/domain';
import { parseEmailAddress } from '@mivra/mail';
import { buildVapidAuthorization, isSubscriptionGone, sendEmptyPush, type VapidKeys } from '@mivra/push';
import {
  deliverWebhook,
  subscriptionListensTo,
  type MessageReceivedEvent,
} from '@mivra/workflow';
import { StorageKeys, getR2ObjectText, putR2Object } from '@mivra/storage';
import { autoReplySubject, buildAutoReplyMime, isAutomatedMessage, parseFromAddress } from './autoreply.js';

export interface Env {
  DB: D1Database;
  MAIL_STORAGE: R2Bucket;
  ENVIRONMENT: string;
  /** Raw uncompressed P-256 VAPID public key (base64url). Empty when push is not configured. */
  VAPID_PUBLIC_KEY?: string;
  /** P-256 VAPID private key as a JWK JSON string (Worker secret). */
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** Outbound queue used for vacation auto-replies; auto-reply is skipped when absent. */
  SEND_QUEUE?: Queue<SendQueueMessage>;
  /** Absolute origin used to build links in webhook payloads (e.g. https://mivra.kigawa.net). */
  PUBLIC_BASE_URL?: string;
}

interface MimePart {
  headers: string;
  body: string;
  contentType: string;
  parts?: MimePart[];
  isAlternative?: boolean;
}

interface MimeMultipart extends MimePart {
  parts: MimePart[];
  isAlternative: boolean;
}

interface ParsedAttachment {
  filename: string;
  contentType: string;
  contentId: string | null;
  isInline: boolean;
  content: Uint8Array;
}

interface ParsedMessage {
  messageIdHeader: string | null;
  attachments: ParsedAttachment[];
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
}

export default {
  async queue(
    batch: MessageBatch<ReceiveQueueMessage>,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    for (const msg of batch.messages) {
      const { messageId, tenantId, r2RawKey } = msg.body;
      try {
        console.log(JSON.stringify({ event: 'parse_started', messageId }));
        await queries.updateMessageParseStatus(env.DB, messageId, 'parsing');
        const rawEml = await getR2ObjectText(env.MAIL_STORAGE, r2RawKey);
        if (rawEml === null) {
          throw new Error(`Raw EML not found at key: ${r2RawKey}`);
        }
        const parseResult = await parseMimeMessage(rawEml);
        if (parseResult.bodyText !== null) {
          await putR2Object(env.MAIL_STORAGE, StorageKeys.messageBodyText(tenantId, messageId),
            parseResult.bodyText, { contentType: 'text/plain; charset=utf-8' });
        }
        if (parseResult.bodyHtml !== null) {
          await putR2Object(env.MAIL_STORAGE, StorageKeys.messageBodyHtml(tenantId, messageId),
            parseResult.bodyHtml, { contentType: 'text/html; charset=utf-8' });
        }
        const addresses = await commitMessageMetadata(env, messageId, tenantId, r2RawKey, rawEml, parseResult);
        await queries.updateMessageParseStatus(env.DB, messageId, 'ready',
          parseResult.subject ?? undefined, new TextEncoder().encode(rawEml).byteLength);
        const notifyIds = await applyMailFilters(env, msg.body.mailboxIds ?? [], messageId, parseResult, addresses);
        console.log(JSON.stringify({ event: 'parse_completed', messageId }));
        // Vacation auto-replies are best effort and must never fail the parse.
        await sendAutoReplies(env, msg.body, rawEml, parseResult);
        // Wake subscribed browsers so a closed tab can still notify. Best
        // effort: a push failure must never fail the parse.
        const pushTask = notifySubscribers(env, notifyIds).catch((error) => {
          console.error(JSON.stringify({
            event: 'push_fanout_failed',
            messageId,
            error: error instanceof Error ? error.message : String(error),
          }));
        });
        if (typeof ctx.waitUntil === 'function') ctx.waitUntil(pushTask);
        else await pushTask;
        // Workflow webhooks (n8n / Zapier / Make). Same rule as push: a dead
        // endpoint must never fail the parse or bounce the message.
        const webhookTask = notifyWorkflows(env, msg.body, messageId, notifyIds, parseResult, addresses)
          .catch((error) => {
            console.error(JSON.stringify({
              event: 'workflow_fanout_failed',
              messageId,
              error: error instanceof Error ? error.message : String(error),
            }));
          });
        if (typeof ctx.waitUntil === 'function') ctx.waitUntil(webhookTask);
        else await webhookTask;
        msg.ack();
      } catch (error) {
        console.error(JSON.stringify({ event: 'parse_failed', messageId,
          error: error instanceof Error ? error.message : String(error) }));
        try {
          await queries.updateMessageParseStatus(env.DB, messageId, 'parse_failed');
        } catch (statusError) {
          console.error(JSON.stringify({ event: 'parse_status_update_failed', messageId,
            error: statusError instanceof Error ? statusError.message : String(statusError) }));
        }
        msg.retry();
      }
    }
  },
};

/**
 * POST a `message.received` event to every enabled webhook on the mailboxes that
 * should notify. Best effort: failures are recorded per subscription and never
 * throw, so a broken workflow cannot bounce mail.
 */
async function notifyWorkflows(
  env: Env,
  body: ReceiveQueueMessage,
  messageId: string,
  notifyIds: string[],
  parseResult: ParsedMessage,
  addresses: MessageAddressRow[],
): Promise<void> {
  if (notifyIds.length === 0) return;
  const from = addresses.find((address) => address.type === 'from') ?? null;
  const to = addresses.filter((address) => address.type === 'to').map((address) => address.address);
  const cc = addresses.filter((address) => address.type === 'cc').map((address) => address.address);
  const allowInsecure = env.ENVIRONMENT !== 'production';

  for (const mailboxId of notifyIds) {
    let subscriptions;
    try {
      subscriptions = await queries.listEnabledWorkflowSubscriptionsForMailbox(env.DB, mailboxId);
    } catch (error) {
      console.error(JSON.stringify({
        event: 'workflow_subscriptions_lookup_failed',
        mailboxId,
        error: error instanceof Error ? error.message : String(error),
      }));
      continue;
    }
    if (subscriptions.length === 0) continue;

    const mailbox = await queries.findMailboxById(env.DB, mailboxId);
    if (!mailbox) continue;
    const placement = await queries.findMailboxMessageByMessage(env.DB, mailboxId, messageId);
    if (!placement) continue;
    // A filter that archived or junked the message already silenced the push;
    // the webhook follows the same rule.
    if (placement.folder !== 'inbox') continue;

    for (const subscription of subscriptions) {
      if (!subscriptionListensTo(subscription.events, 'message.received')) continue;

      const payload: MessageReceivedEvent = {
        event: 'message.received',
        version: 1,
        deliveredAt: new Date().toISOString(),
        tenant: { id: body.tenantId },
        mailbox: { id: mailbox.id, address: mailbox.address },
        message: {
          id: messageId,
          mailboxMessageId: placement.id,
          subject: parseResult.subject,
          from: from?.address ?? null,
          fromName: from?.display_name ?? null,
          to,
          cc,
          receivedAt: body.receivedAt,
          sizeBytes: 0,
          attachmentCount: parseResult.attachments.filter((attachment) => !attachment.isInline).length,
          folder: 'inbox',
        },
        links: {
          message: `${env.PUBLIC_BASE_URL ?? ''}/api/v1/messages/${messageId}`,
          body: `${env.PUBLIC_BASE_URL ?? ''}/api/v1/messages/${messageId}/body`,
          raw: `${env.PUBLIC_BASE_URL ?? ''}/api/v1/mailboxes/${mailboxId}/messages/${placement.id}/raw`,
        },
      };

      const result = await deliverWebhook({
        url: subscription.url,
        secret: subscription.secret,
        event: 'message.received',
        payload,
        allowInsecure,
      });

      const now = new Date().toISOString();
      try {
        await queries.recordWorkflowDelivery(env.DB, {
          id: crypto.randomUUID(),
          subscription_id: subscription.id,
          tenant_id: subscription.tenant_id,
          event: 'message.received',
          status_code: result.statusCode,
          attempt: 1,
          error: result.error,
          duration_ms: result.durationMs,
          created_at: now,
        });
        if (result.ok) {
          await queries.resetWorkflowSubscriptionFailure(env.DB, subscription.id, now);
        } else {
          await queries.markWorkflowSubscriptionFailure(
            env.DB, subscription.id, result.error ?? 'Webhook failed', now, 10
          );
        }
      } catch (error) {
        console.error(JSON.stringify({
          event: 'workflow_delivery_record_failed',
          subscriptionId: subscription.id,
          error: error instanceof Error ? error.message : String(error),
        }));
      }
    }
  }
}

/** Wake subscribed browsers for the given mailboxes. Best effort: never throws. */
async function notifySubscribers(env: Env, mailboxIds: string[]): Promise<void> {
  if (mailboxIds.length === 0) return;
  const publicKey = env.VAPID_PUBLIC_KEY;
  const privateKeyJson = env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKeyJson) return; // Push is not configured.
  let privateJwk: JsonWebKey;
  try {
    privateJwk = JSON.parse(privateKeyJson) as JsonWebKey;
  } catch {
    return;
  }
  const keys: VapidKeys = { subject: env.VAPID_SUBJECT ?? 'mailto:admin@mivra', publicKey, privateJwk };
  const seen = new Set<string>();
  const authCache = new Map<string, Promise<string>>();
  const authFor = (endpoint: string): Promise<string> => {
    const origin = new URL(endpoint).origin;
    let pending = authCache.get(origin);
    if (!pending) {
      pending = buildVapidAuthorization(endpoint, keys);
      authCache.set(origin, pending);
    }
    return pending;
  };
  for (const mailboxId of mailboxIds) {
    let subs;
    try {
      subs = await queries.listPushSubscriptionsForMailbox(env.DB, mailboxId);
    } catch (error) {
      console.error(JSON.stringify({
        event: 'push_subscriptions_lookup_failed',
        mailboxId,
        error: error instanceof Error ? error.message : String(error),
      }));
      continue;
    }
    for (const sub of subs) {
      if (seen.has(sub.endpoint)) continue;
      seen.add(sub.endpoint);
      try {
        const status = await sendEmptyPush(sub.endpoint, await authFor(sub.endpoint));
        if (isSubscriptionGone(status)) {
          await queries.deletePushSubscriptionByEndpoint(env.DB, sub.endpoint);
        } else if (status < 200 || status >= 300) {
          console.error(JSON.stringify({ event: 'push_send_failed', status, endpoint: sub.endpoint }));
        }
      } catch (error) {
        console.error(JSON.stringify({
          event: 'push_send_failed',
          endpoint: sub.endpoint,
          error: error instanceof Error ? error.message : String(error),
        }));
      }
    }
  }
}

async function parseMimeMessage(rawEml: string): Promise<ParsedMessage> {
  const root = parseMimeParts(rawEml);
  if (!root) throw new Error('Failed to parse MIME structure');
  const result: ParsedMessage = {
    messageIdHeader: extractHeaderValue(root.headers, 'message-id'),
    subject: decodeMimeWords(extractHeaderValue(root.headers, 'subject')),
    attachments: [],
    bodyText: null,
    bodyHtml: null,
  };
  function visit(part: MimePart): void {
    const disposition = extractHeaderValue(part.headers, 'content-disposition') ?? '';
    const filename = extractFilename(disposition) ?? extractParameter(
      extractHeaderValue(part.headers, 'content-type') ?? '', 'name');
    if (/^attachment(?:\s*;|\s*$)/i.test(disposition) || filename !== null) {
      const decoded = parseTransferEncoding(
        extractHeaderValue(part.headers, 'content-transfer-encoding') ?? '', part.body);
      result.attachments.push({
        filename: filename ?? 'attachment',
        contentType: part.contentType,
        contentId: extractHeaderValue(part.headers, 'content-id'),
        isInline: /^inline(?:\s*;|\s*$)/i.test(disposition),
        content: transferBytes(part.headers, decoded),
      });
      return;
    }
    if (part.parts) {
      // Keep both alternative representations; HTML is the display preference.
      for (const child of part.parts) visit(child);
      return;
    }
    if (part.contentType !== 'text/plain' && part.contentType !== 'text/html') return;
    const decoded = parseTransferEncoding(
      extractHeaderValue(part.headers, 'content-transfer-encoding') ?? '', part.body);
    const charset = extractParameter(extractHeaderValue(part.headers, 'content-type') ?? '', 'charset') ?? 'utf-8';
    const text = new TextDecoder(charset).decode(transferBytes(part.headers, decoded));
    if (part.contentType === 'text/plain') result.bodyText ??= text;
    else result.bodyHtml ??= text;
  }
  visit(root);
  if (result.bodyHtml === null && result.bodyText !== null) {
    result.bodyHtml = `<pre>${escapeHtml(result.bodyText)}</pre>`;
  }
  return result;
}

/** Decodes RFC 2047 encoded-words (e.g. =?ISO-2022-JP?B?...?=) in header values. */
export function decodeMimeWords(value: string | null): string | null {
  if (value === null) return null;
  // Adjacent encoded-words separated only by whitespace are one logical value (RFC 2047 6.2).
  const joined = value.replace(/(\?=)\s+(=\?)/g, '$1$2');
  return joined.replace(
    /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
    (match, charset: string, encoding: string, text: string) => {
      try {
        const bytes = encoding.toUpperCase() === 'B'
          ? Uint8Array.from(atob(text), (char) => char.charCodeAt(0))
          : decodeQuotedPrintableWord(text);
        return new TextDecoder(charset).decode(bytes);
      } catch {
        return match;
      }
    }
  );
}

/** RFC 2047 "Q" encoding: "_" is a space and "=XX" is a raw byte. */
function decodeQuotedPrintableWord(text: string): Uint8Array {
  const normalized = text.replace(/_/g, ' ');
  const bytes: number[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const pair = normalized.slice(i + 1, i + 3);
    if (normalized[i] === '=' && /^[0-9a-fA-F]{2}$/.test(pair)) {
      bytes.push(Number.parseInt(pair, 16));
      i += 2;
    } else {
      bytes.push(normalized.charCodeAt(i));
    }
  }
  return Uint8Array.from(bytes);
}

function splitHeaders(rawEml: string): { headers: string; body: string } {
  const separator = /\r?\n\r?\n/.exec(rawEml);
  return separator
    ? { headers: rawEml.slice(0, separator.index), body: rawEml.slice(separator.index + separator[0].length) }
    : { headers: '', body: rawEml };
}

function parseMimeParts(rawEml: string): MimePart | MimeMultipart | null {
  const { headers, body } = splitHeaders(rawEml);
  const contentType = (extractHeaderValue(headers, 'content-type') ?? 'text/plain')
    .split(';')[0].trim().toLowerCase();
  if (contentType.startsWith('multipart/')) {
    return { headers, body, ...splitMultipart(headers, body) };
  }
  return { headers, body, contentType };
}

function splitMultipart(headers: string, body: string): {
  contentType: string; parts: MimePart[]; isAlternative: boolean;
} {
  const header = extractHeaderValue(headers, 'content-type') ?? '';
  const contentType = header.split(';')[0].trim().toLowerCase();
  const boundary = extractParameter(header, 'boundary');
  if (!boundary) throw new Error('Multipart boundary is missing');
  const parts: MimePart[] = [];
  // Match complete delimiter lines literally, preserving content and ignoring the preamble/epilogue.
  let start: number | null = null;
  let offset = 0;
  let closed = false;
  for (const line of body.split('\n')) {
    const delimiter = line.replace(/\r$/, '').replace(/[\t ]+$/, '');
    if (delimiter === `--${boundary}` || delimiter === `--${boundary}--`) {
      if (start !== null) {
        const rawPart = body.slice(start, offset).replace(/\r?\n$/, '');
        const part = parseMimeParts(rawPart);
        if (part) parts.push(part);
      }
      if (delimiter === `--${boundary}--`) { closed = true; break; }
      start = offset + line.length + 1;
    }
    offset += line.length + 1;
  }
  if (!closed) throw new Error('Multipart closing boundary is missing');
  return { contentType, parts, isAlternative: contentType === 'multipart/alternative' };
}

function extractHeaderValue(headers: string, name: string): string | null {
  const unfolded = headers.replace(/\r?\n[\t ]+/g, ' ');
  const values = unfolded.split(/\r?\n/).filter(line => {
    const colon = line.indexOf(':');
    return colon >= 0 && line.slice(0, colon).toLowerCase() === name.toLowerCase();
  }).map(line => line.slice(line.indexOf(':') + 1).trim());
  return values.length ? values.join(', ') : null;
}

function extractParameter(header: string, name: string): string | null {
  const match = header.match(new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"((?:\\\\.|[^"\\\\])*)"|([^;\\s]+))`, 'i'));
  return match ? (match[1]?.replace(/\\(.)/g, '$1') ?? match[2]) : null;
}

/** Transfer decoding returns a byte string for encoded payloads, preserving binary attachments. */
function parseTransferEncoding(header: string, body: string): string {
  switch (header.trim().toLowerCase()) {
    case 'base64': return atob(body.replace(/\s/g, ''));
    case 'quoted-printable': return body.replace(/=\r?\n/g, '')
      .replace(/=([a-f\d]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    default: return body;
  }
}

function transferBytes(headers: string, decoded: string): Uint8Array {
  const encoding = extractHeaderValue(headers, 'content-transfer-encoding')?.toLowerCase();
  return encoding === 'base64' || encoding === 'quoted-printable'
    ? Uint8Array.from(decoded, char => char.charCodeAt(0))
    : new TextEncoder().encode(decoded);
}

function extractFilename(disposition: string): string | null {
  const extended = extractParameter(disposition, 'filename\\*');
  const encoded = extended?.match(/^([^']*)'[^']*'(.*)$/);
  if (encoded) {
    try {
      const bytes = Uint8Array.from(encoded[2].replace(/%([a-f\d]{2})/gi,
        (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), char => char.charCodeAt(0));
      return new TextDecoder(encoded[1] || 'utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
      // Malformed extended parameters fall back to the standard filename.
    }
  }
  return extractParameter(disposition, 'filename');
}

/** Store the auto-reply in the mailbox's Sent folder (best effort). */
async function storeAutoReplyCopy(
  env: Env,
  mailbox: { id: string; tenant_id: string; address: string },
  input: { raw: string; subject: string; to: string; body: string; inReplyTo: string | null; now: string }
): Promise<void> {
  const id = generateUuidV7();
  const rawKey = StorageKeys.rawMessage(mailbox.tenant_id, id);
  const bytes = new TextEncoder().encode(input.raw);
  await putR2Object(env.MAIL_STORAGE, rawKey, input.raw, { contentType: 'message/rfc822' });
  await putR2Object(
    env.MAIL_STORAGE,
    StorageKeys.messageBodyText(mailbox.tenant_id, id),
    input.body,
    { contentType: 'text/plain; charset=utf-8' }
  );
  await queries.insertMessage(env.DB, {
    id,
    tenant_id: mailbox.tenant_id,
    r2_raw_key: rawKey,
    message_id_header: /^Message-ID:\s*(<[^>]+>)/mi.exec(input.raw)?.[1] ?? null,
    in_reply_to: input.inReplyTo ?? null,
    subject: input.subject,
    size_bytes: bytes.length,
    parse_status: 'ready',
    created_at: input.now,
  });
  await queries.insertMessageAddress(env.DB, {
    id: generateUuidV7(), message_id: id, type: 'from', address: mailbox.address, display_name: null,
  });
  await queries.insertMessageAddress(env.DB, {
    id: generateUuidV7(), message_id: id, type: 'to', address: input.to, display_name: null,
  });
  await queries.insertMailboxMessage(env.DB, {
    id: generateUuidV7(),
    mailbox_id: mailbox.id,
    message_id: id,
    folder: 'sent',
    is_read: 1,
    is_starred: 0,
    deleted_at: null,
    created_at: input.now,
  });
  await queries.incrementMailboxUsedBytes(env.DB, mailbox.id, bytes.length);
}

/**
 * Queue one auto-reply per receiving mailbox when its vacation responder is on.
 * Skips automated mail, the mailbox's own address, inactive tenants/mailboxes and
 * senders already replied to within 24 hours.
 */
async function sendAutoReplies(
  env: Env,
  body: ReceiveQueueMessage,
  rawEml: string,
  parseResult: ParsedMessage
): Promise<void> {
  if (!env.SEND_QUEUE || !body.mailboxIds?.length) return;
  if (isAutomatedMessage(rawEml)) return;
  const sender = parseFromAddress(rawEml);
  if (!sender) return;
  const senderKey = sender.toLowerCase();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  for (const mailboxId of body.mailboxIds) {
    try {
      const mailbox = await queries.findMailboxById(env.DB, mailboxId);
      if (!mailbox || mailbox.status !== 'active') continue;
      if (senderKey === mailbox.address.toLowerCase()) continue;
      const settings = await queries.getMailboxAutoReply(env.DB, mailbox.id);
      if (!settings?.enabled || !settings.body.trim()) continue;
      const tenant = await queries.findTenantById(env.DB, mailbox.tenant_id);
      if (!tenant || tenant.status !== 'active') continue;
      if (await queries.hasRecentAutoReply(env.DB, mailbox.id, senderKey, since)) continue;

      const raw = buildAutoReplyMime({
        from: mailbox.address,
        to: sender,
        subject: autoReplySubject(settings.subject, parseResult.subject),
        body: settings.body,
        inReplyTo: parseResult.messageIdHeader,
      });
      const sendJobId = generateUuidV7();
      const now = new Date().toISOString();
      await putR2Object(
        env.MAIL_STORAGE,
        StorageKeys.outboundRawMessage(mailbox.tenant_id, sendJobId),
        raw,
        { contentType: 'message/rfc822' }
      );
      await queries.insertSendJob(env.DB, {
        id: sendJobId,
        tenant_id: mailbox.tenant_id,
        mailbox_id: mailbox.id,
        client_request_id: null,
        status: 'queued',
        ses_message_id: null,
        retry_count: 0,
        error_message: null,
        created_at: now,
        updated_at: now,
      });
      await env.SEND_QUEUE.send({
        sendJobId,
        tenantId: mailbox.tenant_id,
        mailboxId: mailbox.id,
        clientRequestId: null,
        queuedAt: now,
      });
      await queries.recordAutoReply(env.DB, mailbox.id, senderKey, now);
      try {
        await storeAutoReplyCopy(env, mailbox, {
          raw,
          subject: autoReplySubject(settings.subject, parseResult.subject),
          to: sender,
          body: settings.body,
          inReplyTo: parseResult.messageIdHeader,
          now,
        });
      } catch (error) {
        console.error(JSON.stringify({
          event: 'auto_reply_sent_copy_failed',
          mailboxId: mailbox.id,
          error: error instanceof Error ? error.message : String(error),
        }));
      }
      console.log(JSON.stringify({ event: 'auto_reply_queued', mailboxId: mailbox.id, sendJobId }));
    } catch (error) {
      console.error(JSON.stringify({
        event: 'auto_reply_failed',
        mailboxId,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }
}

/**
 * Apply simple inbound rules ("from/subject contains … → label / move / star /
 * read") once the parsed addresses are stored. Best effort: a broken rule or a
 * database hiccup must never fail the parse and bounce the message.
 *
 * Returns the mailboxes that should still get a new-mail notification: a rule
 * that archives or junks the message should also silence the push.
 */
async function applyMailFilters(
  env: Env,
  mailboxIds: string[],
  messageId: string,
  parseResult: ParsedMessage,
  addresses: MessageAddressRow[],
): Promise<string[]> {
  const notifyIds: string[] = [];
  for (const mailboxId of mailboxIds) {
    try {
      const filters = await queries.listEnabledMailFilters(env.DB, mailboxId);
      if (filters.length === 0) {
        notifyIds.push(mailboxId);
        continue;
      }
      const placement = await queries.findMailboxMessageByMessage(env.DB, mailboxId, messageId);
      if (!placement) {
        notifyIds.push(mailboxId);
        continue;
      }
      const patch: { folder?: string; is_starred?: boolean; is_read?: boolean } = {};
      const now = new Date().toISOString();
      for (const filter of filters) {
        const needle = filter.value.toLowerCase();
        const candidates = filter.field === 'subject'
          ? [parseResult.subject ?? '']
          : addresses
            .filter((address) => address.type === filter.field)
            .flatMap((address) => [address.address, address.display_name ?? '']);
        if (!candidates.some((value) => value.toLowerCase().includes(needle))) continue;
        if (filter.label_id) {
          await queries.addMessageLabel(env.DB, placement.id, filter.label_id, now);
        }
        if (filter.move_to) patch.folder = filter.move_to;
        if (filter.is_starred) patch.is_starred = true;
        if (filter.is_read) patch.is_read = true;
      }
      if (Object.keys(patch).length > 0) {
        await queries.updateMailboxMessage(env.DB, placement.id, patch);
      }
      if ((patch.folder ?? placement.folder ?? 'inbox') === 'inbox') notifyIds.push(mailboxId);
    } catch (error) {
      // A failed rule must not suppress the notification for the whole mailbox.
      notifyIds.push(mailboxId);
      console.error(JSON.stringify({
        event: 'mail_filter_failed',
        mailboxId,
        messageId,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }
  return notifyIds;
}

async function commitMessageMetadata(
  env: Env, messageId: string, tenantId: string, r2RawKey: string,
  rawEml: string, parseResult: ParsedMessage
): Promise<MessageAddressRow[]> {
  // Receiver normally creates the row first. Preserve it on parser retries.
  await env.DB.prepare(`INSERT INTO messages
    (id, tenant_id, r2_raw_key, message_id_header, subject, size_bytes, parse_status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET message_id_header = excluded.message_id_header,
      subject = excluded.subject, size_bytes = excluded.size_bytes, parse_status = excluded.parse_status`)
    .bind(messageId, tenantId, r2RawKey, parseResult.messageIdHeader, parseResult.subject,
      new TextEncoder().encode(rawEml).byteLength, 'parsing', new Date().toISOString()).run();

  // Replace extracted metadata on retries rather than accumulating duplicate rows.
  await env.DB.prepare('DELETE FROM message_addresses WHERE message_id = ?').bind(messageId).run();
  const addresses = parseMessageAddresses(rawEml, messageId);
  for (const address of addresses) {
    await queries.insertMessageAddress(env.DB, address);
  }
  await env.DB.prepare('DELETE FROM attachments WHERE message_id = ?').bind(messageId).run();
  for (const [index, attachment] of parseResult.attachments.entries()) {
    const id = crypto.randomUUID();
    const key = StorageKeys.attachment(tenantId, messageId, String(index));
    await putR2Object(env.MAIL_STORAGE, key, attachment.content, { contentType: attachment.contentType });
    await queries.insertAttachment(env.DB, {
      id, message_id: messageId, r2_key: key, filename: attachment.filename,
      content_type: attachment.contentType, size_bytes: attachment.content.byteLength,
      content_id: attachment.contentId, is_inline: attachment.isInline ? 1 : 0,
      created_at: new Date().toISOString(),
    });
  }
  return addresses;
}

function parseMessageAddresses(rawEml: string, messageId = ''): MessageAddressRow[] {
  const { headers } = splitHeaders(rawEml);
  const addresses: MessageAddressRow[] = [];
  const fields = ['from', 'to', 'cc', 'bcc', 'reply_to'] as const;
  for (const type of fields) {
    const value = extractHeaderValue(headers, type === 'reply_to' ? 'reply-to' : type);
    if (!value) continue;
    // Commas inside quoted display names or angle addresses are not separators.
    const entries = value.match(/(?:"(?:\\.|[^"\\])*"|<[^>]*>|[^,"<])+/g) ?? [];
    for (const entry of entries) {
      const parsed = parseEmailAddress(entry);
      if (parsed) addresses.push({
        id: crypto.randomUUID(), message_id: messageId, type,
        address: parsed.address, display_name: decodeMimeWords(parsed.displayName),
      });
    }
  }
  return addresses;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
