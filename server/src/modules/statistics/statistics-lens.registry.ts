import { sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';

import {
  LIBRARY_STATS_LOW_SCORE,
  METADATA_RECENT_FETCH_MONTHS,
  READ_SO_FAR_GROUPS,
  READ_SO_FAR_GROUP_STATUSES,
  formatStatisticsLens,
  type MetadataFetchAge,
  type MetadataHealthField,
  type ReadSoFarGroup,
  type StatisticsLens,
  type StatisticsLensRange,
} from '@bookorbit/types';

import { postgresTimeZone } from '../../db/postgres-timezone';
import { bookAuthors, bookFiles, bookGenres, bookMetadata, bookNarrators, books, userBookStatus } from '../../db/schema';

/**
 * The one place a Library Stats lens becomes SQL.
 *
 * Every condition and grouping key here is written against `books` and `book_metadata` as the
 * book list joins them (`books` left join `book_metadata`), so the same fragment can sit in a card's
 * `count(*) filter (where ...)` or `group by` and in the list endpoint's `where`. A card counts with
 * the very fragment its lens lists with, which is what keeps a clicked number equal to the list it
 * opens. Anything a card counts that a lens names must be built from this file.
 */

/**
 * Every character JavaScript's `String.prototype.trim` removes. Trimming in SQL with the same set
 * keeps a stored value's key equal to what `parseStatisticsLens` accepts as already trimmed.
 */
const TRIM_CHARACTERS = '\t\n\v\f\r                  　﻿';

const lensFile = alias(bookFiles, 'lens_file');
const lensGenre = alias(bookGenres, 'lens_genre');
const lensAuthor = alias(bookAuthors, 'lens_author');
const lensNarrator = alias(bookNarrators, 'lens_narrator');
const lensStatus = alias(userBookStatus, 'lens_status');

export const SECONDS_PER_HOUR = 3600;

/** What a lens needs beyond itself: whose statuses, which zone, and the spellings a language key folds. */
export interface StatisticsLensContext {
  userId: number;
  timeZone: string;
  /**
   * For `language:<key>`, every stored spelling (trimmed, case kept) in scope that folds to the key;
   * for `language:none`, every non-blank one that folds to no language (`und`). The fold is
   * `statisticsLanguageKey`, which SQL cannot run, so the caller resolves it first.
   */
  languageSpellings?: readonly string[];
}

// ---------- expressions shared by cards and lenses ----------

/** The value trimmed as JavaScript trims; null stays null. */
export function trimmedText(column: AnyPgColumn | SQL): SQL<string | null> {
  return sql<string | null>`btrim(${column}, ${TRIM_CHARACTERS})`;
}

/** Null, empty or only whitespace. */
export function isBlank(column: AnyPgColumn | SQL): SQL {
  return sql`coalesce(btrim(${column}, ${TRIM_CHARACTERS}), '') = ''`;
}

/** The metadata score held to 0..100, so every scored book falls in exactly one grade. */
export const scoreSql: SQL<number | null> = sql<number | null>`least(greatest(${bookMetadata.metadataScore}, 0), 100)`;

/** A publisher's key: the stored name trimmed, case kept. Blank publishers have none. */
export const publisherKeySql: SQL<string | null> = trimmedText(bookMetadata.publisher);

/** A language's stored spelling, trimmed, case kept. `statisticsLanguageKey` folds it. */
export const languageSpellingSql: SQL<string | null> = trimmedText(bookMetadata.language);

/** A content file's format key: lower-case. */
export function formatKeySql(format: AnyPgColumn | SQL): SQL<string | null> {
  return sql<string | null>`lower(${format})`;
}

/** The month a book was added, `YYYY-MM`, in the reader's zone. */
export function addedMonthSql(timeZone: string): SQL<string> {
  return sql<string>`to_char(${books.addedAt} at time zone ${postgresTimeZone(timeZone)}, 'YYYY-MM')`;
}

/** The year a book was added, `YYYY`, in the reader's zone: the year of `addedMonthSql`. */
export function addedYearSql(timeZone: string): SQL<string> {
  return sql<string>`to_char(${books.addedAt} at time zone ${postgresTimeZone(timeZone)}, 'YYYY')`;
}

/**
 * The reader's reading-status group of the book; a book with no status row is not started. A simple
 * `case` so the status is looked up once per book.
 */
export function readGroupSql(userId: number): SQL<ReadSoFarGroup> {
  return readGroupOfStatusSql(
    sql`(select ${lensStatus.status} from ${userBookStatus} ${sql.identifier('lens_status')} where ${lensStatus.userId} = ${userId} and ${lensStatus.bookId} = ${books.id})`,
  );
}

/** The reading group of a status value, for a query that joins the reader's status row itself. */
export function readGroupOfStatusSql(status: SQL): SQL<ReadSoFarGroup> {
  const branches = READ_SO_FAR_GROUPS.filter((group) => group !== 'not-started').flatMap((group) =>
    READ_SO_FAR_GROUP_STATUSES[group].map((value) => sql`when ${value} then ${group}`),
  );
  return sql<ReadSoFarGroup>`(case ${status} ${sql.join(branches, sql` `)} else ${'not-started'} end)`;
}

/** A page count that counts: over zero. */
export const hasPageCountSql: SQL = sql`coalesce(${bookMetadata.pageCount}, 0) > 0`;

/** An audiobook: a listening length over zero seconds. */
export const isAudiobookSql: SQL = sql`coalesce(${bookMetadata.durationSeconds}, 0) > 0`;

// ---------- conditions ----------

function noGenreSql(): SQL {
  return sql`not exists (select 1 from ${bookGenres} ${sql.identifier('lens_genre')} where ${lensGenre.bookId} = ${books.id})`;
}

const MISSING_CONDITIONS: Record<MetadataHealthField, () => SQL> = {
  cover: () => sql`${bookMetadata.coverSource} is null`,
  authors: () => sql`not exists (select 1 from ${bookAuthors} ${sql.identifier('lens_author')} where ${lensAuthor.bookId} = ${books.id})`,
  description: () => isBlank(bookMetadata.description),
  genres: noGenreSql,
  publisher: () => isBlank(bookMetadata.publisher),
  year: () => sql`${bookMetadata.publishedYear} is null`,
  language: () => isBlank(bookMetadata.language),
  isbn: () => sql`(${isBlank(bookMetadata.isbn13)} and ${isBlank(bookMetadata.isbn10)})`,
  pages: () => sql`not (${hasPageCountSql})`,
};

const FETCH_AGE_CONDITIONS: Record<MetadataFetchAge, () => SQL> = {
  never: () => sql`${bookMetadata.lastMetadataFetchAt} is null`,
  recent: () => sql`${bookMetadata.lastMetadataFetchAt} >= now() - make_interval(months => ${METADATA_RECENT_FETCH_MONTHS})`,
  stale: () => sql`${bookMetadata.lastMetadataFetchAt} < now() - make_interval(months => ${METADATA_RECENT_FETCH_MONTHS})`,
};

function rangeSql(value: SQL, range: StatisticsLensRange, unit: number): SQL {
  const low = sql`${value} >= ${range.low * unit}`;
  return range.high === null ? low : sql`(${low} and ${value} < ${range.high * unit})`;
}

/**
 * The books a lens lists, as a condition on `books` left join `book_metadata`. Cards count with the
 * same call, so the two cannot drift.
 */
export function statisticsLensCondition(lens: StatisticsLens, context: StatisticsLensContext): SQL {
  switch (lens.kind) {
    case 'missing':
      return MISSING_CONDITIONS[lens.field]();
    case 'score':
      return sql`${scoreSql} between ${lens.low} and ${lens.high}`;
    case 'fetched':
      return FETCH_AGE_CONDITIONS[lens.age]();
    case 'files':
      return sql`${books.status} = 'missing'`;
    case 'format':
      return sql`exists (select 1 from ${bookFiles} ${sql.identifier('lens_file')} where ${lensFile.bookId} = ${books.id} and ${lensFile.role} = 'content' and ${formatKeySql(lensFile.format)} = ${lens.format})`;
    case 'language': {
      const spellings = context.languageSpellings;
      if (!spellings) throw new Error(`Language spellings were not resolved for ${formatStatisticsLens(lens)}`);
      const spelled =
        spellings.length === 0
          ? null
          : sql`${languageSpellingSql} in (${sql.join(
              spellings.map((spelling) => sql`${spelling}`),
              sql`, `,
            )})`;
      if (lens.key !== null) return spelled ?? sql`false`;
      return spelled ? sql`(${isBlank(bookMetadata.language)} or ${spelled})` : isBlank(bookMetadata.language);
    }
    case 'decade':
      return sql`(${bookMetadata.publishedYear} >= ${lens.decade} and ${bookMetadata.publishedYear} < ${lens.decade + 10})`;
    case 'year':
      return lens.year === null ? sql`${bookMetadata.publishedYear} is null` : sql`${bookMetadata.publishedYear} = ${lens.year}`;
    case 'pages':
      return lens.range === null
        ? sql`not (${hasPageCountSql})`
        : sql`(${hasPageCountSql} and ${rangeSql(sql`${bookMetadata.pageCount}`, lens.range, 1)})`;
    case 'hours':
      return sql`(${isAudiobookSql} and ${rangeSql(sql`${bookMetadata.durationSeconds}`, lens.range, SECONDS_PER_HOUR)})`;
    case 'publisher':
      return lens.name === null ? isBlank(bookMetadata.publisher) : sql`${publisherKeySql} = ${lens.name}`;
    case 'narrator':
      return lens.narratorId === null
        ? sql`(${isAudiobookSql} and not exists (select 1 from ${bookNarrators} ${sql.identifier('lens_narrator')} where ${lensNarrator.bookId} = ${books.id}))`
        : sql`exists (select 1 from ${bookNarrators} ${sql.identifier('lens_narrator')} where ${lensNarrator.bookId} = ${books.id} and ${lensNarrator.narratorId} = ${lens.narratorId})`;
    case 'genre':
      return noGenreSql();
    case 'read':
      return sql`${readGroupSql(context.userId)} = ${lens.group}`;
    case 'added':
      return 'year' in lens ? sql`${addedYearSql(context.timeZone)} = ${String(lens.year)}` : sql`${addedMonthSql(context.timeZone)} = ${lens.month}`;
  }
}

/** `count(*) filter (where <lens>)`, the way every card counts a lens's books. */
export function countLens(lens: StatisticsLens, context: StatisticsLensContext): SQL<number> {
  return sql<number>`count(*) filter (where ${statisticsLensCondition(lens, context)})::int`;
}

/** The lens behind the band's low-score count. */
export const LOW_SCORE_LENS: StatisticsLens = { kind: 'score', low: 0, high: LIBRARY_STATS_LOW_SCORE - 1 };
