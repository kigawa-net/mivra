import { describe, expect, it, vi } from 'vitest';
import parser, { type Env } from './index.js';
import type { ReceiveQueueMessage } from '@mivra/domain';

async function processEmail(raw: string, failStatusUpdate = false) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const run = vi.fn().mockImplementation(async () => {
    if (failStatusUpdate) throw new Error('Database unavailable');
    return { success: true };
  });
  const db = {
    prepare(sql: string) {
      return { bind(...values: unknown[]) {
        statements.push({ sql, values });
        return { run };
      } };
    },
  } as unknown as D1Database;
  const put = vi.fn().mockResolvedValue({ key: 'saved' });
  const env: Env = {
    DB: db,
    MAIL_STORAGE: { get: vi.fn().mockResolvedValue({ text: async () => raw }), put } as unknown as R2Bucket,
    ENVIRONMENT: 'test',
  };
  const ack = vi.fn();
  const retry = vi.fn();
  const batch = { messages: [{ body: {
    messageId: 'message-1', tenantId: 'tenant-1', r2RawKey: 'raw.eml',
  }, ack, retry }] } as unknown as MessageBatch<ReceiveQueueMessage>;
  await parser.queue(batch, env, {} as ExecutionContext);
  return { statements, put, ack, retry };
}

const crlf = (...lines: string[]) => lines.join('\r\n');

describe('MIME parsing through the queue', () => {
  it('extracts nested alternatives, binary attachments, unfolded headers and address lists', async () => {
    const raw = crlf(
      'Subject: Nested', '\tmessage', 'Message-ID: <test@example.com>',
      'From: System <sys@example.com>', 'To: "Doe, Jane" <jane@example.com>, joe@example.com',
      'Cc: cc@example.com', 'Bcc: bcc@example.com', 'Reply-To: reply@example.com',
      'Content-Type: multipart/mixed;', '\tboundary="outer.+"', '', 'preamble',
      '--outer.+', 'Content-Type: multipart/related; boundary=related', '',
      '--related', 'Content-Type: multipart/alternative; boundary=alt', '',
      '--alt', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '',
      'caf=C3=A9=',' plain', '--alt', 'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64', '', btoa('<b>HTML wins</b>'), '--alt--', '--related--',
      '--outer.+', 'Content-Type: application/octet-stream',
      "Content-Disposition: attachment; filename=fallback.bin; filename*=UTF-8''%E6%97%A5.bin",
      'Content-Transfer-Encoding: base64', 'Content-ID: <file-id>', '', 'AP+A',
      '--outer.+--', 'epilogue'
    );
    const result = await processEmail(raw);
    expect(result.ack).toHaveBeenCalledOnce();
    expect(result.retry).not.toHaveBeenCalled();
    expect(result.put.mock.calls.map(call => call[1])).toEqual([
      'café plain', '<b>HTML wins</b>', new Uint8Array([0, 255, 128]),
    ]);
    const addresses = result.statements.filter(row => row.sql.startsWith('INSERT INTO message_addresses'));
    expect(addresses.map(row => row.values.slice(1))).toEqual([
      ['message-1', 'from', 'sys@example.com', 'System'],
      ['message-1', 'to', 'jane@example.com', 'Doe, Jane'],
      ['message-1', 'to', 'joe@example.com', null],
      ['message-1', 'cc', 'cc@example.com', null],
      ['message-1', 'bcc', 'bcc@example.com', null],
      ['message-1', 'reply_to', 'reply@example.com', null],
    ]);
    const attachment = result.statements.find(row => row.sql.startsWith('INSERT INTO attachments'))!;
    expect(attachment.values.slice(1, 8)).toEqual([
      'message-1', 'tenants/tenant-1/messages/message-1/attachments/0', '日.bin',
      'application/octet-stream', 3, '<file-id>', 0,
    ]);
    const message = result.statements.find(row => row.sql.startsWith('INSERT INTO messages'))!;
    expect(message.values.slice(3, 6)).toEqual([
      '<test@example.com>', 'Nested message', new TextEncoder().encode(raw).byteLength,
    ]);
  });

  it('saves HTML-only messages without replacing their HTML with a plain-text wrapper', async () => {
    const result = await processEmail(crlf('Content-Type: text/html', '', '<p>Hello</p>'));
    expect(result.put).toHaveBeenCalledOnce();
    expect(result.put.mock.calls[0].slice(0, 2)).toEqual([
      'tenants/tenant-1/messages/message-1/body.html', '<p>Hello</p>',
    ]);
    expect(result.ack).toHaveBeenCalledOnce();
  });

  it('escapes plain text and preserves boundary-like strings inside a body', async () => {
    const text = '<script>"&"</script>\r\n--aXb\r\ncontains --a.b here';
    const result = await processEmail(crlf(
      'Content-Type: multipart/mixed; boundary=a.b', '', '--a.b',
      'Content-Type: text/plain', '', text, '--a.b--'
    ));
    expect(result.put.mock.calls[0][1]).toBe(text);
    expect(result.put.mock.calls[1][1]).toBe(
      '<pre>&lt;script&gt;&quot;&amp;&quot;&lt;/script&gt;\r\n--aXb\r\ncontains --a.b here</pre>'
    );
  });

  it('supports quoted and bare filenames, inline attachments and duplicate filenames', async () => {
    const result = await processEmail(crlf(
      'Content-Type: multipart/mixed; boundary=b', '', '--b',
      'Content-Disposition: inline; filename="same.txt"', '', 'one', '--b',
      "Content-Disposition: attachment; filename*=unknown''bad; filename=same.txt", '',
      'two', '--b--'
    ));
    expect(result.put.mock.calls.map(call => call[0])).toEqual([
      'tenants/tenant-1/messages/message-1/attachments/0',
      'tenants/tenant-1/messages/message-1/attachments/1',
    ]);
    const attachments = result.statements.filter(row => row.sql.startsWith('INSERT INTO attachments'));
    expect(attachments.map(row => [row.values[3], row.values[6], row.values[7]])).toEqual([
      ['same.txt', null, 1], ['same.txt', null, 0],
    ]);
    expect(result.ack).toHaveBeenCalledOnce();
  });

  it('retries truncated multipart messages without acknowledging them', async () => {
    const result = await processEmail(crlf(
      'Content-Type: multipart/mixed; boundary=b', '', '--b', 'Content-Type: text/plain', '', 'truncated'
    ));
    expect(result.put).not.toHaveBeenCalled();
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.retry).toHaveBeenCalledOnce();
  });

  it('retries even when recording the failed parse status fails', async () => {
    const result = await processEmail('body', true);
    expect(result.ack).not.toHaveBeenCalled();
    expect(result.retry).toHaveBeenCalledOnce();
  });
});
