import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { BookIssue, IssueDateScope, IssueYear, SeriesVolumeStatus } from '@bookorbit/types';
import { toBookIssue } from '../../common/utils/published-date-precision.utils';
import { DB } from '../../db';
import { LINK_FOLDED_BY_PREFERENCE_SQL, linkMembersCte } from '../../db/link-collapse-sql';
import * as schema from '../../db/schema';
import { bookFiles, bookMetadata, books, bookSeries, bookSeriesMemberships, libraries, readingProgress, userBookStatus } from '../../db/schema';
import { magazineIssueOrderBy } from './utils/issue-order-sql';
import { NATURAL_PATH_ORDER_SQL } from './utils/natural-path-order-sql';

type Db = NodePgDatabase<typeof schema>;

/** Covers a magazine's row or card can draw, as many as a book series offers. */
const NEWEST_ISSUES = 9;

type NewestIssue = { bookId: number; hasCover: boolean };

type IssueStatus = Exclude<SeriesVolumeStatus, 'missing'>;

const STATUS_BY_CODE: Record<string, IssueStatus> = { r: 'read', g: 'reading', u: 'unread' };

export type IssueRow = {
  bookId: number;
  title: string | null;
  issue: BookIssue;
  status: IssueStatus;
  progress: number | null;
  hasCover: boolean;
};

/** A year's issues oldest first, then those with only a year. Undated issues make up their own group. */
export type IssueGroupRow = {
  year: number | null;
  bookIds: number[];
  statuses: IssueStatus[];
  hasCover: boolean[];
  preciseDateCount: number;
  specialCount: number;
};

export type IssueFileRow = {
  bookId: number;
  relPath: string | null;
  title: string | null;
  hasCover: boolean;
  lockedFields: string[];
  issue: BookIssue;
};

/** The columns a `BookIssue` is read from, for an issue of the joined membership. */
const ISSUE_COLUMNS = {
  publishedDate: bookMetadata.publishedDate,
  publishedYear: bookMetadata.publishedYear,
  publishedDatePrecision: bookMetadata.publishedDatePrecision,
  issueEndDate: bookMetadata.issueEndDate,
  issueNumberEnd: bookMetadata.issueNumberEnd,
  issueLabel: bookMetadata.issueLabel,
  issueSpecial: bookMetadata.issueSpecial,
  seriesIndex: bookSeriesMemberships.seriesIndex,
  seriesVolumeIndex: bookSeriesMemberships.seriesVolumeIndex,
};

/** Issues of a year, or the undated ones. A range, so the date index answers it. */
export function issueYearFilter(orderDate: SQL | typeof bookSeriesMemberships.seriesOrderDate, year: IssueYear): SQL {
  if (year === 'none') return sql`${orderDate} IS NULL`;
  return sql`${orderDate} >= make_date(${year}::int, 1, 1) AND ${orderDate} < make_date(${year}::int + 1, 1, 1)`;
}

/**
 * Reads of magazines. A daily paper can hold tens of thousands of issues, so nothing here returns
 * all of them as rows: lists ask for a page, rows of a page for their newest few, and the years of
 * one magazine come back as one row each.
 */
