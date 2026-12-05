import { ValidationError } from '@mivra/domain';
import { generateMessageId, htmlToPlainText, sanitizeEmailHtml } from '@mivra/mail';

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ValidationError(field, `${field} must be a string`);
  }
  return value;
}

function headerValue(value: string, field: string): string {
  // Control characters are rejected on purpose: they would allow header injection.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new ValidationError(field, `${field} must not contain control characters`);
  }
  return value;
}

function addresses(value: unknown, field: string, required = false): string[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || (required && value.length === 0) ||
      value.some(address => typeof address !== 'string' || !address.trim())) {
    throw new ValidationError(field, `${field} must be an array of non-empty addresses`);
  }
  return value.map(address => headerValue(address.trim(), field));
}

function base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function encodedHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  // Each encoded word stays below RFC 2047's 75-character limit.
  const words: string[] = [];
  let chunk = '';
  for (const char of value) {
    if (new TextEncoder().encode(chunk + char).length > 42) {
      words.push(`=?UTF-8?B?${base64(chunk)}?=`);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk) words.push(`=?UTF-8?B?${base64(chunk)}?=`);
  return words.join('\r\n ');
}

function mimePart(type: 'plain' | 'html', value: string): string {
  const normalized = value.replace(/\r\n|\r|\n/g, '\r\n');
  const encoded = base64(normalized).match(/.{1,76}/g)?.join('\r\n') ?? '';
  return `Content-Type: text/${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encoded}\r\n`;
}

/** An outbound attachment, already base64 encoded by the caller. */
export interface OutboundAttachment {
  filename: string;
  contentType: string;
  data: string;
}

const MAX_ATTACHMENTS = 20;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Validates the `attachments` field of a send request. */
export function parseAttachments(value: unknown): OutboundAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ValidationError('attachments', 'attachments must be an array');
  if (value.length > MAX_ATTACHMENTS) {
    throw new ValidationError('attachments', `At most ${MAX_ATTACHMENTS} attachments are allowed`);
  }
  let totalBytes = 0;
  return value.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ValidationError('attachments', 'Each attachment must be an object');
    }
    const item = raw as Record<string, unknown>;
    if (typeof item.filename !== 'string' || !item.filename.trim()) {
      throw new ValidationError('attachments.filename', 'filename is required');
    }
    const filename = headerValue(item.filename.trim(), 'attachments.filename');
    if (typeof item.contentType !== 'string' ||
        !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(item.contentType)) {
      throw new ValidationError('attachments.contentType', 'contentType must be a MIME type');
    }
    if (typeof item.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(item.data)) {
      throw new ValidationError('attachments.data', 'data must be base64');
    }
    totalBytes += Math.floor((item.data.length * 3) / 4);
    if (totalBytes > MAX_ATTACHMENT_BYTES) {
      throw new ValidationError('attachments', 'attachments are too large');
    }
    return { filename, contentType: item.contentType, data: item.data };
  });
}

function attachmentPart(attachment: OutboundAttachment): string {
  const name = encodedHeader(attachment.filename);
  const wrapped = attachment.data.replace(/\s+/g, '').match(/.{1,76}/g)?.join('\r\n') ?? '';
  return `Content-Type: ${attachment.contentType}; name="${name}"\r\n` +
    `Content-Disposition: attachment; filename="${name}"\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n${wrapped}\r\n`;
}

