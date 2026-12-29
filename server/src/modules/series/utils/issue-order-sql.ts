import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import { seriesIndexOrderBy, type SeriesOrderColumns, type SqlSortDirection } from '../../../common/utils/series-index-sql.utils';
import { bookMetadata } from '../../../db/schema';

const issueYear = (orderDate: SQLWrapper) => sql`extract(year FROM ${orderDate})`;

/** In either direction, issues that only name a year follow that year's month and day issues. */
export function issueDateOrderBy(orderDate: SQLWrapper, direction: SqlSortDirection, undatedLast = false): SQL[] {
  const publishedDate = bookMetadata.publishedDate;
  if (direction === 'ASC') return [sql`${issueYear(orderDate)} ASC`, sql`${publishedDate} ASC NULLS LAST`];
  // A year-only issue already has January 1 as its stored order date. It only needs to lose ties.
  const nulls = undatedLast ? sql` NULLS LAST` : sql``;
  return [sql`${orderDate} DESC${nulls}`, sql`(${publishedDate} IS NULL) ASC`];
}

export function magazineIssueOrderBy(columns: SeriesOrderColumns, direction: SqlSortDirection): SQL[] {
  return seriesIndexOrderBy(columns, direction, issueDateOrderBy(columns.seriesOrderDate, direction));
}

/** Compares dated issues in oldest-first order. Infinity puts a missing month or day last within its year. */
export function datedIssuePosition(orderDate: SQLWrapper, publishedDate: SQLWrapper): SQL {
  return sql`(${issueYear(orderDate)}, coalesce(${publishedDate}, 'infinity'::date))`;
}
