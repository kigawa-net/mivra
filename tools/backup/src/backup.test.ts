import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const script = fileURLToPath(new URL('../backup.sh', import.meta.url));
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mivra-backup-'));
  dirs.push(dir);
  return dir;
}

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('backup.sh', () => {
  it('prints usage', () => {
    const result = run(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: backup.sh');
    expect(result.stdout).toContain('--r2-dest');
  });

  it('rejects unknown options', () => {
    const result = run(['--nope']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown option: --nope');
  });

  it('prints the planned commands in dry-run mode without writing files', () => {
    const dir = join(tempDir(), 'nested');
    const result = run(['--dry-run', '--backup-dir', dir, '--r2-dest', 'backup:test']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('d1 export mivra-db-production');
    expect(result.stdout).toContain('rclone copy r2prod:mivra-mail-data-prod backup:test');
    expect(existsSync(dir)).toBe(false);
  });

  it('prunes D1 exports older than the retention window', () => {
    const dir = tempDir();
    const oldFile = join(dir, 'mivra-db-2020-01-01.sql.gz');
    const newFile = join(dir, 'mivra-db-2026-12-05.sql.gz');
    writeFileSync(oldFile, 'old');
    writeFileSync(newFile, 'new');
    const oldTime = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    utimesSync(oldFile, oldTime, oldTime);

    const result = run(['--backup-dir', dir, '--skip-d1', '--skip-r2', '--keep-days', '30']);

    expect(result.status).toBe(0);
    expect(existsSync(oldFile)).toBe(false);
    expect(existsSync(newFile)).toBe(true);
  });

  it('exports, gzips and records a checksum with a fake wrangler', () => {
    const dir = tempDir();
    const fake = join(dir, 'fake-wrangler');
    writeFileSync(fake, [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'out=""',
      'while [ $# -gt 0 ]; do',
      '  if [ "$1" = "--output" ]; then out="$2"; shift 2; continue; fi',
      '  shift',
      'done',
      '[ -n "$out" ]',
      'printf "CREATE TABLE demo (id TEXT);\\n" > "$out"',
      '',
    ].join('\n'));
    chmodSync(fake, 0o755);
    const stamp = new Date().toISOString().slice(0, 10);

    const result = run(['--backup-dir', dir, '--skip-r2'], {
      WRANGLER_CMD: fake,
      CLOUDFLARE_API_TOKEN: 'test-token',
      CLOUDFLARE_ACCOUNT_ID: 'test-account',
    });

    expect(result.status).toBe(0);
    const gz = join(dir, `mivra-db-${stamp}.sql.gz`);
    expect(gunzipSync(readFileSync(gz)).toString()).toContain('CREATE TABLE demo');
    expect(readFileSync(join(dir, 'SHA256SUMS'), 'utf8')).toContain(`mivra-db-${stamp}.sql.gz`);
  });

  it('skips an existing export for today instead of overwriting it', () => {
    const dir = tempDir();
    const stamp = new Date().toISOString().slice(0, 10);
    const existing = join(dir, `mivra-db-${stamp}.sql.gz`);
    writeFileSync(existing, 'keep');

    const result = run(['--backup-dir', dir, '--skip-r2']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('already exists');
    expect(readdirSync(dir)).toEqual([`mivra-db-${stamp}.sql.gz`]);
  });

  it('does not require credentials when D1 and R2 are skipped', () => {
    const result = run(['--backup-dir', tempDir(), '--skip-d1', '--skip-r2'], {
      CLOUDFLARE_API_TOKEN: '',
      CLOUDFLARE_ACCOUNT_ID: '',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('backup finished');
  });
});
