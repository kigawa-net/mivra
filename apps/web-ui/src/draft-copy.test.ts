import { describe, expect, it } from 'vitest';
import { composeDraftFrom, draftFromMessage } from './draft-copy';
import type { MessageDetails } from './api/client';

function details(overrides: Partial<MessageDetails> = {}): MessageDetails {
  return {
    message: { id: 'msg', subject: '件名', created_at: '2026-01-01T00:00:00Z', message_id_header: '<a@example.com>' },
    addresses: [
      { id: 'a1', type: 'from', address: 'me@example.com', display_name: null },
      { id: 'a2', type: 'to', address: 'one@example.net', display_name: null },
      { id: 'a3', type: 'to', address: 'two@example.net', display_name: null },
      { id: 'a4', type: 'cc', address: 'cc@example.net', display_name: null },
    ],
    attachments: [],
    ...overrides,
  };
}

describe('draftFromMessage', () => {
  it('keeps the recipients, subject and body of the stored message', () => {
    const draft = draftFromMessage(details(), { text: '本文です' }, { fallbackFrom: 'box@example.com' });
    expect(draft.from).toBe('me@example.com');
    expect(draft.to).toEqual(['one@example.net', 'two@example.net']);
    expect(draft.cc).toEqual(['cc@example.net']);
    expect(draft.bcc).toEqual([]);
    expect(draft.subject).toBe('件名');
    expect(draft.text).toBe('本文です');
    expect(draft.html).toBeUndefined();
  });

  it('falls back to the mailbox address when the message has no From row', () => {
    const stored = details({ addresses: [{ id: 'a2', type: 'to', address: 'one@example.net', display_name: null }] });
    const draft = draftFromMessage(stored, { text: 'hi' }, { fallbackFrom: 'box@example.com' });
    expect(draft.from).toBe('box@example.com');
  });

  it('carries the HTML body and attachments only when they exist', () => {
    const draft = draftFromMessage(details(), { text: 'hi', html: '<p>hi</p>' }, {
      fallbackFrom: 'box@example.com',
      attachments: [{ filename: 'a.txt', contentType: 'text/plain', data: 'aGk=' }],
    });
    expect(draft.html).toBe('<p>hi</p>');
    expect(draft.attachments).toHaveLength(1);
  });

  it('drops the threading headers unless a reply is being reopened', () => {
    const plain = draftFromMessage(details(), { text: 'hi' }, { fallbackFrom: 'box@example.com' });
    expect(plain.inReplyTo).toBeUndefined();

    const reply = draftFromMessage(details(), { text: 'hi' }, {
      fallbackFrom: 'box@example.com',
      inReplyTo: '<parent@example.net>',
    });
    expect(reply.inReplyTo).toBe('<parent@example.net>');
  });
});

describe('composeDraftFrom', () => {
  it('turns the address lists back into the composer fields', () => {
    const draft = draftFromMessage(details(), { text: 'hi' }, { fallbackFrom: 'box@example.com', inReplyTo: '<p@example.net>' });
    const composer = composeDraftFrom(draft);
    expect(composer.from).toBe('me@example.com');
    expect(composer.to).toBe('one@example.net, two@example.net');
    expect(composer.cc).toBe('cc@example.net');
    expect(composer.bcc).toBeUndefined();
    expect(composer.subject).toBe('件名');
    expect(composer.text).toBe('hi');
    expect(composer.inReplyTo).toBe('<p@example.net>');
  });
});
