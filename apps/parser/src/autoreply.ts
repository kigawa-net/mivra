import { generateMessageId, parseEmailAddress } from '@mivra/mail';

/** First `From:` address of a raw message (header folding is unfolded first). */
export function parseFromAddress(raw: string): string | null {
  const headerBlock = (raw.split(/\r?\n\r?\n/, 1)[0] ?? '').replace(/\r?\n[ \t]+/g, ' ');
  const line = headerBlock.match(/^From:\s*(.+)$/im)?.[1];
  if (!line) return null;
  return parseEmailAddress(line)?.address ?? null;
}

/**
 * True for automated messages that must not trigger another auto-reply.
 * `Auto-Submitted: no` is a normal message; any other value is automated.
 */
export function isAutomatedMessage(raw: string): boolean {
  const headers = (raw.split(/\r?\n\r?\n/, 1)[0] ?? '').replace(/\r?\n[ \t]+/g, ' ');
  const autoSubmitted = headers.match(/^Auto-Submitted:\s*(.*)$/im)?.[1]?.trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return true;
  if (/^X-Autoreply:\s*yes\b/im.test(headers)) return true;
  if (/^Precedence:\s*(bulk|list|junk)\b/im.test(headers)) return true;
  if (/^List-Id:/im.test(headers)) return true;
  return false;
}

/** Configured subject, or `Re: <original>` when the setting is blank. */
export function autoReplySubject(configured: string | null | undefined, original: string | null | undefined): string {
  const custom = configured?.trim();
  if (custom) return custom.slice(0, 998);
  const base = (original ?? '').trim() || '（件名なし）';
  return (/^re:/i.test(base) ? base : `Re: ${base}`).slice(0, 998);
}

function base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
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

export interface AutoReplyMimeInput {
  from: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string | null;
}

/** Build the MIME for an auto-reply; the body is base64 so user text cannot inject headers. */
export function buildAutoReplyMime({ from, to, subject, body, inReplyTo }: AutoReplyMimeInput): string {
  const domain = from.slice(from.lastIndexOf('@') + 1);
  const validInReplyTo = inReplyTo && /^<[^<>\s]+>$/.test(inReplyTo) ? inReplyTo : null;
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${generateMessageId(domain)}`,
    'Auto-Submitted: auto-replied',
    ...(validInReplyTo ? [`In-Reply-To: ${validInReplyTo}`, `References: ${validInReplyTo}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  const normalized = body.replace(/\r\n|\r|\n/g, '\r\n');
  const encoded = base64(normalized).match(/.{1,76}/g)?.join('\r\n') ?? '';
  return `${headers.join('\r\n')}\r\n\r\n${encoded}\r\n`;
}
