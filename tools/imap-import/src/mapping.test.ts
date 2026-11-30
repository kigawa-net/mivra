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
});

describe('buildDedupKey', () => {
  it('formats uidValidity and uid', () => {
    expect(buildDedupKey(1234567890n, 42)).toBe('imap:1234567890:42');
    expect(buildDedupKey(7, 1)).toBe('imap:7:1');
    expect(buildDedupKey('9', 3)).toBe('imap:9:3');
  });

  it('stays within the 200 character API limit for realistic values', () => {
    expect(buildDedupKey(4294967295n, 4294967295).length).toBeLessThan(200);
  });
});
