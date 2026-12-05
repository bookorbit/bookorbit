import { finishedReadScope } from '../user-book-status/finished-read-scope';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, notInArray, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type {
  ContentFilterRules,
  CurrentlyReadingBook,
  CurrentlyReadingWidgetData,
  HighlightOfTheDayWidgetData,
  LibraryOverviewWidgetData,
  LongWaitWidgetData,
  NeglectedGemsWidgetData,
  ReadingStreakWidgetData,
} from '@bookorbit/types';

import { chapterProgressOf, chapterVolumePercentage, comicChapters, isComicFormat, resumeChapterFileId, type ComicChapter } from '@bookorbit/types';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import * as schema from '../../db/schema';
import {
  audiobookProgress,
  annotations,
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookMetadata,
  books,
  genres,
  libraries,
  readingProgress,
  readingAttempts,
  readingSessions,
  userBookRatings,
  userBookStatus,
  userReadingDailyStats,
} from '../../db/schema';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import { computeLongestStreak, computeStreakData, resolveResumeModes } from './dashboard-widget.calculations';
import type { ResumeModeFile } from './dashboard-widget.calculations';

type Db = NodePgDatabase<typeof schema>;

/** The reader's current month: the instant it began, its first local day, and today's local day. */
export interface ReaderMonth {
  start: Date;
  startDay: string;
  today: string;
}

/**
 * The year projection's two windows on the reader's calendar. Day keys are local dates and the
 * `*EndDay` / `nextYearStartDay` bounds are exclusive; `recentStart` is the instant
 * `recentStartDay` began where the reader is.
 */
export interface YearProjectionWindow {
  yearStartDay: string;
  nextYearStartDay: string;
  recentStartDay: string;
  recentEndDay: string;
  recentStart: Date;
}

const CURRENTLY_READING_LIMIT = 10;
const DEFAULT_VIRTUAL_PAGE_COUNT = 300;

// Highlights in PDFs that deny text extraction are stored without text; there is nothing to quote.
function hasHighlightText(): SQL {
  return sql`${annotations.text} <> ''`;
}

