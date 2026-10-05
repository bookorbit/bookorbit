import { isoDayKey } from './markdown.js';

export interface StreakSummary {
  current: number;
  longest: number;
  lastSevenDays: boolean[];
}

export interface ReadingDay {
  day: string;
  readingSeconds: number;
}

function shiftDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function longestRun(active: Set<string>): number {
  const days = [...active].sort();
  let longest = 0;
  let run = 0;
  let previous: string | null = null;
  for (const day of days) {
    const gap = previous === null ? Number.POSITIVE_INFINITY : (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${previous}T00:00:00Z`)) / 86_400_000;
    run = gap === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
    previous = day;
  }
  return longest;
}

/** Today's date key in the user's timezone, matching the server's daily buckets. */
export function dateKeyInTimeZone(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const value = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
    return `${value('year')}-${value('month')}-${value('day')}`;
  } catch {
    return isoDayKey(date);
  }
}

/** Days elapsed in the calendar year, counting today. */
export function daysSinceStartOfYear(todayKey: string): number {
  const year = Number(todayKey.slice(0, 4));
  const start = Date.parse(`${year}-01-01T00:00:00Z`);
  const today = Date.parse(`${todayKey}T00:00:00Z`);
  return Math.max(1, Math.floor((today - start) / 86_400_000) + 1);
}

/**
 * Current and longest consecutive reading streaks. A streak is not broken until
 * the day ends, so when today has no reading yet it counts back from yesterday.
 */
export function computeStreaks(days: ReadingDay[], today: Date | string = new Date()): StreakSummary {
  const active = new Set(days.filter((d) => d.readingSeconds > 0).map((d) => d.day));
  const todayKey = typeof today === 'string' ? today : isoDayKey(today);

  let cursor = new Date(`${todayKey}T00:00:00Z`);
  if (!active.has(isoDayKey(cursor))) cursor = shiftDays(cursor, -1);
  let current = 0;
  while (active.has(isoDayKey(cursor))) {
    current += 1;
    cursor = shiftDays(cursor, -1);
  }

  const lastSevenDays = Array.from({ length: 7 }, (_, index) => {
    const day = shiftDays(new Date(`${todayKey}T00:00:00Z`), index - 6);
    return active.has(isoDayKey(day));
  });

  return { current, longest: longestRun(active), lastSevenDays };
}
