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

/**
 * The literal needles to highlight for a search box value. Field prefixes
 * (`from:`, `to:`, `cc:`, `subject:`) are stripped and quoted spans are kept
 * together, mirroring what the API searches for.
 */
export function searchNeedles(query: string): string[] {
  const needles: string[] = [];
  const add = (value: string) => {
    const trimmed = value.trim();
    if (trimmed && !needles.includes(trimmed)) needles.push(trimmed);
  };
  let current = '';
  let quoted = false;
  const flush = () => { add(current); current = ''; };
  for (const char of query) {
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/.test(char)) {
      flush();
      continue;
    }
    current += char;
  }
  flush();
  return needles.map((needle) => {
    const match = /^(from|to|cc|subject):(.+)$/i.exec(needle);
    return match ? match[2] : needle;
  });
}

/** Split text into alternating plain/matched parts for case-insensitive highlighting. */
export function highlightParts(text: string, query: string): HighlightPart[] {
  return highlightPartsMany(text, [query]);
}

/** Highlight the first of several needles that matches at each position. */
export function highlightPartsMany(text: string, needles: string[]): HighlightPart[] {
  const targets = needles.map((needle) => needle.trim().toLowerCase()).filter(Boolean);
  if (targets.length === 0) return [{ text, match: false }];
  const lowered = text.toLowerCase();
  const parts: HighlightPart[] = [];
  let index = 0;
  while (index < text.length) {
    let best = -1;
    let bestLength = 0;
    for (const target of targets) {
      const hit = lowered.indexOf(target, index);
      if (hit === -1) continue;
      if (best === -1 || hit < best || (hit === best && target.length > bestLength)) {
        best = hit;
        bestLength = target.length;
      }
    }
    if (best === -1) {
      parts.push({ text: text.slice(index), match: false });
      break;
    }
    if (best > index) parts.push({ text: text.slice(index, best), match: false });
    parts.push({ text: text.slice(best, best + bestLength), match: true });
    index = best + bestLength;
  }
  return parts.length ? parts : [{ text, match: false }];
}
