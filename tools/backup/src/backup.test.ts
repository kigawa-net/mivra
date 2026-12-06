import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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
    expect(readFileSync(existing, 'utf8')).toBe('keep');
    // backup.log is written by every real run; it is not an export.
    expect(readdirSync(dir).filter((f) => f.startsWith('mivra-db-'))).toEqual([
      `mivra-db-${stamp}.sql.gz`,
    ]);
  });

  it('does not require credentials when D1 and R2 are skipped', () => {
    const result = run(['--backup-dir', tempDir(), '--skip-d1', '--skip-r2'], {
      CLOUDFLARE_API_TOKEN: '',
      CLOUDFLARE_ACCOUNT_ID: '',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('backup finished');
  });

  it('skips an existing encrypted export instead of clobbering it', () => {
    // Regression: with AGE_RECIPIENT set the existence check looked at the
    // plaintext .gz, which age has already removed, so a second run re-exported
    // and overwrote the good .age file.
    const dir = tempDir();
    const stamp = new Date().toISOString().slice(0, 10);
    const artifact = join(dir, `mivra-db-${stamp}.sql.gz.age`);
    writeFileSync(artifact, 'keep-me');

    const result = run(['--backup-dir', dir, '--skip-r2'], {
      AGE_RECIPIENT: 'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
      CLOUDFLARE_API_TOKEN: '',
      CLOUDFLARE_ACCOUNT_ID: '',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('already exists');
    expect(result.stdout).toContain('.sql.gz.age');
    expect(readFileSync(artifact, 'utf8')).toBe('keep-me');
  });

  it('reports a failed run to the notifier and keeps its own exit code', () => {
    const dir = tempDir();
    const result = run(['--backup-dir', dir, '--skip-r2'], {
      CLOUDFLARE_API_TOKEN: '',
      CLOUDFLARE_ACCOUNT_ID: '',
      BACKUP_NOTIFY_WEBHOOK: '',
    });
    // Failure must stay a failure even though a notification was attempted.
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('CLOUDFLARE_API_TOKEN is required');
    expect(result.stderr).toContain('BACKUP_NOTIFY_WEBHOOK is not set');
    // The phase it died in is recorded for the notice.
    expect(readFileSync(join(dir, 'backup.log'), 'utf8')).toContain('error:');
  });

  it('drops checksum lines for files that no longer exist', () => {
    const dir = tempDir();
    const stamp = new Date().toISOString().slice(0, 10);
    const sums = join(dir, 'SHA256SUMS');
    writeFileSync(sums, [
      `deadbeef  mivra-db-2020-01-01.sql.gz`,
      `cafebabe  mivra-db-${stamp}.sql.gz`,
      `00000000  mivra-db-${stamp}.sql.gz`,
    ].join('\n') + '\n');
    writeFileSync(join(dir, `mivra-db-${stamp}.sql.gz`), 'x');

    const result = run(['--backup-dir', dir, '--skip-d1', '--skip-r2']);

    expect(result.status).toBe(0);
    const lines = readFileSync(sums, 'utf8').trim().split('\n');
    // Gone file removed, duplicate collapsed to the newest hash.
    expect(lines).toEqual([`00000000  mivra-db-${stamp}.sql.gz`]);
  });

  // A fake rclone on PATH that fails only for destinations containing `bad`,
  // so the "one broken site must not cost the others their copy" rule is real.
  function fakeRclone(dir: string): string {
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, 'rclone');
    writeFileSync(fake, [
      '#!/bin/sh',
      'if [ "$1" = "copy" ]; then',
      '  case "$3" in',
      '    *bad*) echo "simulated failure for $3" >&2; exit 1;;',
      '  esac',
      '  echo "copied to $3"',
      '  exit 0',
      'fi',
      'if [ "$1" = "size" ]; then echo size-record; exit 0; fi',
      'exit 0',
      '',
    ].join('\n'));
    chmodSync(fake, 0o755);
    return bin;
  }

  it('mirrors to every destination in a comma-separated R2_DEST', () => {
    const dir = tempDir();
    const bin = fakeRclone(dir);
    const out = join(dir, 'out');
    mkdirSync(out, { recursive: true });

    const result = run(['--backup-dir', out, '--skip-d1', '--r2-dest', 'a:one, b:two ,c:three'], {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
    });

    expect(result.status).toBe(0);
    // Whitespace around each entry is trimmed before use.
    for (const dest of ['a:one', 'b:two', 'c:three']) {
      expect(result.stdout).toContain(`-> ${dest} (additive)`);
    }
    expect(result.stdout).toContain('backup finished');
    // One size record per destination.
    expect(readFileSync(join(out, 'r2-size.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3);
  });

  it('still mirrors the healthy destinations when one fails, then reports failure', () => {
    const dir = tempDir();
    const bin = fakeRclone(dir);
    const out = join(dir, 'out');
    mkdirSync(out, { recursive: true });

    const result = run(['--backup-dir', out, '--skip-d1', '--r2-dest', 'good1,bad,good2'], {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      BACKUP_NOTIFY_WEBHOOK: '',
    });

    // A partial mirror is a failure — but only after every site was attempted.
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('mirror FAILED for bad');
    expect(result.stdout).toContain('copied to good1');
    expect(result.stdout).toContain('copied to good2');
    expect(result.stderr).toContain('one or more mirror destinations failed');
    expect(readFileSync(join(out, 'r2-size.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('lists several destinations in the planned commands', () => {
    const result = run(['--dry-run', '--r2-dest', 'backup:x,baob2:y']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('rclone copy r2prod:mivra-mail-data-prod backup:x');
    expect(result.stdout).toContain('rclone copy r2prod:mivra-mail-data-prod baob2:y');
  });
});

const notify = fileURLToPath(new URL('../notify.sh', import.meta.url));
const freshness = fileURLToPath(new URL('../freshness.sh', import.meta.url));

function runScript(scriptPath: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync('bash', [scriptPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

describe('notify.sh', () => {
  it('builds an escaped Discord payload', () => {
    const result = runScript(notify, ['--dry-run', 'quote " backslash \\ line1\nline2']);
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout) as { content: string; allowed_mentions: { parse: string[] } };
    expect(payload.content).toBe('quote " backslash \\ line1\nline2');
    expect(payload.allowed_mentions.parse).toEqual([]);
  });

  it('truncates content over Discord\'s 2000 character limit', () => {
    const result = runScript(notify, ['--dry-run', 'x'.repeat(5000)]);
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout) as { content: string };
    expect(payload.content.length).toBeLessThan(2000);
    expect(payload.content).toContain('truncated');
  });

  it('requires a message', () => {
    const result = runScript(notify, []);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('a message is required');
  });

  it('exits 0 when no webhook is configured', () => {
    const result = runScript(notify, ['hello'], { BACKUP_NOTIFY_WEBHOOK: '' });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('not set');
  });
});

describe('freshness.sh', () => {
  function withBackup(files: Array<{ name: string; ageHours?: number }>): string {
    const dir = tempDir();
    for (const f of files) {
      const path = join(dir, f.name);
      writeFileSync(path, 'x');
      if (f.ageHours !== undefined) {
        const t = new Date(Date.now() - f.ageHours * 3600 * 1000);
        utimesSync(path, t, t);
      }
    }
    return dir;
  }

  it('reports a recent backup as fresh', () => {
    const dir = withBackup([{ name: 'mivra-db-2026-12-06.sql.gz.age', ageHours: 1 }]);
    const result = runScript(freshness, ['--backup-dir', dir]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('fresh:');
  });

  it('fails when the newest artifact is older than the limit', () => {
    const dir = withBackup([{ name: 'mivra-db-2026-11-01.sql.gz', ageHours: 72 }]);
    const result = runScript(freshness, ['--backup-dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('STALE');
    expect(result.stderr).toContain('72h old');
  });

  it('fails when nothing has ever been written', () => {
    const dir = tempDir();
    const result = runScript(freshness, ['--backup-dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no backup found');
  });

  it('accepts the R2 size record as proof of a run', () => {
    const dir = withBackup([{ name: 'r2-size.jsonl', ageHours: 2 }]);
    const result = runScript(freshness, ['--backup-dir', dir]);
    expect(result.status).toBe(0);
  });

  it('rejects a non-numeric threshold', () => {
    const result = runScript(freshness, ['--max-age-hours', 'soon']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('non-negative integer');
  });

  it('prints the notice without sending in dry-run', () => {
    const dir = withBackup([{ name: 'mivra-db-2026-11-01.sql.gz', ageHours: 72 }]);
    const result = runScript(freshness, ['--backup-dir', dir, '--dry-run']);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('dry-run: notification not sent');
  });
});
