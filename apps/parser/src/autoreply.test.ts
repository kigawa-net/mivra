import { describe, expect, it } from 'vitest';
import { autoReplySubject, buildAutoReplyMime, isAutomatedMessage, parseFromAddress } from './autoreply.js';

const plain = (headers: string, body = 'hello') => `${headers}\r\n\r\n${body}`;

describe('vacation auto-reply helpers', () => {
  it('extracts the From address, including folded and named headers', () => {
    expect(parseFromAddress(plain('From: Alice <alice@example.com>\r\nTo: me@example.com'))).toBe('alice@example.com');
    expect(parseFromAddress(plain('From: bob@example.com'))).toBe('bob@example.com');
    expect(parseFromAddress(plain('From: "Long\r\n Name" <long@example.com>'))).toBe('long@example.com');
    expect(parseFromAddress(plain('To: me@example.com'))).toBeNull();
  });

  it('detects automated mail but not Auto-Submitted: no', () => {
    expect(isAutomatedMessage(plain('Auto-Submitted: auto-replied'))).toBe(true);
    expect(isAutomatedMessage(plain('Auto-Submitted: auto-generated'))).toBe(true);
    expect(isAutomatedMessage(plain('Auto-Submitted: no'))).toBe(false);
    expect(isAutomatedMessage(plain('X-Autoreply: yes'))).toBe(true);
    expect(isAutomatedMessage(plain('Precedence: bulk'))).toBe(true);
    expect(isAutomatedMessage(plain('List-Id: <list.example.com>'))).toBe(true);
    expect(isAutomatedMessage(plain('Subject: hello'))).toBe(false);
  });

  it('chooses the configured subject or a Re: fallback', () => {
    expect(autoReplySubject('Out of office', 'Question')).toBe('Out of office');
    expect(autoReplySubject('', 'Question')).toBe('Re: Question');
    expect(autoReplySubject(null, 'Re: Question')).toBe('Re: Question');
    expect(autoReplySubject(null, null)).toBe('Re: （件名なし）');
  });

  it('builds an auto-replied MIME with threading headers and a base64 body', () => {
    const mime = buildAutoReplyMime({
      from: 'me@example.com',
      to: 'alice@example.com',
      subject: '不在にしています',
      body: '明日戻ります。\r\nBcc: attacker@example.com',
      inReplyTo: '<parent@example.com>',
    });
    const [headers, encoded] = mime.split('\r\n\r\n');
    expect(headers).toContain('From: me@example.com');
    expect(headers).toContain('To: alice@example.com');
    expect(headers).toContain('Auto-Submitted: auto-replied');
    expect(headers).toContain('In-Reply-To: <parent@example.com>');
    expect(headers).toContain('References: <parent@example.com>');
    expect(headers).toMatch(/Subject: =\?UTF-8\?B\?/);
    expect(headers).toMatch(/Message-ID: <[^>]+@example\.com>/);
    expect(headers).not.toContain('Bcc: attacker@example.com');
    expect(Buffer.from(encoded.trim(), 'base64').toString('utf8')).toBe('明日戻ります。\r\nBcc: attacker@example.com');
  });

  it('ignores an invalid In-Reply-To value', () => {
    const mime = buildAutoReplyMime({
      from: 'me@example.com', to: 'alice@example.com', subject: 'hi', body: 'body', inReplyTo: 'not-a-message-id',
    });
    expect(mime).not.toContain('In-Reply-To:');
  });
});
