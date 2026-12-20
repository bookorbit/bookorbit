import { SQL, sql } from 'drizzle-orm';

import { DEFAULT_TITLE_ORDER_MODE, type TitleOrderMode } from '@bookorbit/types';
import { bookMetadata, bookSeries } from '../../db/schema';

/**
 * The comparison keys come from `bookorbit_natural_key_v1`, which folds case and accents, drops
 * leading punctuation and pads every digit run so 90 sorts before 100. Plain bytes order them, so
 * `COLLATE "C"` is part of every comparison and adds no collation version to track.
 */
export const KEY_COLLATION = 'COLLATE "C"';

export function resolveTitleOrderMode(mode: TitleOrderMode | undefined): TitleOrderMode {
  return mode ?? DEFAULT_TITLE_ORDER_MODE;
}

/** Column names for raw SQL over `book_metadata` and `book_series`, in Library Order or Original Title Order. */
export function titleOrderColumns(mode: TitleOrderMode | undefined): {
  titleKey: 'sort_title_key' | 'title_key';
  titleText: string;
  seriesKey: 'sort_name_key' | 'name_key';
  seriesText: (alias: string) => string;
} {
  const library = resolveTitleOrderMode(mode) === 'library';
  return {
    titleKey: library ? 'sort_title_key' : 'title_key',
    titleText: library ? 'COALESCE(book_metadata.sort_title, book_metadata.title)' : 'book_metadata.title',
    seriesKey: library ? 'sort_name_key' : 'name_key',
    seriesText: (alias) => (library ? `COALESCE(${alias}.sort_name, ${alias}.name)` : `${alias}.name`),
  };
}

/** The book's comparison key for the mode, as a column reference. */
export function bookTitleKey(mode: TitleOrderMode | undefined): SQL {
  return resolveTitleOrderMode(mode) === 'library' ? sql`${bookMetadata.sortTitleKey}` : sql`${bookMetadata.titleKey}`;
}

/** The text the book is filed under for the mode, which a letter rail buckets by. */
export function bookTitleText(mode: TitleOrderMode | undefined): SQL {
  return resolveTitleOrderMode(mode) === 'library' ? sql`COALESCE(${bookMetadata.sortTitle}, ${bookMetadata.title})` : sql`${bookMetadata.title}`;
}

/** The series comparison key of the book's primary series, or null for a book in none. */
export function bookSeriesKey(mode: TitleOrderMode | undefined): SQL {
  const column = resolveTitleOrderMode(mode) === 'library' ? bookSeries.sortNameKey : bookSeries.nameKey;
  return sql`(SELECT ${column} FROM ${bookSeries} WHERE ${bookSeries.id} = ${bookMetadata.seriesId})`;
}

/** The text the book's primary series is filed under for the mode. */
export function bookSeriesText(mode: TitleOrderMode | undefined): SQL {
  const text = resolveTitleOrderMode(mode) === 'library' ? sql`COALESCE(${bookSeries.sortName}, ${bookSeries.name})` : sql`${bookSeries.name}`;
  return sql`(SELECT ${text} FROM ${bookSeries} WHERE ${bookSeries.id} = ${bookMetadata.seriesId})`;
}

/** The comparison key of a `book_series` row for the reader's mode. */
export function seriesNameKey(mode: TitleOrderMode | undefined): SQL {
  return resolveTitleOrderMode(mode) === 'library' ? sql`${bookSeries.sortNameKey}` : sql`${bookSeries.nameKey}`;
}

/** The text a `book_series` row is filed under for the mode, which a letter rail buckets by. */
export function seriesNameText(mode: TitleOrderMode | undefined): SQL {
  return resolveTitleOrderMode(mode) === 'library' ? sql`COALESCE(${bookSeries.sortName}, ${bookSeries.name})` : sql`${bookSeries.name}`;
}

/** Orders by a comparison key the way every title and series listing does: bytes, nulls last. */
export function keyOrderBy(key: SQL, direction: 'ASC' | 'DESC'): SQL {
  return sql`${key} ${sql.raw(KEY_COLLATION)} ${sql.raw(direction)} NULLS LAST`;
}
