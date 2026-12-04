import { describe, expect, it } from 'vitest';
import { inHours, nextMonday, tomorrowMorning } from './snooze';

const now = new Date('2026-12-04T12:00:00+09:00'); // Friday

describe('snooze presets', () => {
  it('adds hours', () => {
    expect(inHours(1, now)).toBe('2026-12-04T04:00:00.000Z');
  });

  it('uses the next day at 08:00 JST', () => {
    expect(tomorrowMorning(now)).toBe('2026-12-04T23:00:00.000Z'); // 12/5 08:00 JST
  });

  it('uses the following Monday at 08:00 JST', () => {
    expect(nextMonday(now)).toBe('2026-12-06T23:00:00.000Z'); // 12/7 08:00 JST
  });

  it('skips a full week when today is Monday', () => {
    const monday = new Date('2026-12-07T12:00:00+09:00');
    expect(nextMonday(monday)).toBe('2026-12-13T23:00:00.000Z'); // 12/14 08:00 JST
  });
});
