import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CatchAllRule, DnsRecord } from './cloudflare.js';

export interface Backup {
  version: 1;
  domain: string;
  zoneId: string;
  createdAt: string;
  mx: DnsRecord[];
  spf: DnsRecord[];
  dmarc: DnsRecord[];
  catchAll?: CatchAllRule | null;
}

export function stateDir(home: string = homedir()): string {
  return path.join(home, '.local', 'state', 'mivra-cutover');
}

export function backupPath(domain: string, now: Date = new Date(), home: string = homedir()): string {
  const safe = domain.replace(/[^A-Za-z0-9._-]/g, '_');
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return path.join(stateDir(home), `${safe}-${stamp}.json`);
}

export async function saveBackup(file: string, backup: Backup): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(backup, null, 2), { mode: 0o600 });
  await rename(tmp, file);
}

export async function loadBackup(file: string): Promise<Backup> {
  const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<Backup>;
  if (parsed.version !== 1 || !parsed.domain || !parsed.zoneId) throw new Error(`Invalid backup file: ${file}`);
  return {
    version: 1,
    domain: parsed.domain,
    zoneId: parsed.zoneId,
    createdAt: parsed.createdAt ?? '',
    mx: parsed.mx ?? [],
    spf: parsed.spf ?? [],
    dmarc: parsed.dmarc ?? [],
    catchAll: parsed.catchAll ?? null,
  };
}
