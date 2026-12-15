import { Inject, Injectable } from '@nestjs/common';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';

import {
  METADATA_FETCH_AGES,
  METADATA_HEALTH_FIELDS,
  METADATA_HEALTH_GRADES,
  READ_SO_FAR_GROUPS,
  type MetadataFetchAge,
  type MetadataHealthField,
  type MetadataHealthGrade,
  type ReadSoFarGroup,
  type StatisticsLens,
} from '@bookorbit/types';

import { magazineIssue, magazineIssueSql, type MagazineIssueRow } from '../../common/utils/published-date-precision.utils';
import { DB } from '../../db';
import { postgresTimeZone } from '../../db/postgres-timezone';
import * as schema from '../../db/schema';
import {
  authors,
  bookAuthors,
  bookFiles,
  bookGenres,
  bookMetadata,
  bookNarrators,
  bookSeries,
  bookSeriesMemberships,
  books,
  genres,
  libraries,
  narrators,
} from '../../db/schema';
import {
  LOW_SCORE_LENS,
  addedMonthSql,
  countLens,
  formatKeySql,
  hasPageCountSql,
  isAudiobookSql,
  isBlank,
  languageSpellingSql,
  publisherKeySql,
  readGroupSql,
  scoreSql,
  type StatisticsLensContext,
} from './statistics-lens.registry';

type Db = NodePgDatabase<typeof schema>;

const primaryFile = alias(bookFiles, 'primary_file');

/**
 * The books a card counts: `where` is the reader's library and content-filter scope over `books`
 * left join `book_metadata`, exactly as the book list applies it, and `lens` is what the lens
 * conditions need. Every query below counts over that scope and nothing wider.
 */
export interface LibraryStatsScope {
  where: SQL;
  lens: StatisticsLensContext;
}

export type MissingCounts = Record<MetadataHealthField, number>;

export interface HealthLibraryRow {
  libraryId: number;
  name: string;
  total: number;
  unscored: number;
  filesMissing: number;
  missing: MissingCounts;
  grades: Record<MetadataHealthGrade, number>;
  freshness: Record<MetadataFetchAge, number>;
}

export interface LengthSummary {
  measured: number;
  p25: number | null;
  median: number | null;
  p75: number | null;
  /** The value most books fall under, which the bins are sized to cover. */
  p99: number | null;
}

/** The SQL counts of a set of lenses, in the order given. */
export type LensCounts = number[];

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function missingKey(field: MetadataHealthField): string {
  return `missing_${field}`;
}

function gradeKey(grade: MetadataHealthGrade): string {
  return `grade_${grade}`;
}

function fetchKey(age: MetadataFetchAge): string {
  return `fetched_${age}`;
}

/**
 * Library Stats card queries. Each is one aggregate pass, or a few, over the scoped books, with
 * output bounded by the card's limits or by what a library can hold few of (libraries, formats,
 * months), never by its number of books.
 */
