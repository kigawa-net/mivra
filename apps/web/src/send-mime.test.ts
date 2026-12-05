import { describe, expect, it } from 'vitest';
import { buildOutboundMime } from './send-mime.js';

describe('outbound MIME construction', () => {
  it('preserves prebuilt MIME byte for byte', () => {
    const raw = 'From: sender@example.com\r\nTo: user@example.com\r\n\r\nbody\r\n';
    expect(buildOutboundMime({ raw }, 'sender@example.com')).toBe(raw);
  });

  it('encodes UTF-8 plain text and subject and generates required headers', () => {
    const mime = buildOutboundMime({ to: ['user@example.com'], subject: 'こんにちは', text: '本文\n二行目' }, 'sender@example.com');
    const [headers, encoded] = mime.split('\r\n\r\n');
    expect(headers).toContain('From: sender@example.com');
    expect(headers).toContain('Subject: =?UTF-8?B?44GT44KT44Gr44Gh44Gv?=');
    expect(headers).toMatch(/Message-ID: <[^>]+@example\.com>/);
    expect(headers).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(headers).toContain('Content-Transfer-Encoding: base64');
    expect(Buffer.from(encoded.trim(), 'base64').toString('utf8')).toBe('本文\r\n二行目');
  });

  it('adds the sender display name to the From header', () => {
    const ascii = buildOutboundMime({ to: ['user@example.com'], subject: 'hi', text: 'body' }, 'sender@example.com', 'John Doe');
    expect(ascii).toContain('From: "John Doe" <sender@example.com>');

    const utf8 = buildOutboundMime({ to: ['user@example.com'], subject: 'hi', text: 'body' }, 'sender@example.com', '山田 太郎');
    expect(utf8).toMatch(/From: =\?UTF-8\?B\?[^?]+\?= <sender@example\.com>/);
    expect(utf8).not.toContain('From: 山田');
  });

  it('keeps a bare From when no display name is known', () => {
    const mime = buildOutboundMime({ to: ['user@example.com'], subject: 'hi', text: 'body' }, 'sender@example.com', null);
    expect(mime).toContain('From: sender@example.com\r\n');
  });

  it('builds alternative parts with folded base64, optional recipients and custom headers', () => {
    const mime = buildOutboundMime({ to: ['user@example.com'], cc: ['cc@example.com'], bcc: ['bcc@example.com'],
      text: 'a'.repeat(150), html: '<p>HTML</p>', headers: { 'X-Tracking-ID': 'tracking-id' } }, 'sender@example.com');
    const boundary = mime.match(/boundary="([^"]+)"/)?.[1];
    expect(boundary).toBeTruthy();
    expect(mime).toContain('Cc: cc@example.com\r\nBcc: bcc@example.com');
    expect(mime).toContain('X-Tracking-ID: tracking-id');
    const parts = mime.split(`--${boundary}`);
    expect(parts).toHaveLength(4);
    expect(parts[1]).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(parts[2]).toContain('Content-Type: text/html; charset=UTF-8');
    expect(parts[1].split('\r\n\r\n')[1].trim().split('\r\n').every(line => line.length <= 76)).toBe(true);
    expect(Buffer.from(parts[2].split('\r\n\r\n')[1].trim(), 'base64').toString()).toBe('<p>HTML</p>');
  });

  it('sanitizes HTML and derives a plain-text alternative', () => {
    const mime = buildOutboundMime({
      to: ['user@example.com'], subject: 'rich',
      html: '<p onclick="alert(1)">Hi</p><script>alert(2)</script>',
    }, 'sender@example.com');
    const boundary = mime.match(/boundary="([^"]+)"/)?.[1];
    const parts = mime.split(`--${boundary}`);
    const decode = (part: string) => Buffer.from(part.split('\r\n\r\n')[1].trim().replace(/\s+/g, ''), 'base64').toString();
    expect(decode(parts[2])).toBe('<p>Hi</p>');
    expect(decode(parts[1])).toBe('Hi');
  });

  it('accepts the legacy compose fields', () => {
    const mime = buildOutboundMime({ recipients: { to: ['user@example.com'], subject: 'Legacy', text: 'Plain' },
      content: '<p>HTML</p>' }, 'sender@example.com');
    expect(mime).toContain('Subject: Legacy');
    expect(mime).toContain('Content-Type: multipart/alternative;');
  });

  it.each([
    { to: ['user@example.com\r\nBcc: injected@example.com'] },
    { to: ['user@example.com'], subject: 'hello\nInjected: true' },
    { to: ['user@example.com'], headers: { From: 'spoof@example.com' } },
    { to: ['user@example.com'], headers: { 'X-Test': 'hello\r\nInjected: true' } },
    { to: [] },
    { raw: '' },
  ])('rejects invalid MIME input before persistence: %j', body => {
    expect(() => buildOutboundMime(body, 'sender@example.com')).toThrow();
  });
});

