import { MAGAZINES_REGEX_METADATA } from '@bookorbit/types';
import { PgDialect } from 'drizzle-orm/pg-core';

import { SeriesMembershipService } from './series-membership.service';
import { normalizeMetadataText, normalizeMetadataTextKey } from '../utils/metadata-text-normalize.utils';

vi.mock('../../db/book-sort-title', () => ({ refreshSeriesSortNames: vi.fn() }));

const dialect = new PgDialect();

function makeSeriesIdentity(ids: Record<string, number>) {
  return {
    normalizeDisplayName: vi.fn((name: string | null | undefined) => normalizeMetadataText(name)),
    normalizeName: vi.fn((name: string | null | undefined) => normalizeMetadataTextKey(name)),
    resolveSeriesId: vi.fn((name: string | null | undefined) => {
      const key = normalizeMetadataTextKey(name) ?? '';
      return Promise.resolve(ids[key] ?? null);
    }),
  };
}

type CurrentRow = {
  seriesId: number;
  normalizedName: string;
  kind: string;
  unit: string | null;
  volumeIndex: string | null;
  displayOrder: number;
};

function makeMutationDb(current: CurrentRow[] = []) {
  const selectWhere = vi.fn().mockResolvedValue(current);
  const select = vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ innerJoin: vi.fn().mockReturnValue({ where: selectWhere }) }) });
  const deleteWhere = vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue([]) });
  const deleteFrom = vi.fn().mockReturnValue({ where: deleteWhere });
  const insertValues = vi.fn().mockResolvedValue(undefined);
  const insertInto = vi.fn().mockReturnValue({ values: insertValues });
  const updateWhere = vi.fn().mockResolvedValue(undefined);
  const updateSet = vi.fn().mockReturnValue({ where: updateWhere });
  const update = vi.fn().mockReturnValue({ set: updateSet });

  return {
    db: { delete: deleteFrom, insert: insertInto, update, select } as never,
    select,
    deleteFrom,
    deleteWhere,
    insertInto,
    insertValues,
    update,
    updateSet,
    updateWhere,
  };
}

function makeSelectChain<T>(rows: T[]) {
  const orderBy = vi.fn().mockResolvedValue(rows);
  const limit = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ orderBy, limit });
  const innerJoin = vi.fn().mockReturnValue({ where });
  const from = vi.fn().mockReturnValue({ innerJoin, where });
  const select = vi.fn().mockReturnValue({ from });
  return { select, from, innerJoin, where, orderBy, limit };
}

