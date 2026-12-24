import { finishedReadScope } from '../user-book-status/finished-read-scope';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type {
  ActivityMediaBucket,
  ContentFilterRules,
  ReadingRhythmCell,
  ReadingSessionSource,
  StopFunnel,
  StopFunnels,
  StopMedium,
  UserCompletionTimelinePoint,
  UserProgressFunnel,
  UserStatisticsSummary,
} from '@bookorbit/types';

import {
  aggregateReadingSessionDailyStats,
  getDayRangeForDateKeys,
  getReadingSessionDayKeys,
  mergeReadingDailyStatsSegments,
  sortReadingDailyStatsSegments,
  type ReadingDailyStatsSegment,
} from '../../common/utils/reading-daily-stats.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { magazineIssue, magazineIssueSql, type MagazineIssueRow } from '../../common/utils/published-date-precision.utils';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import { readingSessionEditMark } from '../../db/reading-session-edits';
import { readingSessionFormatSql } from '../../db/reading-session-format';
import { postgresTimeZone } from '../../db/postgres-timezone';
import * as schema from '../../db/schema';
import {
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookMetadata,
  books,
  bookSeries,
  genres,
  readingAttempts,
  readingProgress,
  readingSessions,
  userBookStatus,
  userReadingDailyStats,
  users,
} from '../../db/schema';
import type { GenreHoursRow } from './reading-stats.utils';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type SessionTimelineItemRow = {
  sessionId: number;
  bookId: number;
  bookTitle: string | null;
  bookFormat: string | null;
  source: ReadingSessionSource | null;
  startedAt: Date;
  endedAt: Date;
  durationSeconds: number;
};
type SessionTimelineSessionRow = SessionTimelineItemRow & {
  libraryId: number;
};
type SessionTimelineConflictRow = {
  sessionId: number;
  startedAt: Date;
  endedAt: Date;
};
export type ActivitySessionRow = {
  id: number;
  bookId: number;
  bookFileId: number | null;
  bookTitle: string | null;
  coverSource: string | null;
  metadataUpdatedAt: Date | null;
  format: string | null;
  source: ReadingSessionSource | null;
  sessionType: string;
  startedAt: Date;
  endedAt: Date;
  durationSeconds: number;
  progressDelta: number | null;
  /** The content filters the page was asked with block this book: its time counts, but it must not be named or shown. */
  blocked: boolean;
};

export type ActivityPaceSummary = {
  overall: {
    eligibleSessions: number;
    medianDurationSeconds: number | null;
    medianProgressDelta: number | null;
  };
  byMedia: Array<{
    bucket: 'reading' | 'listening';
    eligibleSessions: number;
    medianDurationSeconds: number | null;
    medianProgressDelta: number | null;
  }>;
};
export type ActivityCompletionSpeedRow = {
  firstStartedAt: Date;
  completedAt: Date;
  format: string;
};
export type ActivityGenreTimeRow = {
  genre: string;
  genreTotalSeconds: number;
  author: string | null;
  authorTotalSeconds: number;
  bookId: number;
  bookTitle: string | null;
  bookTotalSeconds: number;
};
export type ActivityPaceBandRow = {
  band: 'under_15' | '15_to_30' | '30_to_60' | '60_to_120' | '120_to_240';
  medianProgressDelta: number | null;
  sampleCount: number;
};
export type FinishedInPeriod = {
  finishedCount: number;
  goalReachedOn: string | null;
};
export type NightstandRow = {
  bookId: number;
  title: string | null;
  authors: string[];
  coverSource: string | null;
  metadataUpdatedAt: Date | null;
  percentage: number;
  lastReadAt: Date;
  lastSessionType: string | null;
  secondsInBook: number;
} & ReturnType<typeof magazineIssue>;
export type FinishedBookRow = {
  id: number;
  bookId: number | null;
  title: string | null;
  coverSource: string | null;
  metadataUpdatedAt: Date | null;
  startedOn: string | null;
  endedOn: string;
  listened: boolean;
};
export type GenreHoursResult = {
  rows: GenreHoursRow[];
  totalSeconds: number;
  moreGenresCount: number;
  moreGenresSeconds: number;
};
export type StoppedBookRow = {
  bookId: number;
  title: string | null;
  coverSource: string | null;
  metadataUpdatedAt: Date | null;
  progress: number;
};
export type GenreHoursLimits = { genres: number; authors: number; books: number };

const RECENT_DAILY_AGGREGATION_DAYS = 2;
/** A full-history rebuild pages sessions rather than loading a long reader's whole timeline at once. */
const DAILY_STATS_REBUILD_PAGE_SIZE = 5_000;
const DAILY_STATS_INSERT_CHUNK_SIZE = 1_000;

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  return value == null ? null : toDate(value);
}

