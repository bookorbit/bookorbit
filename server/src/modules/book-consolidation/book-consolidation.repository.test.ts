import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { BookConsolidationRepository } from './book-consolidation.repository';

const dialect = new PgDialect();
const flat = (query: SQL) => dialect.sqlToQuery(query).sql.replace(/\s+/g, ' ');
const SCORES = { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 };

describe('BookConsolidationRepository CAWPILE', () => {
  it('moves a rating row whole and gives the kept book the scores of the read its stars come from', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });

    await new BookConsolidationRepository().reconcileRatings({ execute } as never, 1, 2);

    const [, move, reconcile] = execute.mock.calls.map(([query]) => flat(query as SQL));
    expect(move).toContain('update user_book_ratings r set book_id = $1, updated_at = now() where r.book_id = $2');
    expect(reconcile).toContain(
      'select distinct on (user_id) user_id, rating, rating_exact, cawpile_variant, cawpile_c, cawpile_a, cawpile_w, cawpile_p, cawpile_i, cawpile_l, cawpile_e from reading_attempts',
    );
    expect(reconcile).toContain('latest.rating is not null');
  });

  it('keeps the kept book’s scores when the read it takes stars from has none, as stars set by hand do', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });

    await new BookConsolidationRepository().reconcileRatings({ execute } as never, 1, 2);

    const reconcile = flat(execute.mock.calls[2]![0] as SQL);
    expect(reconcile).toContain(
      'set rating = latest.rating, rating_exact = latest.rating_exact, cawpile_variant = coalesce(latest.cawpile_variant, r.cawpile_variant), cawpile_c = coalesce(latest.cawpile_c, r.cawpile_c), cawpile_a = coalesce(latest.cawpile_a, r.cawpile_a), cawpile_w = coalesce(latest.cawpile_w, r.cawpile_w), cawpile_p = coalesce(latest.cawpile_p, r.cawpile_p), cawpile_i = coalesce(latest.cawpile_i, r.cawpile_i), cawpile_l = coalesce(latest.cawpile_l, r.cawpile_l), cawpile_e = coalesce(latest.cawpile_e, r.cawpile_e), updated_at = now()',
    );
    expect(reconcile).toContain(
      'and ((r.rating, r.rating_exact) is distinct from (latest.rating, latest.rating_exact) or (latest.cawpile_variant is not null and (r.cawpile_variant, r.cawpile_c, r.cawpile_a, r.cawpile_w, r.cawpile_p, r.cawpile_i, r.cawpile_l, r.cawpile_e) is distinct from (latest.cawpile_variant, latest.cawpile_c, latest.cawpile_a, latest.cawpile_w, latest.cawpile_p, latest.cawpile_i, latest.cawpile_l, latest.cawpile_e)))',
    );
  });

  it('loads each attempt with its scores, null when it has none', async () => {
    const base = {
      userId: 7,
      startedOn: null,
      endedOn: '2024-01-01',
      outcome: 'completed',
      externalProvider: null,
      externalId: null,
      deletedAt: null,
    };
    const rows = [
      {
        ...base,
        id: 1,
        bookId: 1,
        rating: 4,
        ratingExact: 3.5,
        cawpileVariant: 'fiction',
        cawpileC: 9,
        cawpileA: 8,
        cawpileW: 9,
        cawpileP: 7,
        cawpileI: 8,
        cawpileL: 8,
        cawpileE: 10,
      },
      {
        ...base,
        id: 2,
        bookId: 2,
        rating: 3,
        ratingExact: null,
        cawpileVariant: null,
        cawpileC: null,
        cawpileA: null,
        cawpileW: null,
        cawpileP: null,
        cawpileI: null,
        cawpileL: null,
        cawpileE: null,
      },
    ];
    const chain = { from: vi.fn(), where: vi.fn(), for: vi.fn().mockResolvedValue(rows) };
    chain.from.mockReturnValue(chain);
    chain.where.mockReturnValue(chain);
    const select = vi.fn().mockReturnValue(chain);

    const attempts = await new BookConsolidationRepository().loadAttempts({ select } as never, [7], [1, 2]);

    expect(Object.keys(select.mock.calls[0]![0] as object)).toEqual(
      expect.arrayContaining(['ratingExact', 'cawpileVariant', 'cawpileC', 'cawpileE']),
    );
    expect(attempts.map((attempt) => [attempt.side, attempt.rating, attempt.ratingExact, attempt.cawpile])).toEqual([
      ['target', 4, 3.5, { variant: 'fiction', scores: SCORES, score: 8.4 }],
      ['source', 3, null, null],
    ]);
  });

  it('writes an inherited rating with its scores, clears them when asked to, and leaves them otherwise', async () => {
    const where = vi.fn().mockResolvedValue(undefined);
    const set = vi.fn().mockReturnValue({ where });
    const tx = { update: vi.fn().mockReturnValue({ set }) };
    const repo = new BookConsolidationRepository();

    await repo.updateAttempt(tx as never, { id: 5, rating: 4, ratingExact: 3.5, cawpile: { variant: 'nonfiction', scores: SCORES } });
    await repo.updateAttempt(tx as never, { id: 5, rating: 2, cawpile: null });
    await repo.updateAttempt(tx as never, { id: 5, endedOn: '2024-02-01' });

    expect(set.mock.calls[0]![0]).toMatchObject({ rating: 4, ratingExact: 3.5, cawpileVariant: 'nonfiction', cawpileC: 9, cawpileE: 10 });
    expect(set.mock.calls[0]![0]).not.toHaveProperty('cawpile');
    expect(set.mock.calls[1]![0]).toMatchObject({ rating: 2, cawpileVariant: null, cawpileC: null, cawpileE: null });
    expect(Object.keys(set.mock.calls[2]![0] as object).sort()).toEqual(['endedOn', 'updatedAt']);
  });
});

