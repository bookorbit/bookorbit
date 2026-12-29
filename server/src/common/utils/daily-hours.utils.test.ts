import { dailyHoursOpenAt, isTimeOfDay } from './daily-hours.utils';

const open = (from: string, to: string, at: string, timeZone = 'UTC') =>
  dailyHoursOpenAt({ from, to }, new Date(at), timeZone)?.toISOString() ?? null;

describe('isTimeOfDay', () => {
  it.each(['00:00', '09:05', '23:59'])('accepts %s', (value) => {
    expect(isTimeOfDay(value)).toBe(true);
  });

  it.each(['24:00', '9:05', '12:60', '12:30:00', ' 12:30', '', null, 930])('refuses %s', (value) => {
    expect(isTimeOfDay(value)).toBe(false);
  });
});

describe('dailyHoursOpenAt', () => {
  it('is null without hours', () => {
    expect(dailyHoursOpenAt(null)).toBeNull();
    expect(dailyHoursOpenAt(undefined)).toBeNull();
  });

  it.each([
    ['at the start', '2026-12-22T01:00:00Z'],
    ['in the middle', '2026-12-22T03:30:00Z'],
    ['in the last minute', '2026-12-22T06:59:59Z'],
  ])('is null %s of the hours', (_label, at) => {
    expect(open('01:00', '07:00', at)).toBeNull();
  });

  it('gives today when the hours have yet to begin', () => {
    expect(open('01:00', '07:00', '2026-12-22T00:59:59Z')).toBe('2026-12-22T01:00:00.000Z');
  });

  it('gives tomorrow from the minute the hours end', () => {
    expect(open('01:00', '07:00', '2026-12-22T07:00:00Z')).toBe('2026-12-23T01:00:00.000Z');
  });

  describe('past midnight', () => {
    it.each(['2026-12-22T22:00:00Z', '2026-12-22T23:59:59Z', '2026-12-23T00:00:00Z', '2026-12-23T05:59:59Z'])('is open at %s', (at) => {
      expect(open('22:00', '06:00', at)).toBeNull();
    });

    it('begins again the same evening', () => {
      expect(open('22:00', '06:00', '2026-12-23T06:00:00Z')).toBe('2026-12-23T22:00:00.000Z');
    });

    it('ends at midnight', () => {
      expect(open('20:00', '00:00', '2026-12-22T23:59:00Z')).toBeNull();
      expect(open('20:00', '00:00', '2026-12-23T00:00:00Z')).toBe('2026-12-23T20:00:00.000Z');
    });
  });

  it('counts in the time zone it is given', () => {
    expect(open('01:00', '07:00', '2026-12-22T20:00:00Z', 'Asia/Kolkata')).toBeNull();
    expect(open('01:00', '07:00', '2026-12-22T19:00:00Z', 'Asia/Kolkata')).toBe('2026-12-22T19:30:00.000Z');
  });

  describe('when the clocks change on the way', () => {
    it('begins an hour sooner after they go forward', () => {
      // Berlin goes from 02:00 to 03:00 on 2026-03-29.
      expect(open('08:00', '09:00', '2026-03-28T20:00:00Z', 'Europe/Berlin')).toBe('2026-03-29T06:00:00.000Z');
    });

    it('begins an hour later after they go back', () => {
      expect(open('08:00', '09:00', '2026-10-24T20:00:00Z', 'Europe/Berlin')).toBe('2026-10-25T07:00:00.000Z');
    });

    it('begins right after a start the change skips', () => {
      expect(open('02:30', '06:00', '2026-03-28T20:00:00Z', 'Europe/Berlin')).toBe('2026-03-29T01:00:00.000Z');
    });

    it('waits for the next day when the change skips all of the hours', () => {
      expect(open('02:10', '02:50', '2026-03-28T20:00:00Z', 'Europe/Berlin')).toBe('2026-03-30T00:10:00.000Z');
    });
  });
});
