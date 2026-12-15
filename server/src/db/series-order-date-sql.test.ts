import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { repairIssueOrderDates, syncIssueOrderDates } from './series-order-date-sql';

async function statements(run: (executor: { execute: ReturnType<typeof vi.fn> }) => Promise<void>) {
  const execute = vi.fn().mockResolvedValue({ rows: [] });
  await run({ execute });
  return execute.mock.calls.map(([statement]) => {
    const { sql, params } = new PgDialect().sqlToQuery(statement as SQL);
    return { sql: sql.replace(/\s+/g, ' ').trim(), params };
  });
}

describe('syncIssueOrderDates', () => {
  it('dates the issues among these books, by their date or the first day of their year', async () => {
    const [sync, ...rest] = await statements((executor) => syncIssueOrderDates(executor as never, [7, 8]));

    expect(rest).toEqual([]);
    expect(sync!.params).toEqual([7, 8]);
    expect(sync!.sql).toContain('coalesce(bm.published_date, make_date(bm.published_year, 1, 1)) AS order_date');
    expect(sync!.sql).toContain("JOIN book_series s ON s.id = m.series_id AND s.kind = 'periodical'");
    expect(sync!.sql).toContain('WHERE m.book_id in ($1, $2)');
  });

  it('writes the membership, and the metadata only for the first series, in one statement', async () => {
    const [sync] = await statements((executor) => syncIssueOrderDates(executor as never, [7]));

    expect(sync!.sql).toContain("UPDATE book_series_memberships m SET series_order_date = issue.order_date, series_unit = 'issue' FROM issue");
    expect(sync!.sql).toContain("UPDATE book_metadata bm SET series_order_date = issue.order_date, series_unit = 'issue' FROM issue");
    expect(sync!.sql).toContain('bm.series_id = issue.series_id AND issue.display_order = 0');
  });

  it('writes only what changes', async () => {
    const [sync] = await statements((executor) => syncIssueOrderDates(executor as never, [7]));

    expect(sync!.sql).toContain("(m.series_order_date IS DISTINCT FROM issue.order_date OR m.series_unit IS DISTINCT FROM 'issue')");
    expect(sync!.sql).toContain("(bm.series_order_date IS DISTINCT FROM issue.order_date OR bm.series_unit IS DISTINCT FROM 'issue')");
  });

  it('runs nothing for no books', async () => {
    expect(await statements((executor) => syncIssueOrderDates(executor as never, []))).toEqual([]);
  });
});

describe('repairIssueOrderDates', () => {
  it('dates every issue, then clears the date of every book that is none', async () => {
    const [sync, memberships, metadata, ...rest] = await statements((executor) => repairIssueOrderDates(executor as never));

    expect(rest).toEqual([]);
    expect(sync!.sql).toContain('JOIN book_metadata bm ON bm.book_id = m.book_id WHERE true');
    expect(memberships!.sql).toBe(
      `UPDATE "book_series_memberships" m SET series_order_date = NULL FROM book_series s WHERE m.series_order_date IS NOT NULL AND s.id = m.series_id AND s.kind <> 'periodical'`,
    );
    expect(metadata!.sql).toBe(
      `UPDATE "book_metadata" bm SET series_order_date = NULL WHERE bm.series_order_date IS NOT NULL AND NOT EXISTS (SELECT 1 FROM book_series s WHERE s.id = bm.series_id AND s.kind = 'periodical')`,
    );
  });
});
