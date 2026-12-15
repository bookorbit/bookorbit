import { PgDialect } from 'drizzle-orm/pg-core';

import { bookSeries } from '../../db/schema';
import { SeriesIdentityService } from './series-identity.service';

const dialect = new PgDialect();

function flattenSql(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(flattenSql).join(' ');
  if (!value || typeof value !== 'object') return '';

  const record = value as { queryChunks?: unknown[]; value?: unknown };
  return [flattenSql(record.value), flattenSql(record.queryChunks)].join(' ');
}

function makeInsertDb(rows: Array<{ id: number }> = [{ id: 42 }]) {
  const returning = vi.fn().mockResolvedValue(rows);
  const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = vi.fn().mockReturnValue({ values });
  return { db: { insert } as never, insert, values, onConflictDoUpdate, returning };
}

function makeSelectDb(rows: Array<{ id: number }> = [{ id: 42 }]) {
  const limit = vi.fn().mockResolvedValue(rows);
  const orderBy = vi.fn().mockReturnValue({ limit });
  const where = vi.fn().mockReturnValue({ orderBy });
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  return { db: { select } as never, select, from, where, orderBy, limit };
}

/** A select that answers the kinds of the primary series of some books, beside the insert that resolves the name. */
function makePatchDb(primaryKinds: string[], id = 88) {
  const insertDb = makeInsertDb([{ id }]);
  const groupBy = vi.fn().mockResolvedValue(primaryKinds.map((kind) => ({ kind })));
  const where = vi.fn().mockReturnValue({ groupBy });
  const select = vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ innerJoin: vi.fn().mockReturnValue({ where }) }) });
  return { ...insertDb, db: { insert: insertDb.insert, select } as never, select, where };
}

