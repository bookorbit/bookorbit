import { SQL, is } from 'drizzle-orm';
import { PgDialect, date, getTableConfig, pgTable, varchar } from 'drizzle-orm/pg-core';

import { bookMetadata, bookSeriesMemberships } from '../../db/schema';
import {
  compareSeriesIndexSql,
  compareSeriesVolumeSql,
  seriesIndexOrderBy,
  seriesIndexOrderBySql,
  seriesIndexSortKeySql,
  seriesLatestOrderBySql,
  seriesLeadOrderBySql,
  seriesOrderRankSql,
  type SqlSortDirection,
} from './series-index-sql.utils';

const records = pgTable('records', {
  seriesIndex: varchar('series_index', { length: 20 }),
  seriesUnit: varchar('series_unit', { length: 10 }),
  seriesVolumeIndex: varchar('series_volume_index', { length: 20 }),
  seriesOrderDate: date('series_order_date', { mode: 'string' }),
});

/** Splits an ORDER BY list at its top-level commas. */
function orderTerms(orderBy: string): string[] {
  const terms: string[] = [];
  let depth = 0;
  let term = '';
  for (const char of orderBy) {
    if (char === '(' || char === '[') depth++;
    if (char === ')' || char === ']') depth--;
    if (char === ',' && depth === 0) {
      terms.push(term);
      term = '';
    } else term += char;
  }
  return [...terms, term].map((text) => text.replace(/\s+/g, ' ').trim());
}

const orderOf = (direction: SqlSortDirection) =>
  seriesIndexOrderBy(records, direction).map((term) => new PgDialect().sqlToQuery(term).sql.replaceAll('"records".', '').replace(/\s+/g, ' '));

