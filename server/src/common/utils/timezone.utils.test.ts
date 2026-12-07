import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getYearInTimeZone,
  isDateKey,
  isValidTimeZone,
  resolveSystemTimeZone,
  resolveTimeZone,
  toDateKeyInTimeZone,
  toTimeZoneStartOfDay,
} from './timezone.utils';

describe('timezone utils', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates IANA timezones and rejects invalid values', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('America/Denver')).toBe(true);
    expect(isValidTimeZone('Invalid/Zone')).toBe(false);
  });

  it('resolves timezone from user value with UTC fallback', () => {
    expect(resolveTimeZone('America/New_York')).toBe('America/New_York');
    expect(resolveTimeZone('Invalid/Zone')).toBe('UTC');
    expect(resolveTimeZone('')).toBe('UTC');
    expect(resolveTimeZone(undefined)).toBe('UTC');
    expect(resolveTimeZone('Invalid/Zone', 'America/Denver')).toBe('America/Denver');
  });

  it('falls back to UTC when the system timezone is unusable', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      locale: 'en-US',
      calendar: 'gregory',
      numberingSystem: 'latn',
      timeZone: 'Etc/Unknown',
    });

    expect(resolveSystemTimeZone()).toBe('UTC');
  });

  it('validates date keys with strict calendar checks', () => {
    expect(isDateKey('0000-01-01')).toBe(false);
    expect(isDateKey('0001-01-01')).toBe(true);
    expect(isDateKey('0021-12-31')).toBe(true);
    expect(isDateKey('0099-01-01')).toBe(true);
    expect(isDateKey('0100-01-01')).toBe(true);
    expect(isDateKey('0999-12-31')).toBe(true);
    expect(isDateKey('2026-05-20')).toBe(true);
    expect(isDateKey('2026-02-29')).toBe(false);
    expect(isDateKey('2024-02-29')).toBe(true);
    expect(isDateKey('2026-13-01')).toBe(false);
    expect(isDateKey('2026-05-32')).toBe(false);
    expect(isDateKey('2026/05/20')).toBe(false);
  });

  it('formats a UTC instant into the corresponding date key in a timezone', () => {
    const instant = new Date('2026-01-01T02:30:00.000Z');
    expect(toDateKeyInTimeZone(instant, 'UTC')).toBe('2026-01-01');
    expect(toDateKeyInTimeZone(instant, 'America/New_York')).toBe('2025-12-31');
  });

  it.each(['0001-01-01', '0021-12-31', '0099-01-01', '0100-01-01', '0999-12-31'])('preserves a four-digit year when formatting %s', (dateKey) => {
    expect(toDateKeyInTimeZone(new Date(`${dateKey}T12:00:00.000Z`), 'UTC')).toBe(dateKey);
  });

  it('rejects dates outside the supported date-key range', () => {
    expect(() => toDateKeyInTimeZone(new Date('0000-01-01T12:00:00.000Z'), 'UTC')).toThrow(RangeError);
    expect(() => toDateKeyInTimeZone(new Date('+010000-01-01T12:00:00.000Z'), 'UTC')).toThrow(RangeError);
  });

  it('converts a date key to a UTC timestamp representing local midnight', () => {
    const utcMidnight = toTimeZoneStartOfDay('2026-05-20', 'UTC');
    expect(utcMidnight.toISOString()).toBe('2026-05-20T00:00:00.000Z');

    const denverMidnight = toTimeZoneStartOfDay('2026-05-20', 'America/Denver');
    expect(toDateKeyInTimeZone(denverMidnight, 'America/Denver')).toBe('2026-05-20');
  });

  it.each(['0001-01-01', '0021-12-31', '0099-01-01'])('converts low-year date key %s without applying a 1900 offset', (dateKey) => {
    const utcMidnight = toTimeZoneStartOfDay(dateKey, 'UTC');
    expect(toDateKeyInTimeZone(utcMidnight, 'UTC')).toBe(dateKey);

    const denverMidnight = toTimeZoneStartOfDay(dateKey, 'America/Denver');
    expect(toDateKeyInTimeZone(denverMidnight, 'America/Denver')).toBe(dateKey);
  });

  it.each([
    ['America/Santiago', '2026-09-06', '2026-09-06T04:00:00.000Z', '2026-09-05'],
    ['Asia/Beirut', '2026-03-29', '2026-03-28T22:00:00.000Z', '2026-03-28'],
    ['America/Havana', '2026-03-08', '2026-03-08T05:00:00.000Z', '2026-03-07'],
  ])('starts a day whose midnight a clock change skips (%s, %s) at its first instant', (timeZone, dateKey, firstInstant, dayBefore) => {
    const start = toTimeZoneStartOfDay(dateKey, timeZone);

    expect(start.toISOString()).toBe(firstInstant);
    expect(toDateKeyInTimeZone(start, timeZone)).toBe(dateKey);
    expect(toDateKeyInTimeZone(new Date(start.getTime() - 1), timeZone)).toBe(dayBefore);
  });

  it('throws when date key is malformed', () => {
    expect(() => toTimeZoneStartOfDay('2026-02-30', 'UTC')).toThrow(RangeError);
  });

  it("reads the year in the given timezone, not the host's", () => {
    const newYearsEveUtc = new Date('2026-12-31T23:30:00.000Z');
    expect(getYearInTimeZone(newYearsEveUtc, 'UTC')).toBe(2026);
    expect(getYearInTimeZone(newYearsEveUtc, 'Pacific/Auckland')).toBe(2027);
    expect(getYearInTimeZone(newYearsEveUtc, 'America/New_York')).toBe(2026);
  });
});