describe('BookConsolidationRepository issue order date', () => {
  it('starts the date of the kept book over, so one merged out of a magazine keeps none', async () => {
    const order: string[] = [];
    const where = vi.fn((clause: SQL) => {
      order.push(`clear ${flat(clause)}`);
      return Promise.resolve();
    });
    const set = vi.fn().mockReturnValue({ where });
    const execute = vi.fn((query: SQL) => {
      order.push(flat(query).trim().slice(0, 13));
      return Promise.resolve({ rows: [] });
    });

    await new BookConsolidationRepository().syncIssueOrderDate({ update: vi.fn().mockReturnValue({ set }), execute } as never, 1);

    expect(set).toHaveBeenCalledWith({ seriesOrderDate: null });
    expect(order).toEqual(['clear "book_metadata"."book_id" = $1', 'WITH issue AS']);
    expect(dialect.sqlToQuery(execute.mock.calls[0]![0]).params).toEqual([1]);
  });
});

describe('BookConsolidationRepository PDF page bookmarks', () => {
  const run = async (call: (repository: BookConsolidationRepository, tx: never) => Promise<void>) => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    await call(new BookConsolidationRepository(), { execute } as never);
    return execute.mock.calls.map(([query]) => flat(query as SQL).trim());
  };
  const indexOfStatement = (statements: string[], fragment: string) => statements.findIndex((statement) => statement.includes(fragment));

  describe('merging one book into another', () => {
    it('pairs a live page bookmark with the live one the kept book holds on the same file and page', async () => {
      const statements = await run((repository, tx) => repository.moveReaderRows(tx, 1, 2));

      const dedupe = statements[indexOfStatement(statements, 'delete from bookmarks where id in (select loser from pairs)')]!;
      expect(dedupe).toContain(
        'or (s.page_index is not null and s.deleted_at is null and t.deleted_at is null and t.page_index = s.page_index and t.book_file_id = s.book_file_id)',
      );
      expect(dedupe).toContain('t.book_id = $1 and t.user_id = s.user_id');
      expect(dedupe).toContain('where s.book_id = $2');
    });

    it('still lets a live row beat a tombstone and the newer edit win among page pairs', async () => {
      const statements = await run((repository, tx) => repository.moveReaderRows(tx, 1, 2));

      const dedupe = statements[indexOfStatement(statements, 'delete from bookmarks where id in (select loser from pairs)')]!;
      expect(dedupe).toContain('when (s.deleted_at is null) <> (t.deleted_at is null) then (case when s.deleted_at is null then t.id else s.id end)');
      expect(dedupe).toContain('when s.updated_at > t.updated_at then t.id else s.id end as loser');
    });

    it('drops the losers before it moves any bookmark, so the page index cannot collide', async () => {
      const statements = await run((repository, tx) => repository.moveReaderRows(tx, 1, 2));

      const dedupe = indexOfStatement(statements, 'delete from bookmarks where id in (select loser from pairs)');
      const move = indexOfStatement(statements, 'update bookmarks set book_id = $1');
      expect(dedupe).toBeGreaterThan(-1);
      expect(move).toBeGreaterThan(dedupe);
    });
  });

  describe('merging a queued audiobook', () => {
    it('moves a reader’s Up Next entry to the kept book unless that reader already queued it', async () => {
      const statements = await run((repository, tx) => repository.moveReaderRows(tx, 1, 2));

      expect(statements[indexOfStatement(statements, 'update audiobook_up_next_items')]).toBe(
        'update audiobook_up_next_items u set book_id = $1 where u.book_id = $2 and not exists (select 1 from audiobook_up_next_items t where t.book_id = $3 and t.user_id = u.user_id)',
      );
    });
  });

  describe('retiring a duplicate file', () => {
    it('removes the older of two live bookmarks on one page before the file ids are repointed', async () => {
      const statements = await run((repository, tx) => repository.retireFileRow(tx, 11, 12));

      const loserOlder = statements[indexOfStatement(statements, 'delete from bookmarks x using bookmarks y')]!;
      const survivorOlder = statements[indexOfStatement(statements, 'delete from bookmarks y using bookmarks x')]!;
      expect(loserOlder).toBe(
        'delete from bookmarks x using bookmarks y where x.book_file_id = $1 and y.book_file_id = $2 and x.page_index is not null and y.page_index = x.page_index and x.deleted_at is null and y.deleted_at is null and y.user_id = x.user_id and y.book_id = x.book_id and y.updated_at >= x.updated_at',
      );
      expect(survivorOlder).toBe(
        'delete from bookmarks y using bookmarks x where y.book_file_id = $1 and x.book_file_id = $2 and x.page_index is not null and y.page_index = x.page_index and x.deleted_at is null and y.deleted_at is null and y.user_id = x.user_id and y.book_id = x.book_id and x.updated_at > y.updated_at',
      );
    });

    it('lets the surviving file keep a tie, as a progress row does', async () => {
      const statements = await run((repository, tx) => repository.retireFileRow(tx, 11, 12));

      expect(statements[indexOfStatement(statements, 'delete from bookmarks x using bookmarks y')]).toContain('y.updated_at >= x.updated_at');
      expect(statements[indexOfStatement(statements, 'delete from bookmarks y using bookmarks x')]).toContain('x.updated_at > y.updated_at');
    });

    it('settles both collisions before the bookmarks are repointed to the surviving file', async () => {
      const statements = await run((repository, tx) => repository.retireFileRow(tx, 11, 12));

      const repoint = indexOfStatement(statements, 'update bookmarks set book_file_id = $1 where book_file_id = $2');
      expect(repoint).toBeGreaterThan(-1);
      expect(indexOfStatement(statements, 'delete from bookmarks x using bookmarks y')).toBeLessThan(repoint);
      expect(indexOfStatement(statements, 'delete from bookmarks y using bookmarks x')).toBeLessThan(repoint);
    });
  });
});