@Injectable()
export class LibraryStatsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Ids of the scoped books, for queries that start from a relation table. */
  private scopedBookIds(scope: LibraryStatsScope): SQL {
    return sql`(select ${books.id} from ${books} left join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id} where ${scope.where})`;
  }

  async overview(scope: LibraryStatsScope, yearStart: string) {
    const [main, storage, authorCount, seriesCount] = await Promise.all([
      this.db
        .select({
          books: sql<number>`count(*)::int`,
          addedThisYear: sql<number>`count(*) filter (where (${books.addedAt} at time zone ${postgresTimeZone(scope.lens.timeZone)}) >= ${yearStart}::date)::int`,
          medianScore: sql<number | null>`percentile_cont(0.5) within group (order by ${scoreSql})`,
          lowScoreCount: countLens(LOW_SCORE_LENS, scope.lens),
          publishers: sql<number>`count(distinct ${publisherKeySql}) filter (where not ${isBlank(bookMetadata.publisher)})::int`,
        })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(scope.where),
      this.db.execute<{ bytes: string | null }>(
        sql`select coalesce(sum(${bookFiles.sizeBytes}), 0)::bigint as bytes from ${bookFiles} where ${bookFiles.bookId} in ${this.scopedBookIds(scope)}`,
      ),
      this.db.execute<{ count: number }>(
        sql`select count(distinct ${bookAuthors.authorId})::int as count from ${bookAuthors} where ${bookAuthors.bookId} in ${this.scopedBookIds(scope)}`,
      ),
      this.db.execute<{ count: number }>(
        sql`select count(distinct ${bookSeriesMemberships.seriesId})::int as count from ${bookSeriesMemberships} inner join ${bookSeries} on ${bookSeries.id} = ${bookSeriesMemberships.seriesId} and ${bookSeries.kind} = 'books' where ${bookSeriesMemberships.bookId} in ${this.scopedBookIds(scope)}`,
      ),
    ]);
    const row = main[0];
    return {
      books: toNumber(row?.books),
      addedThisYear: toNumber(row?.addedThisYear),
      medianScore: toNullableNumber(row?.medianScore),
      lowScoreCount: toNumber(row?.lowScoreCount),
      publishers: toNumber(row?.publishers),
      storageBytes: toNumber(storage.rows[0]?.bytes),
      authors: toNumber(authorCount.rows[0]?.count),
      series: toNumber(seriesCount.rows[0]?.count),
    };
  }

  /** One row per library holding books, every health count in one pass. */
  async healthByLibrary(scope: LibraryStatsScope): Promise<HealthLibraryRow[]> {
    const fields: Record<string, SQL> = {
      libraryId: sql<number>`${books.libraryId}`,
      name: sql<string>`${libraries.name}`,
      total: sql<number>`count(*)::int`,
      unscored: sql<number>`count(*) filter (where ${bookMetadata.metadataScore} is null)::int`,
      filesMissing: countLens({ kind: 'files', state: 'missing' }, scope.lens),
    };
    for (const field of METADATA_HEALTH_FIELDS) fields[missingKey(field)] = countLens({ kind: 'missing', field }, scope.lens);
    for (const { grade, low, high } of METADATA_HEALTH_GRADES) fields[gradeKey(grade)] = countLens({ kind: 'score', low, high }, scope.lens);
    for (const age of METADATA_FETCH_AGES) fields[fetchKey(age)] = countLens({ kind: 'fetched', age }, scope.lens);

    const rows = (await this.db
      .select(fields)
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(scope.where)
      .groupBy(books.libraryId, libraries.name)) as Record<string, unknown>[];

    return rows.map((row) => ({
      libraryId: toNumber(row.libraryId),
      name: typeof row.name === 'string' ? row.name : '',
      total: toNumber(row.total),
      unscored: toNumber(row.unscored),
      filesMissing: toNumber(row.filesMissing),
      missing: Object.fromEntries(METADATA_HEALTH_FIELDS.map((field) => [field, toNumber(row[missingKey(field)])])) as MissingCounts,
      grades: Object.fromEntries(METADATA_HEALTH_GRADES.map(({ grade }) => [grade, toNumber(row[gradeKey(grade)])])) as Record<
        MetadataHealthGrade,
        number
      >,
      freshness: Object.fromEntries(METADATA_FETCH_AGES.map((age) => [age, toNumber(row[fetchKey(age)])])) as Record<MetadataFetchAge, number>,
    }));
  }

  async medianScore(scope: LibraryStatsScope): Promise<number | null> {
    const [row] = await this.db
      .select({ median: sql<number | null>`percentile_cont(0.5) within group (order by ${scoreSql})` })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(scope.where);
    return toNullableNumber(row?.median);
  }

  /** Books per library, with its name: every library that holds a scoped book. */
  async booksByLibrary(scope: LibraryStatsScope): Promise<{ libraryId: number; name: string; books: number }[]> {
    const rows = await this.db
      .select({ libraryId: books.libraryId, name: libraries.name, books: sql<number>`count(*)::int` })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(scope.where)
      .groupBy(books.libraryId, libraries.name);
    return rows.map((row) => ({ libraryId: toNumber(row.libraryId), name: row.name, books: toNumber(row.books) }));
  }

  /** Books and content-file bytes per library and format, counted as the `format:` lens counts. */
  async formatsByLibrary(scope: LibraryStatsScope): Promise<{ libraryId: number; format: string; books: number; bytes: number }[]> {
    const formatKey = formatKeySql(bookFiles.format);
    const rows = await this.db
      .select({
        libraryId: books.libraryId,
        format: sql<string>`${formatKey}`,
        books: sql<number>`count(distinct ${bookFiles.bookId})::int`,
        bytes: sql<string>`coalesce(sum(${bookFiles.sizeBytes}), 0)::bigint`,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(sql`${scope.where} and ${bookFiles.role} = 'content' and ${bookFiles.format} is not null`)
      .groupBy(books.libraryId, formatKey);
    return rows.map((row) => ({ libraryId: toNumber(row.libraryId), format: row.format, books: toNumber(row.books), bytes: toNumber(row.bytes) }));
  }

  async totalBytes(scope: LibraryStatsScope): Promise<number> {
    const result = await this.db.execute<{ bytes: string | null }>(
      sql`select coalesce(sum(${bookFiles.sizeBytes}), 0)::bigint as bytes from ${bookFiles} where ${bookFiles.bookId} in ${this.scopedBookIds(scope)}`,
    );
    return toNumber(result.rows[0]?.bytes);
  }

  /** The biggest books inside each format, with the format's total, biggest formats first. */
  async storageTopBooks(scope: LibraryStatsScope, perFormat: number) {
    const result = await this.db.execute<{ format: string; book_id: number; bytes: string; format_bytes: string; title: string | null }>(sql`
      with per_book as (
        select ${formatKeySql(bookFiles.format)} as format, ${bookFiles.bookId} as book_id, coalesce(sum(${bookFiles.sizeBytes}), 0)::bigint as bytes
        from ${bookFiles}
        where ${bookFiles.role} = 'content' and ${bookFiles.format} is not null and ${bookFiles.bookId} in ${this.scopedBookIds(scope)}
        group by 1, 2
      ),
      ranked as (
        select format, book_id, bytes,
          sum(bytes) over (partition by format)::bigint as format_bytes,
          row_number() over (partition by format order by bytes desc, book_id asc) as rn
        from per_book
      )
      select r.format, r.book_id, r.bytes, r.format_bytes, m.title
      from ranked r
      left join ${bookMetadata} m on m.book_id = r.book_id
      where r.rn <= ${perFormat}
      order by r.format_bytes desc, r.format asc, r.rn asc
    `);
    return result.rows.map((row) => ({
      format: row.format,
      bookId: toNumber(row.book_id),
      bytes: toNumber(row.bytes),
      formatBytes: toNumber(row.format_bytes),
      title: row.title ?? null,
    }));
  }

  /** The books with the most bytes over every file they hold. */
  async biggestBooks(scope: LibraryStatsScope, limit: number) {
    const result = await this.db.execute<
      {
        book_id: number;
        bytes: string;
        title: string | null;
        cover_source: string | null;
        format: string | null;
      } & MagazineIssueRow
    >(sql`
      with sized as (
        select ${bookFiles.bookId} as book_id, coalesce(sum(${bookFiles.sizeBytes}), 0)::bigint as bytes
        from ${bookFiles}
        where ${bookFiles.bookId} in ${this.scopedBookIds(scope)}
        group by 1
        order by 2 desc, 1 asc
        limit ${limit}
      )
      select s.book_id, s.bytes, m.title, m.cover_source, ${formatKeySql(primaryFile.format)} as format, ${magazineIssueSql('m', 'series')}
      from sized s
      inner join ${books} on ${books.id} = s.book_id
      left join ${bookMetadata} m on m.book_id = s.book_id
      left join ${bookSeries} series on series.id = m.series_id
      left join ${bookFiles} ${sql.identifier('primary_file')} on ${primaryFile.id} = ${books.primaryFileId}
      order by s.bytes desc, s.book_id asc
    `);
    return result.rows.map((row) => ({
      bookId: toNumber(row.book_id),
      bytes: toNumber(row.bytes),
      title: row.title ?? null,
      hasCover: row.cover_source !== null,
      format: row.format ?? null,
      ...magazineIssue(row),
    }));
  }

  /** Author names of each book, in display order. */
  async authorNames(bookIds: number[]): Promise<Map<number, string[]>> {
    const byBook = new Map<number, string[]>();
    if (bookIds.length === 0) return byBook;
    const rows = await this.db
      .select({ bookId: bookAuthors.bookId, name: authors.name })
      .from(bookAuthors)
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(
        sql`${bookAuthors.bookId} in (${sql.join(
          bookIds.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      )
      .orderBy(bookAuthors.bookId, bookAuthors.displayOrder, authors.name);
    for (const row of rows) byBook.set(row.bookId, [...(byBook.get(row.bookId) ?? []), row.name]);
    return byBook;
  }

  async genreSummary(scope: LibraryStatsScope) {
    const [row] = await this.db
      .select({ books: sql<number>`count(*)::int`, noGenre: countLens({ kind: 'genre', genreId: null }, scope.lens) })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(scope.where);
    return { books: toNumber(row?.books), noGenre: toNumber(row?.noGenre) };
  }

  /** The genres with the most books, and how many distinct genres the books carry. */
  async topGenres(scope: LibraryStatsScope, limit: number) {
    const result = await this.db.execute<{ id: number; name: string; books: number; total: number }>(sql`
      select ${genres.id} as id, ${genres.name} as name, count(*)::int as books, (count(*) over ())::int as total
      from ${bookGenres}
      inner join ${genres} on ${genres.id} = ${bookGenres.genreId}
      where ${bookGenres.bookId} in ${this.scopedBookIds(scope)}
      group by ${genres.id}, ${genres.name}
      order by 3 desc, ${genres.name} asc, ${genres.id} asc
      limit ${limit}
    `);
    return {
      genres: result.rows.map((row) => ({ id: toNumber(row.id), name: row.name, books: toNumber(row.books) })),
      total: toNumber(result.rows[0]?.total),
    };
  }

  /** Books carrying both genres, for every pair among the given genres that shares one. */
  async genrePairs(scope: LibraryStatsScope, genreIds: number[]) {
    if (genreIds.length < 2) return [];
    const ids = sql.join(
      genreIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const result = await this.db.execute<{ low: number; high: number; books: number }>(sql`
      select x.genre_id as low, y.genre_id as high, count(*)::int as books
      from ${bookGenres} x
      inner join ${bookGenres} y on y.book_id = x.book_id and y.genre_id > x.genre_id
      where x.genre_id in (${ids}) and y.genre_id in (${ids}) and x.book_id in ${this.scopedBookIds(scope)}
      group by 1, 2
      order by 3 desc, 1 asc, 2 asc
    `);
    return result.rows.map((row) => ({ low: toNumber(row.low), high: toNumber(row.high), books: toNumber(row.books) }));
  }

  async publishedYears(scope: LibraryStatsScope) {
    const [summary, years] = await Promise.all([
      this.db
        .select({ books: sql<number>`count(*)::int`, unknown: countLens({ kind: 'year', year: null }, scope.lens) })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(scope.where),
      this.db
        .select({ year: bookMetadata.publishedYear, books: sql<number>`count(*)::int` })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(sql`${scope.where} and ${bookMetadata.publishedYear} is not null`)
        .groupBy(bookMetadata.publishedYear)
        .orderBy(bookMetadata.publishedYear),
    ]);
    return {
      books: toNumber(summary[0]?.books),
      unknown: toNumber(summary[0]?.unknown),
      years: years.flatMap((row) => (row.year === null ? [] : [{ year: row.year, books: toNumber(row.books) }])),
    };
  }

  /** How many books have a length, its spread, and how many have no page count. */
  async lengthSummary(scope: LibraryStatsScope): Promise<{ pages: LengthSummary; pagesUnknown: number; listening: LengthSummary }> {
    const pageCount = sql`${bookMetadata.pageCount}`;
    const duration = sql`${bookMetadata.durationSeconds}`;
    const spread = (value: SQL, measured: SQL, fraction: number) =>
      sql<number | null>`percentile_cont(${sql.raw(String(fraction))}) within group (order by ${value}) filter (where ${measured})`;
    const [row] = await this.db
      .select({
        pagesMeasured: sql<number>`count(*) filter (where ${hasPageCountSql})::int`,
        pagesP25: spread(pageCount, hasPageCountSql, 0.25),
        pagesMedian: spread(pageCount, hasPageCountSql, 0.5),
        pagesP75: spread(pageCount, hasPageCountSql, 0.75),
        pagesP99: spread(pageCount, hasPageCountSql, 0.99),
        pagesUnknown: countLens({ kind: 'pages', range: null }, scope.lens),
        audioMeasured: sql<number>`count(*) filter (where ${isAudiobookSql})::int`,
        audioP25: spread(duration, isAudiobookSql, 0.25),
        audioMedian: spread(duration, isAudiobookSql, 0.5),
        audioP75: spread(duration, isAudiobookSql, 0.75),
        audioP99: spread(duration, isAudiobookSql, 0.99),
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(scope.where);
    return {
      pages: {
        measured: toNumber(row?.pagesMeasured),
        p25: toNullableNumber(row?.pagesP25),
        median: toNullableNumber(row?.pagesMedian),
        p75: toNullableNumber(row?.pagesP75),
        p99: toNullableNumber(row?.pagesP99),
      },
      pagesUnknown: toNumber(row?.pagesUnknown),
      listening: {
        measured: toNumber(row?.audioMeasured),
        p25: toNullableNumber(row?.audioP25),
        median: toNullableNumber(row?.audioMedian),
        p75: toNullableNumber(row?.audioP75),
        p99: toNullableNumber(row?.audioP99),
      },
    };
  }

  /** Each lens's count in one pass, with the lens's own condition. */
  async countLenses(scope: LibraryStatsScope, lenses: readonly StatisticsLens[]): Promise<LensCounts> {
    if (lenses.length === 0) return [];
    const fields = Object.fromEntries(lenses.map((lens, index) => [`c${index}`, countLens(lens, scope.lens)]));
    const [row] = (await this.db.select(fields).from(books).leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id)).where(scope.where)) as Record<
      string,
      unknown
    >[];
    return lenses.map((_, index) => toNumber(row?.[`c${index}`]));
  }

  async bookCount(scope: LibraryStatsScope, lens?: StatisticsLens): Promise<{ books: number; matching: number }> {
    const [row] = await this.db
      .select({ books: sql<number>`count(*)::int`, matching: lens ? countLens(lens, scope.lens) : sql<number>`0` })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(scope.where);
    return { books: toNumber(row?.books), matching: toNumber(row?.matching) };
  }

  /** Books per stored language spelling (trimmed, case kept), blank values left out. */
  async languageSpellings(scope: LibraryStatsScope): Promise<{ spelling: string; books: number }[]> {
    const rows = await this.db
      .select({ spelling: sql<string>`${languageSpellingSql}`, books: sql<number>`count(*)::int` })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(sql`${scope.where} and not ${isBlank(bookMetadata.language)}`)
      .groupBy(sql`1`);
    return rows.map((row) => ({ spelling: row.spelling, books: toNumber(row.books) }));
  }

  async audioSummary(scope: LibraryStatsScope) {
    const [summary, longest] = await Promise.all([
      this.db
        .select({
          audiobooks: sql<number>`count(*) filter (where ${isAudiobookSql})::int`,
          seconds: sql<string>`coalesce(sum(${bookMetadata.durationSeconds}) filter (where ${isAudiobookSql}), 0)::bigint`,
          noNarrator: countLens({ kind: 'narrator', narratorId: null }, scope.lens),
        })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(scope.where),
      this.db
        .select({ bookId: books.id, title: bookMetadata.title, seconds: bookMetadata.durationSeconds })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(sql`${scope.where} and ${isAudiobookSql}`)
        .orderBy(sql`${bookMetadata.durationSeconds} desc`, books.id)
        .limit(1),
    ]);
    const top = longest[0];
    return {
      audiobooks: toNumber(summary[0]?.audiobooks),
      seconds: toNumber(summary[0]?.seconds),
      noNarrator: toNumber(summary[0]?.noNarrator),
      longest: top ? { bookId: top.bookId, title: top.title ?? null, seconds: toNumber(top.seconds) } : null,
    };
  }

  async topNarrators(scope: LibraryStatsScope, limit: number) {
    const result = await this.db.execute<{ id: number; name: string; books: number; seconds: string; total: number }>(sql`
      select ${narrators.id} as id, ${narrators.name} as name, count(*)::int as books,
        coalesce(sum(${bookMetadata.durationSeconds}) filter (where ${isAudiobookSql}), 0)::bigint as seconds,
        (count(*) over ())::int as total
      from ${bookNarrators}
      inner join ${books} on ${books.id} = ${bookNarrators.bookId}
      left join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
      inner join ${narrators} on ${narrators.id} = ${bookNarrators.narratorId}
      where ${scope.where}
      group by ${narrators.id}, ${narrators.name}
      order by 4 desc, 3 desc, ${narrators.name} asc, ${narrators.id} asc
      limit ${limit}
    `);
    return {
      narrators: result.rows.map((row) => ({ id: toNumber(row.id), name: row.name, books: toNumber(row.books), seconds: toNumber(row.seconds) })),
      total: toNumber(result.rows[0]?.total),
    };
  }

  /** Books per library and reading-status group of the reader. */
  async readGroupsByLibrary(scope: LibraryStatsScope): Promise<{ libraryId: number; name: string; group: ReadSoFarGroup; books: number }[]> {
    const rows = await this.db
      .select({
        libraryId: books.libraryId,
        name: libraries.name,
        group: readGroupSql(scope.lens.userId),
        books: sql<number>`count(*)::int`,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(scope.where)
      .groupBy(sql`1`, sql`2`, sql`3`);
    return rows.flatMap((row) =>
      READ_SO_FAR_GROUPS.includes(row.group)
        ? [{ libraryId: toNumber(row.libraryId), name: row.name, group: row.group, books: toNumber(row.books) }]
        : [],
    );
  }

  async topAuthors(scope: LibraryStatsScope, limit: number) {
    const result = await this.db.execute<{ id: number; name: string; books: number; total: number; single: number }>(sql`
      select ${authors.id} as id, ${authors.name} as name, count(*)::int as books,
        (count(*) over ())::int as total,
        (sum(case when count(*) = 1 then 1 else 0 end) over ())::int as single
      from ${bookAuthors}
      inner join ${authors} on ${authors.id} = ${bookAuthors.authorId}
      where ${bookAuthors.bookId} in ${this.scopedBookIds(scope)}
      group by ${authors.id}, ${authors.name}
      order by 3 desc, ${authors.name} asc, ${authors.id} asc
      limit ${limit}
    `);
    return {
      authors: result.rows.map((row) => ({ id: toNumber(row.id), name: row.name, books: toNumber(row.books) })),
      total: toNumber(result.rows[0]?.total),
      single: toNumber(result.rows[0]?.single),
    };
  }

  async topPublishers(scope: LibraryStatsScope, limit: number) {
    const [summary, top] = await Promise.all([
      this.db
        .select({ books: sql<number>`count(*)::int`, none: countLens({ kind: 'publisher', name: null }, scope.lens) })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(scope.where),
      this.db
        .select({
          name: sql<string>`${publisherKeySql}`,
          books: sql<number>`count(*)::int`,
          total: sql<number>`(count(*) over ())::int`,
        })
        .from(books)
        .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
        .where(sql`${scope.where} and not ${isBlank(bookMetadata.publisher)}`)
        .groupBy(sql`1`)
        .orderBy(sql`2 desc`, sql`1 asc`)
        .limit(limit),
    ]);
    return {
      books: toNumber(summary[0]?.books),
      none: toNumber(summary[0]?.none),
      publishers: top.map((row) => ({ name: row.name, books: toNumber(row.books) })),
      total: toNumber(top[0]?.total),
    };
  }

  /** Books added per month in the reader's zone and primary-file format; null format is no primary file. */
  async addedByMonthAndFormat(scope: LibraryStatsScope): Promise<{ month: string; format: string | null; books: number }[]> {
    const rows = await this.db
      .select({
        month: addedMonthSql(scope.lens.timeZone),
        format: formatKeySql(primaryFile.format),
        books: sql<number>`count(*)::int`,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .leftJoin(primaryFile, eq(primaryFile.id, books.primaryFileId))
      .where(scope.where)
      .groupBy(sql`1`, sql`2`);
    return rows.map((row) => ({ month: row.month, format: row.format ?? null, books: toNumber(row.books) }));
  }
}