describe('SeriesMembershipService', () => {
  it('replaces memberships with normalized unique series and syncs primary scalar metadata', async () => {
    const identity = makeSeriesIdentity({ dune: 101, 'the expanse': 202 });
    const { db, deleteFrom, insertValues, updateSet } = makeMutationDb();
    const service = new SeriesMembershipService(db, identity as never);

    const result = await service.replaceForBook(
      10,
      [
        { seriesName: '  Dune  ', seriesIndex: 1 },
        { seriesName: 'dune', seriesIndex: 2 },
        { seriesName: 'The   Expanse', seriesIndex: 5 },
        { seriesName: 'The Expanse', seriesIndex: null },
        { seriesName: '   ', seriesIndex: 3 },
      ],
      db,
    );

    expect(result).toEqual([
      { seriesId: 101, seriesName: 'Dune', seriesIndex: 1, unit: null, volumeIndex: null, displayOrder: 0, expectedBookCount: null, kind: 'books' },
      {
        seriesId: 202,
        seriesName: 'The Expanse',
        seriesIndex: 5,
        unit: null,
        volumeIndex: null,
        displayOrder: 1,
        expectedBookCount: null,
        kind: 'books',
      },
    ]);
    expect(deleteFrom).toHaveBeenCalledTimes(1);
    expect(identity.resolveSeriesId).toHaveBeenCalledTimes(2);
    expect(insertValues).toHaveBeenCalledWith([
      { bookId: 10, seriesId: 101, seriesIndex: 1, seriesUnit: null, seriesVolumeIndex: null, displayOrder: 0 },
      { bookId: 10, seriesId: 202, seriesIndex: 5, seriesUnit: null, seriesVolumeIndex: null, displayOrder: 1 },
    ]);
    expect(updateSet).toHaveBeenNthCalledWith(1, {
      seriesId: 101,
      seriesName: 'Dune',
      seriesIndex: 1,
      seriesUnit: null,
      seriesVolumeIndex: null,
      issueNumberEnd: null,
      seriesOrderDate: null,
      updatedAt: expect.any(Date),
    });
    expect(updateSet).toHaveBeenNthCalledWith(2, { updatedAt: expect.any(Date) });
  });

  it('does not insert membership rows when replacement normalizes to empty', async () => {
    const identity = makeSeriesIdentity({});
    const { db, insertInto, updateSet } = makeMutationDb();
    const service = new SeriesMembershipService(db, identity as never);

    await expect(service.replaceForBook(10, [{ seriesName: 'unknown' }], db)).resolves.toEqual([]);

    expect(insertInto).not.toHaveBeenCalled();
    expect(updateSet).toHaveBeenNthCalledWith(1, {
      seriesId: null,
      seriesName: null,
      seriesIndex: null,
      seriesUnit: null,
      seriesVolumeIndex: null,
      issueNumberEnd: null,
      seriesOrderDate: null,
      updatedAt: expect.any(Date),
    });
  });

  it('keeps the stored unit when a save omits it, as released iOS builds do', async () => {
    const identity = makeSeriesIdentity({ berserk: 5 });
    const { db, insertValues } = makeMutationDb([
      { seriesId: 5, normalizedName: 'berserk', kind: 'books', unit: 'chapter', volumeIndex: '3', displayOrder: 0 },
    ]);
    const service = new SeriesMembershipService(db, identity as never);

    const result = await service.replaceForBook(10, [{ seriesName: 'Berserk', seriesIndex: '12' }], db);

    expect(result[0]).toMatchObject({ unit: 'chapter', volumeIndex: '3' });
    expect(insertValues).toHaveBeenCalledWith([
      { bookId: 10, seriesId: 5, seriesIndex: '12', seriesUnit: 'chapter', seriesVolumeIndex: '3', displayOrder: 0 },
    ]);
  });

  it('clears the unit on null and drops the volume number from anything but a chapter or issue', async () => {
    const identity = makeSeriesIdentity({ berserk: 5, saga: 6 });
    const { db, select, insertValues } = makeMutationDb([
      { seriesId: 5, normalizedName: 'berserk', kind: 'books', unit: 'chapter', volumeIndex: '3', displayOrder: 0 },
    ]);
    const service = new SeriesMembershipService(db, identity as never);

    await service.replaceForBook(
      10,
      [
        { seriesName: 'Berserk', seriesIndex: '12', unit: null, volumeIndex: '3' },
        { seriesName: 'Saga', seriesIndex: '2', unit: 'volume', volumeIndex: '9' },
      ],
      db,
    );

    expect(select).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledWith([
      { bookId: 10, seriesId: 5, seriesIndex: '12', seriesUnit: null, seriesVolumeIndex: null, displayOrder: 0 },
      { bookId: 10, seriesId: 6, seriesIndex: '2', seriesUnit: 'volume', seriesVolumeIndex: null, displayOrder: 1 },
    ]);
  });

  it('reads nothing back for a save that states the unit, volume and kind of every series', async () => {
    const identity = makeSeriesIdentity({ berserk: 5 });
    const { db, select } = makeMutationDb();
    const service = new SeriesMembershipService(db, identity as never);

    await service.replaceForBook(10, [{ seriesName: 'Berserk', seriesIndex: '12', unit: null, volumeIndex: null, kind: 'books' }], db);

    expect(select).not.toHaveBeenCalled();
  });

  it('promotes remaining memberships when legacy scalar metadata is cleared', async () => {
    const identity = makeSeriesIdentity({});
    const metadataChain = makeSelectChain([{ seriesName: null, seriesIndex: null, seriesId: null, seriesUnit: null, seriesVolumeIndex: null }]);
    const membershipChain = makeSelectChain([
      { bookId: 7, seriesId: 1, seriesName: 'Primary', seriesIndex: 1, unit: null, volumeIndex: null, displayOrder: 0, kind: 'books' },
      { bookId: 7, seriesId: 2, seriesName: 'Rest', seriesIndex: 2, unit: 'chapter', volumeIndex: null, displayOrder: 1, kind: 'books' },
    ]);
    const db = {
      select: vi.fn().mockReturnValueOnce(metadataChain).mockReturnValueOnce(membershipChain),
    };
    const service = new SeriesMembershipService(db as never, identity as never);
    const replaceForBook = vi.spyOn(service, 'replaceForBook').mockResolvedValue([]);

    await service.syncPrimaryFromMetadata(7, db as never);

    expect(replaceForBook).toHaveBeenCalledWith(7, [{ seriesName: 'Rest', seriesIndex: 2, unit: 'chapter', volumeIndex: null, kind: 'books' }], db);
  });
});

