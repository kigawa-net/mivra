import { describe, expect, it } from 'vitest';
import {
  buildListPath,
  buildRawPath,
  fileNameFor,
  parseArgs,
  parseFolders,
  sanitizeName,
} from '../export.mjs';

describe('export CLI helpers', () => {
  it('defaults to the public base URL and reads env overrides', () => {
    const opts = parseArgs([], { MIVRA_BASE_URL: 'https://mail.example.com/', MIVRA_SESSION: 'abc' });
    expect(opts.baseUrl).toBe('https://mail.example.com');
    expect(opts.cookie).toBe('abc');
    expect(opts.folders).toContain('inbox');
  });

  it('parses options and rejects unknown ones', () => {
    const opts = parseArgs(['--mailbox', 'me@example.com', '--out', 'dump', '--folders', 'inbox,sent', '--dry-run']);
    expect(opts.mailbox).toBe('me@example.com');
    expect(opts.out).toBe('dump');
    expect(opts.folders).toEqual(['inbox', 'sent']);
    expect(opts.dryRun).toBe(true);
    expect(() => parseArgs(['--nope'])).toThrow('unknown option');
    expect(() => parseArgs(['--mailbox'])).toThrow('needs a value');
  });

  it('validates and de-duplicates folder lists', () => {
    expect(parseFolders('inbox,inbox,sent')).toEqual(['inbox', 'sent']);
    expect(() => parseFolders('inbox,nope')).toThrow('unknown folder');
    expect(() => parseFolders(' , ')).toThrow('at least one folder');
  });

  it('sanitizes subjects for filenames', () => {
    expect(sanitizeName('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
    expect(sanitizeName('  hello   world  ')).toBe('hello world');
    expect(sanitizeName('\u0000\u001f')).toBe('no-subject');
    expect(sanitizeName('x'.repeat(200))).toHaveLength(80);
  });

  it('builds API paths with encoded ids and a cursor', () => {
    expect(buildListPath('box/1', 'inbox', 100, '2026-12-05T00:00:00Z'))
      .toBe('/api/v1/mailboxes/box%2F1/messages?folder=inbox&limit=100&before=2026-12-05T00%3A00%3A00Z');
    expect(buildRawPath('box/1', 'row 1'))
      .toBe('/api/v1/mailboxes/box%2F1/messages/row%201/raw');
  });

  it('names files by date, subject and the end of the row id', () => {
    expect(fileNameFor('inbox', {
      id: '018f0000-0000-7000-8000-0000000000ab',
      subject: '四半期 / 報告',
      created_at: '2026-12-05T03:04:05.000Z',
    })).toBe('inbox/2026-12-05_四半期 _ 報告_000000ab.eml');
  });
});
