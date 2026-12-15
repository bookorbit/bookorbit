import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, exists, gt, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AUDIO_FORMAT_LIST, COMIC_FORMAT_LIST, type ContentFilterRules, type ReadStatus, type WidgetBook } from '@bookorbit/types';

import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { magazineIssue, magazineIssueColumns } from '../../common/utils/published-date-precision.utils';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import { postgresTimeZone } from '../../db/postgres-timezone';
import * as schema from '../../db/schema';
import {
  audiobookProgress,
  authSessions,
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookLinks,
  bookMetadata,
  books,
  bookSeries,
  bookSeriesMemberships,
  koboDevices,
  koreaderUsers,
  readingProgress,
  readingSessions,
  userBookRatings,
  userBookStatus,
  users,
} from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

/** The books one reader may be shown: their libraries in scope, under their content filters. */
export interface WidgetScope {
  userId: number;
  libraryIds: number[];
  contentFilters?: ContentFilterRules;
}

/** A widget's book with what the sums behind the widgets need. */
export interface WidgetBookRow {
  book: WidgetBook;
  status: ReadStatus | null;
  /** 0 to 100 in whichever of the book's formats was used last. */
  progress: number;
  lastReadAt: Date | null;
  pageCount: number | null;
  durationSeconds: number | null;
  addedAt: Date;
  rating: number | null;
  seriesName: string | null;
  seriesIndex: string | null;
}

export interface ReaderStart {
  isNew: boolean;
  hasRead: boolean;
  hasDevice: boolean;
  hasApp: boolean;
}

export interface WidgetCandidate {
  bookId: number;
  workKey: string;
}

/** Which unread books a widget may suggest, and in what order. */
export type UnreadSuggestion =
  | { kind: 'longest-wait' }
  | { kind: 'rated'; minRating: number }
  | { kind: 'short'; maxPages: number; maxAudioSeconds: number; seed: string }
  | { kind: 'new-genre'; seed: string }
  | { kind: 'new-author'; seed: string };

export interface ReadingPosition {
  bookId: number;
  fileId: number;
  absolutePath: string;
  cfi: string | null;
  /** KOReader's own place in the file, used when there is no CFI. */
  xpointer: string | null;
  lastReadAt: Date;
}

export interface WeekBookRow {
  day: string;
  bookId: number;
}

export interface AuthorCandidate {
  authorId: number;
  name: string;
  hasPhoto: boolean;
}

export interface AuthorBookRow {
  authorId: number;
  bookId: number;
  workKey: string;
  status: ReadStatus | null;
}

const OPENED_STATUSES: ReadStatus[] = ['reading', 'rereading', 'on_hold', 'read', 'skimmed', 'abandoned'];
const FINISHED_STATUSES: ReadStatus[] = ['read', 'skimmed'];
/** Fewer pages than this says the count is wrong, not that the book is short. */
const SHORTEST_BOOK_PAGES = 16;
/** Books of the chosen authors read at once; far above what one shelf of authors holds. */
const AUTHOR_BOOK_SCAN_LIMIT = 1_500;

