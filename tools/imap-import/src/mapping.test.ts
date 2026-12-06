import { describe, expect, it } from 'vitest';
import { buildDedupKey, mapFolder } from './mapping.js';

describe('mapFolder', () => {
  it.each([
    ['INBOX', 'inbox'],
    ['inbox', 'inbox'],
    ['Sent', 'sent'],
    ['Sent Items', 'sent'],
    ['送信済み', 'sent'],
    ['Draft', 'drafts'],
    ['Drafts', 'drafts'],
    ['下書き', 'drafts'],
    ['Trash', 'trash'],
    ['ゴミ箱', 'trash'],
    ['Junk', 'junk'],
    ['迷惑メール', 'junk'],
    ['Spam', 'junk'],
    ['Projects', 'archive'],
    ['', 'archive'],
  ])('maps %s to %s', (path, expected) => {
    expect(mapFolder(path)).toBe(expected);
  });

  it('uses the last segment of nested paths', () => {
    expect(mapFolder('INBOX.Sent')).toBe('sent');
    expect(mapFolder('INBOX/Trash', '/')).toBe('trash');
    expect(mapFolder('INBOX.Projects.2020', '.')).toBe('archive');
  });

  it('is case-insensitive', () => {
    expect(mapFolder('SENT ITEMS')).toBe('sent');
    expect(mapFolder('junk')).toBe('junk');
  });

  // Gmail / Outlook / Exchange spell their system folders differently from the names above.
  it.each([
    ['[Gmail]/Sent Mail', 'sent'],
    ['[Gmail]/Trash', 'trash'],
    ['[Gmail]/Spam', 'junk'],
    ['[Gmail]/Drafts', 'drafts'],
    ['[Gmail]/All Mail', 'archive'],
    ['Sent Items', 'sent'],
    ['Deleted Items', 'trash'],
    ['Junk Email', 'junk'],
  ])('maps the external-server folder %s to %s', (path, expected) => {
    expect(mapFolder(path)).toBe(expected);
  });

  describe('with a SPECIAL-USE flag from the server', () => {
    it.each([
      ['\\Inbox', 'INBOX', 'inbox'],
      ['\\Sent', '[Gmail]/Whatever', 'sent'],
      ['\\Drafts', 'Bla', 'drafts'],
      ['\\Trash', 'Deleted Items', 'trash'],
      ['\\Junk', 'Bla', 'junk'],
      ['\\Archive', 'Bla', 'archive'],
      // Gmail's "All Mail" holds the messages that were archived, so it is the archive.
      ['\\All', '[Gmail]/All Mail', 'archive'],
    ])('maps %s on %s to %s', (specialUse, path, expected) => {
      expect(mapFolder(path, '/', specialUse)).toBe(expected);
    });

    it('prefers the server flag over the folder name', () => {
      // A user folder named "Sent" that the server does not treat as the sent folder.
      expect(mapFolder('Sent', '/', '\\Archive')).toBe('archive');
    });

    it('skips aggregate views instead of re-importing them', () => {
      expect(mapFolder('[Gmail]/Starred', '/', '\\Flagged')).toBeNull();
      expect(mapFolder('Starred')).toBeNull();
    });

    it('falls back to the name when the flag is unknown', () => {
      expect(mapFolder('Sent Items', '/', '\\SomethingNew')).toBe('sent');
    });
  });
});

describe('buildDedupKey', () => {
  it('formats uidValidity and uid', () => {
    expect(buildDedupKey(1234567890n, 42)).toBe('imap:1234567890:42');
    expect(buildDedupKey(7, 1)).toBe('imap:7:1');
    expect(buildDedupKey('9', 3)).toBe('imap:9:3');
  });

  it('stays within the 200 character limit of the API', () => {
    expect(buildDedupKey('1'.repeat(150), 1)).toHaveLength(157);
  });
});
