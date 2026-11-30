/**
 * Pure helpers: IMAP folder -> Mivra folder, and the idempotency key sent to the admin API.
 */

export type MivraFolder = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive';

const NAME_TO_FOLDER: Record<string, MivraFolder> = {
  inbox: 'inbox',
  sent: 'sent',
  'sent items': 'sent',
  '送信済み': 'sent',
  draft: 'drafts',
  drafts: 'drafts',
  '下書き': 'drafts',
  trash: 'trash',
  'ゴミ箱': 'trash',
  junk: 'junk',
  '迷惑メール': 'junk',
  spam: 'junk',
};

/**
 * Maps an IMAP mailbox path to a Mivra folder. Only the last path segment is compared
 * (so "INBOX.Sent" and "INBOX/Sent" both map to sent); anything unknown goes to archive.
 */
export function mapFolder(path: string, delimiter: string = '/'): MivraFolder {
  const trimmed = path.trim();
  if (trimmed.toUpperCase() === 'INBOX') return 'inbox';
  const separators = new Set([delimiter, '/', '.']);
  let name = trimmed;
  for (const sep of separators) {
    const index = name.lastIndexOf(sep);
    if (index >= 0) name = name.slice(index + 1);
  }
  return NAME_TO_FOLDER[name.trim().toLowerCase()] ?? 'archive';
}

/** dedupKey = imap:<uidValidity>:<uid>. Stable across runs as long as UIDVALIDITY is unchanged. */
export function buildDedupKey(uidValidity: bigint | number | string, uid: number): string {
  return `imap:${uidValidity.toString()}:${uid}`;
}