/** The queries behind the widgets that show the reader's own books. */
@Injectable()
export class DashboardBookWidgetRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private inScope(scope: WidgetScope): SQL {
    const filters = scope.contentFilters ? buildContentFilterClauses(scope.contentFilters, this.db) : [];
    return and(inArray(books.libraryId, scope.libraryIds), eq(books.status, 'present'), ...filters)!;
  }

  /** The asked-for books still in scope, by id. */
  async getBooks(scope: WidgetScope, bookIds: readonly number[]): Promise<Map<number, WidgetBookRow>> {
    const ids = [...new Set(bookIds)];
    if (ids.length === 0 || scope.libraryIds.length === 0) return new Map();

    const [rows, authorRows, progressRows, audioRows] = await Promise.all([
      this.db
        .select({
          bookId: books.id,
          title: bookMetadata.title,
          coverSource: bookMetadata.coverSource,
          pageCount: bookMetadata.pageCount,
          durationSeconds: bookMetadata.durationSeconds,
          addedAt: books.addedAt,
          fileId: bookFiles.id,
          fileFormat: bookFiles.format,
          status: userBookStatus.status,
          rating: userBookRatings.rating,
          ...magazineIssueColumns,
        })
        .from(books)
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .leftJoin(bookSeries, eq(bookSeries.id, bookMetadata.seriesId))
        .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
        .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, scope.userId)))
        .leftJoin(userBookRatings, and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, scope.userId)))
        .where(and(inArray(books.id, ids), this.inScope(scope))),
      this.db
        .select({ bookId: bookAuthors.bookId, name: authors.name })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(inArray(bookAuthors.bookId, ids))
        .orderBy(asc(bookAuthors.bookId), asc(bookAuthors.displayOrder), asc(bookAuthors.authorId)),
      this.db
        .selectDistinctOn([bookFiles.bookId], {
          bookId: bookFiles.bookId,
          percentage: readingProgress.percentage,
          readAt: readingProgress.lastReadAt,
        })
        .from(readingProgress)
        .innerJoin(bookFiles, eq(bookFiles.id, readingProgress.bookFileId))
        .where(and(eq(readingProgress.userId, scope.userId), inArray(bookFiles.bookId, ids)))
        .orderBy(bookFiles.bookId, sql`${readingProgress.lastReadAt} desc nulls last`),
      this.db
        .select({ bookId: audiobookProgress.bookId, percentage: audiobookProgress.percentage, readAt: audiobookProgress.updatedAt })
        .from(audiobookProgress)
        .where(and(eq(audiobookProgress.userId, scope.userId), inArray(audiobookProgress.bookId, ids))),
    ]);

    const authorsByBook = new Map<number, string[]>();
    for (const row of authorRows) {
      const names = authorsByBook.get(row.bookId);
      if (names) names.push(row.name);
      else authorsByBook.set(row.bookId, [row.name]);
    }
    const latest = new Map<number, { percentage: number; readAt: Date | null }>();
    for (const row of [...progressRows, ...audioRows]) {
      const held = latest.get(row.bookId);
      if (!held || (row.readAt?.getTime() ?? 0) > (held.readAt?.getTime() ?? 0)) latest.set(row.bookId, row);
    }

    return new Map(
      rows.map((row) => {
        const progress = latest.get(row.bookId);
        return [
          row.bookId,
          {
            book: {
              bookId: row.bookId,
              title: row.title,
              authors: authorsByBook.get(row.bookId) ?? [],
              hasCover: row.coverSource !== null,
              fileId: row.fileId,
              fileFormat: row.fileFormat,
              ...magazineIssue(row),
            },
            status: row.status,
            progress: Math.min(100, Math.max(0, progress?.percentage ?? 0)),
            lastReadAt: progress?.readAt ?? null,
            pageCount: row.pageCount,
            durationSeconds: row.durationSeconds,
            addedAt: row.addedAt,
            rating: row.rating,
            seriesName: row.seriesName,
            seriesIndex: row.seriesIndex,
          },
        ];
      }),
    );
  }

  /** The audio file each book starts playing from. */
  async getAudioFiles(bookIds: readonly number[]): Promise<Map<number, { fileId: number; format: string }>> {
    if (bookIds.length === 0) return new Map();
    const rows = await this.db
      .selectDistinctOn([bookFiles.bookId], { bookId: bookFiles.bookId, fileId: bookFiles.id, format: bookFiles.format })
      .from(bookFiles)
      .where(and(inArray(bookFiles.bookId, [...bookIds]), eq(bookFiles.role, 'content'), inArray(bookFiles.format, [...AUDIO_FORMAT_LIST])))
      .orderBy(bookFiles.bookId, asc(bookFiles.sortOrder), asc(bookFiles.id));
    return new Map(rows.flatMap((row) => (row.format === null ? [] : [[row.bookId, { fileId: row.fileId, format: row.format }] as const])));
  }

  /**
   * Seconds the reader takes over a page of prose, over sessions that turned pages. Null before
   * there are any. Comics are left out: their pages are read several times as fast.
   */
  async getSecondsPerPage(scope: WidgetScope, since: Date): Promise<number | null> {
    if (scope.libraryIds.length === 0) return null;
    const [row] = await this.db
      .select({
        pace: sql<
          number | null
        >`(sum(${readingSessions.durationSeconds})::float8 / nullif(sum(${readingSessions.progressDelta} * ${bookMetadata.pageCount} / 100.0), 0))::float8`,
      })
      .from(readingSessions)
      .innerJoin(books, eq(books.id, readingSessions.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(
        and(
          eq(readingSessions.userId, scope.userId),
          eq(readingSessions.sessionType, 'read'),
          gte(readingSessions.startedAt, since),
          gte(readingSessions.progressDelta, 0.05),
          sql`${readingSessions.progressDelta} <= 60`,
          gte(bookMetadata.pageCount, SHORTEST_BOOK_PAGES),
          sql`coalesce(lower(${bookFiles.format}), '') not in ${[...COMIC_FORMAT_LIST]}`,
          inArray(books.libraryId, scope.libraryIds),
        ),
      );
    return row?.pace == null ? null : Number(row.pace);
  }

  /** The text the reader is in the middle of and read last, with their place in it. */
  async getLatestReadingPosition(scope: WidgetScope): Promise<ReadingPosition | null> {
    if (scope.libraryIds.length === 0) return null;
    const [row] = await this.db
      .select({
        bookId: books.id,
        fileId: bookFiles.id,
        absolutePath: bookFiles.absolutePath,
        cfi: readingProgress.cfi,
        xpointer: readingProgress.koreaderProgress,
        lastReadAt: sql<Date>`coalesce(${readingProgress.lastReadAt}, ${readingProgress.updatedAt})`.mapWith(readingProgress.updatedAt),
      })
      .from(readingProgress)
      .innerJoin(bookFiles, eq(bookFiles.id, readingProgress.bookFileId))
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, scope.userId)))
      .where(
        and(
          eq(readingProgress.userId, scope.userId),
          inArray(userBookStatus.status, ['reading', 'rereading']),
          inArray(bookFiles.format, ['epub', 'kepub']),
          gt(readingProgress.percentage, 0),
          lt(readingProgress.percentage, 100),
          this.inScope(scope),
        ),
      )
      .orderBy(sql`coalesce(${readingProgress.lastReadAt}, ${readingProgress.updatedAt}) desc`, desc(books.id))
      .limit(1);
    return row ?? null;
  }

  /** Books the reader has open, the one started longest ago first. */
  async getOldestOpenBookIds(scope: WidgetScope, limit: number): Promise<number[]> {
    if (scope.libraryIds.length === 0) return [];
    const rows = await this.db
      .select({ bookId: books.id })
      .from(userBookStatus)
      .innerJoin(books, eq(books.id, userBookStatus.bookId))
      .where(and(eq(userBookStatus.userId, scope.userId), inArray(userBookStatus.status, ['reading', 'rereading']), this.inScope(scope)))
      .orderBy(sql`coalesce(${userBookStatus.startedAt}, ${userBookStatus.updatedAt}) asc`, asc(books.id))
      .limit(limit);
    return rows.map((row) => row.bookId);
  }

  /**
   * Unread books to suggest. A series is only offered at its first book, a magazine never is, and a
   * book whose other edition was opened counts as opened.
   */
  async getUnreadSuggestions(scope: WidgetScope, suggestion: UnreadSuggestion, limit: number): Promise<WidgetCandidate[]> {
    if (scope.libraryIds.length === 0) return [];
    const seeded = (seed: string) => [sql`md5(${books.id}::text || ${seed}::text)`];
    const conditions: SQL[] = [];
    let order: SQL[];
    switch (suggestion.kind) {
      case 'longest-wait':
        order = [asc(books.addedAt), asc(books.id)];
        break;
      case 'rated':
        conditions.push(gte(userBookRatings.rating, suggestion.minRating));
        order = [desc(userBookRatings.rating), asc(books.addedAt), asc(books.id)];
        break;
      case 'short':
        conditions.push(
          or(
            and(
              sql`lower(${bookFiles.format}) not in ${[...AUDIO_FORMAT_LIST, ...COMIC_FORMAT_LIST]}`,
              gte(bookMetadata.pageCount, SHORTEST_BOOK_PAGES),
              lt(bookMetadata.pageCount, suggestion.maxPages),
            ),
            and(
              inArray(sql`lower(${bookFiles.format})`, [...AUDIO_FORMAT_LIST]),
              gt(bookMetadata.durationSeconds, 0),
              lt(bookMetadata.durationSeconds, suggestion.maxAudioSeconds),
            ),
          )!,
        );
        order = seeded(suggestion.seed);
        break;
      case 'new-genre':
        conditions.push(
          sql`exists (select 1 from ${bookGenres} own where own.book_id = ${books.id})`,
          sql`not exists (
            select 1 from ${bookGenres} own
            where own.book_id = ${books.id} and own.genre_id in (
              select finished.genre_id from ${bookGenres} finished
              inner join ${userBookStatus} done on done.book_id = finished.book_id
              where done.user_id = ${scope.userId} and done.status in ${FINISHED_STATUSES}
            )
          )`,
        );
        order = seeded(suggestion.seed);
        break;
      case 'new-author':
        conditions.push(
          sql`exists (select 1 from ${bookAuthors} own where own.book_id = ${books.id})`,
          sql`not exists (
            select 1 from ${bookAuthors} own
            where own.book_id = ${books.id} and own.author_id in (
              select finished.author_id from ${bookAuthors} finished
              inner join ${userBookStatus} done on done.book_id = finished.book_id
              where done.user_id = ${scope.userId} and done.status in ${OPENED_STATUSES}
            )
          )`,
        );
        order = seeded(suggestion.seed);
        break;
    }

    const rows = await this.db
      .select({ bookId: books.id, workKey: workKeySql(books.id) })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .leftJoin(bookSeries, eq(bookSeries.id, bookMetadata.seriesId))
      .leftJoin(userBookRatings, and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, scope.userId)))
      .where(
        and(
          this.inScope(scope),
          sql`${bookMetadata.coverSource} is not null`,
          sql`(${bookMetadata.seriesId} is null or (${bookSeries.kind} = 'books' and ${bookMetadata.seriesIndex} = '1'))`,
          this.neverOpened(scope.userId),
          ...conditions,
        ),
      )
      .orderBy(...order)
      .limit(limit);
    return rows.map((row) => ({ bookId: row.bookId, workKey: row.workKey ?? String(row.bookId) }));
  }

  private neverOpened(userId: number): SQL {
    return sql`not exists (
      select 1 from ${userBookStatus} opened
      where opened.book_id = ${books.id} and opened.user_id = ${userId} and opened.status in ${OPENED_STATUSES}
    ) and not exists (
      select 1 from ${readingProgress} started
      where started.book_file_id = ${books.primaryFileId} and started.user_id = ${userId} and started.percentage > 0
    ) and not exists (
      select 1 from ${bookLinks} own
      inner join ${bookLinks} other on other.group_id = own.group_id and other.book_id <> own.book_id
      inner join ${userBookStatus} opened on opened.book_id = other.book_id and opened.user_id = ${userId}
      where own.book_id = ${books.id} and opened.status in ${OPENED_STATUSES}
    )`;
  }

  /** The books read most on each local day between two instants, the longest first and each work once. */
  async getBooksReadByDay(scope: WidgetScope, start: Date, end: Date, timeZone: string, perDay: number): Promise<WeekBookRow[]> {
    if (scope.libraryIds.length === 0) return [];
    const result = await this.db.execute<{ day: string; bookId: number }>(sql`
      with sessions as (
        select
          (${readingSessions.startedAt} at time zone ${postgresTimeZone(timeZone)})::date::text as day,
          ${books.id} as book_id,
          ${workKeySql(books.id)} as work_key,
          ${readingSessions.durationSeconds} as seconds
        from ${readingSessions}
        inner join ${books} on ${books.id} = ${readingSessions.bookId}
        where ${readingSessions.userId} = ${scope.userId}
          and ${readingSessions.startedAt} >= ${start}
          and ${readingSessions.startedAt} < ${end}
          and ${this.inScope(scope)}
      ), works as (
        select day, (array_agg(book_id order by seconds desc, book_id))[1] as book_id, sum(seconds) as seconds
        from sessions
        group by day, work_key
      ), ranked as (
        select day, book_id, row_number() over (partition by day order by seconds desc, book_id) as place
        from works
      )
      select day, book_id as "bookId" from ranked where place <= ${perDay} order by day, place
    `);
    return result.rows.map((row) => ({ day: row.day, bookId: Number(row.bookId) }));
  }

  /** Series the reader has read in, one they are in the middle of first, then the latest read. Magazines are left out. */
  async getActiveSeriesIds(scope: WidgetScope, limit: number): Promise<number[]> {
    if (scope.libraryIds.length === 0) return [];
    const result = await this.db.execute<{ seriesId: number }>(sql`
      select ${bookSeriesMemberships.seriesId} as "seriesId"
      from ${userBookStatus}
      inner join ${books} on ${books.id} = ${userBookStatus.bookId}
      inner join ${bookSeriesMemberships} on ${bookSeriesMemberships.bookId} = ${books.id}
      inner join ${bookSeries} on ${bookSeries.id} = ${bookSeriesMemberships.seriesId} and ${bookSeries.kind} = 'books'
      left join lateral (
        select session.ended_at from ${readingSessions} session
        where session.user_id = ${scope.userId} and session.book_id = ${books.id}
        order by session.started_at desc
        limit 1
      ) last_session on true
      where ${userBookStatus.userId} = ${scope.userId}
        and ${userBookStatus.status} in ${OPENED_STATUSES}
        and ${this.inScope(scope)}
      group by ${bookSeriesMemberships.seriesId}
      order by
        bool_or(${userBookStatus.status} in ('reading', 'rereading')) desc,
        max(coalesce(last_session.ended_at, ${userBookStatus.finishedAt}, ${userBookStatus.updatedAt})) desc,
        ${bookSeriesMemberships.seriesId}
      limit ${limit}
    `);
    return result.rows.map((row) => Number(row.seriesId));
  }

  /** The series the reader owns the most books of. */
  async getLargestSeriesIds(scope: WidgetScope, limit: number): Promise<number[]> {
    if (scope.libraryIds.length === 0) return [];
    const owned = sql`count(distinct ${workKeySql(books.id)})`;
    const rows = await this.db
      .select({ seriesId: bookSeriesMemberships.seriesId })
      .from(bookSeriesMemberships)
      .innerJoin(bookSeries, and(eq(bookSeries.id, bookSeriesMemberships.seriesId), eq(bookSeries.kind, 'books')))
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(this.inScope(scope))
      .groupBy(bookSeriesMemberships.seriesId)
      .having(gt(owned, 1))
      .orderBy(desc(owned), asc(bookSeriesMemberships.seriesId))
      .limit(limit);
    return rows.map((row) => row.seriesId);
  }

  /** The authors the reader owns the most books by. */
  async getMostOwnedAuthors(scope: WidgetScope, limit: number): Promise<AuthorCandidate[]> {
    if (scope.libraryIds.length === 0) return [];
    return this.db
      .select({ authorId: authors.id, name: authors.name, hasPhoto: authors.hasPhoto })
      .from(bookAuthors)
      .innerJoin(books, eq(books.id, bookAuthors.bookId))
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(this.inScope(scope))
      .groupBy(authors.id)
      .orderBy(desc(sql`count(distinct ${workKeySql(books.id)})`), asc(authors.id))
      .limit(limit);
  }

  /** What the reader has done with BookOrbit so far, for an account created after `newSince`. */
  async getReaderStart(userId: number, newSince: Date): Promise<ReaderStart> {
    const mine = (table: typeof readingSessions | typeof koboDevices | typeof koreaderUsers | typeof authSessions, also?: SQL) =>
      exists(
        this.db
          .select({ one: sql`1` })
          .from(table)
          .where(and(eq(table.userId, userId), also)),
      );
    const [row] = await this.db
      .select({
        isNew: sql<boolean>`${users.createdAt} >= ${newSince} and ${users.provisioningMethod} <> 'shared'`,
        hasRead: sql<boolean>`${mine(readingSessions)}`,
        hasDevice: sql<boolean>`${or(mine(koboDevices), mine(koreaderUsers))}`,
        hasApp: sql<boolean>`${mine(authSessions, eq(authSessions.clientKind, 'native'))}`,
      })
      .from(users)
      .where(eq(users.id, userId));
    return row ?? { isNew: false, hasRead: false, hasDevice: false, hasApp: false };
  }

  /** The authors whose books the reader opened most. */
  async getMostReadAuthors(scope: WidgetScope, limit: number): Promise<AuthorCandidate[]> {
    if (scope.libraryIds.length === 0) return [];
    const opened = sql`count(distinct ${workKeySql(books.id)})`;
    return this.db
      .select({ authorId: authors.id, name: authors.name, hasPhoto: authors.hasPhoto })
      .from(userBookStatus)
      .innerJoin(books, eq(books.id, userBookStatus.bookId))
      .innerJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(and(eq(userBookStatus.userId, scope.userId), inArray(userBookStatus.status, OPENED_STATUSES), this.inScope(scope)))
      .groupBy(authors.id)
      .orderBy(desc(opened), desc(sql`max(${userBookStatus.updatedAt})`), asc(authors.id))
      .limit(limit);
  }

  /** Every book of these authors in scope, in series and then publication order. */
  async getAuthorBooks(scope: WidgetScope, authorIds: readonly number[]): Promise<AuthorBookRow[]> {
    if (scope.libraryIds.length === 0 || authorIds.length === 0) return [];
    const rows = await this.db
      .select({ authorId: bookAuthors.authorId, bookId: books.id, workKey: workKeySql(books.id), status: userBookStatus.status })
      .from(bookAuthors)
      .innerJoin(books, eq(books.id, bookAuthors.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, scope.userId)))
      .where(and(inArray(bookAuthors.authorId, [...authorIds]), this.inScope(scope)))
      .orderBy(sql`${bookMetadata.publishedYear} asc nulls last`, asc(books.id))
      .limit(AUTHOR_BOOK_SCAN_LIMIT);
    return rows.map((row) => ({ ...row, workKey: row.workKey ?? String(row.bookId) }));
  }
}