@Injectable()
export class UserStatisticsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private intersectLibraryIds(accessible: number[] | null, requested: number[] | number | undefined): number[] | null {
    const requestedIds = Array.isArray(requested) ? requested : requested == null ? [] : [requested];
    if (requestedIds.length === 0) return accessible;
    if (accessible === null) return requestedIds;
    const set = new Set(accessible);
    return requestedIds.filter((id) => set.has(id));
  }

  private libraryFilter(libraryIds: number[] | null) {
    if (libraryIds === null) return undefined;
    if (libraryIds.length === 0) return sql`false`;
    return inArray(books.libraryId, libraryIds);
  }

  /**
   * The books an answer may name or count: those of the libraries in scope that the account's content
   * filters let through. Totals of time, days and sessions are scoped by library alone, because the
   * daily stats behind streaks hold no book to filter by.
   */
  private allowedBooksFilter(libraryIds: number[] | null, contentFilters: ContentFilterRules | undefined): SQL | undefined {
    return and(this.libraryFilter(libraryIds), ...this.contentFilterClauses(contentFilters));
  }

  private contentFilterClauses(contentFilters: ContentFilterRules | undefined): SQL[] {
    return contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
  }

  private dailyStatsLibraryFilter(libraryIds: number[] | null) {
    if (libraryIds === null) return undefined;
    if (libraryIds.length === 0) return sql`false`;
    return inArray(userReadingDailyStats.libraryId, libraryIds);
  }

  resolveActivityLibraryIds(accessibleLibraryIds: number[] | null, requested?: number[]): number[] | null {
    return this.intersectLibraryIds(accessibleLibraryIds, requested);
  }

  /**
   * One page of sessions by id. Sessions of books `contentFilters` block come back marked rather than
   * left out, because a day's totals count them; totals that name no book pass no filters.
   */
  async getActivitySessionPage(
    userId: number,
    libraryIds: number[] | null,
    sinceInclusive: Date,
    untilExclusive: Date,
    afterId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
  ): Promise<ActivitySessionRow[]> {
    const allowed = and(...this.contentFilterClauses(contentFilters));
    return this.db
      .select({
        id: readingSessions.id,
        bookId: readingSessions.bookId,
        bookFileId: readingSessions.bookFileId,
        bookTitle: bookMetadata.title,
        coverSource: bookMetadata.coverSource,
        metadataUpdatedAt: bookMetadata.updatedAt,
        format: readingSessionFormatSql(),
        source: readingSessions.source,
        sessionType: readingSessions.sessionType,
        startedAt: readingSessions.startedAt,
        endedAt: readingSessions.endedAt,
        durationSeconds: readingSessions.durationSeconds,
        progressDelta: readingSessions.progressDelta,
        blocked: allowed ? sql<boolean>`not (${allowed})` : sql<boolean>`false`,
      })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, readingSessions.bookId))
      .where(
        and(
          eq(readingSessions.userId, userId),
          gt(readingSessions.id, afterId),
          lt(readingSessions.startedAt, untilExclusive),
          gt(readingSessions.endedAt, sinceInclusive),
          this.libraryFilter(libraryIds),
        ),
      )
      .orderBy(asc(readingSessions.id))
      .limit(limit);
  }

  async getActivityAvailableYears(userId: number, libraryIds: number[] | null, timeZone: string): Promise<number[]> {
    const yearExpr = sql<number>`extract(year from (${readingSessions.startedAt} AT TIME ZONE ${postgresTimeZone(timeZone)}))::int`;
    const rows = await this.db
      .select({ year: yearExpr })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .where(and(eq(readingSessions.userId, userId), this.libraryFilter(libraryIds)))
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    return rows.map((row) => row.year);
  }

  async getActivityActiveDays(userId: number, libraryIds: number[] | null): Promise<string[]> {
    const rows = await this.db
      .select({ day: userReadingDailyStats.day })
      .from(userReadingDailyStats)
      .where(and(eq(userReadingDailyStats.userId, userId), gt(userReadingDailyStats.readingSeconds, 0), this.dailyStatsLibraryFilter(libraryIds)))
      .groupBy(userReadingDailyStats.day)
      .orderBy(userReadingDailyStats.day);
    return rows.map((row) => row.day);
  }

  /**
   * Completed books per month for the activity overview.
   *
   * Completed reading attempts are the canonical record, the same source the dashboard's
   * reading-goal widget counts, so the Home tile and the activity goal card cannot disagree.
   * Deriving completions from sessions that reached 99 percent instead drops every book marked
   * read by hand or finished on Kobo, KOReader or an audiobook that stops short of the end, and
   * collapses a re-read into the year of its first finish. `endedOn` is a calendar date rather
   * than an instant, so it carries no zone to convert and is bucketed as stored.
   */
  async getActivityCompletionTimeline(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
  ): Promise<UserCompletionTimelinePoint[]> {
    const yearExpr = sql<number>`extract(year from ${readingAttempts.endedOn})::int`;
    const monthExpr = sql<number>`extract(month from ${readingAttempts.endedOn})::int`;

    return this.db
      .select({
        year: yearExpr,
        month: monthExpr,
        count: sql<number>`count(*)::int`,
      })
      .from(readingAttempts)
      .leftJoin(books, eq(books.id, readingAttempts.bookId))
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.outcome, 'completed'),
          isNotNull(readingAttempts.endedOn),
          isNull(readingAttempts.deletedAt),
          finishedReadScope(libraryIds, this.contentFilterClauses(contentFilters)),
        ),
      )
      .groupBy(yearExpr, monthExpr)
      .orderBy(yearExpr, monthExpr);
  }

  async getActivityPaceSummary(userId: number, libraryIds: number[] | null, days = 1825): Promise<ActivityPaceSummary> {
    const since = this.sinceDateForDays(days);
    const mediaExpr = sql<'reading' | 'listening'>`case when ${readingSessions.sessionType} in ('tts', 'listen') then 'listening' else 'reading' end`;
    const filters = and(
      eq(readingSessions.userId, userId),
      gte(readingSessions.startedAt, since),
      gt(readingSessions.durationSeconds, 0),
      lte(readingSessions.durationSeconds, 14_400),
      isNotNull(readingSessions.progressDelta),
      gt(readingSessions.progressDelta, 0),
      this.libraryFilter(libraryIds),
    );
    const select = {
      eligibleSessions: sql<number>`count(*)::int`,
      medianDurationSeconds: sql<number | null>`percentile_cont(0.5) within group (order by ${readingSessions.durationSeconds})::float`,
      medianProgressDelta: sql<number | null>`percentile_cont(0.5) within group (order by ${readingSessions.progressDelta})::float`,
    };
    const [overallRows, mediaRows] = await Promise.all([
      this.db.select(select).from(readingSessions).innerJoin(books, eq(books.id, readingSessions.bookId)).where(filters),
      this.db
        .select({
          bucket: mediaExpr,
          ...select,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .where(filters)
        .groupBy(mediaExpr),
    ]);
    const overall = overallRows[0];
    return {
      overall: {
        eligibleSessions: overall?.eligibleSessions ?? 0,
        medianDurationSeconds: overall?.medianDurationSeconds ?? null,
        medianProgressDelta: overall?.medianProgressDelta ?? null,
      },
      byMedia: mediaRows,
    };
  }

  async getActivityCompletionSpeedRows(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    since: Date,
  ): Promise<ActivityCompletionSpeedRow[]> {
    const result = await this.db.execute<ActivityCompletionSpeedRow>(sql`
      with first_completions as (
        select ${readingSessions.bookId} as book_id, min(${readingSessions.endedAt}) as completed_at
        from ${readingSessions}
        inner join ${books} on ${books.id} = ${readingSessions.bookId}
        where ${readingSessions.userId} = ${userId}
          and ${readingSessions.endProgress} >= 99
          and ${this.allowedBooksFilter(libraryIds, contentFilters) ?? sql`true`}
        group by ${readingSessions.bookId}
      )
      select
        min(all_sessions.started_at) as "firstStartedAt",
        first_completions.completed_at as "completedAt",
        coalesce(completion_file.format, 'UNKNOWN') as format
      from first_completions
      inner join ${readingSessions} all_sessions
        on all_sessions.book_id = first_completions.book_id
       and all_sessions.user_id = ${userId}
      left join lateral (
        select upper(coalesce(${bookFiles.format}, completion_session.file_format_snapshot, 'UNKNOWN')) as format
        from ${readingSessions} completion_session
        left join ${bookFiles} on ${bookFiles.id} = completion_session.book_file_id
        where completion_session.user_id = ${userId}
          and completion_session.book_id = first_completions.book_id
          and completion_session.end_progress >= 99
        order by completion_session.ended_at, completion_session.id
        limit 1
      ) completion_file on true
      where first_completions.completed_at >= ${since}
      group by first_completions.book_id, first_completions.completed_at, completion_file.format
      order by first_completions.completed_at
    `);
    return result.rows.map((row) => ({
      ...row,
      firstStartedAt: row.firstStartedAt instanceof Date ? row.firstStartedAt : new Date(row.firstStartedAt as unknown as string),
      completedAt: row.completedAt instanceof Date ? row.completedAt : new Date(row.completedAt as unknown as string),
    }));
  }

  async getActivityGenreTimeRows(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    since: Date,
  ): Promise<ActivityGenreTimeRow[]> {
    const result = await this.db.execute<ActivityGenreTimeRow>(sql`
      with book_totals as (
        select
          ${books.id} as book_id,
          ${bookMetadata.title} as book_title,
          coalesce(sum(${readingSessions.durationSeconds}), 0)::int as total_seconds
        from ${readingSessions}
        inner join ${books} on ${books.id} = ${readingSessions.bookId}
        left join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
        where ${readingSessions.userId} = ${userId}
          and ${readingSessions.startedAt} >= ${since}
          and ${readingSessions.durationSeconds} > 0
          and ${this.allowedBooksFilter(libraryIds, contentFilters) ?? sql`true`}
        group by ${books.id}, ${bookMetadata.title}
      ), genre_books as (
        select
          ${genres.name} as genre,
          book_totals.book_id,
          book_totals.book_title,
          book_totals.total_seconds,
          (
            select author.name
            from book_authors
            inner join authors author on author.id = book_authors.author_id
            where book_authors.book_id = book_totals.book_id
            order by book_authors.display_order, book_authors.author_id
            limit 1
          ) as author
        from book_totals
        inner join ${bookGenres} on ${bookGenres.bookId} = book_totals.book_id
        inner join ${genres} on ${genres.id} = ${bookGenres.genreId}
      ), ranked_genres as (
        select genre, sum(total_seconds)::int as genre_total_seconds
        from genre_books
        group by genre
        order by genre_total_seconds desc, genre
        limit 30
      ), author_totals as (
        select
          genre,
          author,
          sum(total_seconds)::int as author_total_seconds,
          dense_rank() over (partition by genre order by sum(total_seconds) desc, author nulls last) as author_rank
        from genre_books
        group by genre, author
      ), ranked_books as (
        select
          genre,
          author,
          book_id,
          book_title,
          total_seconds,
          row_number() over (partition by genre, author order by total_seconds desc, book_title nulls last, book_id) as book_rank
        from genre_books
      )
      select
        ranked_genres.genre,
        ranked_genres.genre_total_seconds as "genreTotalSeconds",
        author_totals.author,
        author_totals.author_total_seconds as "authorTotalSeconds",
        ranked_books.book_id as "bookId",
        ranked_books.book_title as "bookTitle",
        ranked_books.total_seconds as "bookTotalSeconds"
      from ranked_genres
      inner join author_totals on author_totals.genre = ranked_genres.genre and author_totals.author_rank <= 30
      inner join ranked_books
        on ranked_books.genre = author_totals.genre
       and ranked_books.author is not distinct from author_totals.author
       and ranked_books.book_rank <= 50
      order by ranked_genres.genre_total_seconds desc, ranked_genres.genre, author_totals.author_total_seconds desc,
        author_totals.author, ranked_books.total_seconds desc, ranked_books.book_id
    `);
    return result.rows;
  }

  async getActivityPaceBands(
    userId: number,
    libraryIds: number[] | null,
    since: Date,
    format?: string,
    media?: 'reading' | 'listening',
  ): Promise<{ availableFormats: string[]; bands: ActivityPaceBandRow[] }> {
    const formatExpr = sql<string>`upper(coalesce(${readingSessionFormatSql()}, 'UNKNOWN'))`;
    const mediaExpr = sql<'reading' | 'listening'>`case when ${readingSessions.sessionType} in ('tts', 'listen') then 'listening' else 'reading' end`;
    const eligible = and(
      eq(readingSessions.userId, userId),
      gte(readingSessions.startedAt, since),
      gt(readingSessions.durationSeconds, 0),
      lte(readingSessions.durationSeconds, 14_400),
      isNotNull(readingSessions.progressDelta),
      gt(readingSessions.progressDelta, 0),
      this.libraryFilter(libraryIds),
    );
    const selected = and(
      eligible,
      format ? sql`${formatExpr} = ${format.toUpperCase()}` : undefined,
      media ? sql`${mediaExpr} = ${media}` : undefined,
    );
    const bandExpr = sql<ActivityPaceBandRow['band']>`case
      when ${readingSessions.durationSeconds} < 900 then 'under_15'
      when ${readingSessions.durationSeconds} < 1800 then '15_to_30'
      when ${readingSessions.durationSeconds} < 3600 then '30_to_60'
      when ${readingSessions.durationSeconds} < 7200 then '60_to_120'
      else '120_to_240'
    end`;

    const [formatRows, bands] = await Promise.all([
      this.db
        .select({ format: formatExpr })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
        .where(eligible)
        .groupBy(formatExpr)
        .orderBy(formatExpr),
      this.db
        .select({
          band: bandExpr,
          medianProgressDelta: sql<number | null>`percentile_cont(0.5) within group (order by ${readingSessions.progressDelta})::float`,
          sampleCount: sql<number>`count(*)::int`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
        .where(selected)
        .groupBy(bandExpr),
    ]);

    return { availableFormats: formatRows.map((row) => row.format), bands };
  }

  /**
   * Finished reads in a period for the My Reading header: their count, and the day the count
   * reached the reading goal. Counted like the reading-goal widget: completed, not deleted, scoped by
   * `finishedReadScope`, with `endedOn` compared as the calendar date it is stored as.
   */
  async getFinishedInPeriod(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    startDay: string,
    endDay: string,
    goalBooks: number | null,
  ): Promise<FinishedInPeriod> {
    const filters = this.finishedInPeriodFilter(userId, libraryIds, contentFilters, startDay, endDay);
    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(readingAttempts)
      .leftJoin(books, eq(books.id, readingAttempts.bookId))
      .where(filters);
    const finishedCount = countRow?.count ?? 0;
    if (goalBooks == null || goalBooks < 1 || finishedCount < goalBooks) return { finishedCount, goalReachedOn: null };

    const [goalRow] = await this.db
      .select({ endedOn: readingAttempts.endedOn })
      .from(readingAttempts)
      .leftJoin(books, eq(books.id, readingAttempts.bookId))
      .where(filters)
      .orderBy(asc(readingAttempts.endedOn), asc(readingAttempts.id))
      .offset(goalBooks - 1)
      .limit(1);
    return { finishedCount, goalReachedOn: goalRow?.endedOn ?? null };
  }

  /** Finished reads of a period, newest first, with whether any of the read was listened to. */
  async getFinishedBooksInPeriod(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    startDay: string,
    endDay: string,
    limit: number,
  ): Promise<FinishedBookRow[]> {
    const rows = await this.db
      .select({
        id: readingAttempts.id,
        bookId: readingAttempts.bookId,
        title: sql<string | null>`coalesce(${bookMetadata.title}, ${readingAttempts.bookTitleSnapshot})`,
        coverSource: bookMetadata.coverSource,
        metadataUpdatedAt: bookMetadata.updatedAt,
        startedOn: readingAttempts.startedOn,
        endedOn: readingAttempts.endedOn,
        listened: sql<boolean>`exists (
          select 1 from ${readingSessions}
          where ${readingSessions.attemptId} = ${readingAttempts.id}
            and ${readingSessions.sessionType} in ('tts', 'listen')
        )`,
      })
      .from(readingAttempts)
      .leftJoin(books, eq(books.id, readingAttempts.bookId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, readingAttempts.bookId))
      .where(this.finishedInPeriodFilter(userId, libraryIds, contentFilters, startDay, endDay))
      .orderBy(desc(readingAttempts.endedOn), desc(readingAttempts.id))
      .limit(limit);
    return rows.map((row) => ({ ...row, endedOn: row.endedOn!, listened: row.listened === true }));
  }

  private finishedInPeriodFilter(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    startDay: string,
    endDay: string,
  ): SQL | undefined {
    return and(
      eq(readingAttempts.userId, userId),
      eq(readingAttempts.outcome, 'completed'),
      isNotNull(readingAttempts.endedOn),
      isNull(readingAttempts.deletedAt),
      gte(readingAttempts.endedOn, startDay),
      lte(readingAttempts.endedOn, endDay),
      finishedReadScope(libraryIds, this.contentFilterClauses(contentFilters)),
    );
  }

  /** Reading and listening time by local weekday and hour of each session's start. */
  async getReadingRhythmCells(
    userId: number,
    libraryIds: number[] | null,
    timeZone: string,
    sinceInclusive: Date,
    untilExclusive: Date,
  ): Promise<ReadingRhythmCell[]> {
    const result = await this.db.execute<ReadingRhythmCell & Record<string, unknown>>(sql`
      with local_sessions as (
        select
          (${readingSessions.startedAt} at time zone ${postgresTimeZone(timeZone)}) as local_started_at,
          ${readingSessions.durationSeconds} as duration_seconds,
          ${readingSessions.sessionType} in ('tts', 'listen') as listening
        from ${readingSessions}
        inner join ${books} on ${books.id} = ${readingSessions.bookId}
        where ${readingSessions.userId} = ${userId}
          and ${readingSessions.startedAt} >= ${sinceInclusive}
          and ${readingSessions.startedAt} < ${untilExclusive}
          and ${readingSessions.durationSeconds} > 0
          and ${this.libraryFilter(libraryIds) ?? sql`true`}
      )
      select
        extract(dow from local_started_at)::int as "dayOfWeek",
        extract(hour from local_started_at)::int as "hour",
        coalesce(sum(duration_seconds) filter (where not listening), 0)::float8 as "readingSeconds",
        coalesce(sum(duration_seconds) filter (where listening), 0)::float8 as "listeningSeconds",
        count(*)::int as "sessionsCount"
      from local_sessions
      group by 1, 2
      order by 1, 2
    `);
    return result.rows.map((row) => ({
      dayOfWeek: Number(row.dayOfWeek),
      hour: Number(row.hour),
      readingSeconds: Number(row.readingSeconds),
      listeningSeconds: Number(row.listeningSeconds),
      sessionsCount: Number(row.sessionsCount),
    }));
  }

  /**
   * Books the reader has in progress, the most recently read first. The latest session and the
   * furthest position are looked up per shelved book through their indexes, and the slower per-book
   * lookups (time spent, authors) run only for the books returned.
   */
  async getNightstandBooks(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    limit: number,
  ): Promise<{ total: number; books: NightstandRow[] }> {
    const result = await this.db.execute<
      {
        bookId: number;
        total: number;
        title: string | null;
        coverSource: string | null;
        metadataUpdatedAt: Date | string | null;
        percentage: number;
        lastReadAt: Date | string;
        lastSessionType: string | null;
        secondsInBook: number;
        authors: string[] | null;
      } & MagazineIssueRow
    >(sql`
      with shelf as (
        select ${userBookStatus.bookId} as book_id, ${userBookStatus.startedAt} as status_started_at, ${userBookStatus.updatedAt} as status_updated_at
        from ${userBookStatus}
        inner join ${books} on ${books.id} = ${userBookStatus.bookId}
        where ${userBookStatus.userId} = ${userId}
          and ${userBookStatus.status} in ('reading', 'rereading')
          and ${this.allowedBooksFilter(libraryIds, contentFilters) ?? sql`true`}
      ), placed as (
        select
          shelf.book_id,
          shelf.status_started_at,
          coalesce(greatest(last_rs.ended_at, progress.last_read_at), shelf.status_updated_at) as last_read_at,
          coalesce(progress.percentage, 0) as percentage,
          last_rs.session_type as last_session_type
        from shelf
        left join lateral (
          select rs.ended_at, rs.session_type
          from ${readingSessions} rs
          where rs.user_id = ${userId} and rs.book_id = shelf.book_id
          order by rs.started_at desc, rs.id desc
          limit 1
        ) last_rs on true
        left join lateral (
          select max(rp.percentage) as percentage, max(rp.last_read_at) as last_read_at
          from ${bookFiles} bf
          inner join ${readingProgress} rp on rp.book_file_id = bf.id and rp.user_id = ${userId}
          where bf.book_id = shelf.book_id
        ) progress on true
      ), ranked as (
        select placed.*, count(*) over () as total
        from placed
        order by placed.last_read_at desc, placed.book_id desc
        limit ${limit}
      )
      select
        ranked.book_id as "bookId",
        ranked.total::int as "total",
        metadata.title,
        metadata.cover_source as "coverSource",
        metadata.updated_at as "metadataUpdatedAt",
        ${magazineIssueSql('metadata', 'series')},
        ranked.percentage::float8 as "percentage",
        ranked.last_read_at as "lastReadAt",
        ranked.last_session_type as "lastSessionType",
        coalesce((
          select sum(rs.duration_seconds)
          from ${readingSessions} rs
          where rs.user_id = ${userId}
            and rs.book_id = ranked.book_id
            and (ranked.status_started_at is null or rs.started_at >= ranked.status_started_at)
        ), 0)::float8 as "secondsInBook",
        (
          select json_agg(author.name order by credit.display_order, credit.author_id)
          from ${bookAuthors} credit
          inner join ${authors} author on author.id = credit.author_id
          where credit.book_id = ranked.book_id
        ) as "authors"
      from ranked
      left join ${bookMetadata} metadata on metadata.book_id = ranked.book_id
      left join ${bookSeries} series on series.id = metadata.series_id
      order by ranked.last_read_at desc, ranked.book_id desc
    `);
    const rows = result.rows;
    return {
      total: rows.length > 0 ? Number(rows[0]!.total) : 0,
      books: rows.map((row) => ({
        bookId: Number(row.bookId),
        title: row.title,
        authors: Array.isArray(row.authors) ? row.authors : [],
        coverSource: row.coverSource,
        metadataUpdatedAt: toNullableDate(row.metadataUpdatedAt),
        percentage: Number(row.percentage),
        lastReadAt: toDate(row.lastReadAt),
        lastSessionType: row.lastSessionType,
        secondsInBook: Number(row.secondsInBook),
        ...magazineIssue(row),
      })),
    };
  }

  /**
   * Seconds per percent over the reader's recent sessions, by medium. Sessions that moved less than
   * a twentieth of a percent or more than sixty percent say more about syncing than about pace.
   */
  async getUsualPaceByMedium(userId: number, libraryIds: number[] | null, since: Date): Promise<Partial<Record<ActivityMediaBucket, number>>> {
    const mediaExpr = sql<ActivityMediaBucket>`case when ${readingSessions.sessionType} in ('tts', 'listen') then 'listening' else 'reading' end`;
    const rows = await this.db
      .select({
        medium: mediaExpr,
        pace: sql<number | null>`(sum(${readingSessions.durationSeconds})::float8 / nullif(sum(${readingSessions.progressDelta}), 0))::float8`,
      })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .where(
        and(
          eq(readingSessions.userId, userId),
          gte(readingSessions.startedAt, since),
          gte(readingSessions.progressDelta, 0.05),
          lte(readingSessions.progressDelta, 60),
          this.libraryFilter(libraryIds),
        ),
      )
      .groupBy(mediaExpr);
    const paces: Partial<Record<ActivityMediaBucket, number>> = {};
    for (const row of rows) {
      const pace = row.pace == null ? null : Number(row.pace);
      if (pace != null && Number.isFinite(pace) && pace > 0) paces[row.medium] = pace;
    }
    return paces;
  }

  /**
   * Reading time by genre, author and book. Each book counts once, under the one of its genres
   * carried by the most books in the libraries in scope, and under its first credited author. The
   * ranking and folding happen here so the answer stays small however much was read.
   */
  async getGenreHours(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    sinceInclusive: Date,
    untilExclusive: Date,
    limits: GenreHoursLimits,
  ): Promise<GenreHoursResult> {
    const booksInScope = this.allowedBooksFilter(libraryIds, contentFilters) ?? sql`true`;
    const result = await this.db.execute<{
      genre: string | null;
      genreSeconds: number;
      author: string | null;
      authorSeconds: number;
      moreAuthorsCount: number;
      moreAuthorsSeconds: number;
      bookId: number;
      title: string | null;
      bookSeconds: number;
      totalSeconds: number;
      moreGenresCount: number;
      moreGenresSeconds: number;
    }>(sql`
      with book_seconds as (
        select ${readingSessions.bookId} as book_id, sum(${readingSessions.durationSeconds}) as seconds
        from ${readingSessions}
        inner join ${books} on ${books.id} = ${readingSessions.bookId}
        where ${readingSessions.userId} = ${userId}
          and ${readingSessions.startedAt} >= ${sinceInclusive}
          and ${readingSessions.startedAt} < ${untilExclusive}
          and ${readingSessions.durationSeconds} > 0
          and ${booksInScope}
        group by ${readingSessions.bookId}
      ), candidate_genres as (
        select distinct link.genre_id
        from ${bookGenres} link
        inner join book_seconds on book_seconds.book_id = link.book_id
      ), genre_reach as (
        select ${bookGenres.genreId} as genre_id, count(*) as books_count
        from ${bookGenres}
        inner join ${books} on ${books.id} = ${bookGenres.bookId}
        where ${bookGenres.genreId} in (select genre_id from candidate_genres)
          and ${booksInScope}
        group by ${bookGenres.genreId}
      ), book_genre as (
        select distinct on (link.book_id) link.book_id, genre.name as genre
        from ${bookGenres} link
        inner join book_seconds on book_seconds.book_id = link.book_id
        inner join ${genres} genre on genre.id = link.genre_id
        left join genre_reach on genre_reach.genre_id = link.genre_id
        order by link.book_id, coalesce(genre_reach.books_count, 0) desc, genre.name
      ), placed as (
        select
          book_seconds.book_id,
          book_seconds.seconds,
          book_genre.genre,
          metadata.title,
          (
            select author.name
            from ${bookAuthors} credit
            inner join ${authors} author on author.id = credit.author_id
            where credit.book_id = book_seconds.book_id
            order by credit.display_order, credit.author_id
            limit 1
          ) as author
        from book_seconds
        left join book_genre on book_genre.book_id = book_seconds.book_id
        left join ${bookMetadata} metadata on metadata.book_id = book_seconds.book_id
      ), genre_totals as (
        select genre, sum(seconds) as seconds, row_number() over (order by sum(seconds) desc, genre nulls last) as genre_rank
        from placed
        group by genre
      ), author_totals as (
        select
          genre,
          author,
          sum(seconds) as seconds,
          row_number() over (partition by genre order by sum(seconds) desc, author nulls last) as author_rank
        from placed
        group by genre, author
      ), author_folds as (
        select
          genre,
          count(*) filter (where author_rank > ${limits.authors}) as more_authors_count,
          coalesce(sum(seconds) filter (where author_rank > ${limits.authors}), 0) as more_authors_seconds
        from author_totals
        group by genre
      ), ranked_books as (
        select placed.*, row_number() over (partition by genre, author order by seconds desc, book_id) as book_rank
        from placed
      ), summary as (
        select
          coalesce(sum(seconds), 0) as total_seconds,
          count(*) filter (where genre_rank > ${limits.genres}) as more_genres_count,
          coalesce(sum(seconds) filter (where genre_rank > ${limits.genres}), 0) as more_genres_seconds
        from genre_totals
      )
      select
        genre_row.genre,
        genre_row.seconds::float8 as "genreSeconds",
        author_row.author,
        author_row.seconds::float8 as "authorSeconds",
        fold.more_authors_count::int as "moreAuthorsCount",
        fold.more_authors_seconds::float8 as "moreAuthorsSeconds",
        book_row.book_id as "bookId",
        book_row.title,
        book_row.seconds::float8 as "bookSeconds",
        summary.total_seconds::float8 as "totalSeconds",
        summary.more_genres_count::int as "moreGenresCount",
        summary.more_genres_seconds::float8 as "moreGenresSeconds"
      from genre_totals genre_row
      inner join author_totals author_row
        on author_row.genre is not distinct from genre_row.genre and author_row.author_rank <= ${limits.authors}
      inner join author_folds fold on fold.genre is not distinct from genre_row.genre
      inner join ranked_books book_row
        on book_row.genre is not distinct from author_row.genre
       and book_row.author is not distinct from author_row.author
       and book_row.book_rank <= ${limits.books}
      cross join summary
      where genre_row.genre_rank <= ${limits.genres}
      order by genre_row.genre_rank, author_row.author_rank, book_row.book_rank
    `);
    const first = result.rows[0];
    return {
      rows: result.rows.map((row) => ({
        genre: row.genre,
        genreSeconds: Number(row.genreSeconds),
        author: row.author,
        authorSeconds: Number(row.authorSeconds),
        moreAuthorsCount: Number(row.moreAuthorsCount),
        moreAuthorsSeconds: Number(row.moreAuthorsSeconds),
        bookId: Number(row.bookId),
        title: row.title,
        bookSeconds: Number(row.bookSeconds),
      })),
      totalSeconds: first ? Number(first.totalSeconds) : 0,
      moreGenresCount: first ? Number(first.moreGenresCount) : 0,
      moreGenresSeconds: first ? Number(first.moreGenresSeconds) : 0,
    };
  }

  /**
   * How far each book got in a span, overall and per medium: the furthest position any of its
   * sessions there ended at. Books whose sessions carry no position say nothing about where the
   * reader stopped and are left out.
   */
  async getStopFunnels(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    sinceInclusive: Date,
    untilExclusive: Date,
    finishedProgress: number,
  ): Promise<StopFunnels> {
    const result = await this.db.execute<Record<string, number>>(sql`
      with per_book as (
        select
          max(${readingSessions.endProgress}) as all_max,
          max(${readingSessions.endProgress}) filter (where ${readingSessions.sessionType} not in ('tts', 'listen')) as reading_max,
          max(${readingSessions.endProgress}) filter (where ${readingSessions.sessionType} in ('tts', 'listen')) as listening_max
        from ${readingSessions}
        inner join ${books} on ${books.id} = ${readingSessions.bookId}
        where ${readingSessions.userId} = ${userId}
          and ${readingSessions.startedAt} >= ${sinceInclusive}
          and ${readingSessions.startedAt} < ${untilExclusive}
          and ${readingSessions.endProgress} is not null
          and ${this.allowedBooksFilter(libraryIds, contentFilters) ?? sql`true`}
        group by ${readingSessions.bookId}
      )
      select
        count(all_max)::int as "allStarted",
        (count(*) filter (where all_max >= 25))::int as "allReached25",
        (count(*) filter (where all_max >= 50))::int as "allReached50",
        (count(*) filter (where all_max >= 75))::int as "allReached75",
        (count(*) filter (where all_max >= ${finishedProgress}))::int as "allFinished",
        count(reading_max)::int as "readingStarted",
        (count(*) filter (where reading_max >= 25))::int as "readingReached25",
        (count(*) filter (where reading_max >= 50))::int as "readingReached50",
        (count(*) filter (where reading_max >= 75))::int as "readingReached75",
        (count(*) filter (where reading_max >= ${finishedProgress}))::int as "readingFinished",
        count(listening_max)::int as "listeningStarted",
        (count(*) filter (where listening_max >= 25))::int as "listeningReached25",
        (count(*) filter (where listening_max >= 50))::int as "listeningReached50",
        (count(*) filter (where listening_max >= 75))::int as "listeningReached75",
        (count(*) filter (where listening_max >= ${finishedProgress}))::int as "listeningFinished"
      from per_book
    `);
    const row = result.rows[0] ?? {};
    const funnel = (prefix: 'all' | 'reading' | 'listening'): StopFunnel => ({
      started: Number(row[`${prefix}Started`] ?? 0),
      reached25: Number(row[`${prefix}Reached25`] ?? 0),
      reached50: Number(row[`${prefix}Reached50`] ?? 0),
      reached75: Number(row[`${prefix}Reached75`] ?? 0),
      finished: Number(row[`${prefix}Finished`] ?? 0),
    });
    return { all: funnel('all'), reading: funnel('reading'), listening: funnel('listening') };
  }

  /** The books of a span whose furthest position falls in one band, the most recently read first. */
  async getStoppedBooks(
    userId: number,
    libraryIds: number[] | null,
    contentFilters: ContentFilterRules | undefined,
    sinceInclusive: Date,
    untilExclusive: Date,
    medium: StopMedium,
    band: { min: number; max: number },
    limit: number,
  ): Promise<{ total: number; books: StoppedBookRow[] }> {
    const mediumFilter =
      medium === 'listening'
        ? sql`${readingSessions.sessionType} in ('tts', 'listen')`
        : medium === 'reading'
          ? sql`${readingSessions.sessionType} not in ('tts', 'listen')`
          : sql`true`;
    const result = await this.db.execute<{
      bookId: number;
      total: number;
      progress: number;
      title: string | null;
      coverSource: string | null;
      metadataUpdatedAt: Date | string | null;
    }>(sql`
      with per_book as (
        select
          ${readingSessions.bookId} as book_id,
          max(${readingSessions.endProgress}) as progress,
          max(${readingSessions.startedAt}) as last_read_at
        from ${readingSessions}
        inner join ${books} on ${books.id} = ${readingSessions.bookId}
        where ${readingSessions.userId} = ${userId}
          and ${readingSessions.startedAt} >= ${sinceInclusive}
          and ${readingSessions.startedAt} < ${untilExclusive}
          and ${readingSessions.endProgress} is not null
          and ${mediumFilter}
          and ${this.allowedBooksFilter(libraryIds, contentFilters) ?? sql`true`}
        group by ${readingSessions.bookId}
      ), banded as (
        select per_book.*, count(*) over () as total
        from per_book
        where per_book.progress >= ${band.min} and per_book.progress < ${band.max}
        order by per_book.last_read_at desc, per_book.book_id desc
        limit ${limit}
      )
      select
        banded.book_id as "bookId",
        banded.total::int as "total",
        banded.progress::float8 as "progress",
        metadata.title,
        metadata.cover_source as "coverSource",
        metadata.updated_at as "metadataUpdatedAt"
      from banded
      left join ${bookMetadata} metadata on metadata.book_id = banded.book_id
      order by banded.last_read_at desc, banded.book_id desc
    `);
    const rows = result.rows;
    return {
      total: rows.length > 0 ? Number(rows[0]!.total) : 0,
      books: rows.map((row) => ({
        bookId: Number(row.bookId),
        title: row.title,
        coverSource: row.coverSource,
        metadataUpdatedAt: toNullableDate(row.metadataUpdatedAt),
        progress: Number(row.progress),
      })),
    };
  }

  private startOfUtcDay(date: Date): Date {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  }

  private sinceDateForDays(days: number): Date {
    const normalized = Number.isFinite(days) ? Math.max(1, Math.floor(days)) : 1;
    const now = new Date();
    const startToday = this.startOfUtcDay(now);
    startToday.setUTCDate(startToday.getUTCDate() - (normalized - 1));
    return startToday;
  }

  async getSummary(
    userId: number,
    accessibleLibraryIds: number[] | null,
    filterLibraryIds: number[] | undefined,
    contentFilters: ContentFilterRules | undefined,
  ): Promise<UserStatisticsSummary> {
    const booksInScope = this.allowedBooksFilter(this.intersectLibraryIds(accessibleLibraryIds, filterLibraryIds), contentFilters);

    // Status counts come from user_book_status (respects manual overrides)
    const [statusRow] = await this.db
      .select({
        trackedBooks: sql<number>`count(*)::int`,
        startedBooks: sql<number>`count(*) filter (where ${userBookStatus.status} in ('reading', 'on_hold', 'rereading', 'read', 'skimmed', 'abandoned'))::int`,
        inProgressBooks: sql<number>`count(*) filter (where ${userBookStatus.status} in ('reading', 'on_hold', 'rereading'))::int`,
        completedBooks: sql<number>`count(distinct ${workKeySql(userBookStatus.bookId)}) filter (where ${userBookStatus.status} = 'read')::int`,
      })
      .from(userBookStatus)
      .innerJoin(books, eq(books.id, userBookStatus.bookId))
      .where(and(eq(userBookStatus.userId, userId), booksInScope));

    // meanProgressPercent stays derived from actual reading position
    const perBookProgress = this.db
      .select({
        bookId: bookFiles.bookId,
        maxPercentage: sql<number>`max(${readingProgress.percentage})`.as('max_percentage'),
      })
      .from(readingProgress)
      .innerJoin(bookFiles, eq(bookFiles.id, readingProgress.bookFileId))
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .where(and(eq(readingProgress.userId, userId), booksInScope))
      .groupBy(bookFiles.bookId)
      .as('per_book_progress');

    const [progressRow] = await this.db
      .select({ meanProgressPercent: sql<number>`coalesce(avg(${perBookProgress.maxPercentage}), 0)::float` })
      .from(perBookProgress);

    return {
      trackedBooks: statusRow?.trackedBooks ?? 0,
      startedBooks: statusRow?.startedBooks ?? 0,
      inProgressBooks: statusRow?.inProgressBooks ?? 0,
      completedBooks: statusRow?.completedBooks ?? 0,
      meanProgressPercent: progressRow?.meanProgressPercent ?? 0,
    };
  }

  async getSessionTimelineItems(
    userId: number,
    accessibleLibraryIds: number[] | null,
    filterLibraryIds: number[] | undefined,
    contentFilters: ContentFilterRules | undefined,
    sinceInclusive: Date,
    untilExclusive: Date,
    limit = 3000,
  ): Promise<SessionTimelineItemRow[]> {
    const booksInScope = this.allowedBooksFilter(this.intersectLibraryIds(accessibleLibraryIds, filterLibraryIds), contentFilters);

    return this.db
      .select({
        sessionId: readingSessions.id,
        bookId: readingSessions.bookId,
        bookTitle: bookMetadata.title,
        bookFormat: sql<string | null>`nullif(${readingSessionFormatSql()}, '')`,
        source: readingSessions.source,
        startedAt: readingSessions.startedAt,
        endedAt: readingSessions.endedAt,
        durationSeconds: readingSessions.durationSeconds,
      })
      .from(readingSessions)
      .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, readingSessions.bookId))
      .where(
        and(
          eq(readingSessions.userId, userId),
          lt(readingSessions.startedAt, untilExclusive),
          gt(readingSessions.endedAt, sinceInclusive),
          booksInScope,
        ),
      )
      .orderBy(readingSessions.startedAt)
      .limit(limit);
  }

  async getSessionTimelineSessionById(
    userId: number,
    accessibleLibraryIds: number[] | null,
    filterLibraryIds: number[] | undefined,
    contentFilters: ContentFilterRules | undefined,
    sessionId: number,
  ): Promise<SessionTimelineSessionRow | null> {
    const booksInScope = this.allowedBooksFilter(this.intersectLibraryIds(accessibleLibraryIds, filterLibraryIds), contentFilters);

    const [row] = await this.db
      .select({
        sessionId: readingSessions.id,
        libraryId: books.libraryId,
        bookId: readingSessions.bookId,
        bookTitle: bookMetadata.title,
        bookFormat: sql<string | null>`nullif(${readingSessionFormatSql()}, '')`,
        source: readingSessions.source,
        startedAt: readingSessions.startedAt,
        endedAt: readingSessions.endedAt,
        durationSeconds: readingSessions.durationSeconds,
      })
      .from(readingSessions)
      .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, readingSessions.bookId))
      .where(and(eq(readingSessions.userId, userId), eq(readingSessions.id, sessionId), booksInScope))
      .limit(1);

    return row ?? null;
  }

  async moveSessionTimelineSessionAtomic(
    userId: number,
    sessionId: number,
    libraryId: number,
    previousStartedAt: Date,
    previousEndedAt: Date,
    startedAt: Date,
    endedAt: Date,
    durationSeconds: number,
    timeZone = 'UTC',
  ): Promise<{ updated: SessionTimelineSessionRow | null; conflict: SessionTimelineConflictRow | null }> {
    return this.db.transaction(async (tx) => {
      // Serialize edits per user to avoid race conditions between concurrent drags.
      await tx.execute(sql`select pg_advisory_xact_lock(${userId}::bigint)`);

      const [conflict] = await tx
        .select({
          sessionId: readingSessions.id,
          startedAt: readingSessions.startedAt,
          endedAt: readingSessions.endedAt,
        })
        .from(readingSessions)
        .where(
          and(
            eq(readingSessions.userId, userId),
            ne(readingSessions.id, sessionId),
            lt(readingSessions.startedAt, endedAt),
            gt(readingSessions.endedAt, startedAt),
          ),
        )
        .orderBy(readingSessions.startedAt)
        .limit(1);

      if (conflict) return { updated: null, conflict };

      const touched = await tx
        .update(readingSessions)
        .set({ startedAt, endedAt, durationSeconds, ...readingSessionEditMark() })
        .where(and(eq(readingSessions.userId, userId), eq(readingSessions.id, sessionId)))
        .returning({ id: readingSessions.id });
      if (touched.length === 0) return { updated: null, conflict: null };

      const uniqueDays = [
        ...new Set([
          ...getReadingSessionDayKeys({ startedAt: previousStartedAt, endedAt: previousEndedAt, durationSeconds, progressDelta: null }, timeZone),
          ...getReadingSessionDayKeys({ startedAt, endedAt, durationSeconds, progressDelta: null }, timeZone),
        ]),
      ];
      if (uniqueDays.length > 0) {
        await this.recomputeDailyStats(tx, userId, libraryId, uniqueDays, timeZone);
      }

      const [updated] = await tx
        .select({
          sessionId: readingSessions.id,
          libraryId: books.libraryId,
          bookId: readingSessions.bookId,
          bookTitle: bookMetadata.title,
          bookFormat: sql<string | null>`nullif(${readingSessionFormatSql()}, '')`,
          source: readingSessions.source,
          startedAt: readingSessions.startedAt,
          endedAt: readingSessions.endedAt,
          durationSeconds: readingSessions.durationSeconds,
        })
        .from(readingSessions)
        .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, readingSessions.bookId))
        .where(and(eq(readingSessions.userId, userId), eq(readingSessions.id, sessionId)))
        .limit(1);

      return { updated: updated ?? null, conflict: null };
    });
  }

  private async recomputeDailyStats(tx: Tx, userId: number, libraryId: number, days: string[], timeZone: string): Promise<void> {
    const affectedDays = [...new Set(days)].sort();
    if (affectedDays.length === 0) return;

    await this.lockDailyStats(tx, userId, libraryId);

    await tx
      .delete(userReadingDailyStats)
      .where(
        and(
          eq(userReadingDailyStats.userId, userId),
          eq(userReadingDailyStats.libraryId, libraryId),
          inArray(userReadingDailyStats.day, affectedDays),
        ),
      );

    const range = getDayRangeForDateKeys(affectedDays, timeZone);
    if (!range) return;

    const rows = await tx
      .select({
        startedAt: readingSessions.startedAt,
        endedAt: readingSessions.endedAt,
        durationSeconds: readingSessions.durationSeconds,
        progressDelta: readingSessions.progressDelta,
      })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .where(
        and(
          eq(readingSessions.userId, userId),
          eq(books.libraryId, libraryId),
          lt(readingSessions.startedAt, range.end),
          gt(readingSessions.endedAt, range.start),
        ),
      );

    const segments = aggregateReadingSessionDailyStats(
      rows.map((row) => ({
        startedAt: row.startedAt,
        endedAt: row.endedAt,
        durationSeconds: row.durationSeconds,
        progressDelta: row.progressDelta ?? null,
      })),
      timeZone,
      new Set(affectedDays),
    );
    await this.insertDailyStatsSegments(tx, userId, libraryId, segments);
  }

  private async lockDailyStats(tx: Tx, userId: number, libraryId: number): Promise<void> {
    await tx.execute(sql`select pg_advisory_xact_lock(${userId}::int, ${libraryId}::int)`);
  }

  private async insertDailyStatsSegments(tx: Tx, userId: number, libraryId: number, segments: ReadingDailyStatsSegment[]): Promise<void> {
    if (segments.length === 0) return;

    const now = new Date();
    await tx
      .insert(userReadingDailyStats)
      .values(
        segments.map((segment) => ({
          userId,
          libraryId,
          day: segment.day,
          readingSeconds: segment.readingSeconds,
          progressDelta: segment.progressDelta,
          sessionsCount: segment.sessionsCount,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: [userReadingDailyStats.userId, userReadingDailyStats.libraryId, userReadingDailyStats.day],
        set: {
          readingSeconds: sql`excluded.reading_seconds`,
          progressDelta: sql`excluded.progress_delta`,
          sessionsCount: sql`excluded.sessions_count`,
          updatedAt: now,
        },
      });
  }

  async getProgressFunnelInRange(
    userId: number,
    accessibleLibraryIds: number[] | null,
    filterLibraryIds: number[] | undefined,
    contentFilters: ContentFilterRules | undefined,
    since: Date,
    untilExclusive?: Date,
  ): Promise<UserProgressFunnel> {
    const booksInScope = this.allowedBooksFilter(this.intersectLibraryIds(accessibleLibraryIds, filterLibraryIds), contentFilters);
    const timeFilter = untilExclusive
      ? and(gte(readingSessions.startedAt, since), lt(readingSessions.startedAt, untilExclusive))
      : gte(readingSessions.startedAt, since);

    const perBookProgress = this.db
      .select({
        bookId: readingSessions.bookId,
        maxPercentage: sql<number>`max(${readingSessions.endProgress})`.as('max_percentage'),
      })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .where(and(eq(readingSessions.userId, userId), timeFilter, booksInScope, isNotNull(readingSessions.endProgress)))
      .groupBy(readingSessions.bookId)
      .as('per_book_progress');

    const [row] = await this.db
      .select({
        started: sql<number>`count(*) filter (where ${perBookProgress.maxPercentage} > 0)::int`,
        reached25: sql<number>`count(*) filter (where ${perBookProgress.maxPercentage} >= 25)::int`,
        reached50: sql<number>`count(*) filter (where ${perBookProgress.maxPercentage} >= 50)::int`,
        reached75: sql<number>`count(*) filter (where ${perBookProgress.maxPercentage} >= 75)::int`,
        completed: sql<number>`count(*) filter (where ${perBookProgress.maxPercentage} >= 100)::int`,
      })
      .from(perBookProgress);

    return {
      started: row?.started ?? 0,
      reached25: row?.reached25 ?? 0,
      reached50: row?.reached50 ?? 0,
      reached75: row?.reached75 ?? 0,
      completed: row?.completed ?? 0,
    };
  }

  async recomputeRecentDailyStats(days = RECENT_DAILY_AGGREGATION_DAYS): Promise<{ deleted: number; inserted: number; since: string }> {
    const sinceDay = this.sinceDateForDays(days).toISOString().slice(0, 10);
    const broadSince = new Date(Date.parse(`${sinceDay}T00:00:00.000Z`) - 14 * 60 * 60 * 1000);

    return this.db.transaction(async (tx) => {
      const existingGroups = await tx
        .select({
          userId: userReadingDailyStats.userId,
          libraryId: userReadingDailyStats.libraryId,
          settings: users.settings,
        })
        .from(userReadingDailyStats)
        .innerJoin(users, eq(users.id, userReadingDailyStats.userId))
        .where(gte(userReadingDailyStats.day, sinceDay))
        .groupBy(userReadingDailyStats.userId, userReadingDailyStats.libraryId, users.settings);

      const sessionGroups = await tx
        .select({
          userId: readingSessions.userId,
          libraryId: books.libraryId,
          settings: users.settings,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .innerJoin(users, eq(users.id, readingSessions.userId))
        .where(gt(readingSessions.endedAt, broadSince))
        .groupBy(readingSessions.userId, books.libraryId, users.settings);

      const groups = new Map<string, { userId: number; libraryId: number; settings: unknown }>();
      for (const group of [...existingGroups, ...sessionGroups]) {
        groups.set(`${group.userId}:${group.libraryId}`, group);
      }

      // Sorted so this pass and a concurrent per-user rebuild take the shared advisory locks in
      // one order. Map insertion order follows the query results, which can invert against the
      // rebuild's ascending order and deadlock a user holding more than one library.
      const orderedGroups = [...groups.values()].sort((a, b) => a.userId - b.userId || a.libraryId - b.libraryId);

      let deleted = 0;
      let inserted = 0;

      for (const group of orderedGroups) {
        await this.lockDailyStats(tx, group.userId, group.libraryId);

        const deleteResult = await tx.execute(sql`
          delete from user_reading_daily_stats
          where user_id = ${group.userId}
            and library_id = ${group.libraryId}
            and day >= ${sinceDay}::date
        `);
        deleted += Number((deleteResult as { rowCount?: number }).rowCount ?? 0);

        const timeZone = resolveTimeZone((group.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
        const range = getDayRangeForDateKeys([sinceDay], timeZone);
        if (!range) continue;

        const rows = await tx
          .select({
            startedAt: readingSessions.startedAt,
            endedAt: readingSessions.endedAt,
            durationSeconds: readingSessions.durationSeconds,
            progressDelta: readingSessions.progressDelta,
          })
          .from(readingSessions)
          .innerJoin(books, eq(books.id, readingSessions.bookId))
          .where(and(eq(readingSessions.userId, group.userId), eq(books.libraryId, group.libraryId), gt(readingSessions.endedAt, range.start)));

        const segments = aggregateReadingSessionDailyStats(
          rows.map((row) => ({
            startedAt: row.startedAt,
            endedAt: row.endedAt,
            durationSeconds: row.durationSeconds,
            progressDelta: row.progressDelta ?? null,
          })),
          timeZone,
        ).filter((segment) => segment.day >= sinceDay);

        await this.insertDailyStatsSegments(tx, group.userId, group.libraryId, segments);
        inserted += segments.length;
      }

      return { deleted, inserted, since: sinceDay };
    });
  }

  /** Everyone who has reading history to rebuild. */
  async listUserIdsWithReadingHistory(): Promise<number[]> {
    const [sessionUsers, statsUsers] = await Promise.all([
      this.db.selectDistinct({ userId: readingSessions.userId }).from(readingSessions),
      this.db.selectDistinct({ userId: userReadingDailyStats.userId }).from(userReadingDailyStats),
    ]);

    return [...new Set([...sessionUsers, ...statsUsers].map((row) => row.userId))].sort((a, b) => a - b);
  }

  /**
   * The timezone one user's history should be rebuilt under, read at the moment of rebuilding.
   *
   * Deliberately not carried along from a listing taken earlier. A user who corrects their
   * timezone while a bulk rebuild is walking the roster would otherwise have their own correct
   * rebuild overwritten by the stale value that listing captured.
   */
  async getUserTimeZone(userId: number): Promise<string | null> {
    const [row] = await this.db.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).limit(1);
    if (!row) return null;
    return resolveTimeZone((row.settings as { timezone?: unknown } | null)?.timezone, 'UTC');
  }

  /**
   * Rebuilds every daily-stat row one user owns, under a single timezone.
   *
   * The rolling recompute above is enough while a timezone holds still, because it only ever
   * revisits days that are still being written to. A user who corrects theirs invalidates all
   * of their history at once: rows are keyed by local day, so every day boundary moves, and a
   * streak broken by the old zone stays broken until the rows that built it are rebuilt.
   *
   * Sessions are paged rather than read whole. The day map is bounded by how long the user has
   * been reading; their session list is not.
   */
  async rebuildDailyStatsForUser(userId: number, timeZone: string): Promise<{ deleted: number; inserted: number; libraries: number }> {
    const resolvedTimeZone = resolveTimeZone(timeZone, 'UTC');

    return this.db.transaction(async (tx) => {
      const [statLibraries, sessionLibraries] = await Promise.all([
        tx.selectDistinct({ libraryId: userReadingDailyStats.libraryId }).from(userReadingDailyStats).where(eq(userReadingDailyStats.userId, userId)),
        tx
          .selectDistinct({ libraryId: books.libraryId })
          .from(readingSessions)
          .innerJoin(books, eq(books.id, readingSessions.bookId))
          .where(eq(readingSessions.userId, userId)),
      ]);

      // Libraries the user no longer has sessions in still hold rows, and dropping them is the
      // point of a rebuild. Sorted so concurrent writers take the per-library locks in one order.
      const libraryIds = [...new Set([...statLibraries, ...sessionLibraries].map((row) => row.libraryId))].sort((a, b) => a - b);

      let deleted = 0;
      let inserted = 0;

      for (const libraryId of libraryIds) {
        await this.lockDailyStats(tx, userId, libraryId);

        const deleteResult = await tx.execute(sql`
          delete from user_reading_daily_stats
          where user_id = ${userId}
            and library_id = ${libraryId}
        `);
        deleted += Number((deleteResult as { rowCount?: number }).rowCount ?? 0);

        const byDay = new Map<string, ReadingDailyStatsSegment>();
        let cursor = 0;
        for (;;) {
          const rows = await tx
            .select({
              id: readingSessions.id,
              startedAt: readingSessions.startedAt,
              endedAt: readingSessions.endedAt,
              durationSeconds: readingSessions.durationSeconds,
              progressDelta: readingSessions.progressDelta,
            })
            .from(readingSessions)
            .innerJoin(books, eq(books.id, readingSessions.bookId))
            .where(and(eq(readingSessions.userId, userId), eq(books.libraryId, libraryId), gt(readingSessions.id, cursor)))
            .orderBy(readingSessions.id)
            .limit(DAILY_STATS_REBUILD_PAGE_SIZE);

          if (rows.length === 0) break;
          cursor = rows[rows.length - 1]!.id;

          mergeReadingDailyStatsSegments(
            byDay,
            aggregateReadingSessionDailyStats(
              rows.map((row) => ({
                startedAt: row.startedAt,
                endedAt: row.endedAt,
                durationSeconds: row.durationSeconds,
                progressDelta: row.progressDelta ?? null,
              })),
              resolvedTimeZone,
            ),
          );

          if (rows.length < DAILY_STATS_REBUILD_PAGE_SIZE) break;
        }

        const segments = sortReadingDailyStatsSegments(byDay);
        for (let offset = 0; offset < segments.length; offset += DAILY_STATS_INSERT_CHUNK_SIZE) {
          await this.insertDailyStatsSegments(tx, userId, libraryId, segments.slice(offset, offset + DAILY_STATS_INSERT_CHUNK_SIZE));
        }
        inserted += segments.length;
      }

      return { deleted, inserted, libraries: libraryIds.length };
    });
  }
}
