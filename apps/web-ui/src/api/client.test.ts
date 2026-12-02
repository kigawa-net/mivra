import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './client';

afterEach(() => vi.unstubAllGlobals());

describe('SPA API client', () => {
  it('sends session cookies and preserves the API list envelope', async () => {
    const page = { items: [{ id: 'row', message_id: 'message' }], hasMore: true, nextCursor: 'opaque' };
    const fetch = vi.fn().mockResolvedValue(Response.json({ success: true, data: page }));
    vi.stubGlobal('fetch', fetch);
    expect(await api.messages('mail/box', 'inbox', { before: '2026-11-01T00:00:00Z' })).toEqual(page);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toContain('/api/v1/mailboxes/mail%2Fbox/messages?');
    expect(new URL(url, 'https://mivra.test').searchParams.get('before')).toBe('2026-11-01T00:00:00Z');
    expect(init.credentials).toBe('include');
  });
  it('expires the UI session when any API request returns 401', async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ success: false, error: { message: 'Session expired' } }, { status: 401 })));
    await expect(api.me()).rejects.toMatchObject({ status: 401, message: 'Session expired' });
    expect(dispatchEvent.mock.calls[0][0].type).toBe('mivra:unauthorized');
  });
  it('posts compose fields using the existing send API contract', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ success: true, data: { status: 'queued', sendJobId: 'job' } }, { status: 202 }));
    vi.stubGlobal('fetch', fetch);
    const mail = { mailboxId: 'box', to: ['a@example.com'], cc: [], subject: 'Hello', text: 'Body', clientRequestId: 'request' };
    expect(await api.send(mail)).toEqual({ status: 'queued', sendJobId: 'job' });
    expect(fetch).toHaveBeenCalledWith('/api/v1/messages/send', expect.objectContaining({ method: 'POST', credentials: 'include', body: JSON.stringify(mail) }));
  });
  it('surfaces permission errors without treating them as session expiry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ success: false, error: { message: 'Forbidden' } }, { status: 403 })));
    await expect(api.mailboxes()).rejects.toBeInstanceOf(ApiError);
  });
});
