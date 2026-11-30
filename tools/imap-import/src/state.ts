import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export interface ImportState {
  version: 1;
  /** dedupKeys already accepted by the API (imported or duplicate). */
  done: Set<string>;
}

export function statePath(user: string, home: string = homedir()): string {
  const safe = user.replace(/[^A-Za-z0-9._@+-]/g, '_');
  return path.join(home, '.local', 'state', 'mivra-imap-import', `${safe}.json`);
}

export async function loadState(file: string): Promise<ImportState> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { done?: unknown };
    const done = Array.isArray(parsed.done) ? parsed.done.filter((v): v is string => typeof v === 'string') : [];
    return { version: 1, done: new Set(done) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, done: new Set() };
    throw error;
  }
}

export async function saveState(file: string, state: ImportState): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify({ version: 1, done: [...state.done] }), { mode: 0o600 });
  await rename(tmp, file);
}
