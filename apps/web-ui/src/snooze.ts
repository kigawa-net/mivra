/** Snooze presets. Times are computed in JST so "tomorrow morning" is stable. */

const JST_OFFSET = 9 * 60 * 60 * 1000;
const MORNING_HOUR = 8;

export function inHours(hours: number, now = new Date()): string {
  return new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
}

/** Next day at 08:00 JST. */
export function tomorrowMorning(now = new Date()): string {
  return morningJst(now, 1);
}

/** Next Monday at 08:00 JST (a week later when today is Monday). */
export function nextMonday(now = new Date()): string {
  const jst = new Date(now.getTime() + JST_OFFSET);
  const day = jst.getUTCDay(); // 0 = Sunday
  const days = ((8 - day) % 7) || 7;
  return morningJst(now, days);
}

function morningJst(now: Date, addDays: number): string {
  const jst = new Date(now.getTime() + JST_OFFSET);
  return new Date(Date.UTC(
    jst.getUTCFullYear(),
    jst.getUTCMonth(),
    jst.getUTCDate() + addDays,
    MORNING_HOUR,
    0,
    0,
  ) - JST_OFFSET).toISOString();
}

export function formatSnooze(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
