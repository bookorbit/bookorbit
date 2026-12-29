import { Inject, Injectable } from '@nestjs/common';
import { type SQL, type SQLWrapper, and, eq, gt, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type {
  ActivityMediaBucket,
  ContentFilterRules,
  ReadingSessionType,
  ReadingStatsDevice,
  ReadingTimelineBook,
  ReadingTimelineOrder,
} from '@bookorbit/types';

import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { REMOVED_SECONDS_MIN, addDateKeyDays } from '../../common/utils/reading-daily-stats.utils';
import { toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import { postgresTimeZone } from '../../db/postgres-timezone';
import { readingSessionFormatSql } from '../../db/reading-session-format';
import * as schema from '../../db/schema';
import {
  achievements,
  annotations,
  authors,
  bookAuthors,
  bookFiles,
  bookJournalEntries,
  bookLinks,
  bookMetadata,
  books,
  libraries,
  readingAttempts,
  readingSessions,
  userAchievements,
  userBookRatings,
  userReadingDailyStats,
} from '../../db/schema';
import { finishedReadScope } from '../user-book-status/finished-read-scope';
import {
  mediumOf,
  sessionParts,
  type TimelineHighlightRow,
  type TimelineRange,
  type TimelineReadRow,
  type TimelineRows,
  type TimelineSessionRow,
} from './timeline-days';

/** Who is asking, what they may see, and what they asked for. `libraryIds` null means every library. */
export interface TimelineScope {
  userId: number;
  timeZone: string;
  libraryIds: number[] | null;
  contentFilters: ContentFilterRules | undefined;
  search: string | null;
  /** The reader's books that match `search`; it is applied to the text itself only for removed books. */
  searchBookIds: number[] | null;
  /** Every edition of the title being shown on its own. */
  bookIds: number[] | null;
  medium: ActivityMediaBucket | null;
  device: ReadingStatsDevice | null;
  /** Milestones, highlights and journal: they carry no device or medium, so filtering by either hides them. */
  notes: boolean;
  achievements: boolean;
  /** Time left behind by removed books: only where the whole of a library's reading is shown. */
  removed: boolean;
}

export interface TimelineCalendarGroup {
  day: string;
  bookId: number;
  workKey: string;
  medium: ActivityMediaBucket;
  device: ReadingStatsDevice;
  seconds: number;
}

export interface TimelineCalendarNote {
  kind: 'started' | 'completed' | 'stopped' | 'highlight' | 'journal' | 'achievement';
  day: string;
  count: number;
}

type Row = Record<string, unknown>;

/**
 * Sessions are found by when they began, so a range also reads this far back for one still running at its
 * start. The few that last longer, such as a tab left open for days, are looked for by their length.
 */
const SESSION_LOOKBACK_DAYS = 3;
const HIGHLIGHTS_PER_BOOK_DAY = 200;
const HIGHLIGHT_TEXT_LENGTH = 500;
const HIGHLIGHT_NOTE_LENGTH = 300;
const JOURNAL_PER_DAY = 20;
const JOURNAL_TEXT_LENGTH = 600;

const num = (value: unknown): number => Number(value ?? 0);
const numOrNull = (value: unknown): number | null => (value == null ? null : Number(value));
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const iso = (value: unknown): string => new Date(value as string | Date).toISOString();

export function secondsByDay(items: readonly { day: string; seconds: number }[]): Map<string, number> {
  const days = new Map<string, number>();
  for (const { day, seconds } of items) days.set(day, (days.get(day) ?? 0) + seconds);
  return days;
}

function unexplained(stats: ReadonlyMap<string, number>, sessions: ReadonlyMap<string, number>): Map<string, number> {
  const days = new Map<string, number>();
  for (const [day, seconds] of stats) {
    const missing = seconds - (sessions.get(day) ?? 0);
    if (missing >= REMOVED_SECONDS_MIN) days.set(day, missing);
  }
  return days;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

@Injectable()
export class ReadingTimelineRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  private contentClauses(scope: TimelineScope): SQL[] {
    return scope.contentFilters ? buildContentFilterClauses(scope.contentFilters, this.db) : [];
  }

  /** One array parameter however many ids there are: a parameter each would run past what a query may hold. */
  private isOneOf(bookId: SQLWrapper, ids: number[] | null): SQL | undefined {
    return ids === null ? undefined : sql`${bookId} = any(${sql.param(ids)}::int[])`;
  }

  /** The books this answer may draw on, `bookId` naming the row's book. Every query it joins must have `books` in its FROM. */
  private bookScope(scope: TimelineScope, bookId: SQLWrapper): SQL {
    const libraryClause =
      scope.libraryIds === null ? undefined : scope.libraryIds.length === 0 ? sql`false` : inArray(books.libraryId, scope.libraryIds);
    return (
      and(libraryClause, this.isOneOf(bookId, scope.bookIds), this.isOneOf(bookId, scope.searchBookIds), ...this.contentClauses(scope)) ?? sql`true`
    );
  }

  private sessionScope(scope: TimelineScope): SQL {
    return and(
      eq(readingSessions.userId, scope.userId),
      gt(readingSessions.durationSeconds, 0),
      scope.medium === null
        ? undefined
        : scope.medium === 'reading'
          ? eq(readingSessions.sessionType, 'read')
          : sql`${readingSessions.sessionType} <> 'read'`,
      scope.device === null ? undefined : scope.device === 'unknown' ? isNull(readingSessions.source) : eq(readingSessions.source, scope.device),
      this.bookScope(scope, readingSessions.bookId),
    )!;
  }

  private readScope(scope: TimelineScope): SQL {
    const pattern = scope.search ? `%${escapeLike(scope.search)}%` : null;
    return and(
      eq(readingAttempts.userId, scope.userId),
      isNull(readingAttempts.deletedAt),
      this.isOneOf(readingAttempts.bookId, scope.bookIds),
      pattern
        ? sql`(
            ${this.isOneOf(readingAttempts.bookId, scope.searchBookIds)!}
            or (${readingAttempts.bookId} is null and (${readingAttempts.bookTitleSnapshot} ilike ${pattern} or ${readingAttempts.bookAuthorsSnapshot} ilike ${pattern}))
          )`
        : undefined,
      finishedReadScope(scope.libraryIds, this.contentClauses(scope)),
    )!;
  }

  private statsScope(userId: number, libraryIds: number[] | null): SQL {
    return and(
      eq(userReadingDailyStats.userId, userId),
      libraryIds === null ? undefined : libraryIds.length === 0 ? sql`false` : inArray(userReadingDailyStats.libraryId, libraryIds),
    )!;
  }

  /** `workKeySql` for a query that left joins `bookLinks` on the session's book: no lookup per row. */
  private readonly sessionWorkKey = sql<string>`coalesce('g' || ${bookLinks.groupId}, 'b' || ${readingSessions.bookId})`;

  private readonly markedAt = sql`coalesce(${annotations.sourceCreatedAt}, ${annotations.createdAt})`;

  private dayOf(instant: unknown, timeZone: string): SQL {
    return sql`(${instant} at time zone ${postgresTimeZone(timeZone)})::date`;
  }

  /** Every edition of the title `bookId` belongs to, itself included. */
  async findTitleBookIds(bookId: number): Promise<number[]> {
    const result = await this.db.execute<{ id: number }>(sql`
      select ${bookId}::int as id
      union
      select sibling.book_id from ${bookLinks} own join ${bookLinks} sibling on sibling.group_id = own.group_id where own.book_id = ${bookId}
    `);
    return result.rows.map((row) => num(row.id));
  }

  /**
   * The reader's own books whose title or an author matches. Looked up once and passed on as ids: matching
   * text inside each query makes the planner expect far more work than there is and compile for longer than it runs.
   */
  async findSearchBookIds(userId: number, search: string): Promise<number[]> {
    const pattern = `%${escapeLike(search)}%`;
    const result = await this.db.execute<{ id: number }>(sql`
      select own.book_id as id from (
        select ${readingSessions.bookId} from ${readingSessions} where ${readingSessions.userId} = ${userId}
        union select ${readingAttempts.bookId} from ${readingAttempts} where ${readingAttempts.userId} = ${userId} and ${readingAttempts.bookId} is not null
        union select ${annotations.bookId} from ${annotations} where ${annotations.userId} = ${userId}
        union select ${bookJournalEntries.bookId} from ${bookJournalEntries} where ${bookJournalEntries.userId} = ${userId}
      ) own
      left join ${bookMetadata} on ${bookMetadata.bookId} = own.book_id
      where ${bookMetadata.title} ilike ${pattern} or exists (
        select 1 from ${bookAuthors} join ${authors} on ${authors.id} = ${bookAuthors.authorId}
        where ${bookAuthors.bookId} = own.book_id and ${authors.name} ilike ${pattern}
      )
    `);
    return result.rows.map((row) => num(row.id));
  }

  /**
   * The next `limit` days that may have something to show, past `cursor` in the order asked for.
   *
   * Sessions, highlights and journal entries hop from one day to the next through their (user, time)
   * index, so a page costs the days it shows and not the reader's whole history. A session that ran past
   * midnight only counts here for the day it began: the caller reads whole ranges, so the day it ended
   * on is not lost.
   */
  async nextDays(scope: TimelineScope, order: ReadingTimelineOrder, cursor: string | null, limit: number): Promise<string[]> {
    const newest = order === 'newest';
    const zone = postgresTimeZone(scope.timeZone);
    const past = (day: SQL): SQL | undefined =>
      cursor === null ? undefined : newest ? sql`${day} < ${cursor}::date` : sql`${day} > ${cursor}::date`;
    const direction = newest ? sql`desc` : sql`asc`;

    const hop = (name: string, at: SQL, from: SQL, where: SQL): SQL => {
      const step = sql.identifier(name);
      const next = (bound: SQL | undefined) => sql`
        select ${at} as moment from ${from} where ${and(where, bound)} order by ${at} ${direction} limit 1`;
      const start =
        cursor === null
          ? undefined
          : newest
            ? sql`${at} < ${toTimeZoneStartOfDay(cursor, scope.timeZone).toISOString()}::timestamptz`
            : sql`${at} >= ${toTimeZoneStartOfDay(addDateKeyDays(cursor, 1), scope.timeZone).toISOString()}::timestamptz`;
      const dayOfStep = sql`(${step}.moment at time zone ${zone})::date`;
      const midnight = sql`(${dayOfStep}::timestamp at time zone ${zone})`;
      const hourBefore = sql`${midnight} - interval '1 hour'`;
      // Where the clock goes back over midnight (the Azores) a day has two of them and Postgres takes the
      // second: a session in the hour between would be found again and again.
      const dayStart = sql`case when ((${hourBefore}) at time zone ${zone})::date = ${dayOfStep} then ${hourBefore} else ${midnight} end`;
      const beyond = newest ? sql`${at} < ${dayStart}` : sql`${at} >= ((${dayOfStep} + 1)::timestamp at time zone ${zone})`;
      return sql`${step}(moment, hops) as (
        select first.moment, 1 from (${next(start)}) first
        union all
        select following.moment, ${step}.hops + 1 from ${step} cross join lateral (${next(beyond)}) following where ${step}.hops < ${limit}
      )`;
    };

    const hops: SQL[] = [
      hop(
        'session_days',
        sql`${readingSessions.startedAt}`,
        sql`${readingSessions} join ${books} on ${books.id} = ${readingSessions.bookId}`,
        this.sessionScope(scope),
      ),
    ];
    const sources: SQL[] = [sql`select (moment at time zone ${zone})::date as day from session_days`];

    if (scope.notes) {
      hops.push(
        hop(
          'highlight_days',
          this.markedAt,
          sql`${annotations} join ${books} on ${books.id} = ${annotations.bookId}`,
          and(eq(annotations.userId, scope.userId), isNull(annotations.deletedAt), this.bookScope(scope, annotations.bookId))!,
        ),
        hop(
          'journal_days',
          sql`${bookJournalEntries.createdAt}`,
          sql`${bookJournalEntries} join ${books} on ${books.id} = ${bookJournalEntries.bookId}`,
          and(eq(bookJournalEntries.userId, scope.userId), isNull(bookJournalEntries.deletedAt), this.bookScope(scope, bookJournalEntries.bookId))!,
        ),
      );
      const read = (day: SQL, extra?: SQL) => sql`
        select ${day} as day from ${readingAttempts} left join ${books} on ${books.id} = ${readingAttempts.bookId}
        where ${and(sql`${day} is not null`, past(day), extra, this.readScope(scope))}`;
      sources.push(
        sql`select (moment at time zone ${zone})::date from highlight_days`,
        sql`select (moment at time zone ${zone})::date from journal_days`,
        read(sql`${readingAttempts.startedOn}`),
        read(sql`${readingAttempts.endedOn}`, sql`${readingAttempts.outcome} is not null`),
      );
    }
    if (scope.achievements) {
      const day = this.dayOf(userAchievements.awardedAt, scope.timeZone);
      sources.push(sql`select ${day} from ${userAchievements} where ${and(eq(userAchievements.userId, scope.userId), past(day))}`);
    }
    if (scope.removed) {
      sources.push(sql`(
        select ${userReadingDailyStats.day} from ${userReadingDailyStats}
        where ${and(this.statsScope(scope.userId, scope.libraryIds), past(sql`${userReadingDailyStats.day}`))}
        group by ${userReadingDailyStats.day} having sum(${userReadingDailyStats.readingSeconds}) >= ${REMOVED_SECONDS_MIN}
        order by ${userReadingDailyStats.day} ${direction} limit ${limit}
      )`);
    }

    const result = await this.db.execute<{ day: string }>(sql`
      with recursive ${sql.join(hops, sql`, `)}
      select distinct day::text as day from (${sql.join(sources, sql` union all `)}) found
      order by day ${direction} limit ${limit}
    `);
    return result.rows.map((row) => row.day);
  }

  /** Everything recorded in a range of days, ready to be laid out as days. */
  async loadRange(scope: TimelineScope, range: TimelineRange): Promise<TimelineRows> {
    const [sessions, reads, highlights, journal, awards] = await Promise.all([
      this.findSessions(scope, range),
      scope.notes ? this.findReads(scope, range) : [],
      scope.notes ? this.findHighlights(scope, range) : [],
      scope.notes ? this.findJournal(scope, range) : [],
      scope.achievements ? this.findAchievements(scope, range) : [],
    ]);
    const parts = sessions.flatMap((row) => sessionParts(row, scope.timeZone).map(({ day, part }) => ({ day, seconds: part.secondsOnDay })));
    const removedSeconds = scope.removed ? await this.findRemovedSeconds(scope, range, secondsByDay(parts)) : new Map<string, number>();
    return { sessions, reads, highlights, journal, achievements: awards, removedSeconds };
  }

  private instants(range: TimelineRange, timeZone: string): { start: Date | null; end: Date | null } {
    return {
      start: range.from === null ? null : toTimeZoneStartOfDay(range.from, timeZone),
      end: range.to === null ? null : toTimeZoneStartOfDay(addDateKeyDays(range.to, 1), timeZone),
    };
  }

  private async findSessions(scope: TimelineScope, range: TimelineRange, only?: SQL): Promise<TimelineSessionRow[]> {
    const { start, end } = this.instants(range, scope.timeZone);
    const earliest = range.from === null ? null : toTimeZoneStartOfDay(addDateKeyDays(range.from, -SESSION_LOOKBACK_DAYS), scope.timeZone);
    const rows = await this.db
      .select({
        id: readingSessions.id,
        bookId: readingSessions.bookId,
        workKey: this.sessionWorkKey,
        format: sql<string | null>`nullif(upper(${readingSessionFormatSql()}), '')`,
        source: readingSessions.source,
        sessionType: sql<ReadingSessionType>`${readingSessions.sessionType}`,
        startedAt: readingSessions.startedAt,
        endedAt: readingSessions.endedAt,
        durationSeconds: readingSessions.durationSeconds,
        progressDelta: readingSessions.progressDelta,
        endProgress: readingSessions.endProgress,
      })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
      .leftJoin(bookLinks, eq(bookLinks.bookId, readingSessions.bookId))
      .where(
        and(
          this.sessionScope(scope),
          only,
          earliest
            ? or(
                gte(readingSessions.startedAt, earliest),
                sql`${readingSessions.endedAt} - ${readingSessions.startedAt} > make_interval(days => ${SESSION_LOOKBACK_DAYS})`,
              )
            : undefined,
          start ? gt(readingSessions.endedAt, start) : undefined,
          end ? lt(readingSessions.startedAt, end) : undefined,
        ),
      )
      .orderBy(readingSessions.startedAt, readingSessions.id);
    return rows.map((row) => ({ ...row, source: row.source ?? 'unknown' }));
  }

  private async findReads(scope: TimelineScope, range: TimelineRange): Promise<TimelineReadRow[]> {
    const within = (day: SQL) =>
      and(
        sql`${day} is not null`,
        range.from ? sql`${day} >= ${range.from}::date` : undefined,
        range.to ? sql`${day} <= ${range.to}::date` : undefined,
      )!;
    // Reads are counted per title, linked editions together, in the order History numbers them.
    const result = await this.db.execute<Row>(sql`
      with titled as (
        select ra.id, ra.book_id, ra.outcome, ra.started_on, ra.ended_on, coalesce(${workKeySql(sql`ra.book_id`)}, 'r' || ra.id) as work_key
        from ${readingAttempts} ra where ra.user_id = ${scope.userId} and ra.deleted_at is null
      ),
      numbered as (
        select id, work_key,
          count(*) filter (where outcome = 'completed') over (
            partition by work_key order by coalesce(started_on, ended_on) nulls first, id rows between unbounded preceding and 1 preceding
          ) as earlier_reads,
          outcome = 'completed' and row_number() over (
            partition by coalesce(book_id, -id), outcome = 'completed' order by ended_on desc nulls last, id desc
          ) = 1 as latest_completed
        from titled
      )
      select ${readingAttempts.id} as id, ${readingAttempts.bookId} as book_id, numbered.work_key,
        coalesce((select ${bookMetadata.title} from ${bookMetadata} where ${bookMetadata.bookId} = ${readingAttempts.bookId}), ${readingAttempts.bookTitleSnapshot}) as title,
        ${readingAttempts.startedOn}::text as started_on, ${readingAttempts.endedOn}::text as ended_on, ${readingAttempts.outcome} as outcome,
        coalesce(${readingAttempts.ratingExact}, ${readingAttempts.rating}, case when numbered.latest_completed then (
          select coalesce(${userBookRatings.ratingExact}, ${userBookRatings.rating}) from ${userBookRatings}
          where ${userBookRatings.userId} = ${scope.userId} and ${userBookRatings.bookId} = ${readingAttempts.bookId}
        ) end) as rating,
        numbered.earlier_reads
      from ${readingAttempts}
      join numbered on numbered.id = ${readingAttempts.id}
      left join ${books} on ${books.id} = ${readingAttempts.bookId}
      where (
        ${within(sql`${readingAttempts.startedOn}`)}
        or (${readingAttempts.outcome} is not null and ${within(sql`${readingAttempts.endedOn}`)})
      ) and ${this.readScope(scope)}
      order by ${readingAttempts.id}
    `);
    return result.rows.map((row) => ({
      attemptId: num(row.id),
      bookId: numOrNull(row.book_id),
      workKey: String(row.work_key),
      title: text(row.title),
      startedOn: text(row.started_on),
      endedOn: text(row.ended_on),
      outcome: row.outcome as TimelineReadRow['outcome'],
      rating: numOrNull(row.rating),
      earlierReads: num(row.earlier_reads),
    }));
  }

  private async findHighlights(scope: TimelineScope, range: TimelineRange): Promise<TimelineHighlightRow[]> {
    const { start, end } = this.instants(range, scope.timeZone);
    const day = this.dayOf(this.markedAt, scope.timeZone);
    const result = await this.db.execute<Row>(sql`
      select marked.*, ${workKeySql(sql`marked.book_id`)} as work_key from (
        select ${annotations.id} as id, ${annotations.bookId} as book_id, ${day}::text as day,
          left(${annotations.text}, ${HIGHLIGHT_TEXT_LENGTH}) as body, left(${annotations.note}, ${HIGHLIGHT_NOTE_LENGTH}) as note,
          ${annotations.color} as color, ${this.markedAt} as created_at,
          row_number() over (partition by ${annotations.bookId}, ${day} order by ${this.markedAt}, ${annotations.id}) as position,
          count(*) over (partition by ${annotations.bookId}, ${day}) as book_day_count
        from ${annotations} join ${books} on ${books.id} = ${annotations.bookId}
        where ${and(
          eq(annotations.userId, scope.userId),
          isNull(annotations.deletedAt),
          start ? sql`${this.markedAt} >= ${start.toISOString()}::timestamptz` : undefined,
          end ? sql`${this.markedAt} < ${end.toISOString()}::timestamptz` : undefined,
          this.bookScope(scope, annotations.bookId),
        )}
      ) marked where marked.position <= ${HIGHLIGHTS_PER_BOOK_DAY}
      order by marked.created_at, marked.id
    `);
    return result.rows.map((row) => ({
      id: num(row.id),
      bookId: num(row.book_id),
      workKey: String(row.work_key),
      day: String(row.day),
      text: String(row.body),
      note: text(row.note),
      color: String(row.color),
      createdAt: iso(row.created_at),
      bookDayCount: num(row.book_day_count),
    }));
  }

  private async findJournal(scope: TimelineScope, range: TimelineRange): Promise<TimelineRows['journal']> {
    const { start, end } = this.instants(range, scope.timeZone);
    const day = this.dayOf(bookJournalEntries.createdAt, scope.timeZone);
    const result = await this.db.execute<Row>(sql`
      select * from (
        select ${bookJournalEntries.id} as id, ${bookJournalEntries.bookId} as book_id, ${day}::text as day,
          left(${bookJournalEntries.body}, ${JOURNAL_TEXT_LENGTH}) as body, ${bookJournalEntries.createdAt} as created_at,
          row_number() over (partition by ${day} order by ${bookJournalEntries.createdAt}, ${bookJournalEntries.id}) as position
        from ${bookJournalEntries} join ${books} on ${books.id} = ${bookJournalEntries.bookId}
        where ${and(
          eq(bookJournalEntries.userId, scope.userId),
          isNull(bookJournalEntries.deletedAt),
          start ? sql`${bookJournalEntries.createdAt} >= ${start.toISOString()}::timestamptz` : undefined,
          end ? sql`${bookJournalEntries.createdAt} < ${end.toISOString()}::timestamptz` : undefined,
          this.bookScope(scope, bookJournalEntries.bookId),
        )}
      ) written where written.position <= ${JOURNAL_PER_DAY}
      order by written.created_at, written.id
    `);
    return result.rows.map((row) => ({
      id: num(row.id),
      bookId: num(row.book_id),
      day: String(row.day),
      body: String(row.body),
      createdAt: iso(row.created_at),
    }));
  }

  private async findAchievements(scope: TimelineScope, range: TimelineRange): Promise<TimelineRows['achievements']> {
    const { start, end } = this.instants(range, scope.timeZone);
    const rows = await this.db
      .select({
        key: achievements.key,
        name: achievements.name,
        description: achievements.description,
        iconName: achievements.iconName,
        awardedAt: userAchievements.awardedAt,
        day: sql<string>`${this.dayOf(userAchievements.awardedAt, scope.timeZone)}::text`,
      })
      .from(userAchievements)
      .innerJoin(achievements, eq(achievements.key, userAchievements.achievementKey))
      .where(
        and(
          eq(userAchievements.userId, scope.userId),
          start ? gte(userAchievements.awardedAt, start) : undefined,
          end ? lt(userAchievements.awardedAt, end) : undefined,
        ),
      )
      .orderBy(userAchievements.awardedAt, achievements.sortOrder);
    return rows.map((row) => ({ ...row, awardedAt: row.awardedAt.toISOString() }));
  }

  /**
   * Seconds the daily totals hold beyond `sessionSeconds`, by day: what a removed book leaves behind.
   *
   * Moving a book to another library moves its sessions but not the time already counted for the old one,
   * so where only some libraries are shown the time also has to be missing from all of them together.
   */
  async findRemovedSeconds(scope: TimelineScope, range: TimelineRange, sessionSeconds: ReadonlyMap<string, number>): Promise<Map<string, number>> {
    const here = unexplained(await this.findStatsSeconds(scope.userId, scope.libraryIds, range), sessionSeconds);
    if (scope.libraryIds === null || here.size === 0) return here;
    const days = [...here.keys()].sort();
    const checked = { from: days[0]!, to: days.at(-1)! };
    const [stats, sessions] = await Promise.all([
      this.findStatsSeconds(scope.userId, null, checked),
      this.findDaySeconds({ ...scope, libraryIds: null }, checked),
    ]);
    const anywhere = unexplained(stats, secondsByDay(sessions));
    return new Map([...here].flatMap(([day, seconds]) => (anywhere.has(day) ? [[day, Math.min(seconds, anywhere.get(day)!)] as const] : [])));
  }

  private async findStatsSeconds(userId: number, libraryIds: number[] | null, range: TimelineRange): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ day: userReadingDailyStats.day, seconds: sql<number>`sum(${userReadingDailyStats.readingSeconds})::int` })
      .from(userReadingDailyStats)
      .where(
        and(
          this.statsScope(userId, libraryIds),
          range.from ? gte(userReadingDailyStats.day, range.from) : undefined,
          range.to ? lte(userReadingDailyStats.day, range.to) : undefined,
        ),
      )
      .groupBy(userReadingDailyStats.day);
    return new Map(rows.map((row) => [row.day, row.seconds]));
  }

  /** The sessions that began in the range and stay inside one day, for the database to add up. */
  private wholeSessions(scope: TimelineScope, range: TimelineRange): SQL {
    const { start, end } = this.instants(range, scope.timeZone);
    return and(
      this.sessionScope(scope),
      this.staysInDay(scope),
      start ? gte(readingSessions.startedAt, start) : undefined,
      end ? lt(readingSessions.startedAt, end) : undefined,
    )!;
  }

  /** A session never ends before it starts, so this is "on the same day": the planner takes an equality of two expressions to be rare. */
  private staysInDay(scope: TimelineScope): SQL {
    return sql`${this.dayOf(readingSessions.startedAt, scope.timeZone)} >= ${this.dayOf(readingSessions.endedAt, scope.timeZone)}`;
  }

  /** The few sessions that cross midnight, split the way the daily totals split them. */
  private async findCrossingParts(scope: TimelineScope, range: TimelineRange): Promise<{ day: string; seconds: number; row: TimelineSessionRow }[]> {
    const rows = await this.findSessions(scope, range, sql`not (${this.staysInDay(scope)})`);
    return rows.flatMap((row) =>
      sessionParts(row, scope.timeZone)
        .filter(({ day }) => (range.from === null || day >= range.from) && (range.to === null || day <= range.to))
        .map(({ day, part }) => ({ day, seconds: part.secondsOnDay, row })),
    );
  }

  private async findDaySeconds(scope: TimelineScope, range: TimelineRange): Promise<{ day: string; seconds: number }[]> {
    const [whole, crossing] = await Promise.all([
      this.db
        .select({
          day: sql<string>`${this.dayOf(readingSessions.startedAt, scope.timeZone)}`,
          seconds: sql<number>`sum(${readingSessions.durationSeconds})::int`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .where(this.wholeSessions(scope, range))
        .groupBy(sql`1`),
      this.findCrossingParts(scope, range),
    ]);
    return [...whole, ...crossing];
  }

  /** Reading time per day, edition, medium and device. */
  async findCalendarGroups(scope: TimelineScope, range: TimelineRange): Promise<TimelineCalendarGroup[]> {
    const [whole, crossing] = await Promise.all([
      this.db
        .select({
          day: sql<string>`${this.dayOf(readingSessions.startedAt, scope.timeZone)}`,
          bookId: readingSessions.bookId,
          listening: sql<boolean>`${readingSessions.sessionType} <> 'read'`,
          source: readingSessions.source,
          workKey: this.sessionWorkKey,
          seconds: sql<number>`sum(${readingSessions.durationSeconds})::int`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .leftJoin(bookLinks, eq(bookLinks.bookId, readingSessions.bookId))
        .where(this.wholeSessions(scope, range))
        .groupBy(sql`1, 2, 3, 4, 5`),
      this.findCrossingParts(scope, range),
    ]);
    return [
      ...whole.map(({ listening, source, ...row }): TimelineCalendarGroup => ({
        ...row,
        medium: listening ? 'listening' : 'reading',
        device: source ?? 'unknown',
      })),
      ...crossing.map(({ day, seconds, row }): TimelineCalendarGroup => ({
        day,
        bookId: row.bookId,
        workKey: row.workKey,
        medium: mediumOf(row.sessionType),
        device: row.source,
        seconds,
      })),
    ];
  }

  /** How many milestones, highlights, journal entries and achievements each day holds. */
  async findCalendarNotes(scope: TimelineScope): Promise<TimelineCalendarNote[]> {
    const sources: SQL[] = [];
    if (scope.notes) {
      const read = (kind: string, day: SQL, where: SQL) => sql`
        select ${kind}::text as kind, ${day} as day from ${readingAttempts} left join ${books} on ${books.id} = ${readingAttempts.bookId}
        where ${and(sql`${day} is not null`, where, this.readScope(scope))}`;
      sources.push(
        read(
          'started',
          sql`${readingAttempts.startedOn}`,
          sql`(${readingAttempts.outcome} is null or ${readingAttempts.endedOn} is distinct from ${readingAttempts.startedOn})`,
        ),
        read('completed', sql`${readingAttempts.endedOn}`, sql`${readingAttempts.outcome} = 'completed'`),
        read('stopped', sql`${readingAttempts.endedOn}`, sql`${readingAttempts.outcome} in ('skimmed', 'abandoned')`),
        sql`select 'highlight', ${this.dayOf(this.markedAt, scope.timeZone)} from ${annotations} join ${books} on ${books.id} = ${annotations.bookId}
          where ${and(eq(annotations.userId, scope.userId), isNull(annotations.deletedAt), this.bookScope(scope, annotations.bookId))}`,
        sql`select 'journal', ${this.dayOf(bookJournalEntries.createdAt, scope.timeZone)} from ${bookJournalEntries} join ${books} on ${books.id} = ${bookJournalEntries.bookId}
          where ${and(eq(bookJournalEntries.userId, scope.userId), isNull(bookJournalEntries.deletedAt), this.bookScope(scope, bookJournalEntries.bookId))}`,
      );
    }
    if (scope.achievements) {
      sources.push(
        sql`select 'achievement', ${this.dayOf(userAchievements.awardedAt, scope.timeZone)} from ${userAchievements} where ${eq(userAchievements.userId, scope.userId)}`,
      );
    }
    if (sources.length === 0) return [];
    const result = await this.db.execute<{ kind: TimelineCalendarNote['kind']; day: string; count: number }>(sql`
      select kind, day::text as day, count(*)::int as count from (${sql.join(sources, sql` union all `)}) noted group by 1, 2
    `);
    return result.rows.map((row) => ({ kind: row.kind, day: row.day, count: num(row.count) }));
  }

  async findBooks(bookIds: number[]): Promise<ReadingTimelineBook[]> {
    if (bookIds.length === 0) return [];
    const rows = await this.db
      .select({
        id: books.id,
        title: bookMetadata.title,
        authors: sql<string[]>`coalesce((
          select json_agg(${authors.name} order by ${bookAuthors.displayOrder}) from ${bookAuthors}
          join ${authors} on ${authors.id} = ${bookAuthors.authorId} where ${bookAuthors.bookId} = ${books.id}
        ), '[]'::json)`,
        coverSource: bookMetadata.coverSource,
        updatedAt: bookMetadata.updatedAt,
        libraryId: books.libraryId,
        libraryName: libraries.name,
        pageCount: bookMetadata.pageCount,
      })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(inArray(books.id, bookIds));
    return rows.map(({ coverSource, updatedAt, ...row }) => ({
      ...row,
      hasCover: coverSource != null,
      coverVersion: updatedAt?.toISOString() ?? null,
    }));
  }
}