/** `From` header: display name when known, encoded for non-ASCII per RFC 2047. */
function fromHeader(from: string, displayName?: string | null): string {
  const address = headerValue(from, 'from');
  const name = displayName?.trim();
  if (!name) return `From: ${address}`;
  const safe = headerValue(name.replace(/["\\]/g, ''), 'fromName');
  return `From: ${/^[\x20-\x7e]*$/.test(safe) ? `"${safe}"` : encodedHeader(safe)} <${address}>`;
}

/** Preserve caller-provided MIME or construct a UTF-8 message from compose fields. */
export function buildOutboundMime(body: Record<string, unknown>, from: string, fromName?: string | null): string {
  const raw = optionalString(body.raw, 'raw');
  if (raw !== undefined) {
    if (!raw.trim()) throw new ValidationError('raw', 'raw must not be empty');
    return raw;
  }

  const recipients = body.recipients !== null && typeof body.recipients === 'object' &&
    !Array.isArray(body.recipients) ? body.recipients as Record<string, unknown> : {};
  const to = addresses(body.to ?? recipients.to, 'to', true);
  const cc = addresses(body.cc ?? recipients.cc, 'cc');
  const bcc = addresses(body.bcc ?? recipients.bcc, 'bcc');
  const subject = headerValue(optionalString(body.subject ?? recipients.subject, 'subject') ?? '', 'subject');
  const inReplyTo = optionalString(body.inReplyTo, 'inReplyTo');
  if (inReplyTo !== undefined && !/^<[^<>\s]+>$/.test(inReplyTo)) {
    throw new ValidationError('inReplyTo', 'inReplyTo must be a Message-ID like <id@example.com>');
  }
  const text = optionalString(body.text ?? recipients.text, 'text');
  const rawHtml = optionalString(body.html ?? body.content, 'html');
  const sanitizedHtml = rawHtml === undefined ? undefined : sanitizeEmailHtml(rawHtml);
  const html = sanitizedHtml && sanitizedHtml.trim() ? sanitizedHtml : undefined;
  const headers = [
    fromHeader(from, fromName),
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    ...(bcc.length ? [`Bcc: ${bcc.join(', ')}`] : []),
    `Subject: ${encodedHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${generateMessageId(from.slice(from.lastIndexOf('@') + 1))}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`] : []),
    'MIME-Version: 1.0',
  ];

  if (body.headers !== undefined) {
    if (!body.headers || typeof body.headers !== 'object' || Array.isArray(body.headers)) {
      throw new ValidationError('headers', 'headers must be an object of header strings');
    }
    const reserved = new Set(['from', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id', 'mime-version',
      'content-type', 'content-transfer-encoding']);
    for (const [name, value] of Object.entries(body.headers)) {
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) || reserved.has(name.toLowerCase()) ||
          typeof value !== 'string') {
        throw new ValidationError('headers', `Invalid or reserved custom header: ${name}`);
      }
      headers.push(`${name}: ${encodedHeader(headerValue(value, 'headers'))}`);
    }
  }

  const attachments = parseAttachments(body.attachments);

  if (attachments.length > 0) {
    const mixed = `mivra_mixed_${crypto.randomUUID()}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${mixed}"`);
    let bodyEntity: string;
    if (html !== undefined) {
      const alt = `mivra_alt_${crypto.randomUUID()}`;
      bodyEntity = `Content-Type: multipart/alternative; boundary="${alt}"\r\n\r\n` +
        `--${alt}\r\n${mimePart('plain', text ?? htmlToPlainText(html))}` +
        `--${alt}\r\n${mimePart('html', html)}--${alt}--\r\n`;
    } else {
      bodyEntity = mimePart('plain', text ?? '');
    }
    const parts = attachments.map((attachment) => `--${mixed}\r\n${attachmentPart(attachment)}`).join('');
    return `${headers.join('\r\n')}\r\n\r\n--${mixed}\r\n${bodyEntity}${parts}--${mixed}--\r\n`;
  }

  if (html !== undefined) {
    const boundary = `mivra_${crypto.randomUUID()}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const plain = text ?? htmlToPlainText(html);
    return `${headers.join('\r\n')}\r\n\r\n--${boundary}\r\n${mimePart('plain', plain)}` +
      `--${boundary}\r\n${mimePart('html', html)}--${boundary}--\r\n`;
  }
  return `${headers.join('\r\n')}\r\n${mimePart('plain', text ?? '')}`;
}
