/** `2026-12-01T16:14:47Z` → `2026/12/01 16:14`. Invalid input is shown unchanged. */
export function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

export function shortId(id: string | null): string {
  return id ? id.slice(0, 8) : '—';
}