@Injectable()
export class MagazineRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findKind(seriesId: number) {
    const [row] = await this.db
      .select({ name: bookSeries.name, kind: bookSeries.kind, naming: bookSeries.issueNaming })
      .from(bookSeries)
      .where(eq(bookSeries.id, seriesId))
      .limit(1);
    return row ?? null;
  }

  /** The newest issues of each magazine, newest first. One without any date offers its highest numbers. */
  async findNewestIssues(seriesIds: readonly number[], visible: SQL): Promise<Map<number, NewestIssue[]>> {
    const newest = new Map<number, NewestIssue[]>();
    await this.collectNewest(newest, seriesIds, visible, true);
    const undated = seriesIds.filter((seriesId) => !newest.has(seriesId));
    if (undated.length > 0) await this.collectNewest(newest, undated, visible, false);
    return newest;
  }

  /** The newest covers of each magazine, `newest` being its newest issues: an issue without one gives way to an older one. */
  async findNewestCovers(newest: ReadonlyMap<number, NewestIssue[]>, visible: SQL): Promise<Map<number, number[]>> {
    const uncovered = [...newest].flatMap(([seriesId, issues]) => (issues.some((issue) => !issue.hasCover) ? [seriesId] : []));
    const covered = uncovered.length === 0 ? null : await this.findNewestIssues(uncovered, and(visible, isNotNull(bookMetadata.coverSource))!);
    return new Map(
      [...newest].map(([seriesId, issues]) => [
        seriesId,
        (uncovered.includes(seriesId) ? (covered?.get(seriesId) ?? []) : issues).map((issue) => issue.bookId),
      ]),
    );
  }

  private async collectNewest(into: Map<number, NewestIssue[]>, seriesIds: readonly number[], visible: SQL, dated: boolean): Promise<void> {
    if (seriesIds.length === 0) return;
    const m = bookSeriesMemberships;
    const newestFirst = sql.join([...magazineIssueOrderBy(m, 'DESC'), dated ? desc(books.id) : asc(books.id)], sql`, `);
    const { rows } = await this.db.execute<{ series_id: number; book_id: number; has_cover: boolean }>(sql`
      SELECT wanted.series_id, newest.book_id, newest.has_cover
      FROM unnest(${sql`ARRAY[${sql.join(
        seriesIds.map((id) => sql`${id}::int`),
        sql`, `,
      )}]`}) AS wanted(series_id)
      CROSS JOIN LATERAL (
        SELECT ${books.id} AS book_id, ${bookMetadata.coverSource} IS NOT NULL AS has_cover,
          row_number() OVER (ORDER BY ${newestFirst}) AS position
        FROM ${m}
        INNER JOIN ${books} ON ${books.id} = ${m.bookId}
        INNER JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
        WHERE ${m.seriesId} = wanted.series_id AND ${m.seriesOrderDate} IS ${sql.raw(dated ? 'NOT NULL' : 'NULL')} AND ${visible}
        ORDER BY ${newestFirst}
        LIMIT ${NEWEST_ISSUES}
      ) newest
      ORDER BY wanted.series_id, newest.position
    `);
    for (const row of rows) {
      const list = into.get(row.series_id) ?? [];
      list.push({ bookId: row.book_id, hasCover: row.has_cover });
      into.set(row.series_id, list);
    }
  }

  async findLibraryNames(seriesIds: readonly number[], visible: SQL): Promise<Map<number, string[]>> {
    if (seriesIds.length === 0) return new Map();
    const rows = await this.db
      .select({ seriesId: bookSeriesMemberships.seriesId, name: libraries.name })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(and(inArray(bookSeriesMemberships.seriesId, [...seriesIds]), visible))
      .groupBy(bookSeriesMemberships.seriesId, libraries.name)
      .orderBy(asc(libraries.name));
    const names = new Map<number, string[]>();
    for (const row of rows) names.set(row.seriesId, [...(names.get(row.seriesId) ?? []), row.name]);
    return names;
  }

  /** Named issues of the given magazines, by magazine and book id. The caller has already checked that they are visible. */
  async findIssues(seriesIds: readonly number[], bookIds: readonly number[], userId: number): Promise<Map<number, Map<number, IssueRow>>> {
    if (bookIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        ...ISSUE_COLUMNS,
        seriesId: bookSeriesMemberships.seriesId,
        bookId: books.id,
        title: bookMetadata.title,
        status: userBookStatus.status,
        progress: readingProgress.percentage,
        coverSource: bookMetadata.coverSource,
      })
      .from(books)
      .innerJoin(bookSeriesMemberships, and(eq(bookSeriesMemberships.bookId, books.id), inArray(bookSeriesMemberships.seriesId, [...seriesIds])))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(userBookStatus, and(eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)))
      .leftJoin(readingProgress, and(eq(readingProgress.bookFileId, books.primaryFileId), eq(readingProgress.userId, userId)))
      .where(inArray(books.id, [...bookIds]));
    const issues = new Map<number, Map<number, IssueRow>>();
    for (const row of rows) {
      const ofSeries = issues.get(row.seriesId) ?? new Map<number, IssueRow>();
      ofSeries.set(row.bookId, {
        bookId: row.bookId,
        title: row.title,
        issue: toBookIssue(row),
        status: row.status === 'read' || row.status === 'reading' ? row.status : 'unread',
        progress: row.progress,
        hasCover: row.coverSource !== null,
      });
      issues.set(row.seriesId, ofSeries);
    }
    return issues;
  }

  /** The issue in progress that was opened last. */
  async findReadingIssueId(seriesId: number, userId: number, visible: SQL): Promise<number | null> {
    const [row] = await this.db
      .select({ bookId: books.id })
      .from(userBookStatus)
      .innerJoin(books, eq(books.id, userBookStatus.bookId))
      .innerJoin(bookSeriesMemberships, and(eq(bookSeriesMemberships.bookId, books.id), eq(bookSeriesMemberships.seriesId, seriesId)))
      .leftJoin(readingProgress, and(eq(readingProgress.bookFileId, books.primaryFileId), eq(readingProgress.userId, userId)))
      .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'reading'), visible))
      .orderBy(sql`greatest(${readingProgress.lastReadAt}, ${userBookStatus.updatedAt}) DESC`, asc(books.id))
      .limit(1);
    return row?.bookId ?? null;
  }

  /** One row per year, oldest first, then the undated issues. With `collapseLinked`, linked editions count as one issue. */
  async findIssueGroups(params: { seriesId: number; userId: number; visible: SQL; collapseLinked: boolean }): Promise<IssueGroupRow[]> {
    const m = bookSeriesMemberships;
    const inSeries = sql`${books.id} IN (SELECT issue.book_id FROM book_series_memberships issue WHERE issue.series_id = ${params.seriesId})`;
    const members = params.collapseLinked ? linkMembersCte(and(inSeries, params.visible)!, params.userId) : sql``;
    const folded = params.collapseLinked ? sql`AND ${LINK_FOLDED_BY_PREFERENCE_SQL}` : sql``;
    const { rows } = await this.db.execute<{
      year: number | null;
      book_ids: number[];
      statuses: string;
      covers: string;
      specials: number;
      precise_dates: number;
    }>(sql`
      WITH ${members}
      issue AS (
        SELECT ${books.id} AS id,
          extract(year FROM ${m.seriesOrderDate})::int AS year,
          CASE ${userBookStatus.status} WHEN 'read' THEN 'r' WHEN 'reading' THEN 'g' ELSE 'u' END AS status,
          CASE WHEN ${bookMetadata.coverSource} IS NULL THEN '0' ELSE '1' END AS cover,
          ${bookMetadata.issueSpecial} AS special,
          ${bookMetadata.publishedDate} IS NOT NULL AS precise_date,
          row_number() OVER (ORDER BY ${sql.join(magazineIssueOrderBy(m, 'ASC'), sql`, `)}, ${books.id} ASC) AS position
        FROM ${m}
        INNER JOIN ${books} ON ${books.id} = ${m.bookId}
        INNER JOIN ${bookMetadata} ON ${bookMetadata.bookId} = ${books.id}
        LEFT JOIN ${userBookStatus} ON ${userBookStatus.bookId} = ${books.id} AND ${userBookStatus.userId} = ${params.userId}
        WHERE ${m.seriesId} = ${params.seriesId} AND ${params.visible} ${folded}
      )
      SELECT year, array_agg(id ORDER BY position) AS book_ids, string_agg(status, '' ORDER BY position) AS statuses,
        string_agg(cover, '' ORDER BY position) AS covers, (count(*) FILTER (WHERE special))::int AS specials,
        (count(*) FILTER (WHERE precise_date))::int AS precise_dates
      FROM issue
      GROUP BY year
      ORDER BY year ASC NULLS LAST
    `);
    return rows.map((row) => ({
      year: row.year,
      bookIds: row.book_ids,
      statuses: [...row.statuses].map((code) => STATUS_BY_CODE[code]!),
      hasCover: [...row.covers].map((code) => code === '1'),
      preciseDateCount: row.precise_dates,
      specialCount: row.specials,
    }));
  }

  async countIssues(seriesId: number, libraryIds: readonly number[], visible: SQL): Promise<{ all: number; undated: number }> {
    const [row] = await this.db
      .select({
        all: sql<number>`count(*)::int`,
        undated: sql<number>`(count(*) FILTER (WHERE ${bookSeriesMemberships.seriesOrderDate} IS NULL))::int`,
      })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(and(eq(bookSeriesMemberships.seriesId, seriesId), inArray(books.libraryId, [...libraryIds]), visible));
    return row ?? { all: 0, undated: 0 };
  }

  /** Book ids of undated issues in file order, up to `limit`. */
  async findUndatedIssueIds(seriesId: number, libraryIds: readonly number[], visible: SQL, limit: number): Promise<number[]> {
    const rows = await this.db
      .select({ bookId: books.id })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(
        and(
          eq(bookSeriesMemberships.seriesId, seriesId),
          isNull(bookSeriesMemberships.seriesOrderDate),
          inArray(books.libraryId, [...libraryIds]),
          visible,
        ),
      )
      .orderBy(asc(books.id))
      .limit(limit);
    return rows.map((row) => row.bookId);
  }

  /** Issues from all over the magazine, always the same ones, to see how its files are named. */
  async sampleIssueIds(seriesId: number, libraryIds: readonly number[], visible: SQL, limit: number): Promise<number[]> {
    const rows = await this.db
      .select({ bookId: books.id })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(and(eq(bookSeriesMemberships.seriesId, seriesId), inArray(books.libraryId, [...libraryIds]), visible))
      .orderBy(sql`hashint4(${books.id})`, asc(books.id))
      .limit(limit);
    return rows.map((row) => row.bookId);
  }

  /** A page of the dates window: undated issues in file order, or every issue oldest first. */
  async findIssueFiles(params: {
    seriesId: number;
    libraryIds: readonly number[];
    visible: SQL;
    scope: IssueDateScope;
    page: number;
    size: number;
  }): Promise<IssueFileRow[]> {
    const order =
      params.scope === 'undated' ? [NATURAL_PATH_ORDER_SQL, asc(books.id)] : [...magazineIssueOrderBy(bookSeriesMemberships, 'ASC'), asc(books.id)];
    const rows = await this.db
      .select({
        ...ISSUE_COLUMNS,
        bookId: books.id,
        relPath: bookFiles.relPath,
        title: bookMetadata.title,
        coverSource: bookMetadata.coverSource,
        lockedFields: bookMetadata.lockedFields,
      })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(bookFiles, eq(bookFiles.id, books.primaryFileId))
      .where(
        and(
          eq(bookSeriesMemberships.seriesId, params.seriesId),
          params.scope === 'undated' ? isNull(bookSeriesMemberships.seriesOrderDate) : undefined,
          inArray(books.libraryId, [...params.libraryIds]),
          params.visible,
        ),
      )
      .orderBy(...order)
      .limit(params.size)
      .offset(params.page * params.size);
    return rows.map((row) => ({
      bookId: row.bookId,
      relPath: row.relPath,
      title: row.title,
      hasCover: row.coverSource !== null,
      lockedFields: row.lockedFields ?? [],
      issue: toBookIssue(row),
    }));
  }

  /** Which of these books are issues of the magazine in one of the libraries, for checking an edit. */
  async findEditableIssueIds(seriesId: number, bookIds: readonly number[], libraryIds: readonly number[], visible: SQL): Promise<number[]> {
    if (bookIds.length === 0 || libraryIds.length === 0) return [];
    const rows = await this.db
      .select({ bookId: books.id })
      .from(bookSeriesMemberships)
      .innerJoin(books, eq(books.id, bookSeriesMemberships.bookId))
      .where(and(eq(bookSeriesMemberships.seriesId, seriesId), inArray(books.id, [...bookIds]), inArray(books.libraryId, [...libraryIds]), visible));
    return rows.map((row) => row.bookId);
  }
}
