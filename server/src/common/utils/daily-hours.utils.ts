import type { AiDailyHours } from '@bookorbit/types';

import { SYSTEM_TIME_ZONE, cachedDateTimeFormat } from './timezone.utils';

/** `HH:MM` on a 24-hour clock. */
export const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
/** Further than any clock change moves the local time. */
const CLOCK_CHANGE_MINUTES = 3 * 60;
const timeOfDayFormatters = new Map<string, Intl.DateTimeFormat>();

export function isTimeOfDay(value: unknown): value is string {
  return typeof value === 'string' && TIME_OF_DAY.test(value);
}

/** Null while `at` is inside the hours, or without any; otherwise when they next begin. */
export function dailyHoursOpenAt(hours: AiDailyHours | null | undefined, at: Date = new Date(), timeZone: string = SYSTEM_TIME_ZONE): Date | null {
  if (!hours) return null;
  const now = timeOfDay(at.getTime(), timeZone);
  if (isInside(hours, now)) return null;

  const thisMinute = Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS;
  const wait = (minutesOf(hours.from) - minutesOf(now) + DAY_MINUTES) % DAY_MINUTES;
  const expected = thisMinute + wait * MINUTE_MS;
  if (timeOfDay(expected, timeZone) === hours.from) return new Date(expected);

  // The clocks change before then, so the hours begin earlier or later than the wait says, and at the
  // first minute that is inside them when the change skips their start.
  const first = Math.max(thisMinute + MINUTE_MS, expected - CLOCK_CHANGE_MINUTES * MINUTE_MS);
  const last = expected + CLOCK_CHANGE_MINUTES * MINUTE_MS;
  for (let minute = first; minute <= last; minute += MINUTE_MS) {
    if (isInside(hours, timeOfDay(minute, timeZone))) return new Date(minute);
  }
  // The change skips all of them that day.
  return dailyHoursOpenAt(hours, new Date(last), timeZone);
}

/** `HH:MM` strings sort as the times they name. */
function isInside({ from, to }: AiDailyHours, time: string): boolean {
  return from < to ? time >= from && time < to : time >= from || time < to;
}

function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

function timeOfDay(at: number, timeZone: string): string {
  return cachedDateTimeFormat(
    timeOfDayFormatters,
    timeZone,
    () => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  ).format(at);
}
