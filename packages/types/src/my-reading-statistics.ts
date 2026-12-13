import type { ActivityMediaBucket, ActivitySessionDurationBucket } from "./activity";
import type { BookIssue } from "./periodical";
import type { ReadingSessionSource } from "./reading-session";

/**
 * The web's My Reading statistics tab. Every route takes `period` (a four-digit year, or
 * `last-12-months`; the current year when omitted) and the usual `libraryIds` filter, and works in
 * the user's own time zone. The nightstand ignores `period`: it always shows now.
 */
export const READING_STATS_ROLLING_PERIOD = "last-12-months" as const;
export type ReadingStatsPeriodKey = string;

/** A session's device. `unknown` covers sessions recorded before sources were kept. */
export type ReadingStatsDevice = ReadingSessionSource | "unknown";

export interface ReadingStatsPeriod {
  /** The four-digit year or `last-12-months`. */
  key: ReadingStatsPeriodKey;
  /** First day of the period, YYYY-MM-DD. */
  startDay: string;
  /** Last day of the period, YYYY-MM-DD: Dec 31 for a year, today for the rolling period. */
  endDay: string;
  /** Today in the user's time zone. Days after it are in the future. */
  today: string;
  /** The period before, the same length: the previous year, or the 12 months before. */
  previousStartDay: string;
  previousEndDay: string;
  timezone: string;
}

/** The band of four tiles at the top of the tab. */
export interface ReadingYearResponse {
  period: ReadingStatsPeriod;
  /** Years with any reading, newest first, always including the current year. */
  availableYears: number[];
  totalSeconds: number;
  previousTotalSeconds: number;
  finishedCount: number;
  /** The reading goal set on the dashboard, in books a year; null when none is set. */
  goalBooks: number | null;
  /** The day the period's finished count reached the goal, or null when it has not. */
  goalReachedOn: string | null;
  /** Streaks run to today whatever the period. */
  currentStreak: number;
  longestStreak: number;
  longestStreakEnd: string | null;
  daysRead: number;
  /** Days of the period up to today. */
  daysElapsed: number;
}

export interface ReadingCalendarDay {
  day: string;
  readingSeconds: number;
  listeningSeconds: number;
  sessionsCount: number;
}

/** Time on one day for one device, medium and format. Feeds the calendar's Colour by and How you read. */
export interface ReadingCalendarPart {
  day: string;
  device: ReadingStatsDevice;
  medium: ActivityMediaBucket;
  /** Lower-case file format, or `unknown`. */
  format: string;
  seconds: number;
}

export interface ReadingCalendarResponse {
  period: ReadingStatsPeriod;
  /** Only days with reading, oldest first. */
  days: ReadingCalendarDay[];
  parts: ReadingCalendarPart[];
}

export interface ReadingDaySession {
  id: number;
  bookId: number;
  bookTitle: string | null;
  hasCover: boolean;
  coverVersion: string | null;
  format: string | null;
  medium: ActivityMediaBucket;
  device: ReadingStatsDevice;
  startedAt: string;
  endedAt: string;
  /** Seconds of this session that fall on the day; a session past midnight is split. */
  secondsOnDay: number;
  progressDelta: number | null;
}

export interface ReadingDayResponse {
  day: string;
  timezone: string;
  readingSeconds: number;
  listeningSeconds: number;
  sessionsCount: number;
  /** Oldest first. */
  sessions: ReadingDaySession[];
}

export interface ReadingRhythmCell {
  /** 0 = Sunday. */
  dayOfWeek: number;
  hour: number;
  readingSeconds: number;
  listeningSeconds: number;
  sessionsCount: number;
}

export interface ReadingRhythmResponse {
  period: ReadingStatsPeriod;
  /** Only cells with reading. */
  cells: ReadingRhythmCell[];
}

