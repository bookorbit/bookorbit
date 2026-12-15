import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { ReadingHistoryRepository, type ReadingHistoryScope } from './reading-history.repository';

const dialect = new PgDialect();
const SCOPE: ReadingHistoryScope = { userId: 1, libraryIds: null, contentFilters: undefined, timeZone: 'UTC' };
const ALL_TIME = { from: null, until: null };

function makeRepo(rows: unknown[] = [{}]) {
  const execute = vi.fn().mockResolvedValue({ rows });
  return { repo: new ReadingHistoryRepository({ execute } as never), execute };
}

function rendered(execute: ReturnType<typeof vi.fn>): string {
  return dialect.sqlToQuery(execute.mock.calls[0]![0] as SQL).sql.replace(/\s+/g, ' ');
}

describe('ReadingHistoryRepository numbering', () => {
  it('numbers finishes per work, so a second linked edition is a re-read, while the rating stays with each book', async () => {
    const { repo, execute } = makeRepo([{ total: 0 }]);

    await repo.count(SCOPE, { period: ALL_TIME, outcomes: ['completed'], search: null, bookId: null, sort: 'newest' });

    const text = rendered(execute);
    // A read whose book was deleted has no work key and stays in a partition of its own.
    expect(text).toContain(
      `coalesce(coalesce('g' || (SELECT bl.group_id FROM book_links bl WHERE bl.book_id = ra.book_id), 'b' || ra.book_id), 'r' || ra.id) as work_key`,
    );
    expect(text).toContain(`row_number() over ( partition by ra.work_key, ra.outcome = 'completed' order by coalesce(ra.started_on, ra.ended_on)`);
    expect(text).toContain(`over (partition by ra.work_key) as completed_reads`);
    expect(text).toContain(
      `partition by coalesce(ra.book_id, -ra.id), ra.outcome = 'completed' order by ra.ended_on desc nulls last, ra.id desc ) = 1 as latest_completed`,
    );
  });

  it('counts distinct works in the period totals and ranks the most re-read work', async () => {
    const totals = makeRepo([{ reads: 2, books: 1 }]);
    await expect(totals.repo.totals(SCOPE, ALL_TIME)).resolves.toMatchObject({ reads: 2, books: 1 });
    expect(rendered(totals.execute)).toContain(
      `count(distinct numbered.work_key) filter (where "reading_attempts"."outcome" = 'completed')::int as books`,
    );

    const records = makeRepo([]);
    await records.repo.records(SCOPE, ALL_TIME);
    const texts = records.execute.mock.calls.map((call) => dialect.sqlToQuery(call[0] as SQL).sql);
    expect(texts.filter((text) => text.includes('count(*) over (partition by numbered.work_key)'))).toHaveLength(1);
    expect(texts.some((text) => text.includes('partition by coalesce("reading_attempts"."book_id"'))).toBe(false);
  });
});

describe('ReadingHistoryRepository magazine issues', () => {
  const FILTER = { period: ALL_TIME, outcomes: ['completed' as const], search: null, bookId: null, sort: 'newest' as const };

  it('says which issue was read, and nothing new of a book of a series or a deleted one', async () => {
    const dates = { published_date: '1928-07-01', published_year: 1928, published_date_precision: 'month', issue_end_date: '1928-08-01' };
    const issue = { ...dates, series_index: '7', issue_number_end: '8', series_volume_index: '3', issue_label: null, issue_special: false };
    const { repo, execute } = makeRepo([
      { ...issue, id: 1, book_id: 10, series_name: 'Amazing Stories', series_kind: 'periodical' },
      { ...issue, id: 2, book_id: 11, series_name: 'Dune', series_kind: 'books' },
      { id: 3, book_id: null, title: 'Gone', series_name: null, series_kind: null },
    ]);

    const [read, ordinary, deleted] = await repo.list(SCOPE, FILTER, 0, 20);

    expect(read).toMatchObject({
      seriesName: 'Amazing Stories',
      seriesIndex: '7',
      issue: { date: '1928-07-01', precision: 'month', endDate: '1928-08-01', number: '7', numberEnd: '8', volume: '3', label: null, special: false },
    });
    expect(ordinary).not.toHaveProperty('issue');
    expect(deleted).not.toHaveProperty('issue');
    expect(execute).toHaveBeenCalledTimes(1);
    // A bare date column comes back from node-postgres as a Date at local midnight.
    expect(rendered(execute)).toContain(`"book_metadata"."published_date"::text as published_date`);
    expect(rendered(execute)).toContain(`"book_metadata"."issue_end_date"::text as issue_end_date`);
  });
});

