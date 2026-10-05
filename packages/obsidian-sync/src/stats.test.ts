import { describe, expect, it } from 'vitest';
import { computeStreaks, type ReadingDay } from './stats.js';

const day = (dayOfMonth: number, month = 10, readingSeconds = 600): ReadingDay => ({
  day: `2026-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`,
  readingSeconds,
});

describe('computeStreaks', () => {
  const today = new Date('2026-10-05T12:00:00Z');

  it('counts the current run and the longest run separately', () => {
    const days = [day(20, 9), day(21, 9), day(22, 9), day(23, 9), day(24, 9), day(25, 9), day(26, 9), day(1), day(2), day(3), day(4), day(5)];
    const streak = computeStreaks(days, today);
    expect(streak.current).toBe(5);
    expect(streak.longest).toBe(7);
  });

  it('does not break the streak until today ends', () => {
    const streak = computeStreaks([day(3), day(4)], today);
    expect(streak.current).toBe(2);
    expect(streak.lastSevenDays.at(-1)).toBe(false);
  });

  it('ignores days with no reading', () => {
    const streak = computeStreaks([day(3), day(4, 10, 0), day(5)], today);
    expect(streak.current).toBe(1);
    expect(streak.longest).toBe(1);
    expect(streak.lastSevenDays).toEqual([false, false, false, false, true, false, true]);
  });

  it('returns zeroes for an empty window', () => {
    expect(computeStreaks([], today)).toEqual({
      current: 0,
      longest: 0,
      lastSevenDays: [false, false, false, false, false, false, false],
    });
  });

  it('accepts the server date key instead of UTC now', () => {
    const streak = computeStreaks([day(3), day(4)], '2026-10-05');
    expect(streak.current).toBe(2);
    expect(streak.lastSevenDays.at(-1)).toBe(false);
  });
});
