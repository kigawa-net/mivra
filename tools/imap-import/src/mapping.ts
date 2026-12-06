/**
 * Pure helpers: IMAP folder -> Mivra folder, and the idempotency key sent to the admin API.
 */

export type MivraFolder = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive';

/**
 * RFC 6154 SPECIAL-USE flags, as reported by the IMAP server. imapflow resolves
 * `mailbox.specialUse` for us: the server's own flag (SPECIAL-USE or the legacy Gmail
 * XLIST) wins, then a localized-name guess. `\Flagged` is a view over messages that
 * already live in other folders, so it maps to `null` (skip) rather than to a folder.
 */
const SPECIAL_USE_TO_FOLDER: Record<string, MivraFolder | null> = {
  '\\inbox': 'inbox',
  '\\sent': 'sent',
  '\\drafts': 'drafts',
  '\\trash': 'trash',
  '\\junk': 'junk',
  '\\archive': 'archive',
  '\\all': 'archive',
  '\\flagged': null,
};

/**
 * Fallback for servers that report no SPECIAL-USE flag. Only the last path segment is
 * compared, so "INBOX.Sent", "INBOX/Sent Items" and "[Gmail]/Sent Mail" all work.
 * `null` marks aggregate views that must not be imported on their own.
 */
const NAME_TO_FOLDER: Record<string, MivraFolder | null> = {
  inbox: 'inbox',
  sent: 'sent',
  'sent items': 'sent',
  'sent mail': 'sent',
  '送信済み': 'sent',
  draft: 'drafts',
  drafts: 'drafts',
  '下書き': 'drafts',
  trash: 'trash',
  'ゴミ箱': 'trash',
  deleted: 'trash',
  'deleted items': 'trash',
  'deleted messages': 'trash',
  junk: 'junk',
  '迷惑メール': 'junk',
  spam: 'junk',
  'junk email': 'junk',
  'junk e-mail': 'junk',
  archive: 'archive',
  'all mail': 'archive',
  starred: null,
  'starred messages': null,
};

function lastSegment(path: string, delimiter: string): string {
  let name = path.trim();
  for (const sep of new Set([delimiter, '/', '.'])) {
    const index = name.lastIndexOf(sep);
    if (index >= 0) name = name.slice(index + 1);
  }
  return name.trim().toLowerCase();
}

/**
 * Maps an IMAP mailbox to a Mivra folder.
 *
 * Returns `null` for aggregate views (Gmail's "Starred", a `\Flagged` folder): those
 * messages already exist in other folders, so importing them again would only
 * re-download duplicates. Everything unknown goes to archive.
 */
export function mapFolder(path: string, delimiter: string = '/', specialUse?: string | null): MivraFolder | null {
  if (specialUse) {
    const mapped = SPECIAL_USE_TO_FOLDER[specialUse.toLowerCase()];
    if (mapped !== undefined) return mapped;
  }
  if (path.trim().toUpperCase() === 'INBOX') return 'inbox';
  const mapped = NAME_TO_FOLDER[lastSegment(path, delimiter)];
  return mapped === undefined ? 'archive' : mapped;
}

/** dedupKey = imap:<uidValidity>:<uid>. Stable across runs as long as UIDVALIDITY is unchanged. */
export function buildDedupKey(uidValidity: bigint | number | string, uid: number): string {
  return `imap:${uidValidity}:${uid}`;
}