export interface NightstandBook {
  bookId: number;
  title: string | null;
  authors: string[];
  hasCover: boolean;
  coverVersion: string | null;
  /** 0 to 100. */
  percentage: number;
  lastReadAt: string;
  medium: ActivityMediaBucket;
  /** From the reader's pace in this book, or their usual pace when the book has under 30 minutes. */
  timeLeftSeconds: number | null;
  /** Unread for more than 14 days. */
  stalled: boolean;
  /** The issue this book is of the magazine in `seriesName`. Both absent for any other book. */
  issue?: BookIssue;
  seriesName?: string;
}

export interface NightstandResponse {
  /** Every book in progress. */
  total: number;
  /** Up to 25, the most recently read first; the card shows five until opened up. */
  books: NightstandBook[];
}

export interface FinishedBook {
  /** Null when the book was removed from the library after it was finished. */
  bookId: number | null;
  title: string | null;
  hasCover: boolean;
  coverVersion: string | null;
  startedOn: string | null;
  endedOn: string;
  listened: boolean;
}

export interface FinishedMonth {
  year: number;
  /** 1 to 12. */
  month: number;
  count: number;
}

export interface FinishedBooksResponse {
  period: ReadingStatsPeriod;
  goalBooks: number | null;
  /** Books finished in the period, newest first. */
  books: FinishedBook[];
  /** True when the period holds more books than `books` carries. */
  truncated: boolean;
  /** Every month with a finished book, all time, oldest first. */
  months: FinishedMonth[];
}

export interface GenreHoursBook {
  bookId: number;
  title: string | null;
  seconds: number;
}

export interface GenreHoursAuthor {
  /** Null for books without an author. */
  name: string | null;
  seconds: number;
  /** The eight books with the most time. */
  books: GenreHoursBook[];
}

export interface GenreHoursGenre {
  /** Null for books without a genre. */
  name: string | null;
  seconds: number;
  /** The five authors with the most time. */
  authors: GenreHoursAuthor[];
  moreAuthorsCount: number;
  moreAuthorsSeconds: number;
}

/** Each book counts once, under its most common genre across the user's libraries. */
export interface GenreHoursResponse {
  period: ReadingStatsPeriod;
  totalSeconds: number;
  /** The six genres with the most time, "no genre" among them when it ranks. */
  genres: GenreHoursGenre[];
  moreGenresCount: number;
  moreGenresSeconds: number;
}

export interface StopFunnel {
  started: number;
  reached25: number;
  reached50: number;
  reached75: number;
  finished: number;
}

export interface StopFunnels {
  all: StopFunnel;
  reading: StopFunnel;
  listening: StopFunnel;
}

/** Books with a session in the period, by the furthest they got in it. */
export interface WhereYouStopResponse {
  period: ReadingStatsPeriod;
  current: StopFunnels;
  previous: StopFunnels;
}

export type StopStage = "before-25" | "25-to-50" | "50-to-75" | "after-75";
export type StopMedium = "all" | ActivityMediaBucket;

export interface StoppedBook {
  bookId: number;
  title: string | null;
  hasCover: boolean;
  coverVersion: string | null;
  /** The furthest it got in the period, 0 to 100. */
  progress: number;
}

export interface StoppedBooksResponse {
  stage: StopStage;
  medium: StopMedium;
  total: number;
  /** The most recently read first, at most 50. */
  books: StoppedBook[];
}

export interface SessionLengthBucket {
  bucket: ActivitySessionDurationBucket;
  sessionsCount: number;
  totalSeconds: number;
}

export interface SessionLengthWeek {
  /** Monday, YYYY-MM-DD. */
  weekStart: string;
  sessionsCount: number;
  totalSeconds: number;
  typicalSeconds: number | null;
}

/**
 * "Typical" is time-weighted: half of the reading time went to sittings this long or shorter. Short sync
 * fragments far outnumber real sittings, so a plain median of sessions misleads.
 */
export interface SessionLengthResponse {
  period: ReadingStatsPeriod;
  typicalSeconds: number | null;
  buckets: SessionLengthBucket[];
  /** Every week of the period up to today, oldest first. */
  weeks: SessionLengthWeek[];
}
