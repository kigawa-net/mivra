import { describe, expect, it, vi } from 'vitest';
import { postMessage, type ImportParams } from './api.js';

const params: ImportParams = { mailboxId: 'mb', dedupKey: 'imap:1:2', folder: 'inbox', isRead: true, isStarred: false, receivedAt: '2020-01-01T00:00:00.000Z' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('postMessage', () => {
  it('sends token, query and body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ status: 'imported', messageId: 'm1' }, 201));
    const result = await postMessage(new Uint8Array([1]), params, { apiUrl: 'https://a.example', token: 't', fetchImpl });
    expect(result).toEqual({ kind: 'imported', messageId: 'm1' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('https://a.example/import/messages?mailboxId=mb&dedupKey=imap%3A1%3A2&folder=inbox&isRead=1&isStarred=0&receivedAt=2020-01-01T00%3A00%3A00.000Z');
    expect(init.headers['X-Import-Token']).toBe('t');
  });

  it('targets a mailbox by address when no UUID is given', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ status: 'imported', messageId: 'm1' }, 201));
    await postMessage(new Uint8Array([1]), { ...params, mailboxId: undefined, address: 'me@example.com' }, { apiUrl: 'https://a.example', token: 't', fetchImpl });
    const [url] = fetchImpl.mock.calls[0];
    expect(String(url)).toContain('address=me%40example.com');
    expect(String(url)).not.toContain('mailboxId=');
  });

  it('requires a target', async () => {
    await expect(postMessage(new Uint8Array(), { ...params, mailboxId: undefined }, { apiUrl: 'https://a.example', token: 't' })).rejects.toThrow(/address/);
  });

  it('retries 429/5xx/network errors with exponential backoff', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(json({}, 429))
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ status: 'duplicate', messageId: 'm2' }));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const result = await postMessage(new Uint8Array(), params, { apiUrl: 'https://a.example', token: 't', fetchImpl, sleep, baseDelayMs: 10 });
    expect(result).toEqual({ kind: 'duplicate', messageId: 'm2' });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([10, 20, 40]);
  });

  it('gives up after 5 retries', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => json({}, 500));
    const result = await postMessage(new Uint8Array(), params, { apiUrl: 'https://a.example', token: 't', fetchImpl, sleep: async () => {} });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(result).toMatchObject({ kind: 'failed', status: 500 });
  });

  it('does not retry other 4xx', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => json({ error: 'quota' }, 413));
    const result = await postMessage(new Uint8Array(), params, { apiUrl: 'https://a.example', token: 't', fetchImpl, sleep: async () => {} });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ kind: 'failed', status: 413 });
  });
});
