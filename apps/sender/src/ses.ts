/**
 * Amazon SES API v2 raw delivery (POST /v2/email/outbound-emails) with SigV4 signing
 */

import { sha256Hex, signV4 } from '@mivra/aws-sigv4';

export interface RawEnvelope {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  /** Raw MIME with the Bcc header removed. */
  mimeWithoutBcc: string;
}

/** Split an RFC 5322 address list on top-level commas (ignoring quotes, comments, <> and groups). */
function splitAddressList(value: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuote = false;
  let commentDepth = 0;
  let inAngle = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] as string;
    if (inQuote) {
      current += ch;
      if (ch === '\\' && i + 1 < value.length) current += value[++i];
      else if (ch === '"') inQuote = false;
      continue;
    }
    if (commentDepth > 0) {
      current += ch;
      if (ch === '\\' && i + 1 < value.length) current += value[++i];
      else if (ch === '(') commentDepth++;
      else if (ch === ')') commentDepth--;
      continue;
    }
    if (ch === '"') inQuote = true;
    else if (ch === '(') commentDepth++;
    else if (ch === '<') inAngle = true;
    else if (ch === '>') inAngle = false;
    else if ((ch === ',' || ch === ';') && !inAngle) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map(p => p.trim()).filter(Boolean);
}

/** Extract the bare addr-spec from a single mailbox ("Name" <a@b>, a@b, group "Name: a@b"). */
function extractAddress(mailbox: string): string | null {
  const angle = /<([^<>]*)>/.exec(mailbox);
  if (angle) return angle[1]?.trim() || null;
  // Strip comments and a leading group name, then take the bare address.
  const bare = mailbox.replace(/\([^)]*\)/g, '').replace(/^[^:@]*:/, '').trim();
  return bare.includes('@') ? bare : null;
}

function parseAddresses(value: string): string[] {
  return splitAddressList(value)
    .map(extractAddress)
    .filter((a): a is string => a !== null);
}

/** Extract envelope addresses from raw MIME and strip the Bcc header. Pure function. */
export function extractRawEnvelope(rawMime: string): RawEnvelope {
  const separator = /\r?\n\r?\n/.exec(rawMime);
  const headerEnd = separator ? separator.index : rawMime.length;
  const headerBlock = rawMime.slice(0, headerEnd);
  const rest = rawMime.slice(headerEnd);

  // Group physical lines into logical headers (folded lines start with WSP).
  const logical: string[][] = [];
  for (const line of headerBlock.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && logical.length > 0) logical[logical.length - 1]?.push(line);
    else logical.push([line]);
  }

  const values: Record<'from' | 'to' | 'cc' | 'bcc', string[]> = { from: [], to: [], cc: [], bcc: [] };
  const kept: string[] = [];
  for (const lines of logical) {
    const match = /^([!-9;-~]+):(.*)$/s.exec(lines[0] ?? '');
    const name = match?.[1]?.toLowerCase();
    if (match && name && name in values) {
      const unfolded = [match[2] ?? '', ...lines.slice(1)].join('').replace(/\s+/g, ' ').trim();
      values[name as keyof typeof values].push(unfolded);
    }
    if (name === 'bcc') continue;
    kept.push(...lines);
  }

  const from = values.from.flatMap(parseAddresses)[0];
  if (!from) throw new Error('Raw MIME has no parsable From header');
  const to = values.to.flatMap(parseAddresses);
  if (to.length === 0) throw new Error('Raw MIME has no To recipients');
  const crlf = headerBlock.includes('\r\n') ? '\r\n' : '\n';
  return {
    from,
    to,
    cc: values.cc.flatMap(parseAddresses),
    bcc: values.bcc.flatMap(parseAddresses),
    mimeWithoutBcc: kept.join(crlf) + rest,
  };
}

/** Base64-encode a string as UTF-8 bytes (safe for non-ASCII). */
export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Send a raw MIME message via Amazon SES API v2 with SigV4 signing.
 * Retries are left to the queue consumer.
 */
export async function sendViaSesApiV2(
  region: string,
  accessKeyId: string,
  secretAccessKey: string,
  rawMime: string,
  configurationSet: string | undefined
): Promise<string> {
  const envelope = extractRawEnvelope(rawMime);
  const payload: Record<string, unknown> = {
    Content: { Raw: { Data: utf8ToBase64(envelope.mimeWithoutBcc) } },
    FromEmailAddress: envelope.from,
    Destination: {
      ToAddresses: envelope.to,
      CcAddresses: envelope.cc,
      BccAddresses: envelope.bcc,
    },
  };
  if (configurationSet) payload.ConfigurationSetName = configurationSet;
  const body = JSON.stringify(payload);

  const host = `email.${region}.amazonaws.com`;
  const path = '/v2/email/outbound-emails';
  const headers: Record<string, string> = {
    host,
    'content-type': 'application/json',
    'x-amz-content-sha256': await sha256Hex(body),
  };
  const { authorization, xAmzDate } = await signV4({
    method: 'POST', path, region, service: 'ses', headers,
    body, accessKeyId, secretAccessKey,
  });
  const response = await fetch(`https://${host}${path}`, {
    method: 'POST',
    headers: { ...headers, authorization, 'x-amz-date': xAmzDate },
    body,
  });
  if (!response.ok) {
    throw new Error(`SES API error ${response.status}: ${await response.text()}`);
  }
  const data: unknown = await response.json();
  if (typeof data !== 'object' || data === null || !('MessageId' in data)
      || typeof data.MessageId !== 'string' || !data.MessageId.trim()) {
    throw new Error('SES API response missing MessageId');
  }
  return data.MessageId;
}
