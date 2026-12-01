import { describe, expect, it } from 'vitest';
import { resolveReplyFrom } from './MessageView';

const mailbox = 'box@example.com';
const aliases = ['info@example.com', 'support@example.com'];

describe('resolveReplyFrom', () => {
  it('returns the alias the message was sent to', () => {
    const addresses = [
      { type: 'from', address: 'sender@example.net' },
      { type: 'to', address: 'info@example.com' },
    ];
    expect(resolveReplyFrom(addresses, mailbox, aliases)).toBe('info@example.com');
  });

  it('returns the mailbox address when it was the direct recipient', () => {
    const addresses = [
      { type: 'from', address: 'sender@example.net' },
      { type: 'to', address: 'box@example.com' },
      { type: 'cc', address: 'info@example.com' },
    ];
    expect(resolveReplyFrom(addresses, mailbox, aliases)).toBe('box@example.com');
  });

  it('matches case-insensitively and returns the stored canonical address', () => {
    const addresses = [
      { type: 'from', address: 'sender@example.net' },
      { type: 'to', address: 'INFO@example.com' },
    ];
    expect(resolveReplyFrom(addresses, mailbox, aliases)).toBe('info@example.com');
  });

  it('falls back to the mailbox address when no own address is present', () => {
    const addresses = [
      { type: 'from', address: 'sender@example.net' },
      { type: 'to', address: 'other@example.org' },
    ];
    expect(resolveReplyFrom(addresses, mailbox, aliases)).toBe('box@example.com');
  });
});
