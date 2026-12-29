import { BadRequestException } from '@nestjs/common';

import {
  computeReadingStreaks,
  dateKeySpanDays,
  foldGenreHours,
  nightstandTimeLeft,
  readingStatsElapsedEnd,
  resolveReadingStatsPeriod,
  sessionLengthBucket,
  stopStageRange,
  timeWeightedMedian,
  type GenreHoursRow,
} from './reading-stats.utils';

describe('reading stats helpers', () => {
  describe('resolveReadingStatsPeriod', () => {
    const now = new Date('2026-04-08T02:30:00.000Z');

    it('defaults to the current year in the reader zone, compared with the year before', () => {
      expect(resolveReadingStatsPeriod(undefined, 'UTC', now)).toEqual({
        key: '2026',
        startDay: '2026-01-01',
        endDay: '2026-12-31',
        today: '2026-04-08',
        previousStartDay: '2025-01-01',
        previousEndDay: '2025-12-31',
        timezone: 'UTC',
      });
    });

    it('takes today from the reader zone, which can still be yesterday or last year', () => {
      expect(resolveReadingStatsPeriod(undefined, 'America/Los_Angeles', now).today).toBe('2026-04-07');

      const newYear = resolveReadingStatsPeriod(undefined, 'America/Los_Angeles', new Date('2026-01-01T03:00:00.000Z'));
      expect(newYear.key).toBe('2025');
      expect(newYear.today).toBe('2025-12-31');
      expect(() => resolveReadingStatsPeriod('2026', 'America/Los_Angeles', new Date('2026-01-01T03:00:00.000Z'))).toThrow(BadRequestException);
    });

    it('resolves a past year with the year before it', () => {
      expect(resolveReadingStatsPeriod('2024', 'Europe/Berlin', now)).toEqual(
        expect.objectContaining({
          key: '2024',
          startDay: '2024-01-01',
          endDay: '2024-12-31',
          previousStartDay: '2023-01-01',
          previousEndDay: '2023-12-31',
          timezone: 'Europe/Berlin',
        }),
      );
    });

    it('resolves the rolling period as the 365 days to today and the 365 before', () => {
      const period = resolveReadingStatsPeriod('last-12-months', 'UTC', now);

      expect(period).toEqual({
        key: 'last-12-months',
        startDay: '2025-04-09',
        endDay: '2026-04-08',
        today: '2026-04-08',
        previousStartDay: '2024-04-09',
        previousEndDay: '2025-04-08',
        timezone: 'UTC',
      });
      expect(dateKeySpanDays(period.startDay, period.endDay)).toBe(365);
      expect(dateKeySpanDays(period.previousStartDay, period.previousEndDay)).toBe(365);
    });

    it('refuses future years, years before 1970 and anything else', () => {
      for (const key of ['2027', '1969', '0000', 'last-year', '26']) {
        expect(() => resolveReadingStatsPeriod(key, 'UTC', now)).toThrow(BadRequestException);
      }
      expect(resolveReadingStatsPeriod('1970', 'UTC', now).startDay).toBe('1970-01-01');
    });

    it('never counts days after today as elapsed', () => {
      const current = resolveReadingStatsPeriod('2026', 'UTC', now);
      const past = resolveReadingStatsPeriod('2024', 'UTC', now);

      expect(readingStatsElapsedEnd(current)).toBe('2026-04-08');
      expect(dateKeySpanDays(current.startDay, readingStatsElapsedEnd(current))).toBe(98);
      expect(readingStatsElapsedEnd(past)).toBe('2024-12-31');
      expect(dateKeySpanDays(past.startDay, readingStatsElapsedEnd(past))).toBe(366);
      expect(dateKeySpanDays('2026-04-09', '2026-04-08')).toBe(0);
    });
  });

  describe('timeWeightedMedian', () => {
    it('returns the sitting length that half the reading time went to or under', () => {
      // 60 + 60 + 60 = 180 of 3780 seconds in fragments; the hour holds the median of the time.
      expect(timeWeightedMedian([60, 3600, 60, 60])).toBe(3600);
      expect(timeWeightedMedian([600, 600, 600, 600])).toBe(600);
      expect(timeWeightedMedian([100, 300])).toBe(300);
      expect(timeWeightedMedian([300, 300, 600])).toBe(300);
    });

    it('is empty without positive durations', () => {
      expect(timeWeightedMedian([])).toBeNull();
      expect(timeWeightedMedian([0, -5])).toBeNull();
    });
  });

  describe('computeReadingStreaks', () => {
    it('ends the longest streak on its last day, the most recent run on a tie', () => {
      const days = new Set(['2026-01-01', '2026-01-02', '2026-01-03', '2026-02-10', '2026-02-11', '2026-02-12', '2026-04-07', '2026-04-08']);

      expect(computeReadingStreaks(days, '2026-04-08')).toEqual({ currentStreak: 2, longestStreak: 3, longestStreakEnd: '2026-02-12' });
    });

    it('keeps a streak alive through yesterday and reports nothing when there is no reading', () => {
      expect(computeReadingStreaks(new Set(['2026-04-06', '2026-04-07']), '2026-04-08')).toEqual({
        currentStreak: 2,
        longestStreak: 2,
        longestStreakEnd: '2026-04-07',
      });
      expect(computeReadingStreaks(new Set(), '2026-04-08')).toEqual({ currentStreak: 0, longestStreak: 0, longestStreakEnd: null });
    });
  });

  describe('nightstandTimeLeft', () => {
    it('uses the pace in the book once it holds half an hour and half a percent', () => {
      // 3600 seconds for 20% is 180 seconds a percent; 80% remain.
      expect(nightstandTimeLeft({ percentage: 20, secondsInBook: 3600, usualPace: 30 })).toBe(14_400);
    });

    it('falls back to the usual pace for a book with too little time or progress', () => {
      expect(nightstandTimeLeft({ percentage: 20, secondsInBook: 1799, usualPace: 30 })).toBe(2400);
      expect(nightstandTimeLeft({ percentage: 0.5, secondsInBook: 7200, usualPace: 30 })).toBe(2985);
      expect(nightstandTimeLeft({ percentage: 0, secondsInBook: 0, usualPace: null })).toBeNull();
    });

    it('has nothing left at or past the end', () => {
      expect(nightstandTimeLeft({ percentage: 100, secondsInBook: 9000, usualPace: 30 })).toBeNull();
    });
  });

  it('maps stop stages to their progress bands and session lengths to their buckets', () => {
    expect(stopStageRange('before-25')).toEqual({ min: 0, max: 25 });
    expect(stopStageRange('25-to-50')).toEqual({ min: 25, max: 50 });
    expect(stopStageRange('50-to-75')).toEqual({ min: 50, max: 75 });
    expect(stopStageRange('after-75')).toEqual({ min: 75, max: 99 });

    expect([1, 899, 900, 1799, 1800, 3599, 3600].map(sessionLengthBucket)).toEqual([
      'short',
      'short',
      'medium',
      'medium',
      'long',
      'long',
      'extended',
    ]);
  });

  describe('foldGenreHours', () => {
    const row = (
      genre: string | null,
      author: string | null,
      bookId: number,
      seconds: number,
      extra: Partial<GenreHoursRow> = {},
    ): GenreHoursRow => ({
      genre,
      genreSeconds: 0,
      author,
      authorSeconds: 0,
      moreAuthorsCount: 0,
      moreAuthorsSeconds: 0,
      bookId,
      title: `Book ${bookId}`,
      bookSeconds: seconds,
      ...extra,
    });

    it('nests books under authors under genres in query order, keeping each fold', () => {
      const genres = foldGenreHours([
        row('Fantasy', 'Writer A', 1, 500, { genreSeconds: 900, authorSeconds: 700, moreAuthorsCount: 3, moreAuthorsSeconds: 120 }),
        row('Fantasy', 'Writer A', 2, 200, { genreSeconds: 900, authorSeconds: 700, moreAuthorsCount: 3, moreAuthorsSeconds: 120 }),
        row('Fantasy', null, 3, 200, { genreSeconds: 900, authorSeconds: 200, moreAuthorsCount: 3, moreAuthorsSeconds: 120 }),
        row(null, 'Writer B', 4, 400, { genreSeconds: 400, authorSeconds: 400 }),
      ]);

      expect(genres).toEqual([
        {
          name: 'Fantasy',
          seconds: 900,
          moreAuthorsCount: 3,
          moreAuthorsSeconds: 120,
          authors: [
            {
              name: 'Writer A',
              seconds: 700,
              books: [
                { bookId: 1, title: 'Book 1', seconds: 500 },
                { bookId: 2, title: 'Book 2', seconds: 200 },
              ],
            },
            { name: null, seconds: 200, books: [{ bookId: 3, title: 'Book 3', seconds: 200 }] },
          ],
        },
        {
          name: null,
          seconds: 400,
          moreAuthorsCount: 0,
          moreAuthorsSeconds: 0,
          authors: [{ name: 'Writer B', seconds: 400, books: [{ bookId: 4, title: 'Book 4', seconds: 400 }] }],
        },
      ]);
    });

    it('drops rows past six genres, five authors and eight books', () => {
      const rows: GenreHoursRow[] = [];
      for (let genre = 1; genre <= 7; genre += 1) rows.push(row(`Genre ${genre}`, 'Writer', genre, 10));
      for (let author = 1; author <= 6; author += 1) rows.push(row('Genre 1', `Author ${author}`, 100 + author, 10));
      for (let book = 1; book <= 9; book += 1) rows.push(row('Genre 2', 'Writer', 200 + book, 10));

      const genres = foldGenreHours(rows);

      expect(genres.map((genre) => genre.name)).toEqual(['Genre 1', 'Genre 2', 'Genre 3', 'Genre 4', 'Genre 5', 'Genre 6']);
      expect(genres[0]!.authors).toHaveLength(5);
      expect(genres[1]!.authors[0]!.books).toHaveLength(8);
    });
  });
});