type SeriesRow = {
  id: number;
  name: string;
  kind: 'books' | 'periodical';
  issueNaming?: Record<string, unknown> | null;
};

type HeldRow = { seriesId: number; seriesIndex?: string | null; unit?: string | null; volumeIndex?: string | null };

/**
 * The tables a membership write reads, answered by the columns it asks for: the book's current
 * memberships, the kinds of a name, whether a series has books left, and what a magazine remembers.
 */
function makeLibrary(
  series: SeriesRow[],
  held: HeldRow[] = [],
  metadata: Record<string, unknown> = {},
  booksLeft: number[] = [],
  file: { rules: unknown; format: string | null } = { rules: null, format: 'pdf' },
) {
  const rowOf = (seriesId: number) => series.find((row) => row.id === seriesId)!;
  const inserted: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  const execute = vi.fn().mockResolvedValue({ rows: [] });
  const memberships = held.map(({ seriesId, seriesIndex = null, unit = null, volumeIndex = null }, displayOrder) => ({
    bookId: 10,
    seriesId,
    seriesName: rowOf(seriesId).name,
    normalizedName: normalizeMetadataTextKey(rowOf(seriesId).name),
    kind: rowOf(seriesId).kind,
    seriesIndex,
    unit,
    volumeIndex,
    displayOrder,
    expectedBookCount: null,
  }));

  const answer = (columns: Record<string, unknown>, condition: unknown): unknown[] => {
    const { params } = dialect.sqlToQuery(condition as never);
    if ('issueNaming' in columns) {
      return series
        .filter((row) => params.includes(row.id))
        .map((row) => ({ id: row.id, kind: row.kind, normalizedName: normalizeMetadataTextKey(row.name), issueNaming: row.issueNaming ?? null }));
    }
    if ('rules' in columns) return [file];
    if ('seriesOrderDate' in columns || 'seriesId' in columns) return 'kind' in columns ? memberships : [metadata];
    if ('kind' in columns) return series.filter((row) => normalizeMetadataTextKey(row.name) === params[0]).map((row) => ({ kind: row.kind }));
    return booksLeft.map((bookId) => ({ bookId }));
  };
  const select = vi.fn((columns: Record<string, unknown>) => {
    const where = (condition: unknown) => {
      const rows = answer(columns, condition);
      return Object.assign(Promise.resolve(rows), { limit: () => Promise.resolve(rows), orderBy: () => Promise.resolve(rows) });
    };
    return { from: () => ({ where, innerJoin: () => ({ where, leftJoin: () => ({ where }) }) }) };
  });
  const db = {
    select,
    execute,
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
    insert: () => ({ values: (rows: Record<string, unknown>[]) => (inserted.push(...rows), Promise.resolve()) }),
    update: () => ({ set: (values: Record<string, unknown>) => ({ where: () => (updates.push(values), Promise.resolve()) }) }),
  };
  const identity = {
    ...makeSeriesIdentity({}),
    resolveSeriesId: vi.fn((name: string, _executor: unknown, kind: string) => {
      const key = normalizeMetadataTextKey(name);
      return Promise.resolve(series.find((row) => row.kind === kind && normalizeMetadataTextKey(row.name) === key)?.id ?? 900);
    }),
  };
  return { db: db as never, identity, inserted, updates, execute, service: new SeriesMembershipService(db as never, identity as never) };
}

