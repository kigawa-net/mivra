import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { FOLDER_COUNTS_SQL, queries } from './queries.js';

// Vite 5 does not know `node:sqlite` as a Node builtin and fails to resolve a
// static import of it, so load it through require instead.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

// The two statements this replaced. Kept here as the reference semantics:
// the single-pass query must return exactly what they returned together.
const LEGACY_UNREAD_SQL = `SELECT folder, COUNT(*) as count
     FROM mailbox_messages
     WHERE mailbox_id = ? AND is_read = 0 AND deleted_at IS NULL
       AND (snoozed_until IS NULL OR snoozed_until <= ?)
     GROUP BY folder`;
const LEGACY_SNOOZED_SQL = `SELECT COUNT(*) as count
     FROM mailbox_messages
     WHERE mailbox_id = ? AND deleted_at IS NULL AND folder != 'trash'
       AND snoozed_until IS NOT NULL AND snoozed_until > ?`;

const NOW = '2027-01-01T00:00:00.000Z';
const HOUR = 3600 * 1000;
const at = (offsetHours: number) => new Date(new Date(NOW).getTime() + offsetHours * HOUR).toISOString();

type SqliteDb = InstanceType<typeof DatabaseSync>;

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE mailbox_messages (
    id TEXT PRIMARY KEY, mailbox_id TEXT NOT NULL, folder TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0, deleted_at TEXT, snoozed_until TEXT)`);
  db.exec(`CREATE INDEX idx_mailbox_messages_counts
    ON mailbox_messages (mailbox_id, folder, is_read, snoozed_until, deleted_at)
    WHERE deleted_at IS NULL AND (is_read = 0 OR snoozed_until IS NOT NULL)`);
  return db;
}

type Row = { folder: string; count?: number; unread?: number; snoozed?: number };

/** Normalise either shape into one map, matching what the API returns. */
function toMap(rows: Row[]) {
  const map = new Map<string, number>();
  for (const row of rows) if ((row.count ?? 0) > 0) map.set(row.folder, row.count ?? 0);
  return [...map.entries()].sort();
}

function singlePass(db: SqliteDb, mailboxId: string) {
  const rows = db.prepare(FOLDER_COUNTS_SQL).all(NOW, NOW, mailboxId) as Row[];
  const out: Row[] = [];
  let snoozed = 0;
  for (const row of rows) {
    if ((row.unread ?? 0) > 0) out.push({ folder: row.folder, count: row.unread });
    snoozed += row.snoozed ?? 0;
  }
  if (snoozed > 0) out.push({ folder: 'snoozed', count: snoozed });
  return out;
}

function legacy(db: SqliteDb, mailboxId: string) {
  const rows = db.prepare(LEGACY_UNREAD_SQL).all(mailboxId, NOW) as Row[];
  const snoozed = db.prepare(LEGACY_SNOOZED_SQL).get(mailboxId, NOW) as { count: number };
  return snoozed.count ? [...rows, { folder: 'snoozed', count: snoozed.count }] : rows;
}

describe('FOLDER_COUNTS_SQL', () => {
  it('counts unread per folder and the snoozed virtual folder', () => {
    const db = freshDb();
    const insert = db.prepare('INSERT INTO mailbox_messages VALUES (?, ?, ?, ?, ?, ?)');
    const rows: [string, string, string, number, string | null, string | null][] = [
      ['a', 'm1', 'inbox', 0, null, null],          // unread
      ['b', 'm1', 'inbox', 0, null, null],          // unread
      ['c', 'm1', 'inbox', 1, null, null],          // read
      ['d', 'm1', 'inbox', 0, null, at(1)],         // snoozed: hidden from inbox
      ['e', 'm1', 'archive', 0, null, at(-1)],      // snooze expired: unread again
      ['f', 'm1', 'archive', 1, null, at(1)],       // read + snoozed
      ['g', 'm1', 'trash', 0, null, null],          // unread in trash
      ['h', 'm1', 'trash', 1, null, at(1)],         // trash is never "snoozed"
      ['i', 'm1', 'inbox', 0, at(-1), null],        // deleted
      ['j', 'm2', 'inbox', 0, null, null],          // another mailbox
      ['k', 'm1', 'sent', 1, null, null],           // nothing to report
    ];
    for (const row of rows) insert.run(...row);

    expect(toMap(singlePass(db, 'm1'))).toEqual([
      ['archive', 1], ['inbox', 2], ['snoozed', 2], ['trash', 1],
    ]);
    expect(toMap(singlePass(db, 'm2'))).toEqual([['inbox', 1]]);
    expect(singlePass(db, 'missing')).toEqual([]);
  });

  it('is served by the partial cover index', () => {
    const db = freshDb();
    const plan = (db.prepare('EXPLAIN QUERY PLAN ' + FOLDER_COUNTS_SQL).all(NOW, NOW, 'm1') as { detail: string }[])
      .map((row) => row.detail)
      .join('\n');
    expect(plan).toContain('idx_mailbox_messages_counts');
  });

  it('matches the two statements it replaced on randomised data', () => {
    const db = freshDb();
    const insert = db.prepare('INSERT INTO mailbox_messages VALUES (?, ?, ?, ?, ?, ?)');
    // Deterministic PRNG so a failure reproduces.
    let seed = 20270101;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const folders = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'junk'];
    for (let i = 0; i < 400; i++) {
      const snooze = rand(4);
      insert.run(
        `id-${i}`, rand(3) === 0 ? 'm2' : 'm1', folders[rand(folders.length)], rand(2),
        rand(8) === 0 ? at(-1) : null,
        snooze === 1 ? at(1) : snooze === 2 ? at(-1) : null,
      );
    }
    for (const mailboxId of ['m1', 'm2']) {
      expect(toMap(singlePass(db, mailboxId))).toEqual(toMap(legacy(db, mailboxId)));
    }
  });
});

describe('countUnreadByFolder', () => {
  it('issues one statement and folds the result', async () => {
    const mockAll = vi.fn().mockResolvedValue({
      results: [
        { folder: 'inbox', unread: 3, snoozed: 0 },
        { folder: 'sent', unread: 0, snoozed: 0 },
        { folder: 'archive', unread: 1, snoozed: 2 },
        { folder: 'trash', unread: 0, snoozed: 1 },
      ],
    });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const rows = await queries.countUnreadByFolder(mockDb, 'mbx-1');

    expect(mockPrepare).toHaveBeenCalledOnce();
    expect(mockBind).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'mbx-1');
    expect(rows).toEqual([
      { folder: 'inbox', count: 3 },
      { folder: 'archive', count: 1 },
      { folder: 'snoozed', count: 3 },
    ]);
  });

  it('omits the snoozed folder when nothing is snoozed', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [{ folder: 'inbox', unread: 1, snoozed: 0 }] });
    const mockDb = { prepare: vi.fn().mockReturnValue({ bind: () => ({ all: mockAll }) }) } as unknown as D1Database;

    expect(await queries.countUnreadByFolder(mockDb, 'mbx-1')).toEqual([{ folder: 'inbox', count: 1 }]);
  });
});
