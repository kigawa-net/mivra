const dateFormat = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit' });
const fullDateFormat = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' });

/** Compact timestamp for the message list: time today, date before then. */
export function listDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return timeFormat.format(date);
  return date.getFullYear() === now.getFullYear() ? dateFormat.format(date) : fullDateFormat.format(date);
}

/** `Name <a@b>` → `Name`, while bare addresses fall back to the local part. */
export function senderLabel(address: string | null): string {
  if (!address) return '（差出人不明）';
  const named = address.match(/^\s*"?([^"<]+)"?\s*<[^>]+>\s*$/);
  if (named) return named[1].trim();
  return address.includes('@') ? address.split('@')[0] : address;
}

export function initialOf(label: string): string {
  return Array.from(label.trim())[0]?.toUpperCase() ?? '?';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(bytes >= 10 * 1024 ** 2 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

/** Split text into alternating plain/matched parts for case-insensitive highlighting. */
export function highlightParts(text: string, query: string): HighlightPart[] {
  const needle = query.trim();
  if (!needle) return [{ text, match: false }];
  const lowered = text.toLowerCase();
  const target = needle.toLowerCase();
  const parts: HighlightPart[] = [];
  let index = 0;
  for (;;) {
    const hit = lowered.indexOf(target, index);
    if (hit === -1) {
      if (index < text.length) parts.push({ text: text.slice(index), match: false });
      break;
    }
    if (hit > index) parts.push({ text: text.slice(index, hit), match: false });
    parts.push({ text: text.slice(hit, hit + target.length), match: true });
    index = hit + target.length;
  }
  return parts.length ? parts : [{ text, match: false }];
}
