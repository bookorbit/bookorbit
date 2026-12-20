const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HOUR_MS = 3_600_000;
type DateTimePartType = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'era';

/** Zones seen at once stay far below this; the cap only bounds memory against arbitrary input. */
const FORMATTER_CACHE_MAX = 200;
const dateKeyFormatters = new Map<string, Intl.DateTimeFormat>();
const localTimeFormatters = new Map<string, Intl.DateTimeFormat>();
/** Start-of-day instants by zone and day: sessions share a few hundred days between them. */
const START_OF_DAY_CACHE_MAX = 20_000;
const startOfDayCache = new Map<string, number>();

/**
 * One formatter per zone and shape. Building an Intl.DateTimeFormat costs far more than formatting
 * with it, and per-session loops call these helpers tens of thousands of times in one request.
 */
export function cachedDateTimeFormat(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  create: () => Intl.DateTimeFormat,
): Intl.DateTimeFormat {
  let formatter = cache.get(timeZone);
  if (!formatter) {
    formatter = create();
    if (cache.size >= FORMATTER_CACHE_MAX) cache.clear();
    cache.set(timeZone, formatter);
  }
  return formatter;
}

function getDatePart(parts: Intl.DateTimeFormatPart[], type: DateTimePartType): string {
  const part = parts.find((entry) => entry.type === type);
  if (!part) throw new RangeError(`Missing '${type}' in formatted date parts`);
  return part.value;
}

function createUtcDate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date {
  const date = new Date(0);
  date.setUTCHours(hour, minute, second, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(value: unknown, fallback = 'UTC'): string {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim();
  if (!normalized) return fallback;
  return isValidTimeZone(normalized) ? normalized : fallback;
}

export function resolveSystemTimeZone(): string {
  try {
    return resolveTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return 'UTC';
  }
}

export const SYSTEM_TIME_ZONE = resolveSystemTimeZone();

export function isDateKey(value: string): boolean {
  const match = DATE_KEY_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year === 0) return false;
  const parsed = createUtcDate(year, month, day);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() + 1 === month && parsed.getUTCDate() === day;
}

export function toDateKeyInTimeZone(date: Date, timeZone: string): string {
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('Invalid date');
  }
  const parts = cachedDateTimeFormat(
    dateKeyFormatters,
    timeZone,
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        era: 'short',
      }),
  ).formatToParts(date);
  const era = parts.find((entry) => entry.type === 'era')?.value;
  const year = Number(getDatePart(parts, 'year'));
  const month = getDatePart(parts, 'month');
  const day = getDatePart(parts, 'day');
  if (era !== 'AD' || !Number.isInteger(year) || year < 1 || year > 9999) {
    throw new RangeError('Date is outside the supported date-key range');
  }
  return `${String(year).padStart(4, '0')}-${month}-${day}`;
}

export function toTimeZoneStartOfDay(dateKey: string, timeZone: string): Date {
  const cacheKey = `${timeZone}|${dateKey}`;
  const cached = startOfDayCache.get(cacheKey);
  if (cached !== undefined) return new Date(cached);
  const start = computeTimeZoneStartOfDay(dateKey, timeZone);
  if (startOfDayCache.size >= START_OF_DAY_CACHE_MAX) startOfDayCache.clear();
  startOfDayCache.set(cacheKey, start.getTime());
  return start;
}

function computeTimeZoneStartOfDay(dateKey: string, timeZone: string): Date {
  if (!isDateKey(dateKey)) {
    throw new RangeError(`Invalid date key: ${dateKey}`);
  }
  const match = DATE_KEY_RE.exec(dateKey)!;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const target = createUtcDate(year, month, day);
  const formatter = cachedDateTimeFormat(
    localTimeFormatters,
    timeZone,
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
        era: 'short',
      }),
  );
  const localTimeAsUtc = (instant: Date): number => {
    const parts = formatter.formatToParts(instant);
    const formattedYear = Number(getDatePart(parts, 'year'));
    const era = getDatePart(parts, 'era');
    const astronomicalYear = era === 'BC' ? 1 - formattedYear : formattedYear;
    return createUtcDate(
      astronomicalYear,
      Number(getDatePart(parts, 'month')),
      Number(getDatePart(parts, 'day')),
      Number(getDatePart(parts, 'hour')),
      Number(getDatePart(parts, 'minute')),
      Number(getDatePart(parts, 'second')),
    ).getTime();
  };
  let candidate = target;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const adjustmentMs = target.getTime() - localTimeAsUtc(candidate);
    if (adjustmentMs === 0) return candidate;
    candidate = new Date(candidate.getTime() + adjustmentMs);
  }

  // A clock change at midnight (Santiago, Havana and Beirut go from 00:00 straight to 01:00) skips
  // the day's 00:00, so no instant shows it: the day starts at the first instant that falls on it.
  let before = target.getTime() - 15 * HOUR_MS;
  let onOrAfter = target.getTime() + 13 * HOUR_MS;
  if (localTimeAsUtc(new Date(before)) >= target.getTime() || localTimeAsUtc(new Date(onOrAfter)) < target.getTime()) {
    throw new RangeError(`Invalid timezone conversion for date key: ${dateKey}`);
  }
  while (onOrAfter - before > 1) {
    const middle = before + Math.floor((onOrAfter - before) / 2);
    if (localTimeAsUtc(new Date(middle)) < target.getTime()) before = middle;
    else onOrAfter = middle;
  }
  return new Date(onOrAfter);
}

export function getYearInTimeZone(date: Date, timeZone: string): number {
  return Number(toDateKeyInTimeZone(date, timeZone).slice(0, 4));
}