describe('magazines and book series of one name', () => {
  const book: SeriesRow = { id: 1, name: 'Wired', kind: 'books' };
  const magazine: SeriesRow = { id: 2, name: 'Wired', kind: 'periodical' };
  const other: SeriesRow = { id: 3, name: 'Edge', kind: 'periodical' };

  it('keeps an issue in the magazine when a save names the series it is in', async () => {
    const { service, db } = makeLibrary([book, magazine], [{ seriesId: 2, seriesIndex: '3', unit: 'issue' }]);

    const [primary] = await service.replaceForBook(10, [{ seriesName: 'wired', seriesIndex: '4' }], db);

    expect(primary).toMatchObject({ seriesId: 2, kind: 'periodical', seriesIndex: '4', unit: 'issue' });
  });

  it('keeps a book in the book series of a name a magazine has too', async () => {
    const { service, db } = makeLibrary([book, magazine], [{ seriesId: 1, seriesIndex: '3' }]);

    const [primary] = await service.replaceForBook(10, [{ seriesName: 'Wired', seriesIndex: '4' }], db, { joinMagazines: true });

    expect(primary).toMatchObject({ seriesId: 1, kind: 'books', unit: null });
  });

  it('keeps the kind when the primary series is renamed, and starts every other new series as books', async () => {
    const { service, identity, db } = makeLibrary([other], [{ seriesId: 3, unit: 'issue' }]);

    const result = await service.replaceForBook(10, [{ seriesName: 'Edge UK' }, { seriesName: 'Best Covers' }], db);

    expect(result.map(({ seriesName, kind }) => [seriesName, kind])).toEqual([
      ['Edge UK', 'periodical'],
      ['Best Covers', 'books'],
    ]);
    expect(identity.resolveSeriesId.mock.calls.map(([name, , kind]) => [name, kind])).toEqual([
      ['Edge UK', 'periodical'],
      ['Best Covers', 'books'],
    ]);
  });

  it.each([
    ['the magazine, when only a magazine has the name', [magazine], true, 'periodical'],
    ['the book series, when both have it', [book, magazine], true, 'books'],
    ['a new book series, when nothing has it', [], true, 'books'],
    ['the book series, when no person asked', [magazine], false, 'books'],
  ] as const)('puts a book of neither into %s', async (_case, series, joinMagazines, kind) => {
    const { service, db } = makeLibrary([...series]);

    const [primary] = await service.replaceForBook(10, [{ seriesName: 'Wired' }], db, { joinMagazines });

    expect(primary!.kind).toBe(kind);
  });

  it.each([
    ['a PDF', null, 'pdf', 'periodical'],
    ['a comic', null, 'cbz', 'periodical'],
    ['a novel of the same name', null, 'epub', 'books'],
    ['an audiobook', null, 'm4b', 'books'],
    ['an EPUB in a library of magazines', MAGAZINES_REGEX_METADATA, 'epub', 'periodical'],
    ['a book without a file', null, null, 'books'],
  ] as const)('a person naming a magazine for %s', async (_case, rules, format, kind) => {
    const { service, db } = makeLibrary([magazine], [], {}, [], { rules, format });

    const [primary] = await service.replaceForBook(10, [{ seriesName: 'Wired' }], db, { joinMagazines: true });

    expect(primary!.kind).toBe(kind);
  });

  it('takes the kind the caller states over the one the book is in', async () => {
    const { service, db } = makeLibrary([book, magazine], [{ seriesId: 1 }]);

    const [primary] = await service.replaceForBook(10, [{ seriesName: 'Wired', kind: 'periodical' }], db);

    expect(primary).toMatchObject({ seriesId: 2, kind: 'periodical' });
  });

  it.each([[null], ['volume'], ['chapter'], [undefined]] as const)(
    'files every issue under the unit issue, also when the save says %s',
    async (unit) => {
      const { service, db, inserted } = makeLibrary([magazine], [{ seriesId: 2, unit: 'issue', volumeIndex: '8' }]);

      await service.replaceForBook(10, [{ seriesName: 'Wired', seriesIndex: '4', unit, volumeIndex: '9' }], db);

      expect(inserted).toEqual([{ bookId: 10, seriesId: 2, seriesIndex: '4', seriesUnit: 'issue', seriesVolumeIndex: '9', displayOrder: 0 }]);
    },
  );

  describe('the date an issue is ordered by', () => {
    it('follows a book into a magazine', async () => {
      const { service, db, execute, updates } = makeLibrary([magazine]);

      await service.replaceForBook(10, [{ seriesName: 'Wired', kind: 'periodical' }], db);

      expect(execute).toHaveBeenCalledTimes(1);
      const { sql, params } = dialect.sqlToQuery(execute.mock.calls[0]![0]);
      expect(sql).toContain('SET series_order_date = issue.order_date');
      expect(params).toEqual([10]);
      expect(updates[0]).not.toHaveProperty('seriesOrderDate');
    });

    it('follows a magazine that is not the primary series, whose own date stays off the book', async () => {
      const { service, db, execute, updates } = makeLibrary([book, other]);

      await service.replaceForBook(10, [{ seriesName: 'Wired' }, { seriesName: 'Edge', kind: 'periodical' }], db);

      expect(execute).toHaveBeenCalledTimes(1);
      expect(updates[0]).toMatchObject({ seriesId: 1, seriesOrderDate: null });
    });

    it('is never worked out for a book series, and goes when a book leaves its magazine', async () => {
      const { service, db, execute, updates } = makeLibrary([book, other], [{ seriesId: 3, unit: 'issue' }]);

      await service.replaceForBook(10, [{ seriesName: 'Wired', kind: 'books' }], db);

      expect(execute).not.toHaveBeenCalled();
      expect(updates[0]).toMatchObject({ seriesId: 1, seriesOrderDate: null });
    });

    it('is worked out again on request for the books whose published date was written', async () => {
      const { service, execute } = makeLibrary([]);

      await service.syncOrderDates([4, 5]);
      await service.syncOrderDates([]);

      expect(execute).toHaveBeenCalledTimes(1);
      expect(dialect.sqlToQuery(execute.mock.calls[0]![0]).params).toEqual([4, 5]);
    });
  });

  describe('what a magazine remembers about its file names', () => {
    const answered: SeriesRow = { ...other, issueNaming: { answers: { 'NN-YYYY': 'month' } } };
    const renamed: SeriesRow = { id: 4, name: 'Edge UK', kind: 'periodical' };

    it('moves to the new name once the last issue has moved', async () => {
      const { service, db, updates } = makeLibrary([answered, renamed], [{ seriesId: 3, unit: 'issue' }]);

      await service.replaceForBook(10, [{ seriesName: 'Edge UK' }], db);

      expect(updates.at(-1)).toEqual({ issueNaming: { answers: { 'NN-YYYY': 'month' }, folderNames: ['edge'] } });
    });

    it('stays while the old name still has issues', async () => {
      const { service, db, updates } = makeLibrary([answered, renamed], [{ seriesId: 3, unit: 'issue' }], {}, [11]);

      await service.replaceForBook(10, [{ seriesName: 'Edge UK' }], db);

      expect(updates.some((values) => 'issueNaming' in values)).toBe(false);
    });
  });

  describe('the end of a double number', () => {
    const save = async (membership: object) => {
      const { service, db, updates } = makeLibrary([book, magazine], [{ seriesId: 2, unit: 'issue' }]);
      await service.replaceForBook(10, [{ seriesName: 'Wired', kind: 'periodical', ...membership }], db);
      return (updates.find((values) => 'issueNumberEnd' in values) as { issueNumberEnd: unknown }).issueNumberEnd;
    };

    it.each([
      ['is stored', { seriesIndex: '7', seriesIndexEnd: '8' }, '8'],
      ['goes when the issue has one number', { seriesIndex: '7', seriesIndexEnd: null }, null],
      ['is no end below its start', { seriesIndex: '9', seriesIndexEnd: '8' }, null],
      ['means nothing for a book of a series', { seriesIndex: '7', seriesIndexEnd: '8', kind: 'books' }, null],
    ])('%s', async (_case, membership, stored) => {
      await expect(save(membership)).resolves.toBe(stored);
    });

    it('follows its number when a save says nothing of it, as released clients do', async () => {
      expect(dialect.sqlToQuery((await save({ seriesIndex: '7' })) as never).sql).toContain('IS NOT DISTINCT FROM');
    });
  });

  describe('a series name written to the book itself', () => {
    const scalar = { seriesId: 2, seriesIndex: '5', seriesUnit: 'issue', seriesVolumeIndex: null };

    it('stays in the kind the book holds that name in', async () => {
      const { service, db } = makeLibrary([book, magazine], [{ seriesId: 2, unit: 'issue' }], { ...scalar, seriesName: 'WIRED' });

      await expect(service.syncPrimaryFromMetadata(10, db)).resolves.toMatchObject([{ seriesId: 2, kind: 'periodical', seriesIndex: '5' }]);
    });

    it('keeps the kind of the primary series under a new name', async () => {
      const { service, db } = makeLibrary([other], [{ seriesId: 3, unit: 'issue' }], { ...scalar, seriesName: 'Edge UK' });

      await expect(service.syncPrimaryFromMetadata(10, db)).resolves.toMatchObject([{ seriesName: 'Edge UK', kind: 'periodical' }]);
    });

    it('is a book series for a book that is in none', async () => {
      const { service, db } = makeLibrary([magazine], [], { ...scalar, seriesName: 'Wired' });

      await expect(service.syncPrimaryFromMetadata(10, db)).resolves.toMatchObject([{ kind: 'books' }]);
    });

    it('moves the book into a magazine when a path rule said so', async () => {
      const { service, db } = makeLibrary([book, magazine], [{ seriesId: 1 }], { ...scalar, seriesName: 'Wired' });

      await expect(service.syncPrimaryFromMetadata(10, db, 'periodical')).resolves.toMatchObject([{ seriesId: 2, kind: 'periodical' }]);
    });
  });
});