describe('BookConsolidationRepository sort text', () => {
  it('preserves a carried embedded Sort Title when merge replaces the target title', async () => {
    const returning = vi.fn().mockResolvedValue([{ id: 1 }]);
    const where = vi.fn().mockReturnValue({ returning });
    const set = vi.fn().mockReturnValue({ where });
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ book_id: 1, title: 'The Old', language: 'en', sort_title: 'Old, The', source: 'auto', version: 1 }] })
      .mockResolvedValueOnce({
        rows: [{ book_id: 1, title: 'The New', language: 'en', sort_title: 'Custom Embedded', source: 'embedded', version: null }],
      });

    await new BookConsolidationRepository().writeMetadata(
      { update: vi.fn().mockReturnValue({ set }), execute } as never,
      1,
      { title: 'The New', sortTitle: 'Custom Embedded', sortTitleSource: 'embedded', sortTitleRulesVersion: null },
      null,
    );

    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('recomputes a carried automatic Sort Title when the merged language disagrees with it', async () => {
    const returning = vi.fn().mockResolvedValue([{ id: 1 }]);
    const where = vi.fn().mockReturnValue({ returning });
    const set = vi.fn().mockReturnValue({ where });
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ book_id: 1, title: 'Die Hard', language: 'en', sort_title: 'Die Hard', source: 'auto', version: 1 }] })
      .mockResolvedValueOnce({ rows: [{ book_id: 1, title: 'Die Hard', language: 'en', sort_title: 'Hard, Die', source: 'auto', version: 1 }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    await new BookConsolidationRepository().writeMetadata(
      { update: vi.fn().mockReturnValue({ set }), execute } as never,
      1,
      { title: 'Die Hard', sortTitle: 'Hard, Die', sortTitleSource: 'auto', sortTitleRulesVersion: 1 },
      null,
    );

    const updateSql = dialect.sqlToQuery(execute.mock.calls[2]![0] as SQL);
    expect(updateSql.sql).toContain('UPDATE book_metadata bm');
    expect(updateSql.params).toContain('Die Hard');
  });

  it('refreshes both removed and inserted series Sort Names with optimistic staleness checks', async () => {
    const returning = vi.fn().mockResolvedValue([{ seriesId: 10 }]);
    const where = vi.fn().mockReturnValue({ returning });
    const del = vi.fn().mockReturnValue({ where });
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ series_id: 20 }] })
      .mockResolvedValueOnce({
        rows: [
          { id: 10, name: 'The Old Saga', sort_name: 'The Old Saga', source: 'auto', version: 1 },
          { id: 20, name: 'The New Saga', sort_name: 'New Saga, The', source: 'auto', version: 1 },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ series_id: 10, language: 'en', members: 1 }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    await new BookConsolidationRepository().replaceSeries({ delete: del, execute } as never, 1, 2);

    const readSeries = dialect.sqlToQuery(execute.mock.calls[1]![0] as SQL);
    expect(readSeries.params).toEqual([10, 20]);

    const updateSeries = dialect.sqlToQuery(execute.mock.calls[3]![0] as SQL);
    expect(updateSeries.sql).toContain('bs.name IS NOT DISTINCT FROM v.expected_name');
    expect(updateSeries.sql).toContain('bs.sort_name IS NOT DISTINCT FROM v.expected_sort');
    expect(updateSeries.sql).toContain('bs.sort_name_rules_version IS NOT DISTINCT FROM v.expected_version');
    expect(updateSeries.params).toContain('Old Saga, The');
  });
});
