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

/**
 * Current and longest consecutive reading streaks. A streak is not broken until
 * the day ends, so when today has no reading yet it counts back from yesterday.
 */
export function computeStreaks(days: ReadingDay[], today = new Date()): StreakSummary {
  const active = new Set(days.filter((d) => d.readingSeconds > 0).map((d) => d.day));

  let cursor = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  if (!active.has(isoDayKey(cursor))) cursor = shiftDays(cursor, -1);
  let current = 0;
  while (active.has(isoDayKey(cursor))) {
    current += 1;
    cursor = shiftDays(cursor, -1);
  }

  const lastSevenDays = Array.from({ length: 7 }, (_, index) => {
    const day = shiftDays(today, index - 6);
    return active.has(isoDayKey(day));
  });

  return { current, longest: longestRun(active), lastSevenDays };
}
