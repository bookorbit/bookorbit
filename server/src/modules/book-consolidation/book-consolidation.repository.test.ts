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

    expect(Object.keys(select.mock.calls[0]![0] as object)).toEqual(expect.arrayContaining(['cawpileVariant', 'cawpileC', 'cawpileE']));
    expect(attempts.map((attempt) => [attempt.side, attempt.rating, attempt.cawpile])).toEqual([
      ['target', 4, { variant: 'fiction', scores: SCORES, score: 8.4 }],
      ['source', 3, null],
    ]);
  });

  it('writes an inherited rating with its scores, clears them when asked to, and leaves them otherwise', async () => {
    const where = vi.fn().mockResolvedValue(undefined);
    const set = vi.fn().mockReturnValue({ where });
    const tx = { update: vi.fn().mockReturnValue({ set }) };
    const repo = new BookConsolidationRepository();

    await repo.updateAttempt(tx as never, { id: 5, rating: 4, cawpile: { variant: 'nonfiction', scores: SCORES } });
    await repo.updateAttempt(tx as never, { id: 5, rating: 2, cawpile: null });
    await repo.updateAttempt(tx as never, { id: 5, endedOn: '2024-02-01' });

    expect(set.mock.calls[0]![0]).toMatchObject({ rating: 4, cawpileVariant: 'nonfiction', cawpileC: 9, cawpileE: 10 });
    expect(set.mock.calls[0]![0]).not.toHaveProperty('cawpile');
    expect(set.mock.calls[1]![0]).toMatchObject({ rating: 2, cawpileVariant: null, cawpileC: null, cawpileE: null });
    expect(Object.keys(set.mock.calls[2]![0] as object).sort()).toEqual(['endedOn', 'updatedAt']);
  });
});