describe('SeriesIdentityService', () => {
  it('normalizes names for identity while preserving display casing', () => {
    const service = new SeriesIdentityService({} as never);

    expect(service.normalizeName('  The   Expanse  ')).toBe('the expanse');
    expect(service.normalizeName('   ')).toBeNull();
    expect(service.normalizeName(null)).toBeNull();
    expect(service.normalizeDisplayName('  The   Expanse  ')).toBe('The Expanse');
    expect(service.normalizeDisplayName('   ')).toBeNull();
  });

  it('does not create a series row for blank names', async () => {
    const { db, insert } = makeInsertDb();
    const service = new SeriesIdentityService(db);

    await expect(service.resolveSeriesId('   ')).resolves.toBeNull();

    expect(insert).not.toHaveBeenCalled();
  });

  it('upserts a series row by normalized name and returns the stable id', async () => {
    const { db, insert, values, onConflictDoUpdate, returning } = makeInsertDb([{ id: 77 }]);
    const service = new SeriesIdentityService(db);

    const id = await service.resolveSeriesId('  Dune   Chronicles  ');

    expect(id).toBe(77);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith({ name: 'Dune Chronicles', normalizedName: 'dune chronicles', kind: 'books' });
    const conflictConfig = onConflictDoUpdate.mock.calls[0]![0] as { target: unknown[]; set: Record<string, unknown> };
    expect(conflictConfig.target).toEqual([bookSeries.normalizedName, bookSeries.kind]);
    expect(conflictConfig.set).toEqual({ updatedAt: expect.any(Date) });
    expect(conflictConfig.set).not.toHaveProperty('name');
    expect(returning).toHaveBeenCalledTimes(1);
  });

  it('resolves a magazine under its own kind, so a book series of that name is another row', async () => {
    const { db, values } = makeInsertDb([{ id: 78 }]);
    const service = new SeriesIdentityService(db);

    await expect(service.resolveSeriesId('Dune', db, 'periodical')).resolves.toBe(78);

    expect(values).toHaveBeenCalledWith({ name: 'Dune', normalizedName: 'dune', kind: 'periodical' });
  });

  it('returns null when series resolution produces no row', async () => {
    const { db } = makeInsertDb([]);
    const service = new SeriesIdentityService(db);

    await expect(service.resolveSeriesId('Dune')).resolves.toBeNull();
  });

  it('leaves metadata untouched when seriesName is absent or undefined', async () => {
    const { db, insert } = makeInsertDb();
    const service = new SeriesIdentityService(db);
    const withoutSeries = { title: 'Dune' };
    const undefinedSeries = { title: 'Dune Messiah', seriesName: undefined };

    await expect(service.resolveMetadataPatch(withoutSeries)).resolves.toBe(withoutSeries);
    await expect(service.resolveMetadataPatch(undefinedSeries)).resolves.toBe(undefinedSeries);

    expect(insert).not.toHaveBeenCalled();
  });

  it('adds seriesId and trims seriesName when metadata includes a series', async () => {
    const { db } = makeInsertDb([{ id: 88 }]);
    const service = new SeriesIdentityService(db);

    const patch = await service.resolveMetadataPatch({ bookId: 1, title: 'Caliban War', seriesName: '  The   Expanse  ' });

    expect(patch).toEqual({ bookId: 1, title: 'Caliban War', seriesName: 'The Expanse', seriesId: 88 });
  });

  it('clears seriesId when metadata clears seriesName', async () => {
    const { db, insert } = makeInsertDb();
    const service = new SeriesIdentityService(db);

    const patch = await service.resolveMetadataPatch({ bookId: 1, seriesName: '   ' });

    expect(patch).toEqual({ bookId: 1, seriesName: null, seriesId: null });
    expect(insert).not.toHaveBeenCalled();
  });

  describe('the kind a series name in a metadata patch means', () => {
    const patch = { seriesName: 'Wired' };

    it.each([
      ['periodical', 'every book leads with a magazine', ['periodical']],
      ['books', 'the books lead with both kinds', ['books', 'periodical']],
      ['books', 'the books lead with a book series', ['books']],
      ['books', 'the books are in no series', []],
    ])('is %s when %s', async (kind, _case, primaryKinds) => {
      const { db, values } = makePatchDb(primaryKinds);
      const service = new SeriesIdentityService(db);

      await service.resolveMetadataPatch(patch, db, { bookIds: [4, 5] });

      expect(values).toHaveBeenCalledWith({ name: 'Wired', normalizedName: 'wired', kind });
    });

    it('looks only at the primary series of the books the patch is for', async () => {
      const { db, where } = makePatchDb(['periodical']);

      await new SeriesIdentityService(db).resolveMetadataPatch(patch, db, { bookIds: [4, 5] });

      const { sql, params } = dialect.sqlToQuery(where.mock.calls[0]![0]);
      expect(sql).toBe(`("book_series_memberships"."book_id" in ($1, $2) and "book_series_memberships"."display_order" = $3)`);
      expect(params).toEqual([4, 5, 0]);
    });

    it('is the one the caller states, without asking what the books are in', async () => {
      const { db, select, values } = makePatchDb(['books']);

      await expect(new SeriesIdentityService(db).resolveMetadataPatch(patch, db, { kind: 'periodical', bookIds: [4] })).resolves.toEqual({
        seriesName: 'Wired',
        seriesId: 88,
      });

      expect(values).toHaveBeenCalledWith({ name: 'Wired', normalizedName: 'wired', kind: 'periodical' });
      expect(select).not.toHaveBeenCalled();
    });

    it('is not asked for when the patch clears the series', async () => {
      const { db, select, insert } = makePatchDb(['periodical']);

      await expect(new SeriesIdentityService(db).resolveMetadataPatch({ seriesName: null }, db, { bookIds: [4] })).resolves.toEqual({
        seriesName: null,
        seriesId: null,
      });

      expect(select).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
    });
  });

  it('runs all startup backfill statements without requiring manual data migration SQL', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const service = new SeriesIdentityService({ execute } as never);

    await service.backfillMissingSeriesIds();

    expect(execute).toHaveBeenCalledTimes(3);
    const createSeriesSql = flattenSql(execute.mock.calls[0]![0]).replace(/\s+/g, ' ');
    expect(createSeriesSql).toContain('regexp_replace');
    expect(createSeriesSql).toContain('replace');
    expect(createSeriesSql).toContain('chr(160)');
    expect(createSeriesSql).toContain('btrim(regexp_replace');
    expect(createSeriesSql).toContain('ON CONFLICT (normalized_name, kind) DO NOTHING');
    expect(createSeriesSql).not.toContain('DO UPDATE SET');
    expect(createSeriesSql).not.toContain('excluded.name');
  });

  it('leaves a book in the series of its name at startup, whatever the kind', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);

    await new SeriesIdentityService({ execute } as never).backfillMissingSeriesIds();

    const [createSeries, linkBooks] = execute.mock.calls.map(([statement]) => dialect.sqlToQuery(statement).sql.replace(/\s+/g, ' '));
    expect(createSeries).toContain('LEFT JOIN book_series held ON held.id = "book_metadata"."series_id"');
    expect(createSeries).toContain('(held.id IS NULL OR held.normalized_name IS DISTINCT FROM');
    expect(linkBooks).toContain(`AND "book_series"."kind" = 'books'`);
    expect(linkBooks).toContain(
      'AND NOT EXISTS ( SELECT 1 FROM book_series held WHERE held.id = "book_metadata"."series_id" AND held.normalized_name = "book_series"."normalized_name" )',
    );
  });

  it('runs backfill inside a transaction on initialization', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const tx = { execute } as never;
    const transaction = vi.fn().mockImplementation(async (cb: (tx: typeof tx) => Promise<void>) => cb(tx));
    const service = new SeriesIdentityService({ transaction } as never);
    const backfill = vi.spyOn(service, 'backfillMissingSeriesIds').mockResolvedValue(undefined);
    const backfillMemberships = vi.spyOn(service, 'backfillMissingSeriesMemberships').mockResolvedValue(undefined);

    await service.onModuleInit();

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(backfill).toHaveBeenCalledTimes(1);
    expect(backfill).toHaveBeenCalledWith(tx);
    expect(backfillMemberships).toHaveBeenCalledTimes(1);
    expect(backfillMemberships).toHaveBeenCalledWith(tx);
  });

  it('disables statement timeout before running backfill and repairs issue order dates after it', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const tx = { execute } as never;
    const transaction = vi.fn().mockImplementation(async (cb: (tx: typeof tx) => Promise<void>) => cb(tx));
    const service = new SeriesIdentityService({ transaction } as never);
    vi.spyOn(service, 'backfillMissingSeriesIds').mockResolvedValue(undefined);
    const backfillMemberships = vi.spyOn(service, 'backfillMissingSeriesMemberships').mockResolvedValue(undefined);

    await service.onModuleInit();

    const statements = execute.mock.calls.map(([statement]) => dialect.sqlToQuery(statement).sql.replace(/\s+/g, ' ').trim());
    expect(statements).toHaveLength(4);
    expect(statements[0]).toMatch(/^SET LOCAL statement_timeout\s*=\s*0$/i);
    for (const repair of statements.slice(1)) expect(repair).toContain('series_order_date');
    expect(execute.mock.invocationCallOrder[0]).toBeLessThan(backfillMemberships.mock.invocationCallOrder[0]!);
    expect(execute.mock.invocationCallOrder[1]).toBeGreaterThan(backfillMemberships.mock.invocationCallOrder[0]!);
  });

  it('continues startup and logs error when backfill transaction fails', async () => {
    const transaction = vi.fn().mockRejectedValue(new Error('connection reset'));
    const service = new SeriesIdentityService({ transaction } as never);
    const logError = vi.spyOn(service['logger' as never] as { error: (...args: unknown[]) => void }, 'error').mockImplementation(() => undefined);

    await expect(service.onModuleInit()).resolves.toBeUndefined();

    expect(logError).toHaveBeenCalledTimes(1);
    const message = logError.mock.calls[0]![0] as string;
    expect(message).toContain('[series.backfill] [fail]');
    expect(message).toContain('connection reset');
  });

  it('finds an existing id by normalized name', async () => {
    const { db, select, where, orderBy } = makeSelectDb([{ id: 91 }]);
    const service = new SeriesIdentityService({} as never);

    await expect(service.findIdByName('  DUNE  ', db)).resolves.toBe(91);

    expect(select).toHaveBeenCalledTimes(1);
    expect(dialect.sqlToQuery(where.mock.calls[0]![0])).toMatchObject({ sql: `"book_series"."normalized_name" = $1`, params: ['dune'] });
    // `books` sorts before `periodical`, so a name both kinds have means the book series.
    expect(dialect.sqlToQuery(orderBy.mock.calls[0]![0]).sql).toBe(`"book_series"."kind" asc`);
  });

  it('finds only a series of the kind that is asked for', async () => {
    const { db, where } = makeSelectDb([{ id: 91 }]);

    await new SeriesIdentityService({} as never).findIdByName('Dune', db, 'periodical');

    expect(dialect.sqlToQuery(where.mock.calls[0]![0])).toMatchObject({
      sql: `("book_series"."normalized_name" = $1 and "book_series"."kind" = $2)`,
      params: ['dune', 'periodical'],
    });
  });

  it('returns null when a normalized series lookup has no row', async () => {
    const { db } = makeSelectDb([]);
    const service = new SeriesIdentityService({} as never);

    await expect(service.findIdByName('Dune', db)).resolves.toBeNull();
  });

  it('does not query for a blank name lookup', async () => {
    const { db, select } = makeSelectDb();
    const service = new SeriesIdentityService({} as never);

    await expect(service.findIdByName('   ', db)).resolves.toBeNull();

    expect(select).not.toHaveBeenCalled();
  });
});