describe('attachments', () => {
  const base = { to: ['a@example.com'], subject: 'hi', text: 'hello' };
  const data = btoa('attachment body');

  it('wraps the body and attachments in multipart/mixed', () => {
    const mime = buildOutboundMime({ ...base, attachments: [{ filename: 'report.txt', contentType: 'text/plain', data }] }, 'me@example.com');
    expect(mime).toContain('Content-Type: multipart/mixed; boundary="mivra_mixed_');
    expect(mime).toContain('Content-Disposition: attachment; filename="report.txt"');
    expect(mime).toContain('Content-Type: text/plain; name="report.txt"');
    expect(mime).toContain(data);
    expect(mime.trimEnd().endsWith('--')).toBe(true);
  });

  it('nests multipart/alternative when html is present', () => {
    const mime = buildOutboundMime({
      ...base, html: '<p>hi</p>',
      attachments: [{ filename: 'a.bin', contentType: 'application/octet-stream', data }],
    }, 'me@example.com');
    expect(mime).toContain('Content-Type: multipart/alternative; boundary="mivra_alt_');
    expect(mime).toContain('Content-Type: multipart/mixed; boundary="mivra_mixed_');
  });

  it('rejects invalid attachment payloads', () => {
    expect(() => buildOutboundMime({ ...base, attachments: 'nope' }, 'me@example.com')).toThrow();
    expect(() => buildOutboundMime({ ...base, attachments: [{ filename: '', contentType: 'text/plain', data }] }, 'me@example.com')).toThrow();
    expect(() => buildOutboundMime({ ...base, attachments: [{ filename: 'a', contentType: 'nope', data }] }, 'me@example.com')).toThrow();
    expect(() => buildOutboundMime({ ...base, attachments: [{ filename: 'a', contentType: 'text/plain', data: 'not base64!!' }] }, 'me@example.com')).toThrow();
    expect(() => buildOutboundMime({ ...base, attachments: [{ filename: 'a\r\nBcc: x', contentType: 'text/plain', data }] }, 'me@example.com')).toThrow();
  });
});

describe('threading headers', () => {
  const base = { to: ['a@example.com'], subject: 'Re: hi', text: 'hello' };

  it('adds In-Reply-To and References for a reply', () => {
    const mime = buildOutboundMime({ ...base, inReplyTo: '<orig@example.com>' }, 'me@example.com');
    expect(mime).toContain('In-Reply-To: <orig@example.com>');
    expect(mime).toContain('References: <orig@example.com>');
  });

  it('omits them for a new mail', () => {
    const mime = buildOutboundMime(base, 'me@example.com');
    expect(mime).not.toContain('In-Reply-To:');
  });

  it('rejects a malformed inReplyTo', () => {
    expect(() => buildOutboundMime({ ...base, inReplyTo: 'orig@example.com' }, 'me@example.com')).toThrow();
    expect(() => buildOutboundMime({ ...base, inReplyTo: '<a@b>\r\nBcc: x@y' }, 'me@example.com')).toThrow();
  });
});