@Injectable()
export class DashboardWidgetRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private getContentFilterClauses(contentFilters?: ContentFilterRules) {
    return contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [];
  }

  /**
   * Books finished from `fromDay` up to, not including, `untilDay`: both are the reader's local
   * date keys, which is what `endedOn` already stores.
   *
   * Every widget that counts finished books goes through here, and Activity counts the same
   * completed attempts, so no two surfaces can disagree. The per-book status row cannot stand in
   * for it: it keeps only the latest finish, so a re-read counts once, and while a re-read is
   * under way it holds no finish at all, so that book's earlier finishes vanish from the year.
   */
  async countCompletedBooks(
    userId: number,
    accessibleLibraryIds: number[],
    fromDay: string,
    untilDay: string,
    contentFilters?: ContentFilterRules,
  ): Promise<number> {
    if (accessibleLibraryIds.length === 0) return 0;

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(readingAttempts)
      .leftJoin(books, eq(books.id, readingAttempts.bookId))
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
          isNotNull(readingAttempts.endedOn),
          gte(readingAttempts.endedOn, fromDay),
          lt(readingAttempts.endedOn, untilDay),
          finishedReadScope(accessibleLibraryIds, cfClauses),
        ),
      );
    return row?.count ?? 0;
  }

  /** Books with a completed attempt ending between two local days, most recently finished first. */
  async getRecentlyFinishedBookIds(
    userId: number,
    accessibleLibraryIds: number[],
    fromDay: string,
    untilDay: string,
    limit: number,
    contentFilters?: ContentFilterRules,
  ): Promise<number[]> {
    const rows = await this.getRecentlyFinishedBooks(userId, accessibleLibraryIds, fromDay, untilDay, limit, contentFilters);
    return rows.map((row) => row.bookId);
  }

  /** The same books with the local day each was last finished. */
  async getRecentlyFinishedBooks(
    userId: number,
    accessibleLibraryIds: number[],
    fromDay: string,
    untilDay: string,
    limit: number,
    contentFilters?: ContentFilterRules,
  ): Promise<Array<{ bookId: number; finishedOn: string }>> {
    if (accessibleLibraryIds.length === 0) return [];

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const rows = await this.db
      .select({ bookId: readingAttempts.bookId, finishedOn: sql<string>`max(${readingAttempts.endedOn})` })
      .from(readingAttempts)
      .innerJoin(books, eq(books.id, readingAttempts.bookId))
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
          isNotNull(readingAttempts.endedOn),
          gte(readingAttempts.endedOn, fromDay),
          lt(readingAttempts.endedOn, untilDay),
          inArray(books.libraryId, accessibleLibraryIds),
          ...cfClauses,
        ),
      )
      .groupBy(readingAttempts.bookId)
      .orderBy(desc(sql`max(${readingAttempts.endedOn})`), desc(sql`max(${readingAttempts.id})`))
      .limit(limit);
    return rows.flatMap((row) => (row.bookId === null ? [] : [{ bookId: row.bookId, finishedOn: String(row.finishedOn) }]));
  }

  async getCurrentlyReadingBooks(
    userId: number,
    accessibleLibraryIds: number[],
    contentFilters?: ContentFilterRules,
  ): Promise<CurrentlyReadingWidgetData> {
    if (accessibleLibraryIds.length === 0) return { books: [] };

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const mergedProgress = sql<number>`
      coalesce(
        (
          case
            when ${readingProgress.lastReadAt} is not null
              and (${audiobookProgress.updatedAt} is null or ${readingProgress.lastReadAt} >= ${audiobookProgress.updatedAt})
              then ${readingProgress.percentage}
            else ${audiobookProgress.percentage}
          end
        ),
        ${readingProgress.percentage},
        ${audiobookProgress.percentage},
        0
      )
    `;
    const mergedLastReadAt = sql<Date | null>`coalesce(${readingProgress.lastReadAt}, ${audiobookProgress.updatedAt})`;

    const rows = await this.db
      .select({
        bookId: books.id,
        title: bookMetadata.title,
        progress: mergedProgress,
        coverSource: bookMetadata.coverSource,
        lastReadAt: mergedLastReadAt,
        fileId: bookFiles.id,
        fileFormat: bookFiles.format,
        primaryFileId: books.primaryFileId,
        formatPriority: libraries.formatPriority,
      })
      .from(userBookStatus)
      .innerJoin(books, eq(books.id, userBookStatus.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .leftJoin(readingProgress, and(isNotNull(bookFiles.id), eq(readingProgress.bookFileId, bookFiles.id), eq(readingProgress.userId, userId)))
      .leftJoin(audiobookProgress, and(eq(audiobookProgress.bookId, books.id), eq(audiobookProgress.userId, userId)))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          inArray(userBookStatus.status, ['reading', 'rereading']),
          inArray(books.libraryId, accessibleLibraryIds),
          ...cfClauses,
        ),
      )
      // Read last across every file, not the primary alone: a volume kept as one archive per chapter
      // is read on in its later chapters, which the primary file's own time does not see.
      .orderBy(
        desc(
          sql`coalesce((select max(rp.last_read_at) from reading_progress rp inner join book_files bf on bf.id = rp.book_file_id where bf.book_id = ${books.id} and rp.user_id = ${userId}), ${readingProgress.lastReadAt}, ${audiobookProgress.updatedAt}, ${userBookStatus.updatedAt})`,
        ),
      )
      .limit(CURRENTLY_READING_LIMIT);

    if (rows.length === 0) return { books: [] };

    const bookIds = rows.map((r) => r.bookId);
    const [authorRows, fileRows] = await Promise.all([
      this.db
        .select({
          bookId: bookAuthors.bookId,
          authorName: authors.name,
        })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(inArray(bookAuthors.bookId, bookIds)),
      // Every file of these books, not just the primary one: which resume modes exist is a
      // question about the whole set, and the widget's clients would otherwise ask for each
      // book's detail to find out.
      this.db
        .select({
          bookId: bookFiles.bookId,
          id: bookFiles.id,
          absolutePath: bookFiles.absolutePath,
          format: bookFiles.format,
          mediaOverlayAvailable: bookFiles.mediaOverlayAvailable,
        })
        .from(bookFiles)
        .where(and(inArray(bookFiles.bookId, bookIds), eq(bookFiles.role, 'content')))
        .orderBy(asc(bookFiles.bookId), asc(bookFiles.sortOrder), asc(bookFiles.id)),
    ]);

    const authorsByBookId = new Map<number, string[]>();
    for (const row of authorRows) {
      const list = authorsByBookId.get(row.bookId) ?? [];
      list.push(row.authorName);
      authorsByBookId.set(row.bookId, list);
    }

    const filesByBookId = new Map<number, ResumeModeFile[]>();
    for (const row of fileRows) {
      const list = filesByBookId.get(row.bookId) ?? [];
      list.push({ id: row.id, format: row.format, mediaOverlayAvailable: row.mediaOverlayAvailable });
      filesByBookId.set(row.bookId, list);
    }

    const volumes = await this.findChapterVolumeResume(userId, fileRows);

    const result: CurrentlyReadingBook[] = rows.map((row) => {
      const volume = volumes.get(row.bookId);
      return {
        bookId: row.bookId,
        title: row.title,
        authors: authorsByBookId.get(row.bookId) ?? [],
        progress: volume?.progress ?? row.progress ?? 0,
        hasCover: row.coverSource != null,
        fileId: volume?.fileId ?? row.fileId ?? null,
        fileFormat: volume?.fileFormat ?? row.fileFormat ?? null,
        // Read opens the chapter being continued, the same file `fileId` names.
        ...resolveResumeModes(filesByBookId.get(row.bookId) ?? [], volume?.fileId ?? row.primaryFileId, row.formatPriority as string[] | null),
      };
    });

    return { books: result };
  }

  /**
   * A volume kept as one archive per chapter continues at the chapter it was left at, and its
   * progress is the whole volume's rather than its first chapter's.
   */
  private async findChapterVolumeResume(
    userId: number,
    fileRows: { bookId: number; id: number; absolutePath: string; format: string | null }[],
  ): Promise<Map<number, { progress: number; fileId: number; fileFormat: string | null }>> {
    const filesByBook = new Map<number, typeof fileRows>();
    for (const row of fileRows) {
      if (row.format === null || !isComicFormat(row.format)) continue;
      const list = filesByBook.get(row.bookId) ?? [];
      list.push(row);
      filesByBook.set(row.bookId, list);
    }
    const chaptersByBook = new Map<number, ComicChapter<(typeof fileRows)[number] & { role: string }>[]>();
    for (const [bookId, files] of filesByBook) {
      const chapters = comicChapters(files.map((file) => ({ ...file, role: 'content' })));
      if (chapters.length > 0) chaptersByBook.set(bookId, chapters);
    }
    if (chaptersByBook.size === 0) return new Map();

    const fileIds = [...chaptersByBook.values()].flat().map(({ file }) => file.id);
    const progressRows = await this.db
      .select({ bookFileId: readingProgress.bookFileId, percentage: readingProgress.percentage, lastReadAt: readingProgress.lastReadAt })
      .from(readingProgress)
      .where(and(eq(readingProgress.userId, userId), inArray(readingProgress.bookFileId, fileIds)));
    const progressByFileId = new Map(progressRows.map((row) => [row.bookFileId, row]));

    const result = new Map<number, { progress: number; fileId: number; fileFormat: string | null }>();
    for (const [bookId, chapters] of chaptersByBook) {
      const progress = chapterProgressOf(chapters, (fileId) => {
        const saved = progressByFileId.get(fileId);
        return saved ? { percentage: saved.percentage, lastReadAt: saved.lastReadAt.toISOString() } : undefined;
      });
      const resumeId = resumeChapterFileId(progress);
      const resume = chapters.find(({ file }) => file.id === resumeId)?.file;
      if (!resume) continue;
      result.set(bookId, { progress: chapterVolumePercentage(progress), fileId: resume.id, fileFormat: resume.format });
    }
    return result;
  }

  async getReadingStreak(
    userId: number,
    accessibleLibraryIds: number[],
    today: string,
    contentFilters?: ContentFilterRules,
  ): Promise<ReadingStreakWidgetData> {
    void contentFilters;
    if (accessibleLibraryIds.length === 0) {
      return { currentStreak: 0, longestStreak: 0, lastSevenDays: [false, false, false, false, false, false, false] };
    }

    const rows = await this.db
      .select({
        day: userReadingDailyStats.day,
        totalSeconds: sql<number>`sum(${userReadingDailyStats.readingSeconds})::int`,
      })
      .from(userReadingDailyStats)
      .where(and(eq(userReadingDailyStats.userId, userId), inArray(userReadingDailyStats.libraryId, accessibleLibraryIds)))
      .groupBy(userReadingDailyStats.day)
      .orderBy(desc(userReadingDailyStats.day));

    const readDays = new Set(rows.filter((r) => r.totalSeconds > 0).map((r) => r.day));
    return computeStreakData(readDays, today);
  }

  /** Reading seconds per local day from `fromDay` to `toDay`, both inclusive. */
  async getReadingSecondsByDay(
    userId: number,
    accessibleLibraryIds: number[],
    fromDay: string,
    toDay: string,
  ): Promise<Array<{ day: string; seconds: number }>> {
    if (accessibleLibraryIds.length === 0) return [];
    return this.db
      .select({
        day: userReadingDailyStats.day,
        seconds: sql<number>`sum(${userReadingDailyStats.readingSeconds})::int`,
      })
      .from(userReadingDailyStats)
      .where(
        and(
          eq(userReadingDailyStats.userId, userId),
          inArray(userReadingDailyStats.libraryId, accessibleLibraryIds),
          gte(userReadingDailyStats.day, fromDay),
          sql`${userReadingDailyStats.day} <= ${toDay}`,
        ),
      )
      .groupBy(userReadingDailyStats.day);
  }

  /**
   * The books read most between two instants, with how long, on how many local
   * days and how far they got. Callers resolve access when loading the books.
   */
  async getTopBooksReadBetween(
    userId: number,
    start: Date,
    end: Date,
    timeZone: string,
    limit: number,
  ): Promise<Array<{ bookId: number; seconds: number; days: number; endProgress: number | null; firstDay: string; lastDay: string }>> {
    const localDay = sql`(${readingSessions.startedAt} at time zone ${timeZone})::date`;
    return this.db
      .select({
        bookId: readingSessions.bookId,
        seconds: sql<number>`sum(${readingSessions.durationSeconds})::int`,
        days: sql<number>`count(distinct ${localDay})::int`,
        endProgress: sql<number | null>`max(${readingSessions.endProgress})`,
        firstDay: sql<string>`min(${localDay})::text`,
        lastDay: sql<string>`max(${localDay})::text`,
      })
      .from(readingSessions)
      .where(and(eq(readingSessions.userId, userId), gte(readingSessions.startedAt, start), lt(readingSessions.startedAt, end)))
      .groupBy(readingSessions.bookId)
      .orderBy(desc(sql`sum(${readingSessions.durationSeconds})`))
      .limit(limit);
  }

  /** `yearStart` is the instant the reader's local year began. */
  async getLibraryOverview(accessibleLibraryIds: number[], yearStart: Date, contentFilters?: ContentFilterRules): Promise<LibraryOverviewWidgetData> {
    if (accessibleLibraryIds.length === 0) {
      return { totalBooks: 0, totalAuthors: 0, totalSeries: 0, totalStorageBytes: 0, booksAddedThisYear: 0 };
    }

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const libraryFilter = inArray(books.libraryId, accessibleLibraryIds);

    const [[booksRow], [authorsRow], [seriesRow], [storageRow], [thisYearRow]] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(distinct ${books.id})::int` })
        .from(books)
        .where(and(libraryFilter, ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(distinct ${bookAuthors.authorId})::int` })
        .from(bookAuthors)
        .innerJoin(books, eq(books.id, bookAuthors.bookId))
        .where(and(libraryFilter, ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(distinct ${bookMetadata.seriesId})::int` })
        .from(bookMetadata)
        .innerJoin(books, eq(books.id, bookMetadata.bookId))
        .where(and(isNotNull(bookMetadata.seriesId), libraryFilter, ...cfClauses)),
      this.db
        .select({ total: sql<number>`coalesce(sum(${bookFiles.sizeBytes}), 0)::bigint` })
        .from(bookFiles)
        .innerJoin(books, eq(books.id, bookFiles.bookId))
        .where(and(libraryFilter, ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(books)
        .where(and(gte(books.addedAt, yearStart), libraryFilter, ...cfClauses)),
    ]);

    return {
      totalBooks: booksRow?.count ?? 0,
      totalAuthors: authorsRow?.count ?? 0,
      totalSeries: seriesRow?.count ?? 0,
      totalStorageBytes: Number(storageRow?.total ?? 0),
      booksAddedThisYear: thisYearRow?.count ?? 0,
    };
  }

  // ── Highlight of the Day ────────────────────────────────────────

  async getAnnotationCount(userId: number, accessibleLibraryIds: number[], contentFilters?: ContentFilterRules): Promise<number> {
    if (accessibleLibraryIds.length === 0) return 0;

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(annotations)
      .innerJoin(books, eq(books.id, annotations.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(
        and(
          eq(annotations.userId, userId),
          isNull(annotations.deletedAt),
          hasHighlightText(),
          inArray(books.libraryId, accessibleLibraryIds),
          ...cfClauses,
        ),
      );

    return row?.count ?? 0;
  }

  async getAnnotationByOffset(
    userId: number,
    accessibleLibraryIds: number[],
    offset: number,
    contentFilters?: ContentFilterRules,
  ): Promise<HighlightOfTheDayWidgetData | null> {
    if (accessibleLibraryIds.length === 0) return null;

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const rows = await this.db
      .select({
        text: annotations.text,
        note: annotations.note,
        bookTitle: bookMetadata.title,
        bookId: annotations.bookId,
        coverSource: bookMetadata.coverSource,
        chapterTitle: annotations.chapterTitle,
        createdAt: annotations.createdAt,
      })
      .from(annotations)
      .innerJoin(books, eq(books.id, annotations.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(
        and(
          eq(annotations.userId, userId),
          isNull(annotations.deletedAt),
          hasHighlightText(),
          inArray(books.libraryId, accessibleLibraryIds),
          ...cfClauses,
        ),
      )
      .orderBy(annotations.id)
      .limit(1)
      .offset(offset);

    const row = rows[0];
    if (!row) return null;

    return {
      text: row.text,
      note: row.note,
      bookTitle: row.bookTitle,
      bookId: row.bookId,
      hasCover: row.coverSource != null,
      chapterTitle: row.chapterTitle,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getHighlightsFromOtherBooks(
    userId: number,
    accessibleLibraryIds: number[],
    excludedBookId: number,
    limit: number,
    contentFilters?: ContentFilterRules,
  ): Promise<HighlightOfTheDayWidgetData[]> {
    if (accessibleLibraryIds.length === 0 || limit <= 0) return [];

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const rows = await this.db
      .selectDistinctOn([annotations.bookId], {
        text: annotations.text,
        note: annotations.note,
        bookTitle: bookMetadata.title,
        bookId: annotations.bookId,
        coverSource: bookMetadata.coverSource,
        chapterTitle: annotations.chapterTitle,
        createdAt: annotations.createdAt,
      })
      .from(annotations)
      .innerJoin(books, eq(books.id, annotations.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(
        and(
          eq(annotations.userId, userId),
          isNull(annotations.deletedAt),
          hasHighlightText(),
          inArray(books.libraryId, accessibleLibraryIds),
          notInArray(annotations.bookId, [excludedBookId]),
          ...cfClauses,
        ),
      )
      .orderBy(annotations.bookId, desc(annotations.id))
      .limit(limit);

    return rows.map((row) => ({
      text: row.text,
      note: row.note,
      bookTitle: row.bookTitle,
      bookId: row.bookId,
      hasCover: row.coverSource != null,
      chapterTitle: row.chapterTitle,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  // ── Monthly Challenge (raw data) ────────────────────────────────

  async getChallengePatternData(
    userId: number,
    accessibleLibraryIds: number[],
    month: ReaderMonth,
    sixMonthsAgo: Date,
    contentFilters?: ContentFilterRules,
  ): Promise<{
    avgPageCount: number;
    uniqueGenresLast6Months: number;
    staleInProgressCount: number;
    currentStreak: number;
    topAuthorBookCount: number;
    totalBooksRead: number;
    pagesThisMonth: number;
    shortBooksCompleted: number;
    newGenresRead: number;
    oldestInProgressFinished: boolean;
    maxStreakThisMonth: number;
    newAuthorsRead: number;
    pagesReadThisMonth: number;
  }> {
    if (accessibleLibraryIds.length === 0) {
      return {
        avgPageCount: 0,
        uniqueGenresLast6Months: 0,
        staleInProgressCount: 0,
        currentStreak: 0,
        topAuthorBookCount: 0,
        totalBooksRead: 0,
        pagesThisMonth: 0,
        shortBooksCompleted: 0,
        newGenresRead: 0,
        oldestInProgressFinished: false,
        maxStreakThisMonth: 0,
        newAuthorsRead: 0,
        pagesReadThisMonth: 0,
      };
    }

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const libFilter = inArray(books.libraryId, accessibleLibraryIds);
    const presentFilter = eq(books.status, 'present');

    const readWorks = sql<number>`count(distinct ${workKeySql(userBookStatus.bookId)})::int`;
    const authorCountsSubq = this.db
      .select({ c: readWorks.as('c') })
      .from(userBookStatus)
      .innerJoin(books, eq(books.id, userBookStatus.bookId))
      .innerJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
      .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), libFilter, presentFilter, ...cfClauses))
      .groupBy(bookAuthors.authorId)
      .as('author_counts');

    const [
      pagesThisMonth,
      [genreRow],
      [staleRow],
      [authorRow],
      [totalRow],
      [shortRow],
      [newGenreRow],
      [newAuthorRow],
      [finishedThisMonthRow],
      thisMonthReadDays,
    ] = await Promise.all([
      this.estimatePagesReadSince(userId, accessibleLibraryIds, month.start, month.startDay, contentFilters),
      this.db
        .select({ count: sql<number>`count(distinct ${bookGenres.genreId})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookGenres, eq(bookGenres.bookId, books.id))
        .where(
          and(
            eq(userBookStatus.userId, userId),
            inArray(userBookStatus.status, ['read', 'skimmed']),
            gte(userBookStatus.finishedAt, sixMonthsAgo),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .where(
          and(
            eq(userBookStatus.userId, userId),
            inArray(userBookStatus.status, ['reading', 'rereading']),
            lt(userBookStatus.updatedAt, sixMonthsAgo),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      this.db.select({ count: sql<number>`coalesce(max(${authorCountsSubq.c}), 0)::int` }).from(authorCountsSubq),
      this.db
        .select({ count: readWorks })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({ count: readWorks })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(
          and(
            eq(userBookStatus.userId, userId),
            inArray(userBookStatus.status, ['read', 'skimmed']),
            gte(userBookStatus.finishedAt, month.start),
            lt(bookMetadata.pageCount, 200),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      this.db
        .select({ count: sql<number>`count(distinct ${bookGenres.genreId})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookGenres, eq(bookGenres.bookId, books.id))
        .where(
          and(
            eq(userBookStatus.userId, userId),
            inArray(userBookStatus.status, ['read', 'skimmed']),
            gte(userBookStatus.finishedAt, month.start),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      this.db
        .select({ count: sql<number>`count(distinct ${bookAuthors.authorId})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
        .where(
          and(
            eq(userBookStatus.userId, userId),
            inArray(userBookStatus.status, ['read', 'skimmed']),
            gte(userBookStatus.finishedAt, month.start),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      // Any book finished this month - approximates whether the oldest in-progress book was cleared
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .where(
          and(
            eq(userBookStatus.userId, userId),
            inArray(userBookStatus.status, ['read', 'skimmed']),
            gte(userBookStatus.finishedAt, month.start),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      // Reading days within this month for max-streak computation
      this.db
        .select({ day: userReadingDailyStats.day })
        .from(userReadingDailyStats)
        .where(
          and(
            eq(userReadingDailyStats.userId, userId),
            inArray(userReadingDailyStats.libraryId, accessibleLibraryIds),
            gte(userReadingDailyStats.day, month.startDay),
            gt(userReadingDailyStats.readingSeconds, 0),
          ),
        )
        .groupBy(userReadingDailyStats.day),
    ]);

    const streakData = await this.getReadingStreak(userId, accessibleLibraryIds, month.today, contentFilters);
    const pagesReadThisMonth = pagesThisMonth.pagesRead;
    const maxStreakThisMonth = computeLongestStreak(new Set(thisMonthReadDays.map((r) => r.day)));

    return {
      avgPageCount: pagesThisMonth.avgPageCount,
      uniqueGenresLast6Months: genreRow?.count ?? 0,
      staleInProgressCount: staleRow?.count ?? 0,
      currentStreak: streakData.currentStreak,
      maxStreakThisMonth,
      topAuthorBookCount: authorRow?.count ?? 0,
      totalBooksRead: totalRow?.count ?? 0,
      pagesThisMonth: pagesReadThisMonth,
      shortBooksCompleted: shortRow?.count ?? 0,
      newGenresRead: newGenreRow?.count ?? 0,
      oldestInProgressFinished: (finishedThisMonthRow?.count ?? 0) > 0,
      newAuthorsRead: newAuthorRow?.count ?? 0,
      pagesReadThisMonth,
    };
  }

  /**
   * Pages read since `since`, the instant the reader's local day `sinceDay` began.
   *
   * Sessions record progress rather than pages, so each is scaled by its book's page count, and a
   * book without one borrows the reader's average, or a nominal 300 pages. The page counts of books
   * finished in the window and the daily progress rollup are floors for readers whose sessions are
   * sparse, such as books marked read by hand. Counting finished books alone, as the year
   * projection once did, reports no pages at all for a month of reading that finished nothing
   * with a known page count.
   */
  private async estimatePagesReadSince(
    userId: number,
    accessibleLibraryIds: number[],
    since: Date,
    sinceDay: string,
    contentFilters?: ContentFilterRules,
  ): Promise<{ pagesRead: number; avgPageCount: number }> {
    const cfClauses = this.getContentFilterClauses(contentFilters);
    const libFilter = inArray(books.libraryId, accessibleLibraryIds);
    const presentFilter = eq(books.status, 'present');

    const [[avgRow], [finishedPagesRow], [sessionPagesKnownRow], [sessionUnknownProgressRow], [dailyProgressRow]] = await Promise.all([
      this.db
        .select({ avg: sql<number>`coalesce(avg(${bookMetadata.pageCount}), 0)::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({ total: sql<number>`coalesce(sum(${bookMetadata.pageCount}), 0)::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(
          and(
            eq(userBookStatus.userId, userId),
            inArray(userBookStatus.status, ['read', 'skimmed']),
            gte(userBookStatus.finishedAt, since),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      this.db
        .select({
          total: sql<number>`floor(coalesce(sum(coalesce(${bookMetadata.pageCount}, 0) * least(greatest(coalesce(${readingSessions.progressDelta}, 0), 0), 100) / 100.0), 0))::int`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(
          and(
            eq(readingSessions.userId, userId),
            gte(readingSessions.startedAt, since),
            gt(readingSessions.progressDelta, 0),
            isNotNull(bookMetadata.pageCount),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      this.db
        .select({
          totalProgress: sql<number>`coalesce(sum(least(greatest(coalesce(${readingSessions.progressDelta}, 0), 0), 100)), 0)::float`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(
          and(
            eq(readingSessions.userId, userId),
            gte(readingSessions.startedAt, since),
            gt(readingSessions.progressDelta, 0),
            isNull(bookMetadata.pageCount),
            libFilter,
            presentFilter,
            ...cfClauses,
          ),
        ),
      this.db
        .select({
          totalProgress: sql<number>`coalesce(sum(${userReadingDailyStats.progressDelta}), 0)::float`,
        })
        .from(userReadingDailyStats)
        .where(
          and(
            eq(userReadingDailyStats.userId, userId),
            inArray(userReadingDailyStats.libraryId, accessibleLibraryIds),
            gte(userReadingDailyStats.day, sinceDay),
          ),
        ),
    ]);

    const avgPageCount = avgRow?.avg ?? 0;
    const inferredPageCount = avgPageCount > 0 ? avgPageCount : DEFAULT_VIRTUAL_PAGE_COUNT;
    const pagesFromUnknownPageCountSessions = Math.floor(((sessionUnknownProgressRow?.totalProgress ?? 0) * inferredPageCount) / 100);
    const pagesFromSessions = (sessionPagesKnownRow?.total ?? 0) + pagesFromUnknownPageCountSessions;
    const pagesFromFinishedBooks = finishedPagesRow?.total ?? 0;
    const pagesFromDailyProgress = Math.floor(((dailyProgressRow?.totalProgress ?? 0) * avgPageCount) / 100);
    return { pagesRead: Math.max(pagesFromSessions, pagesFromFinishedBooks, pagesFromDailyProgress, 0), avgPageCount };
  }

  // ── Year Projection (raw data) ─────────────────────────────────

  async getYearProjectionData(
    userId: number,
    accessibleLibraryIds: number[],
    window: YearProjectionWindow,
    contentFilters?: ContentFilterRules,
  ): Promise<{
    booksCompletedYtd: number;
    pagesReadLast30Days: number;
    hoursReadLast30Days: number;
    booksCompletedLast30Days: number;
  }> {
    if (accessibleLibraryIds.length === 0) {
      return { booksCompletedYtd: 0, pagesReadLast30Days: 0, hoursReadLast30Days: 0, booksCompletedLast30Days: 0 };
    }

    const [booksCompletedYtd, booksCompletedLast30Days, recentPages, [recentReadingRow]] = await Promise.all([
      this.countCompletedBooks(userId, accessibleLibraryIds, window.yearStartDay, window.nextYearStartDay, contentFilters),
      this.countCompletedBooks(userId, accessibleLibraryIds, window.recentStartDay, window.recentEndDay, contentFilters),
      this.estimatePagesReadSince(userId, accessibleLibraryIds, window.recentStart, window.recentStartDay, contentFilters),
      this.db
        .select({
          hours: sql<number>`coalesce(sum(${userReadingDailyStats.readingSeconds}), 0)::real / 3600`,
        })
        .from(userReadingDailyStats)
        .where(
          and(
            eq(userReadingDailyStats.userId, userId),
            inArray(userReadingDailyStats.libraryId, accessibleLibraryIds),
            gte(userReadingDailyStats.day, window.recentStartDay),
          ),
        ),
    ]);

    return {
      booksCompletedYtd,
      pagesReadLast30Days: recentPages.pagesRead,
      hoursReadLast30Days: recentReadingRow?.hours ?? 0,
      booksCompletedLast30Days,
    };
  }

  // ── Neglected Gems ──────────────────────────────────────────────

  async getNeglectedGems(
    userId: number,
    accessibleLibraryIds: number[],
    today: Date,
    contentFilters?: ContentFilterRules,
  ): Promise<NeglectedGemsWidgetData> {
    if (accessibleLibraryIds.length === 0) return { gems: [] };

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const booksAlreadyRead = this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .where(and(eq(userBookStatus.userId, userId), inArray(userBookStatus.status, ['read', 'skimmed'])))
      .as('already_read');

    const rows = await this.db
      .select({
        bookId: books.id,
        title: bookMetadata.title,
        coverSource: bookMetadata.coverSource,
        rating: userBookRatings.rating,
        addedAt: books.addedAt,
        genre: sql<
          string | null
        >`(select ${genres.name} from ${bookGenres} inner join ${genres} on ${genres.id} = ${bookGenres.genreId} where ${bookGenres.bookId} = ${books.id} limit 1)`,
      })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(userBookRatings, and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, userId)))
      .leftJoin(booksAlreadyRead, eq(booksAlreadyRead.bookId, books.id))
      .where(
        and(
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
          gte(userBookRatings.rating, 4),
          isNull(booksAlreadyRead.bookId),
          ...cfClauses,
        ),
      )
      .orderBy(books.addedAt)
      .limit(5);

    return {
      gems: rows.map((r) => ({
        bookId: r.bookId,
        title: r.title,
        hasCover: r.coverSource != null,
        rating: r.rating!,
        waitingDays: Math.floor((today.getTime() - new Date(r.addedAt).getTime()) / (1000 * 60 * 60 * 24)),
        genre: r.genre,
      })),
    };
  }

  // ── Reading DNA (raw data) ──────────────────────────────────────

  /** `timeZone` places the lookback's first day and the peak reading hour on the reader's clock. */
  async getReadingDnaData(
    userId: number,
    accessibleLibraryIds: number[],
    since: Date,
    timeZone: string,
    contentFilters?: ContentFilterRules,
  ): Promise<{
    avgPageCount: number;
    uniqueGenres: number;
    totalBooks: number;
    readingDaysRatio: number;
    peakHour: number;
    avgPagesPerHour: number | null;
  }> {
    if (accessibleLibraryIds.length === 0) {
      return { avgPageCount: 0, uniqueGenres: 0, totalBooks: 0, readingDaysRatio: 0, peakHour: 12, avgPagesPerHour: null };
    }

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const libFilter = inArray(books.libraryId, accessibleLibraryIds);
    const presentFilter = eq(books.status, 'present');
    const localStartHour = sql<number>`extract(hour from (${readingSessions.startedAt} at time zone ${timeZone}))::int`;

    const [[statsRow], [genreRow], dailyRows, [peakRow], [knownSpeedRow], [unknownSpeedRow]] = await Promise.all([
      this.db
        .select({
          avg: sql<number>`coalesce(avg(${bookMetadata.pageCount}), 0)::int`,
          total: sql<number>`count(distinct ${workKeySql(userBookStatus.bookId)})::int`,
        })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(distinct ${bookGenres.genreId})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookGenres, eq(bookGenres.bookId, books.id))
        .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({
          day: userReadingDailyStats.day,
          seconds: sql<number>`sum(${userReadingDailyStats.readingSeconds})::int`,
        })
        .from(userReadingDailyStats)
        .where(
          and(
            eq(userReadingDailyStats.userId, userId),
            inArray(userReadingDailyStats.libraryId, accessibleLibraryIds),
            gte(userReadingDailyStats.day, toDateKeyInTimeZone(since, timeZone)),
          ),
        )
        .groupBy(userReadingDailyStats.day),
      // Grouped by position: the zone is a bound parameter, and Postgres will not match the
      // select's `$n` to a repeated expression carrying a different parameter number.
      this.db
        .select({
          hour: localStartHour,
          total: sql<number>`sum(${readingSessions.durationSeconds})::int`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .where(and(eq(readingSessions.userId, userId), libFilter, presentFilter, ...cfClauses))
        .groupBy(sql`1`)
        .orderBy(desc(sql`sum(${readingSessions.durationSeconds})`))
        .limit(1),
      this.db
        .select({
          totalPages: sql<number>`coalesce(sum(${bookMetadata.pageCount} * ${readingSessions.progressDelta} / 100.0), 0)::float`,
          totalSeconds: sql<number>`coalesce(sum(${readingSessions.durationSeconds}), 0)::float`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(
          and(
            eq(readingSessions.userId, userId),
            libFilter,
            presentFilter,
            ...cfClauses,
            gte(readingSessions.startedAt, since),
            isNotNull(readingSessions.progressDelta),
            gt(readingSessions.progressDelta, 0),
            sql`${readingSessions.progressDelta} <= 100`,
            gt(readingSessions.durationSeconds, 0),
            isNotNull(bookMetadata.pageCount),
            gt(bookMetadata.pageCount, 0),
          ),
        ),
      this.db
        .select({
          totalProgress: sql<number>`coalesce(sum(${readingSessions.progressDelta}), 0)::float`,
          totalSeconds: sql<number>`coalesce(sum(${readingSessions.durationSeconds}), 0)::float`,
        })
        .from(readingSessions)
        .innerJoin(books, eq(books.id, readingSessions.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(
          and(
            eq(readingSessions.userId, userId),
            libFilter,
            presentFilter,
            ...cfClauses,
            gte(readingSessions.startedAt, since),
            isNotNull(readingSessions.progressDelta),
            gt(readingSessions.progressDelta, 0),
            sql`${readingSessions.progressDelta} <= 100`,
            gt(readingSessions.durationSeconds, 0),
            isNull(bookMetadata.pageCount),
          ),
        ),
    ]);

    const daysSinceLookback = Math.max(1, Math.ceil((Date.now() - since.getTime()) / (1000 * 60 * 60 * 24)));
    const activeDays = dailyRows.filter((r) => r.seconds > 0).length;
    const inferredPageCount = (statsRow?.avg ?? 0) > 0 ? (statsRow?.avg ?? 0) : DEFAULT_VIRTUAL_PAGE_COUNT;
    const pagesFromKnownSpeed = knownSpeedRow?.totalPages ?? 0;
    const pagesFromUnknownSpeed = ((unknownSpeedRow?.totalProgress ?? 0) * inferredPageCount) / 100;
    const speedSeconds = (knownSpeedRow?.totalSeconds ?? 0) + (unknownSpeedRow?.totalSeconds ?? 0);
    const avgPagesPerHour = speedSeconds > 0 ? (pagesFromKnownSpeed + pagesFromUnknownSpeed) / (speedSeconds / 3600) : null;

    return {
      avgPageCount: statsRow?.avg ?? 0,
      uniqueGenres: genreRow?.count ?? 0,
      totalBooks: statsRow?.total ?? 0,
      readingDaysRatio: activeDays / daysSinceLookback,
      peakHour: peakRow?.hour ?? 12,
      avgPagesPerHour,
    };
  }

  // ── The Long Wait ───────────────────────────────────────────────

  async getLongWait(
    userId: number,
    accessibleLibraryIds: number[],
    today: Date,
    contentFilters?: ContentFilterRules,
  ): Promise<LongWaitWidgetData | null> {
    if (accessibleLibraryIds.length === 0) return null;

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const booksWithProgress = this.db
      .select({ bookId: bookFiles.bookId })
      .from(readingProgress)
      .innerJoin(bookFiles, eq(bookFiles.id, readingProgress.bookFileId))
      .where(eq(readingProgress.userId, userId))
      .as('with_progress');

    const booksWithStatus = this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .where(and(eq(userBookStatus.userId, userId), notInArray(userBookStatus.status, ['unread'])))
      .as('with_status');

    const rows = await this.db
      .select({
        bookId: books.id,
        title: bookMetadata.title,
        coverSource: bookMetadata.coverSource,
        addedAt: books.addedAt,
        pageCount: bookMetadata.pageCount,
        genre: sql<
          string | null
        >`(select ${genres.name} from ${bookGenres} inner join ${genres} on ${genres.id} = ${bookGenres.genreId} where ${bookGenres.bookId} = ${books.id} limit 1)`,
        fileId: bookFiles.id,
        fileFormat: bookFiles.format,
      })
      .from(books)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .leftJoin(booksWithProgress, eq(booksWithProgress.bookId, books.id))
      .leftJoin(booksWithStatus, eq(booksWithStatus.bookId, books.id))
      .where(
        and(
          inArray(books.libraryId, accessibleLibraryIds),
          eq(books.status, 'present'),
          isNull(booksWithProgress.bookId),
          isNull(booksWithStatus.bookId),
          ...cfClauses,
        ),
      )
      .orderBy(books.addedAt)
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    return {
      bookId: row.bookId,
      title: row.title,
      hasCover: row.coverSource != null,
      addedAt: row.addedAt.toISOString(),
      waitingDays: Math.floor((today.getTime() - new Date(row.addedAt).getTime()) / (1000 * 60 * 60 * 24)),
      pageCount: row.pageCount,
      genre: row.genre,
      fileId: row.fileId ?? null,
      fileFormat: row.fileFormat ?? null,
    };
  }

  // ── Shelf Diversity Score (raw data) ────────────────────────────

  async getDiversityData(
    userId: number,
    accessibleLibraryIds: number[],
    contentFilters?: ContentFilterRules,
  ): Promise<{
    uniqueGenresRead: number;
    totalGenresInLibrary: number;
    uniqueAuthorsRead: number;
    totalBooksRead: number;
    publicationYears: number[];
    uniqueLanguages: number;
  }> {
    if (accessibleLibraryIds.length === 0) {
      return { uniqueGenresRead: 0, totalGenresInLibrary: 0, uniqueAuthorsRead: 0, totalBooksRead: 0, publicationYears: [], uniqueLanguages: 0 };
    }

    const cfClauses = this.getContentFilterClauses(contentFilters);
    const libFilter = inArray(books.libraryId, accessibleLibraryIds);
    const presentFilter = eq(books.status, 'present');
    const readFilter = and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'));

    const [[genresReadRow], [totalGenresRow], [authorsRow], [booksRow], yearRows, [langRow]] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(distinct ${bookGenres.genreId})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookGenres, eq(bookGenres.bookId, books.id))
        .where(and(readFilter, libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(distinct ${bookGenres.genreId})::int` })
        .from(bookGenres)
        .innerJoin(books, eq(books.id, bookGenres.bookId))
        .where(and(libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(distinct ${bookAuthors.authorId})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
        .where(and(readFilter, libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(distinct ${workKeySql(userBookStatus.bookId)})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .where(and(readFilter, libFilter, presentFilter, ...cfClauses)),
      this.db
        .select({ year: bookMetadata.publishedYear })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(and(readFilter, libFilter, presentFilter, isNotNull(bookMetadata.publishedYear), ...cfClauses)),
      this.db
        .select({ count: sql<number>`count(distinct ${bookMetadata.language})::int` })
        .from(userBookStatus)
        .innerJoin(books, eq(books.id, userBookStatus.bookId))
        .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(and(readFilter, libFilter, presentFilter, isNotNull(bookMetadata.language), ...cfClauses)),
    ]);

    return {
      uniqueGenresRead: genresReadRow?.count ?? 0,
      totalGenresInLibrary: totalGenresRow?.count ?? 0,
      uniqueAuthorsRead: authorsRow?.count ?? 0,
      totalBooksRead: booksRow?.count ?? 0,
      publicationYears: yearRows.map((r) => r.year!),
      uniqueLanguages: langRow?.count ?? 0,
    };
  }

  // ── Reading Rhythm (raw daily data) ─────────────────────────────

  async getReadingRhythmData(
    userId: number,
    accessibleLibraryIds: number[],
    since: string,
    contentFilters?: ContentFilterRules,
  ): Promise<{ day: string; readingSeconds: number }[]> {
    void contentFilters;
    if (accessibleLibraryIds.length === 0) return [];

    const rows = await this.db
      .select({
        day: userReadingDailyStats.day,
        readingSeconds: sql<number>`sum(${userReadingDailyStats.readingSeconds})::int`,
      })
      .from(userReadingDailyStats)
      .where(
        and(
          eq(userReadingDailyStats.userId, userId),
          inArray(userReadingDailyStats.libraryId, accessibleLibraryIds),
          gte(userReadingDailyStats.day, since),
        ),
      )
      .groupBy(userReadingDailyStats.day)
      .orderBy(userReadingDailyStats.day);

    return rows;
  }
}
