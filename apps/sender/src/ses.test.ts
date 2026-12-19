import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractRawEnvelope, sendViaSesApiV2, utf8ToBase64 } from './ses.js';
import { sha256Hex } from '@mivra/aws-sigv4';

afterEach(() => vi.unstubAllGlobals());

describe('extractRawEnvelope', () => {
  it('extracts Japanese display names, Cc, and removes Bcc', () => {
    const mime = [
      'From: =?UTF-8?B?5bGx55Sw?= <yamada@example.com>',
      'To: 山田 太郎 <taro@example.com>, "Doe, John" <john@example.com>',
      'Cc: cc@example.com',
      'Bcc: hidden@example.com',
      'Subject: test',
      '', 'Bcc: not-a-header', '',
    ].join('\r\n');
    const env = extractRawEnvelope(mime);
    expect(env.from).toBe('yamada@example.com');
    expect(env.to).toEqual(['taro@example.com', 'john@example.com']);
    expect(env.cc).toEqual(['cc@example.com']);
    expect(env.bcc).toEqual(['hidden@example.com']);
    expect(env.mimeWithoutBcc).not.toContain('hidden@example.com');
    expect(env.mimeWithoutBcc).toContain('Subject: test\r\n\r\nBcc: not-a-header');
  });

  it('handles folded headers and bare addresses', () => {
    const mime = 'From: a@example.com\nTo: b@example.com,\n c@example.com\nBcc: d@example.com,\n\te@example.com\nSubject: s\n\nbody';
    const env = extractRawEnvelope(mime);
    expect(env.to).toEqual(['b@example.com', 'c@example.com']);
    expect(env.bcc).toEqual(['d@example.com', 'e@example.com']);
    expect(env.mimeWithoutBcc).toBe('From: a@example.com\nTo: b@example.com,\n c@example.com\nSubject: s\n\nbody');
  });

  it('throws on missing From or To', () => {
    expect(() => extractRawEnvelope('To: a@example.com\r\n\r\nx')).toThrow('From');
    expect(() => extractRawEnvelope('From: a@example.com\r\n\r\nx')).toThrow('To');
  });
});

describe('utf8ToBase64', () => {
  it('encodes non-ASCII as UTF-8', () => {
    expect(utf8ToBase64('日本語')).toBe('5pel5pys6Kqe');
  });
});

describe('sendViaSesApiV2', () => {
  it('posts signed JSON to outbound-emails and returns the MessageId', async () => {
    const mime = 'From: 送信者 <s@example.com>\r\nTo: r@example.com\r\nBcc: b@example.com\r\n\r\n日本語';
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ MessageId: 'm-1' }));
    vi.stubGlobal('fetch', fetchMock);
    const id = await sendViaSesApiV2('ap-northeast-1', 'AK', 'SK', mime, 'cfg');
    expect(id).toBe('m-1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://email.ap-northeast-1.amazonaws.com/v2/email/outbound-emails');
    const json = JSON.parse(init.body);
    expect(json.FromEmailAddress).toBe('s@example.com');
    expect(json.ConfigurationSetName).toBe('cfg');
    expect(json.Destination).toEqual({
      ToAddresses: ['r@example.com'], CcAddresses: [], BccAddresses: ['b@example.com'],
    });
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(json.Content.Raw.Data), c => c.charCodeAt(0)));
    expect(decoded).toBe('From: 送信者 <s@example.com>\r\nTo: r@example.com\r\n\r\n日本語');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers['x-amz-content-sha256']).toBe(await sha256Hex(init.body));
    expect(init.headers.authorization).toContain('Credential=AK/');
    expect(init.headers.authorization).toContain('/ap-northeast-1/ses/aws4_request');
  });

  it('omits ConfigurationSetName when unset and surfaces errors', async () => {
    const mime = 'From: s@example.com\r\nTo: r@example.com\r\n\r\nx';
    const ok = vi.fn().mockResolvedValue(Response.json({ MessageId: 'm' }));
    vi.stubGlobal('fetch', ok);
    await sendViaSesApiV2('us-east-1', 'AK', 'SK', mime, undefined);
    expect(JSON.parse(ok.mock.calls[0][1].body)).not.toHaveProperty('ConfigurationSetName');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('denied', { status: 403 })));
    await expect(sendViaSesApiV2('us-east-1', 'AK', 'SK', mime, undefined))
      .rejects.toThrow('SES API error 403: denied');
  });
});
