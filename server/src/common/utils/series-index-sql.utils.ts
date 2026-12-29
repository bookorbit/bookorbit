import { type SQL, type SQLWrapper, sql } from 'drizzle-orm';

import { seriesUnitRank, seriesUnitRankSql } from './series-unit.utils';

export type SqlSortDirection = 'ASC' | 'DESC';
export type SeriesIndexComparisonOperator = '>' | '>=' | '<' | '<=' | '=';

export function seriesIndexSortKeySql(columnSql: string): string {
  return `CASE WHEN ${columnSql} IS NULL THEN NULL ELSE ARRAY[
      split_part(${columnSql}::text, '.', 1)::numeric,
      CASE WHEN strpos(${columnSql}::text, '.') = 0 THEN -1::numeric ELSE split_part(${columnSql}::text, '.', 2)::numeric END
    ] END`;
}

export function seriesIndexSortKey(value: SQLWrapper | string): SQL {
  return sql`CASE WHEN ${value} IS NULL THEN NULL ELSE ARRAY[
      split_part(${value}::text, '.', 1)::numeric,
      CASE WHEN strpos(${value}::text, '.') = 0 THEN -1::numeric ELSE split_part(${value}::text, '.', 2)::numeric END
    ] END`;
}

/**
 * The run a chapter or issue sits in, as an order key. It is never null: a book that names no
 * volume gets an array of nulls, which sorts after every numbered run ascending, equals itself, and
 * so needs no NULLS clause in an index, an ORDER BY or a row comparison.
 */
export function seriesVolumeSortKeySql(columnSql: string): string {
  return `ARRAY[
      split_part(${columnSql}::text, '.', 1)::numeric,
      CASE WHEN ${columnSql} IS NULL THEN NULL WHEN strpos(${columnSql}::text, '.') = 0 THEN -1::numeric ELSE split_part(${columnSql}::text, '.', 2)::numeric END
    ]`;
}

export function seriesVolumeSortKey(value: SQLWrapper | string): SQL {
  return sql`ARRAY[
      split_part(${value}::text, '.', 1)::numeric,
      CASE WHEN ${value} IS NULL THEN NULL WHEN strpos(${value}::text, '.') = 0 THEN -1::numeric ELSE split_part(${value}::text, '.', 2)::numeric END
    ]`;
}

/**
 * What series order leads on: 0 for volumes and unclassified books, 1 for chapters and issues, 2 for
 * books with neither a unit nor a number, which `isUnplacedInSeries` describes. The series indexes
 * are built on this exact expression.
 */
export function seriesOrderRank(unit: SQLWrapper, value: SQLWrapper): SQL {
  return sql`(CASE WHEN ${unit} IN ('chapter', 'issue') THEN 1 WHEN ${unit} IS NULL AND ${value} IS NULL THEN 2 ELSE 0 END)`;
}

/**
 * Descending keeps the plain class rank: unnumbered books end a series in both directions, and there
 * the class rank already leaves the unplaced ones behind every chapter, issue and volume.
 */
export function seriesOrderRankSql(unitColumnSql: string, indexColumnSql: string, direction: SqlSortDirection): string {
  if (direction === 'DESC') return seriesUnitRankSql(unitColumnSql);
  return `(CASE WHEN ${unitColumnSql} IN ('chapter', 'issue') THEN 1 WHEN ${unitColumnSql} IS NULL AND ${indexColumnSql} IS NULL THEN 2 ELSE 0 END)`;
}

/** The series position columns `book_metadata` and `book_series_memberships` share. */
export type SeriesOrderColumns = {
  seriesIndex: SQLWrapper;
  seriesUnit: SQLWrapper;
  seriesVolumeIndex: SQLWrapper;
  seriesOrderDate: SQLWrapper;
};

/**
 * Series order: volumes and unclassified books first, then chapters and issues run by run, each by
 * number, then books with neither a unit nor a number. A magazine's issues lead on their date, which
 * no other book has; an undated issue closes the magazine ascending and opens it descending. Every
 * series index leads on the same rank, date and run.
 *
 * Issues of one date read backwards exactly, so an unnumbered special follows that month's issue
 * ascending and precedes it descending. Everywhere else unnumbered books end the list both ways.
 */
export function seriesIndexOrderBy(columns: SeriesOrderColumns, direction: SqlSortDirection, dateOrder?: SQL[]): SQL[] {
  const { seriesIndex, seriesUnit, seriesVolumeIndex, seriesOrderDate } = columns;
  return [
    sql`${direction === 'DESC' ? seriesUnitRank(seriesUnit) : seriesOrderRank(seriesUnit, seriesIndex)} ${sql.raw(direction)}`,
    ...(dateOrder ?? [sql`${seriesOrderDate} ${sql.raw(direction)}`]),
    sql`${seriesVolumeSortKey(seriesVolumeIndex)} ${sql.raw(direction)}`,
    ...(direction === 'DESC' ? [sql`(${seriesOrderDate} IS NOT NULL AND ${seriesIndex} IS NULL) DESC`] : []),
    sql`${seriesIndexSortKey(seriesIndex)} ${sql.raw(direction)} NULLS LAST`,
    sql`${seriesIndex}::text COLLATE "C" ${sql.raw(direction)} NULLS LAST`,
  ];
}

