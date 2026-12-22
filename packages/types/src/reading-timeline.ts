import type { ActivityMediaBucket } from "./activity";
import type { ReadingAttemptOutcome } from "./book";
import type { ReadingStatsDevice } from "./my-reading-statistics";
import type { ReadingSessionType } from "./reading-session";

export const READING_TIMELINE_ORDERS = ["newest", "oldest"] as const;
export type ReadingTimelineOrder = (typeof READING_TIMELINE_ORDERS)[number];

/** Days a request may ask for at once. */
export const READING_TIMELINE_DAYS_MAX = 31;
/** A day with more sittings than this sends the first {@link READING_TIMELINE_DAY_ROWS} and says what is left. */
export const READING_TIMELINE_DAY_ROWS_FULL = 12;
export const READING_TIMELINE_DAY_ROWS = 10;
/** Highlights sent with one sitting or one book's line; `highlightCount` always has the full number. */
export const READING_TIMELINE_HIGHLIGHTS_MAX = 20;

/** A book named by the days of one answer, sent once however often it was read. */
export interface ReadingTimelineBook {
  id: number;
  title: string | null;
  authors: string[];
  hasCover: boolean;
  coverVersion: string | null;
  libraryId: number;
  libraryName: string;
  pageCount: number | null;
}

/** One recorded session, or the part of it that falls on the day. */
export interface ReadingTimelineSession {
  id: number;
  /** The whole session, even when only part of it falls on the day. */
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  /** Seconds of the session that fall on the day; a session past midnight is split. */
  secondsOnDay: number;
  /** Where the part on this day began and ended, in percent. Null when the session did not record it. */
  progressFrom: number | null;
  progressTo: number | null;
  /** Position the whole session ended at. */
  endProgress: number | null;
  device: ReadingStatsDevice;
  sessionType: ReadingSessionType;
  format: string | null;
}

export type ReadingTimelineMilestoneKind = "started" | ReadingAttemptOutcome;

export interface ReadingTimelineMilestone {
  attemptId: number;
  kind: ReadingTimelineMilestoneKind;
  /** Null once the book was removed; `title` then comes from the read itself. */
  bookId: number | null;
  title: string | null;
  startedOn: string | null;
  endedOn: string | null;
  /** Calendar days from start to finish, both included. Null when either is unknown. */
  days: number | null;
  /** That read's stars, 0.5 to 5. */
  rating: number | null;
  /** Reads of the title finished before this one; above zero it is a reread. */
  earlierReads: number;
}

export interface ReadingTimelineHighlight {
  id: number;
  text: string;
  note: string | null;
  color: string;
  createdAt: string;
}

/** What the title came to on one day, over every sitting and linked edition the filters let through. */
export interface ReadingTimelineTitleDay {
  seconds: number;
  listeningSeconds: number;
  sittings: number;
  progressFrom: number | null;
  progressTo: number | null;
}

/** Sessions of one edition, all reading or all listening, less than ten minutes apart. */
export interface ReadingTimelineSitting {
  /** Stable within its day for as long as its first session exists. */
  key: string;
  bookId: number;
  medium: ActivityMediaBucket;
  /** Cut to the day: a sitting across midnight shows on both days. */
  startedAt: string;
  endedAt: string;
  crossesMidnight: boolean;
  seconds: number;
  progressFrom: number | null;
  progressTo: number | null;
  devices: ReadingStatsDevice[];
  formats: string[];
  sessions: ReadingTimelineSession[];
  milestones: ReadingTimelineMilestone[];
  highlightCount: number;
  highlights: ReadingTimelineHighlight[];
  /** Null when this was the title's only sitting that day. */
  titleDay: ReadingTimelineTitleDay | null;
}

export interface ReadingTimelineAchievement {
  key: string;
  name: string;
  description: string;
  iconName: string;
  awardedAt: string;
}

export interface ReadingTimelineJournalEntry {
  id: number;
  bookId: number;
  body: string;
  createdAt: string;
}

/** Highlights made in a book that has no sitting of its own that day. */
export interface ReadingTimelineBookHighlights {
  bookId: number;
  highlightCount: number;
  highlights: ReadingTimelineHighlight[];
}

/** What a busy day left out of `sittings`. */
export interface ReadingTimelineMoreSittings {
  sittings: number;
  seconds: number;
  /** Books finished in them, not the ones skimmed or abandoned. */
  ended: number;
  bookIds: number[];
}

/** Sittings under a minute. They count toward the day but share one line. */
export interface ReadingTimelineBriefSittings {
  books: number;
  seconds: number;
  sittings: ReadingTimelineSitting[];
}

export interface ReadingTimelineDay {
  /** `YYYY-MM-DD` in the account's time zone. */
  day: string;
  /** Reading, listening and time from removed books. */
  seconds: number;
  readingSeconds: number;
  listeningSeconds: number;
  /** Time in the day's total that no session explains: the book it was spent on was removed. */
  removedSeconds: number;
  /** Sittings of a minute or more, in the order asked for. */
  sittings: ReadingTimelineSitting[];
  more: ReadingTimelineMoreSittings | null;
  brief: ReadingTimelineBriefSittings | null;
  /** Reads started or ended that day whose book has no sitting to carry them, endings first. */
  milestones: ReadingTimelineMilestone[];
  achievements: ReadingTimelineAchievement[];
  highlights: ReadingTimelineBookHighlights[];
  journal: ReadingTimelineJournalEntry[];
}

/** `GET /reading-timeline/days`: whole days in the order asked for, the days between them having nothing. */
export interface ReadingTimelineDaysPage {
  timezone: string;
  days: ReadingTimelineDay[];
  books: ReadingTimelineBook[];
  /** Pass as `cursor` for the days after these. Null at the end. */
  nextCursor: string | null;
}

/** `GET /reading-timeline/days/:day`: one day with every sitting. `day` is null when nothing is left on it. */
export interface ReadingTimelineDayResponse {
  timezone: string;
  day: ReadingTimelineDay | null;
  books: ReadingTimelineBook[];
}

/** One day of the calendar. Days with nothing to show are left out. */
export interface ReadingTimelineCalendarDay {
  day: string;
  seconds: number;
  listeningSeconds: number;
  /** About how many lines the day takes, so a list can be laid out before its days load. */
  lines: number;
}

export interface ReadingTimelineMonth {
  /** `YYYY-MM`. */
  month: string;
  seconds: number;
  readingSeconds: number;
  listeningSeconds: number;
  daysRead: number;
  /** Titles read or opened; linked editions count once. */
  books: number;
  finished: number;
  highlights: number;
  /** Most time first. */
  devices: { device: ReadingStatsDevice; seconds: number }[];
  longestDay: { day: string; seconds: number } | null;
}

/** `GET /reading-timeline/calendar`: every day and month the filters let through, oldest first. */
export interface ReadingTimelineCalendar {
  timezone: string;
  /** False while the account has no time zone, so days are counted in UTC. */
  timezoneSet: boolean;
  today: string;
  days: ReadingTimelineCalendarDay[];
  months: ReadingTimelineMonth[];
}
