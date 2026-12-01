import { describe, expect, it } from 'vitest';
import { externalizeAnchors, resolveReplyFrom, splitLinks } from './MessageView';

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

describe('splitLinks', () => {
  it('returns plain text as a single string part', () => {
    expect(splitLinks('hello world')).toEqual(['hello world']);
    expect(splitLinks('')).toEqual([]);
  });

  it('extracts a bare URL', () => {
    expect(splitLinks('see https://example.com/a?b=c done')).toEqual([
      'see ',
      { url: 'https://example.com/a?b=c' },
      ' done',
    ]);
  });

  it('keeps trailing punctuation outside the link', () => {
    expect(splitLinks('open https://example.com/page.')).toEqual([
      'open ',
      { url: 'https://example.com/page' },
      '.',
    ]);
  });

  it('keeps unbalanced closing parens outside the link but preserves balanced ones', () => {
    expect(splitLinks('(see https://example.com/a_(b))')).toEqual([
      '(see ',
      { url: 'https://example.com/a_(b)' },
      ')',
    ]);
    expect(splitLinks('see (https://example.com/a)')).toEqual([
      'see (',
      { url: 'https://example.com/a' },
      ')',
    ]);
  });

  it('finds multiple URLs', () => {
    expect(splitLinks('http://a.example/ and https://b.example/x')).toEqual([
      { url: 'http://a.example/' },
      ' and ',
      { url: 'https://b.example/x' },
    ]);
  });
});

describe('externalizeAnchors', () => {
  it('adds target and rel to anchors', () => {
    expect(externalizeAnchors('<p><a href="https://example.com">x</a></p>')).toBe(
      '<p><a href="https://example.com" target="_blank" rel="noopener noreferrer">x</a></p>'
    );
  });

  it('overrides an existing target and keeps other attributes', () => {
    expect(externalizeAnchors('<a class="m" href="https://example.com" target="_self">x</a>')).toBe(
      '<a class="m" href="https://example.com" target="_blank" rel="noopener noreferrer">x</a>'
    );
  });

  it('keeps mailto links clickable in a new tab', () => {
    const out = externalizeAnchors('<a href="mailto:box@example.com">mail</a>');
    expect(out).toContain('href="mailto:box@example.com"');
    expect(out).toContain('target="_blank"');
  });

  it('drops hrefs with dangerous schemes', () => {
    for (const scheme of ['javascript', 'JaVaScRiPt', 'data', 'vbscript']) {
      const out = externalizeAnchors(`<a href="${scheme}:alert(1)">x</a>`);
      expect(out).not.toContain('href=');
      expect(out).toContain('target="_blank"');
    }
  });

  it('does not end the tag early on > inside quoted values', () => {
    expect(externalizeAnchors('<a title="a>b" href="https://example.com">x</a>')).toBe(
      '<a title="a>b" href="https://example.com" target="_blank" rel="noopener noreferrer">x</a>'
    );
  });
});
