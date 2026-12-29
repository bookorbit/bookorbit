import { inArray, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { bookMetadata, bookSeriesMemberships } from './schema';
import type * as schema from './schema';

type Executor = Pick<NodePgDatabase<typeof schema>, 'execute'>;

/** Where a book sits in a magazine: its date, or 1 January when only the year is known. */
const ISSUE_ORDER_DATE = sql`coalesce(bm.published_date, make_date(bm.published_year, 1, 1))`;

/**
 * Derives the order date of every magazine issue in scope, on its membership and, for the primary
 * one, on `book_metadata`. An issue also always has unit `issue`, so a book put into a magazine by
 * hand never lands among its volumes. Writes only rows that change; books outside a magazine are
 * untouched, which keeps this free for an ordinary library.
 */
function syncSql(scope: SQL): SQL {
  return sql`
    WITH issue AS (
      SELECT m.book_id, m.series_id, m.display_order, ${ISSUE_ORDER_DATE} AS order_date
      FROM book_series_memberships m
      JOIN book_series s ON s.id = m.series_id AND s.kind = 'periodical'
      JOIN book_metadata bm ON bm.book_id = m.book_id
      WHERE ${scope}
    ), synced AS (
      UPDATE book_series_memberships m
      SET series_order_date = issue.order_date, series_unit = 'issue'
      FROM issue
      WHERE m.book_id = issue.book_id AND m.series_id = issue.series_id
        AND (m.series_order_date IS DISTINCT FROM issue.order_date OR m.series_unit IS DISTINCT FROM 'issue')
    )
    UPDATE book_metadata bm
    SET series_order_date = issue.order_date, series_unit = 'issue'
    FROM issue
    WHERE bm.book_id = issue.book_id AND bm.series_id = issue.series_id AND issue.display_order = 0
      AND (bm.series_order_date IS DISTINCT FROM issue.order_date OR bm.series_unit IS DISTINCT FROM 'issue')
  `;
}

/** Call after writing a published date or a series membership of these books. */
export async function syncIssueOrderDates(executor: Executor, bookIds: readonly number[]): Promise<void> {
  if (bookIds.length === 0) return;
  await executor.execute(syncSql(inArray(sql.raw('m.book_id'), [...bookIds])));
}

/** Repairs drift across the whole database, for startup. */
export async function repairIssueOrderDates(executor: Executor): Promise<void> {
  await executor.execute(syncSql(sql`true`));
  await executor.execute(sql`
    UPDATE ${bookSeriesMemberships} m SET series_order_date = NULL
    FROM book_series s
    WHERE m.series_order_date IS NOT NULL AND s.id = m.series_id AND s.kind <> 'periodical'
  `);
  await executor.execute(sql`
    UPDATE ${bookMetadata} bm SET series_order_date = NULL
    WHERE bm.series_order_date IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM book_series s WHERE s.id = bm.series_id AND s.kind = 'periodical')
  `);
}
