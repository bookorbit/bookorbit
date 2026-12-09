import { BadRequestException } from '@nestjs/common';
import {
  READING_STATS_ROLLING_PERIOD,
  type ActivitySessionDurationBucket,
  type GenreHoursAuthor,
  type GenreHoursGenre,
  type ReadingStatsPeriod,
  type StopStage,
} from '@bookorbit/types';

import { addDateKeyDays } from '../../common/utils/reading-daily-stats.utils';
import { toDateKeyInTimeZone } from '../../common/utils/timezone.utils';

export const READING_STATS_FIRST_YEAR = 1970;
/** A book counts as finished in Where you stop from here, so a last page that reports 99.6% still counts. */
export const READING_STATS_FINISHED_PROGRESS = 99;
export const ROLLING_PERIOD_DAYS = 365;
export const STALLED_AFTER_DAYS = 14;
export const IN_BOOK_PACE_MIN_SECONDS = 1800;
export const IN_BOOK_PACE_MIN_PERCENTAGE = 0.5;
export const SESSION_LENGTH_BUCKETS: readonly ActivitySessionDurationBucket[] = ['short', 'medium', 'long', 'extended'];
export const GENRE_HOURS_GENRE_LIMIT = 6;
export const GENRE_HOURS_AUTHOR_LIMIT = 5;
export const GENRE_HOURS_BOOK_LIMIT = 8;

/**
 * The days a My Reading period covers, in the reader's zone. A year runs Jan 1 to Dec 31 and is
 * compared with the year before; the rolling period is the 365 days ending today, compared with the
 * 365 before it. Years after this one have nothing to show and years before 1970 predate any session.
 */
export function resolveReadingStatsPeriod(key: string | undefined, timeZone: string, now: Date = new Date()): ReadingStatsPeriod {
  const today = toDateKeyInTimeZone(now, timeZone);
  const currentYear = Number(today.slice(0, 4));
  const periodKey = key ?? String(currentYear);

  if (periodKey === READING_STATS_ROLLING_PERIOD) {
    const startDay = addDateKeyDays(today, -(ROLLING_PERIOD_DAYS - 1));
    return {
      key: periodKey,
      startDay,
      endDay: today,
      today,
      previousStartDay: addDateKeyDays(startDay, -ROLLING_PERIOD_DAYS),
      previousEndDay: addDateKeyDays(startDay, -1),
      timezone: timeZone,
    };
  }

  if (!/^\d{4}$/.test(periodKey)) throw new BadRequestException('Invalid reading period');
  const year = Number(periodKey);
  if (year < READING_STATS_FIRST_YEAR || year > currentYear) throw new BadRequestException('Invalid reading period');
  return {
    key: periodKey,
    startDay: `${periodKey}-01-01`,
    endDay: `${periodKey}-12-31`,
    today,
    previousStartDay: `${String(year - 1).padStart(4, '0')}-01-01`,
    previousEndDay: `${String(year - 1).padStart(4, '0')}-12-31`,
    timezone: timeZone,
  };
}

/** The last day of the period that has already happened. */
export function readingStatsElapsedEnd(period: ReadingStatsPeriod): string {
  return period.endDay < period.today ? period.endDay : period.today;
}

export function dateKeySpanDays(startDay: string, endDay: string): number {
  if (endDay < startDay) return 0;
  return Math.round((Date.parse(`${endDay}T00:00:00Z`) - Date.parse(`${startDay}T00:00:00Z`)) / 86_400_000) + 1;
}

/**
 * Half of the reading time went to sittings this long or shorter. A plain median is swamped by the
 * short sync fragments devices record; weighting each sitting by its length is not.
 */
export function timeWeightedMedian(durations: readonly number[]): number | null {
  const sorted = durations.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  let running = 0;
  for (const value of sorted) {
    running += value;
    if (running * 2 >= total) return value;
  }
  return sorted[sorted.length - 1] ?? null;
}

export interface ReadingStreaks {
  currentStreak: number;
  longestStreak: number;
  /** The last day of the longest run, the most recent run on a tie. */
  longestStreakEnd: string | null;
}