/** Places the issues of one date as `seriesIndexOrderBy` does, for a list sorted by date. Says nothing about books without an order date, which only issues have. */
export function sameDateIssueOrderBy(columns: SeriesOrderColumns, bookId: SQLWrapper, direction: SqlSortDirection): SQL[] {
  const { seriesIndex, seriesVolumeIndex, seriesOrderDate } = columns;
  const keys = [
    seriesVolumeSortKey(seriesVolumeIndex),
    sql`(${seriesIndex} IS NULL)`,
    seriesIndexSortKey(seriesIndex),
    sql`${seriesIndex}::text COLLATE "C"`,
    bookId,
  ];
  return keys.map((key) => sql`CASE WHEN ${seriesOrderDate} IS NOT NULL THEN ${key} END ${sql.raw(direction)}`);
}

/** `seriesIndexOrderBy` for hand-written SQL over rows that carry the columns under their database names. */
export function seriesIndexOrderBySql(alias: string | null, direction: SqlSortDirection): string {
  const prefix = alias ? `${alias}.` : '';
  return [
    `${seriesOrderRankSql(`${prefix}series_unit`, `${prefix}series_index`, direction)} ${direction}`,
    `${prefix}series_order_date ${direction}`,
    `${seriesVolumeSortKeySql(`${prefix}series_volume_index`)} ${direction}`,
    ...(direction === 'DESC' ? [`(${prefix}series_order_date IS NOT NULL AND ${prefix}series_index IS NULL) DESC`] : []),
    `${seriesIndexSortKeySql(`${prefix}series_index`)} ${direction} NULLS LAST`,
    `${prefix}series_index COLLATE "C" ${direction} NULLS LAST`,
  ].join(', ');
}

/**
 * Which book stands for a grouped series: the first of a book series, the newest issue of a
 * magazine, as `seriesIndexOrderBy` descending and the book id have it. The rows carry `is_periodical`
 * and `added_at` beside the position columns. Undated issues follow the dated ones, highest number first.
 * Packed into one key, so a library without magazines pays for a single null comparison.
 */
export function seriesLeadOrderBySql(alias: string): string {
  const numberParts = (column: string, missing: string) =>
    `coalesce(split_part(${column}, '.', 1)::numeric, ${missing}), coalesce(nullif(split_part(${column}, '.', 2), '')::numeric, -1)`;
  const newestFirst = `CASE WHEN ${alias}.is_periodical THEN ARRAY[
      coalesce(${alias}.series_order_date - DATE '1000-01-01', -1)::numeric,
      ${numberParts(`${alias}.series_volume_index`, '1e30')},
      ${numberParts(`${alias}.series_index`, `CASE WHEN ${alias}.series_order_date IS NULL THEN -1 ELSE 1e30 END`)},
      (CASE WHEN ${alias}.series_order_date IS NULL THEN -${alias}.id ELSE ${alias}.id END)::numeric
    ] END DESC NULLS LAST`;
  return `${newestFirst}, ${seriesIndexOrderBySql(alias, 'ASC')}, ${alias}.added_at ASC, ${alias}.id ASC`;
}

/** The last book of a series, for rows with `added_at` and `id`: the newest issue, else the highest number. Unnumbered and undated books never count as the latest. */
export function seriesLatestOrderBySql(alias: string): string {
  const prefix = `${alias}.`;
  return [
    `${seriesOrderRankSql(`${prefix}series_unit`, `${prefix}series_index`, 'ASC')} ASC`,
    `${prefix}series_order_date DESC NULLS LAST`,
    `${seriesVolumeSortKeySql(`${prefix}series_volume_index`)} DESC`,
    `(${prefix}series_order_date IS NOT NULL AND ${prefix}series_index IS NULL) DESC`,
    `${seriesIndexSortKeySql(`${prefix}series_index`)} DESC NULLS LAST`,
    `${prefix}series_index COLLATE "C" DESC NULLS LAST`,
    `${prefix}added_at DESC`,
    `${prefix}id DESC`,
  ].join(', ');
}

/** Compares a run column with a run, where null is the run of chapters that name no volume. */
export function compareSeriesVolumeSql(column: SQLWrapper, operator: SeriesIndexComparisonOperator, value: string | null): SQL {
  return sql`${seriesVolumeSortKey(column)} ${sql.raw(operator)} ${seriesVolumeSortKey(sql`${value}::text`)}`;
}

export function compareSeriesIndexSql(column: SQLWrapper, operator: SeriesIndexComparisonOperator, value: string): SQL {
  // The compared value is a bound parameter, and Postgres cannot infer a type for one that appears
  // bare in a null test (42P18). Only the literal side is cast: casting the column side instead
  // would stop the sort key matching the expression index the series ordering relies on.
  const literal = sql`${value}::text`;
  return sql`(${seriesIndexSortKey(column)}, ${column}::text COLLATE "C") ${sql.raw(operator)} (${seriesIndexSortKey(literal)}, ${literal} COLLATE "C")`;
}