describe('ReadingHistoryRepository CAWPILE', () => {
  const FILTER = { period: ALL_TIME, outcomes: ['completed' as const], search: null, bookId: null, sort: 'newest' as const };
  const SCORES = { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 };

  it('lists a read with its own scores, else the book scores where History shows the book stars', async () => {
    const { repo, execute } = makeRepo([
      { id: 1, cawpile: { variant: 'fiction', ...SCORES } },
      { id: 2, cawpile: null },
    ]);

    const items = await repo.list(SCOPE, FILTER, 0, 20);

    const query = dialect.sqlToQuery(execute.mock.calls[0]![0] as SQL);
    const text = query.sql.replace(/\s+/g, ' ');
    expect(text).toContain(
      `coalesce(case when reading_attempts.cawpile_variant is null then null else json_build_object('variant', reading_attempts.cawpile_variant, 'c', reading_attempts.cawpile_c, 'a', reading_attempts.cawpile_a, 'w', reading_attempts.cawpile_w, 'p', reading_attempts.cawpile_p, 'i', reading_attempts.cawpile_i, 'l', reading_attempts.cawpile_l, 'e', reading_attempts.cawpile_e) end, case when numbered.latest_completed and "reading_attempts"."rating" is null then ( select case when ubr.cawpile_variant is null`,
    );
    const owner = text.match(
      /from "user_book_ratings" ubr where ubr\.user_id = \$(\d+) and ubr\.book_id = "reading_attempts"\."book_id" \) end\) as cawpile/,
    );
    expect(owner).not.toBeNull();
    expect(query.params[Number(owner![1]) - 1]).toBe(SCOPE.userId);
    expect(items.map((item) => item.cawpile)).toEqual([{ variant: 'fiction', scores: SCORES, score: 8.4 }, null]);
  });

  it('finds an owned read with its own stars and scores', async () => {
    const { repo, execute } = makeRepo([
      {
        id: 3,
        book_id: 40,
        started_on: null,
        ended_on: '2026-01-01',
        latest_completed: true,
        rating: 4,
        rating_exact: 3.5,
        cawpile: { variant: 'nonfiction', ...SCORES },
      },
    ]);

    await expect(repo.findOwnedRead(1, 3)).resolves.toEqual({
      id: 3,
      bookId: 40,
      startedOn: null,
      endedOn: '2026-01-01',
      latestCompleted: true,
      rating: 4,
      ratingExact: 3.5,
      cawpile: { variant: 'nonfiction', scores: SCORES, score: 8.4 },
    });
    expect(rendered(execute)).toContain(
      `"reading_attempts"."rating" as rating, "reading_attempts"."rating_exact" as rating_exact, case when reading_attempts.cawpile_variant is null`,
    );
  });

  function updateRepo() {
    const where = vi.fn().mockResolvedValue(undefined);
    const set = vi.fn().mockReturnValue({ where });
    const update = vi.fn().mockReturnValue({ set });
    return { repo: new ReadingHistoryRepository({ update } as never), set, where };
  }

  it('writes scores beside the stars only when a CAWPILE rating is saved, keeping updatedAt', async () => {
    const stars = updateRepo();
    await stars.repo.setReadRating(1, 3, 2);
    expect(Object.keys(stars.set.mock.calls[0]![0] as object).sort()).toEqual(['rating', 'ratingExact', 'updatedAt']);

    const scored = updateRepo();
    await scored.repo.setReadRating(1, 3, 4, { variant: 'fiction', scores: SCORES });
    expect(scored.set.mock.calls[0]![0]).toMatchObject({
      rating: 4,
      ratingExact: null,
      cawpileVariant: 'fiction',
      cawpileC: 9,
      cawpileA: 8,
      cawpileW: 9,
      cawpileP: 7,
      cawpileI: 8,
      cawpileL: 8,
      cawpileE: 10,
    });
  });

  it('clears a read scores and leaves its stars', async () => {
    const { repo, set } = updateRepo();
    await repo.clearReadCawpile(1, 3);
    const values = set.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(values)).not.toContain('rating');
    expect(Object.keys(values)).not.toContain('ratingExact');
    expect(values).toMatchObject({
      cawpileVariant: null,
      cawpileC: null,
      cawpileA: null,
      cawpileW: null,
      cawpileP: null,
      cawpileI: null,
      cawpileL: null,
      cawpileE: null,
    });
  });
});
