import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backupPath, loadBackup, saveBackup, type Backup } from './state.js';

let dir: string | undefined;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

describe('backup state', () => {
  it('round-trips with mode 0600 and no leftover tmp file', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'cutover-'));
    const file = backupPath('kigawa.net', new Date('2026-01-02T03:04:05.678Z'), dir);
    expect(file).toBe(path.join(dir, '.local', 'state', 'mivra-cutover', 'kigawa.net-2026-01-02T03-04-05-678Z.json'));
    const backup: Backup = {
      version: 1, domain: 'kigawa.net', zoneId: 'z', createdAt: 'now',
      mx: [{ id: '1', type: 'MX', name: 'kigawa.net', content: 'kigawa.sakura.ne.jp', ttl: 300, priority: 0 }],
      spf: [], dmarc: [], catchAll: null,
    };
    await saveBackup(file, backup);
    expect(await loadBackup(file)).toEqual(backup);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(path.dirname(file))).toEqual([path.basename(file)]);
  });
});