export function computeReadingStreaks(activeDays: ReadonlySet<string>, today: string): ReadingStreaks {
  const sorted = [...activeDays].sort();
  let longestStreak = 0;
  let longestStreakEnd: string | null = null;
  let running = 0;
  let previous: string | null = null;
  for (const day of sorted) {
    running = previous && addDateKeyDays(previous, 1) === day ? running + 1 : 1;
    if (running >= longestStreak) {
      longestStreak = running;
      longestStreakEnd = day;
    }
    previous = day;
  }

  let cursor = activeDays.has(today) ? today : addDateKeyDays(today, -1);
  let currentStreak = 0;
  while (activeDays.has(cursor)) {
    currentStreak += 1;
    cursor = addDateKeyDays(cursor, -1);
  }
  return { currentStreak, longestStreak, longestStreakEnd };
}

/**
 * Time left in a book on the nightstand. The reader's own pace in this book once it holds half an
 * hour and half a percent, their usual pace for the medium before that; nothing for a book at 100%.
 */
export function nightstandTimeLeft(input: { percentage: number; secondsInBook: number; usualPace: number | null }): number | null {
  const { percentage, secondsInBook, usualPace } = input;
  if (percentage >= 100) return null;
  const pace = secondsInBook >= IN_BOOK_PACE_MIN_SECONDS && percentage > IN_BOOK_PACE_MIN_PERCENTAGE ? secondsInBook / percentage : usualPace;
  if (pace == null || !Number.isFinite(pace) || pace <= 0) return null;
  return Math.round(pace * (100 - percentage));
}

export function clampPercentage(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/** The furthest-progress band of a Where you stop stage: from `min` inclusive to `max` exclusive. */
export function stopStageRange(stage: StopStage): { min: number; max: number } {
  switch (stage) {
    case 'before-25':
      return { min: 0, max: 25 };
    case '25-to-50':
      return { min: 25, max: 50 };
    case '50-to-75':
      return { min: 50, max: 75 };
    case 'after-75':
      return { min: 75, max: READING_STATS_FINISHED_PROGRESS };
  }
}

export function sessionLengthBucket(seconds: number): ActivitySessionDurationBucket {
  return seconds < 900 ? 'short' : seconds < 1800 ? 'medium' : seconds < 3600 ? 'long' : 'extended';
}

/** One ranked row of the genre hours query: a book inside its author inside its genre, each with its fold. */
export interface GenreHoursRow {
  genre: string | null;
  genreSeconds: number;
  author: string | null;
  authorSeconds: number;
  moreAuthorsCount: number;
  moreAuthorsSeconds: number;
  bookId: number;
  title: string | null;
  bookSeconds: number;
}

/**
 * Nests ranked rows into genres, authors and books, keeping the query's order and the limits it
 * applied. Rows past a limit are not expected, but are dropped rather than trusted.
 */
export function foldGenreHours(rows: readonly GenreHoursRow[]): GenreHoursGenre[] {
  const genres: GenreHoursGenre[] = [];
  const genreIndex = new Map<string, GenreHoursGenre>();
  const authorIndex = new Map<string, GenreHoursAuthor>();
  const nameKey = (name: string | null) => (name === null ? '\u0000' : `=${name}`);

  for (const row of rows) {
    const genreKey = nameKey(row.genre);
    let genre = genreIndex.get(genreKey);
    if (!genre) {
      if (genres.length >= GENRE_HOURS_GENRE_LIMIT) continue;
      genre = {
        name: row.genre,
        seconds: row.genreSeconds,
        authors: [],
        moreAuthorsCount: row.moreAuthorsCount,
        moreAuthorsSeconds: row.moreAuthorsSeconds,
      };
      genreIndex.set(genreKey, genre);
      genres.push(genre);
    }

    const authorKey = `${genreKey}|${nameKey(row.author)}`;
    let author = authorIndex.get(authorKey);
    if (!author) {
      if (genre.authors.length >= GENRE_HOURS_AUTHOR_LIMIT) continue;
      author = { name: row.author, seconds: row.authorSeconds, books: [] };
      authorIndex.set(authorKey, author);
      genre.authors.push(author);
    }

    if (author.books.length >= GENRE_HOURS_BOOK_LIMIT) continue;
    author.books.push({ bookId: row.bookId, title: row.title, seconds: row.bookSeconds });
  }

  return genres;
}