describe('series index SQL', () => {
  it('returns a null sort key for an unnumbered book', () => {
    expect(seriesIndexSortKeySql('records.series_index')).toContain('CASE WHEN records.series_index IS NULL THEN NULL ELSE ARRAY[');
  });

  it('keeps null labels last for descending hierarchical ordering', () => {
    const [unitRank, orderDate, runKey, unnumberedIssue, sortKey, literalTieBreak] = seriesIndexOrderBy(records, 'DESC');
    const dialect = new PgDialect();

    expect(dialect.sqlToQuery(unitRank).sql).toBe(`(CASE WHEN "records"."series_unit" IN ('chapter', 'issue') THEN 1 ELSE 0 END) DESC`);
    expect(dialect.sqlToQuery(orderDate).sql).toBe('"records"."series_order_date" DESC');
    expect(dialect.sqlToQuery(runKey).sql).toContain('ARRAY[');
    expect(dialect.sqlToQuery(runKey).sql).not.toContain('NULLS');
    expect(dialect.sqlToQuery(unnumberedIssue).sql).toBe('("records"."series_order_date" IS NOT NULL AND "records"."series_index" IS NULL) DESC');
    expect(dialect.sqlToQuery(sortKey).sql).toContain('CASE WHEN "records"."series_index" IS NULL THEN NULL ELSE ARRAY[');
    expect(dialect.sqlToQuery(sortKey).sql).toContain('DESC NULLS LAST');
    expect(dialect.sqlToQuery(literalTieBreak).sql).toContain('COLLATE "C" DESC NULLS LAST');
  });

  it('leads on a rank that closes the series with unplaced books ascending, on the expression the indexes are built on', () => {
    const [orderRank] = seriesIndexOrderBy(records, 'ASC');
    const rank = `(CASE WHEN "series_unit" IN ('chapter', 'issue') THEN 1 WHEN "series_unit" IS NULL AND "series_index" IS NULL THEN 2 ELSE 0 END)`;

    expect(new PgDialect().sqlToQuery(orderRank).sql.replaceAll('"records".', '')).toBe(`${rank} ASC`);
    expect(seriesOrderRankSql('"series_unit"', '"series_index"', 'ASC')).toBe(rank);
    for (const table of [bookMetadata, bookSeriesMemberships]) {
      const ordered = getTableConfig(table).indexes.filter((index) =>
        /series_(series_)?(id_)?(order(?!_date)|name_index)/.test(index.config.name ?? ''),
      );
      expect(ordered.length).toBeGreaterThan(0);
      for (const index of ordered) {
        const expressions = index.config.columns.filter((column) => is(column, SQL)).map((column) => new PgDialect().sqlToQuery(column).sql);
        expect(expressions.some((expression) => expression.replace(/"[a-z_]+"\."/g, '"') === rank)).toBe(true);
      }
    }
  });

  it('orders by date between the rank and the run, as the indexes do', () => {
    expect(orderOf('ASC')[1]).toBe('"series_order_date" ASC');
    for (const table of [bookMetadata, bookSeriesMemberships]) {
      const ordered = getTableConfig(table).indexes.filter((index) => /series_(series_)?(id_)?order_(book|sort)/.test(index.config.name ?? ''));
      expect(ordered.length).toBeGreaterThan(0);
      for (const index of ordered) {
        const columns = index.config.columns.map((column) =>
          is(column, SQL) ? new PgDialect().sqlToQuery(column).sql : (column as { name: string }).name,
        );
        const at = columns.indexOf('series_order_date');
        expect(columns[at - 1]).toContain('THEN 2 ELSE 0 END)');
        expect(columns[at + 1]).toContain('series_volume_index');
      }
    }
  });

  // What an undated row answers to each date term, which is every row of a book series: a constant.
  it('changes nothing for books without a date beyond comparing null with null', () => {
    const withoutDate = (terms: string[]) => terms.filter((term) => !term.includes('series_order_date'));

    expect(withoutDate(orderOf('ASC'))).toHaveLength(orderOf('ASC').length - 1);
    expect(withoutDate(orderOf('DESC'))).toHaveLength(orderOf('DESC').length - 2);
    expect(orderOf('DESC').filter((term) => term.includes('series_order_date'))).toEqual([
      '"series_order_date" DESC',
      '("series_order_date" IS NOT NULL AND "series_index" IS NULL) DESC',
    ]);
    expect(withoutDate(orderOf('ASC')).map((term) => term.replace(/ (ASC|DESC)/, ''))).toEqual([
      expect.stringContaining('THEN 2 ELSE 0 END)'),
      ...withoutDate(orderOf('DESC'))
        .slice(1)
        .map((term) => term.replace(/ (ASC|DESC)/, '')),
    ]);
  });

  it('puts the unnumbered issue of a date last ascending and first descending', () => {
    const numbers = (direction: SqlSortDirection) => orderOf(direction).filter((term) => term.includes('"series_index"') && !term.includes('THEN 1'));

    expect(numbers('ASC')).toEqual([expect.stringMatching(/END ASC NULLS LAST$/), '"series_index"::text COLLATE "C" ASC NULLS LAST']);
    expect(numbers('DESC')).toEqual([
      '("series_order_date" IS NOT NULL AND "series_index" IS NULL) DESC',
      expect.stringMatching(/END DESC NULLS LAST$/),
      '"series_index"::text COLLATE "C" DESC NULLS LAST',
    ]);
  });

  it.each(['ASC', 'DESC'] as const)('reads the same in hand-written SQL, %s', (direction) => {
    const unquoted = orderOf(direction).map((term) => term.replace(/"(series_\w+)"/g, '$1'));

    expect(orderTerms(seriesIndexOrderBySql(null, direction))).toEqual(
      unquoted.map((term) => term.replace('series_index::text COLLATE', 'series_index COLLATE')),
    );
    expect(seriesIndexOrderBySql('row', direction).replaceAll('row.', '')).toBe(seriesIndexOrderBySql(null, direction));
  });

  it('lets only a magazine leave the book series order when it picks the book that stands for a group', () => {
    const [newestIssue, ...rest] = orderTerms(seriesLeadOrderBySql('base'));

    expect(newestIssue).toMatch(/^CASE WHEN base\.is_periodical THEN ARRAY\[.*\] END DESC NULLS LAST$/);
    expect(rest).toEqual([...orderTerms(seriesIndexOrderBySql('base', 'ASC')), 'base.added_at ASC', 'base.id ASC']);
  });

  it('takes the newest dated issue as the latest, never an undated or unnumbered book', () => {
    expect(orderTerms(seriesLatestOrderBySql('base')).map((term) => term.replace(/^(CASE|ARRAY).* (ASC|DESC)/, '$1 $2'))).toEqual([
      `${seriesOrderRankSql('base.series_unit', 'base.series_index', 'ASC')} ASC`,
      'base.series_order_date DESC NULLS LAST',
      'ARRAY DESC',
      '(base.series_order_date IS NOT NULL AND base.series_index IS NULL) DESC',
      'CASE DESC NULLS LAST',
      'base.series_index COLLATE "C" DESC NULLS LAST',
      'base.added_at DESC',
      'base.id DESC',
    ]);
  });

  it('keeps the class rank descending, where unnumbered books already come last', () => {
    expect(seriesOrderRankSql('series_unit', 'series_index', 'DESC')).toBe("(CASE WHEN series_unit IN ('chapter', 'issue') THEN 1 ELSE 0 END)");
  });

  it('casts the compared value so Postgres can type the bound parameter', () => {
    const { sql: rendered, params } = new PgDialect().sqlToQuery(compareSeriesIndexSql(records.seriesIndex, '>', '10'));

    expect(rendered).toContain('CASE WHEN $1::text IS NULL');
    expect(rendered).not.toContain('CASE WHEN $1 IS NULL');
    expect(params).toEqual(['10', '10', '10', '10', '10']);
  });

  it('leaves the column side of the comparison uncast so it still matches the series index expression', () => {
    const { sql: rendered } = new PgDialect().sqlToQuery(compareSeriesIndexSql(records.seriesIndex, '>', '10'));

    expect(rendered).toContain('CASE WHEN "records"."series_index" IS NULL');
  });

  it('orders runs on a key that is never null, so books naming no volume compare equal to each other', () => {
    const { sql: rendered, params } = new PgDialect().sqlToQuery(compareSeriesVolumeSql(records.seriesVolumeIndex, '=', null));

    expect(rendered.startsWith('ARRAY[')).toBe(true);
    expect(rendered).toContain('CASE WHEN $');
    expect(rendered).toContain('::text IS NULL');
    expect(params.every((param) => param === null)).toBe(true);
  });
});
