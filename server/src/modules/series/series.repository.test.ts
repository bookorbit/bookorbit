import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { SeriesRepository } from './series.repository';

function makeChain(result: unknown) {
  const chain: Record<string, unknown> = {
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  const methods = [
    'from',
    'innerJoin',
    'leftJoin',
    'where',
    'groupBy',
    'orderBy',
    'limit',
    'offset',
    'having',
    'as',
    '$dynamic',
    'select',
    'selectDistinct',
  ];
  for (const m of methods) {
    chain[m] = vi.fn().mockReturnValue(chain);
  }
  return chain;
}

const NO_FACETS = { all: 0, notStarted: 0, inProgress: 0, complete: 0, hasGaps: 0 };

function makeFindPageDb(facetResult: unknown, dataResult: unknown) {
  const baseChain = makeChain([]);
  const facetChain = makeChain(facetResult);
  const dataChain = makeChain(dataResult);

  const select = vi.fn().mockReturnValueOnce(baseChain).mockReturnValueOnce(facetChain).mockReturnValueOnce(dataChain);

  return { select, baseChain, facetChain, dataChain };
}

function stubPageHelpers(
  repo: SeriesRepository,
  maps?: { authors?: Map<number, string[]>; covers?: Map<number, number[]>; members?: Map<number, unknown>; works?: Map<number, number> },
) {
  vi.spyOn(repo as never, 'fetchAuthorsForSeries').mockResolvedValue(maps?.authors ?? new Map());
  vi.spyOn(repo as never, 'fetchCoverBookIds').mockResolvedValue(maps?.covers ?? new Map());
  vi.spyOn(repo as never, 'fetchSeriesMembers').mockResolvedValue(maps?.members ?? new Map());
  vi.spyOn(repo as never, 'fetchWorkCounts').mockResolvedValue(maps?.works ?? new Map());
}

function makeDb() {
  return {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
}

const BASE_PARAMS = {
  page: 0,
  size: 25,
  sort: 'name' as const,
  order: 'asc' as const,
  libraryIds: [1],
  userId: 7,
};

describe('SeriesRepository', () => {
  let db: ReturnType<typeof makeDb>;
  let repo: SeriesRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    db = makeDb();
    repo = new SeriesRepository(db as never);
  });

  describe('findPage', () => {
    it('returns empty page when no series rows found', async () => {
      const { select, dataChain } = makeFindPageDb([{ ...NO_FACETS }], []);
      dataChain.then = (resolve: (v: unknown) => unknown) => Promise.resolve([]).then(resolve);
      db.select = select;

      stubPageHelpers(repo);

      const result = await repo.findPage(BASE_PARAMS);

      expect(result).toEqual({ items: [], total: 0, facets: NO_FACETS, page: 0, size: 25 });
    });

    it('returns items with authors and coverBookIds when rows found', async () => {
      const seriesRows = [
        {
          id: 10,
          name: 'Dune',
          bookCount: 6,
          readCount: 3,
          readingCount: 1,
          chapterCount: 2,
          issueCount: 0,
          chapterReadCount: 1,
          unplacedCount: 1,
          unplacedReadCount: 0,
          expectedBookCount: 6,
          lastAddedAt: '2024-01-01',
          kind: 'books',
          firstYear: null,
          lastYear: null,
        },
        {
          id: 11,
          name: 'Foundation',
          bookCount: 7,
          readCount: 0,
          readingCount: 0,
          chapterCount: 0,
          issueCount: 0,
          chapterReadCount: 0,
          unplacedCount: 0,
          unplacedReadCount: 0,
          expectedBookCount: null,
          lastAddedAt: '2023-06-15',
          kind: 'books',
          firstYear: null,
          lastYear: null,
        },
      ];
      const { select } = makeFindPageDb([{ ...NO_FACETS, all: 2 }], seriesRows);
      db.select = select;

      const authorsMap = new Map([
        [10, ['Frank Herbert']],
        [11, ['Isaac Asimov']],
      ]);
      const coversMap = new Map([
        [10, [100, 101]],
        [11, [200]],
      ]);
      const membersMap = new Map<number, unknown>([
        [10, { rows: [{ bookId: 100, seriesIndex: '1', title: 'Dune', status: 'read' }], truncated: false, libraryNames: ['Novels'] }],
      ]);

      stubPageHelpers(repo, { authors: authorsMap, covers: coversMap, members: membersMap, works: new Map([[10, 5]]) });

      const result = await repo.findPage(BASE_PARAMS);

      expect(result.total).toBe(2);
      expect(result.items).toHaveLength(2);
      expect(result.items[0]).toEqual({
        id: 10,
        name: 'Dune',
        bookCount: 6,
        workCount: 5,
        readCount: 3,
        readingCount: 1,
        chapterCount: 2,
        issueCount: 0,
        chapterReadCount: 1,
        unplacedCount: 1,
        unplacedReadCount: 0,
        expectedBookCount: 6,
        authors: ['Frank Herbert'],
        coverBookIds: [100, 101],
        lastAddedAt: '2024-01-01',
        kind: 'books',
        firstYear: null,
        lastYear: null,
        members: [{ bookId: 100, seriesIndex: '1', title: 'Dune', status: 'read' }],
        membersTruncated: false,
        libraryNames: ['Novels'],
      });
      expect(result.items[1]).toEqual({
        id: 11,
        name: 'Foundation',
        bookCount: 7,
        workCount: 7,
        readCount: 0,
        readingCount: 0,
        chapterCount: 0,
        issueCount: 0,
        chapterReadCount: 0,
        unplacedCount: 0,
        unplacedReadCount: 0,
        expectedBookCount: null,
        authors: ['Isaac Asimov'],
        coverBookIds: [200],
        lastAddedAt: '2023-06-15',
        kind: 'books',
        firstYear: null,
        lastYear: null,
        members: [],
        membersTruncated: false,
        libraryNames: [],
      });
    });

    it('uses empty arrays for authors and covers when maps have no entry', async () => {
      const { select } = makeFindPageDb(
        [{ ...NO_FACETS, all: 1 }],
        [{ id: 99, name: 'Unknown', bookCount: 1, readCount: 0, readingCount: 0, expectedBookCount: null, lastAddedAt: null }],
      );
      db.select = select;

      stubPageHelpers(repo);

      const result = await repo.findPage(BASE_PARAMS);

      expect(result.items[0]!.authors).toEqual([]);
      expect(result.items[0]!.coverBookIds).toEqual([]);
      expect(result.items[0]!.lastAddedAt).toBeNull();
    });

    it('calls having() when completionStatus is provided', async () => {
      const { select, dataChain } = makeFindPageDb([{ ...NO_FACETS }], []);
      db.select = select;

      stubPageHelpers(repo);

      await repo.findPage({ ...BASE_PARAMS, completionStatus: 'complete' });

      expect(dataChain.having).toHaveBeenCalled();
    });

    it('does not call having() when completionStatus is undefined', async () => {
      const { select, dataChain } = makeFindPageDb([{ ...NO_FACETS }], []);
      db.select = select;

      stubPageHelpers(repo);

      await repo.findPage({ ...BASE_PARAMS, completionStatus: undefined });

      expect(dataChain.having).not.toHaveBeenCalled();
    });

    it('passes correct pagination values to limit and offset', async () => {
      const { select, dataChain } = makeFindPageDb([{ ...NO_FACETS }], []);
      db.select = select;

      stubPageHelpers(repo);

      await repo.findPage({ ...BASE_PARAMS, page: 2, size: 10 });

      expect(dataChain.limit).toHaveBeenCalledWith(10);
      expect(dataChain.offset).toHaveBeenCalledWith(20);
    });

    it('reports the facet matching the active completion filter as the total', async () => {
      const { select } = makeFindPageDb([{ all: 40, notStarted: 25, inProgress: 9, complete: 6, hasGaps: 4 }], []);
      db.select = select;
      stubPageHelpers(repo);

      await expect(repo.findPage({ ...BASE_PARAMS, completionStatus: 'has_gaps' })).resolves.toMatchObject({ total: 4 });
      db.select = makeFindPageDb([{ all: 40, notStarted: 25, inProgress: 9, complete: 6, hasGaps: 4 }], []).select;
      await expect(repo.findPage({ ...BASE_PARAMS, completionStatus: 'complete' })).resolves.toMatchObject({ total: 6 });
      db.select = makeFindPageDb([{ all: 40, notStarted: 25, inProgress: 9, complete: 6, hasGaps: 4 }], []).select;
      await expect(repo.findPage(BASE_PARAMS)).resolves.toMatchObject({ total: 40 });
    });

    it('handles total fallback to 0 when count row is missing', async () => {
      const { select } = makeFindPageDb([], []);
      db.select = select;

      stubPageHelpers(repo);

      const result = await repo.findPage(BASE_PARAMS);

      expect(result.total).toBe(0);
    });

    it('returns correct page and size in result', async () => {
      const { select } = makeFindPageDb([{ ...NO_FACETS }], []);
      db.select = select;

      stubPageHelpers(repo);

      const result = await repo.findPage({ ...BASE_PARAMS, page: 3, size: 15 });

      expect(result.page).toBe(3);
      expect(result.size).toBe(15);
    });

    it('uses containment rather than trigram expansion for multi-word searches', async () => {
      const { select, baseChain } = makeFindPageDb([{ ...NO_FACETS }], []);
      db.select = select;
      stubPageHelpers(repo);

      await repo.findPage({ ...BASE_PARAMS, q: 'The Wax Child', sort: 'relevance', order: 'desc' });

      const where = (baseChain.where as ReturnType<typeof vi.fn>).mock.calls[0]![0] as SQL;
      const query = new PgDialect().sqlToQuery(where);
      expect(query.sql).toContain(' ILIKE ');
      expect(query.sql).not.toContain(' % ');
      expect(query.params).toContain('%The Wax Child%');
    });
  });

  describe('findPage title order', () => {
    const render = (value: unknown) => new PgDialect().sqlToQuery(value as SQL).sql;
    const orderOf = (chain: Record<string, unknown>) => (chain.orderBy as ReturnType<typeof vi.fn>).mock.calls[0]!.map(render);

    async function orderFor(params: Partial<Parameters<SeriesRepository['findPage']>[0]>) {
      const { select, dataChain } = makeFindPageDb([{ ...NO_FACETS }], []);
      db.select = select;
      stubPageHelpers(repo);
      await repo.findPage({ ...BASE_PARAMS, ...params });
      return orderOf(dataChain);
    }

    it.each([
      ['library' as const, '"book_series"."sort_name_key"'],
      ['original' as const, '"book_series"."name_key"'],
    ])('sorts by name on the %s key, bytewise, nulls last, ending on the id', async (titleOrder, column) => {
      expect(await orderFor({ titleOrder, order: 'asc' })).toEqual([`${column} COLLATE "C" ASC NULLS LAST`, '"book_series"."id" asc']);
      expect(await orderFor({ titleOrder, order: 'desc' })).toEqual([`${column} COLLATE "C" DESC NULLS LAST`, '"book_series"."id" asc']);
    });

    it('files series under their Sort Name when the mode is not known, as Library Order is the default', async () => {
      expect(await orderFor({})).toEqual(['"book_series"."sort_name_key" COLLATE "C" ASC NULLS LAST', '"book_series"."id" asc']);
    });

    it.each([
      ['library' as const, '"book_series"."sort_name_key"'],
      ['original' as const, '"book_series"."name_key"'],
    ])('breaks the ties of every other sort on the %s key before the id', async (titleOrder, column) => {
      for (const sort of ['bookCount', 'lastAddedAt', 'readProgress', 'latestIssue'] as const) {
        expect((await orderFor({ titleOrder, sort })).slice(-2)).toEqual([`${column} COLLATE "C" ASC NULLS LAST`, '"book_series"."id" asc']);
      }
    });

    it('keeps relevance leading and orders only the ties of a search by name', async () => {
      const order = await orderFor({ titleOrder: 'original', sort: 'relevance', order: 'desc', q: 'dune' });

      expect(order[0]).toContain('similarity(');
      expect(order[0]).toContain(' desc');
      expect(order.slice(-2)).toEqual(['"book_series"."name_key" COLLATE "C" ASC NULLS LAST', '"book_series"."id" asc']);
    });

    it('orders an empty search by name alone', async () => {
      expect(await orderFor({ titleOrder: 'library', sort: 'relevance' })).toEqual([
        '"book_series"."sort_name_key" COLLATE "C" ASC NULLS LAST',
        '"book_series"."id" asc',
      ]);
    });
  });

  describe('findPage over magazines', () => {
    const row = (id: number, kind: string, years: { firstYear: number | null; lastYear: number | null }) => ({
      id,
      name: `Series ${id}`,
      bookCount: 6,
      readCount: 0,
      readingCount: 0,
      chapterCount: 0,
      issueCount: 0,
      chapterReadCount: 0,
      unplacedCount: 0,
      unplacedReadCount: 0,
      expectedBookCount: null,
      lastAddedAt: null,
      kind,
      ...years,
    });

    it('reads authors, covers and members of book series only, and works of all', async () => {
      const rows = [row(10, 'books', { firstYear: null, lastYear: null }), row(42, 'periodical', { firstYear: 1926, lastYear: 1930 })];
      db.select = makeFindPageDb([{ ...NO_FACETS, all: 2 }], rows).select;
      stubPageHelpers(repo, { works: new Map([[42, 5]]) });

      const { items } = await repo.findPage(BASE_PARAMS);

      const helpers = repo as unknown as Record<string, ReturnType<typeof vi.fn>>;
      for (const name of ['fetchAuthorsForSeries', 'fetchCoverBookIds', 'fetchSeriesMembers']) {
        expect(helpers[name]!.mock.calls[0]![0], name).toEqual([10]);
      }
      expect(helpers.fetchWorkCounts!.mock.calls[0]![0]).toEqual([10, 42]);
      expect(items).toEqual([
        expect.objectContaining({ id: 10, kind: 'books', firstYear: null, lastYear: null }),
        expect.objectContaining({
          id: 42,
          kind: 'periodical',
          firstYear: 1926,
          lastYear: 1930,
          workCount: 5,
          authors: [],
          coverBookIds: [],
          members: [],
        }),
      ]);
    });

    async function pageQuery(params: Partial<Parameters<SeriesRepository['findPage']>[0]>) {
      const { select, baseChain, dataChain } = makeFindPageDb([{ ...NO_FACETS }], []);
      db.select = select;
      await repo.findPage({ ...BASE_PARAMS, ...params });
      const render = (value: unknown) => new PgDialect().sqlToQuery(value as SQL);
      return {
        where: render((dataChain.where as ReturnType<typeof vi.fn>).mock.calls[0]![0]),
        facetWhere: render((baseChain.where as ReturnType<typeof vi.fn>).mock.calls[0]![0]),
        orderBy: (dataChain.orderBy as ReturnType<typeof vi.fn>).mock.calls[0]!.map((term) => render(term).sql),
      };
    }

    it('narrows both the rows and their counts to the kind asked for, and to none when not asked', async () => {
      const magazines = await pageQuery({ kind: 'periodical' });
      for (const query of [magazines.where, magazines.facetWhere]) {
        expect(query.sql).toContain('"book_series"."kind" = $');
        expect(query.params).toContain('periodical');
      }

      expect((await pageQuery({})).where.sql).not.toContain('"book_series"."kind"');
    });

    it.each([
      ['desc', 'DESC'],
      ['asc', 'ASC'],
    ] as const)('sorts by the newest issue %s, with those that have none last', async (order, direction) => {
      const { orderBy } = await pageQuery({ sort: 'latestIssue', order });

      expect(orderBy[0]).toBe(`max("book_series_memberships"."series_order_date") ${direction} NULLS LAST`);
      expect(orderBy).toHaveLength(3);
    });

    it.each(['name', 'bookCount', 'lastAddedAt', 'readProgress', 'latestIssue'] as const)(
      'sorted by %s tells a magazine and a series of one name apart',
      async (sort) => {
        const { orderBy } = await pageQuery({ sort, order: 'desc' });

        expect(orderBy.at(-1)).toBe('"book_series"."id" asc');
      },
    );
  });

  describe('countSeries', () => {
    it('splits the distinct series of the accessible libraries into book series and magazines', async () => {
      const chain = makeChain([{ all: 1212, periodicals: 12 }]);
      db.select.mockReturnValue(chain);

      await expect(repo.countSeries({ libraryIds: [1, 2] })).resolves.toEqual({ books: 1200, periodicals: 12 });
    });

    it('short-circuits without querying when no library is accessible', async () => {
      await expect(repo.countSeries({ libraryIds: [] })).resolves.toEqual({ books: 0, periodicals: 0 });
      expect(db.select).not.toHaveBeenCalled();
    });
  });

  describe('findDetail', () => {
    it('returns null when query returns empty rows', async () => {
      const chain = makeChain([]);
      db.select.mockReturnValue(chain);

      const result = await repo.findDetail({ seriesId: 1, userId: 7, libraryIds: [1] });

      expect(result).toBeNull();
    });

    it('carries the stored Sort Name and where it came from', async () => {
      const mainChain = makeChain([{ id: 42, name: 'The Hobbit', sortName: 'Hobbit, The', sortNameSource: 'auto', bookCount: 1, readCount: 0 }]);
      db.select.mockReturnValueOnce(mainChain).mockReturnValueOnce(makeChain([]));
      vi.spyOn(repo as never, 'fetchAuthorsForSeries').mockResolvedValue(new Map());

      await expect(repo.findDetail({ seriesId: 42, userId: 7, libraryIds: [1] })).resolves.toMatchObject({
        sortName: 'Hobbit, The',
        sortNameSource: 'auto',
      });
      expect((mainChain.groupBy as ReturnType<typeof vi.fn>).mock.calls[0]).toHaveLength(6);
    });

    it('returns detail row with authors and indices when series is found', async () => {
      const mainChain = makeChain([{ id: 42, name: 'Dune', bookCount: 6, readCount: 2 }]);
      const membersChain = makeChain([
        { seriesIndex: '1', status: 'read' },
        { seriesIndex: '2', status: 'reading' },
        { seriesIndex: null, status: null },
      ]);
      db.select.mockReturnValueOnce(mainChain).mockReturnValueOnce(membersChain);

      const authorsMap = new Map([[42, ['Frank Herbert']]]);
      vi.spyOn(repo as never, 'fetchAuthorsForSeries').mockResolvedValue(authorsMap);

      const result = await repo.findDetail({ seriesId: 42, userId: 7, libraryIds: [1] });

      expect(result).not.toBeNull();
      expect(result!.id).toBe(42);
      expect(result!.name).toBe('Dune');
      expect(result!.bookCount).toBe(6);
      expect(result!.readCount).toBe(2);
      expect(result!.authors).toEqual(['Frank Herbert']);
      expect(result!.indices).toEqual(['1', '2']);
      expect(result!.members).toEqual([
        { seriesIndex: '1', status: 'read' },
        { seriesIndex: '2', status: 'reading' },
        { seriesIndex: null, status: null },
      ]);
    });

    it('describes a magazine by its counts and years alone, without reading every issue', async () => {
      const row = {
        id: 42,
        name: 'Amazing Stories',
        kind: 'periodical',
        bookCount: 61,
        workCount: 60,
        readCount: 2,
        firstYear: 1926,
        lastYear: 1930,
        undatedCount: 4,
      };
      db.select.mockReturnValueOnce(makeChain([{ ...row, expectedBookCount: 400 }]));

      await expect(repo.findDetail({ seriesId: 42, userId: 7, libraryIds: [1] })).resolves.toEqual({
        ...row,
        expectedBookCount: null,
        authors: [],
        indices: [],
        members: [],
      });
      expect(db.select).toHaveBeenCalledTimes(1);
    });

    it('returns empty authors when map has no entry for seriesId', async () => {
      const mainChain = makeChain([{ id: 55, name: 'NoAuthor', bookCount: 1, readCount: 0 }]);
      const indicesChain = makeChain([]);
      db.select.mockReturnValueOnce(mainChain).mockReturnValueOnce(indicesChain);

      vi.spyOn(repo as never, 'fetchAuthorsForSeries').mockResolvedValue(new Map());

      const result = await repo.findDetail({ seriesId: 55, userId: 7, libraryIds: [1] });

      expect(result!.authors).toEqual([]);
      expect(result!.indices).toEqual([]);
      expect(result!.members).toEqual([]);
    });
  });

  describe('findBookIds', () => {
    const render = (value: unknown) => new PgDialect().sqlToQuery(value as SQL);
    const orderOf = (chain: Record<string, unknown>) => (chain.orderBy as ReturnType<typeof vi.fn>).mock.calls[0]!.map((term) => render(term).sql);

    const BOOK_PARAMS = {
      seriesId: 42,
      kind: 'books' as const,
      page: 0,
      size: 50,
      sort: 'seriesIndex' as const,
      order: 'asc' as const,
      libraryIds: [1],
    };

    it('returns bookIds and total from parallel queries', async () => {
      const dataChain = makeChain([{ id: 10 }, { id: 20 }, { id: 30 }]);
      const countChain = makeChain([{ total: 3 }]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      const result = await repo.findBookIds(BOOK_PARAMS);

      expect(result.bookIds).toEqual([10, 20, 30]);
      expect(result.total).toBe(3);
    });

    it('returns empty bookIds when no books found', async () => {
      const dataChain = makeChain([]);
      const countChain = makeChain([{ total: 0 }]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      const result = await repo.findBookIds(BOOK_PARAMS);

      expect(result.bookIds).toEqual([]);
      expect(result.total).toBe(0);
    });

    it('passes limit and offset for pagination', async () => {
      const dataChain = makeChain([]);
      const countChain = makeChain([{ total: 0 }]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      await repo.findBookIds({ ...BOOK_PARAMS, page: 2, size: 10 });

      expect(dataChain.limit).toHaveBeenCalledWith(10);
      expect(dataChain.offset).toHaveBeenCalledWith(20);
    });

    it('sorts by title when sort is title', async () => {
      const dataChain = makeChain([{ id: 5 }]);
      const countChain = makeChain([{ total: 1 }]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      await repo.findBookIds({ ...BOOK_PARAMS, sort: 'title', order: 'asc' });

      expect(dataChain.orderBy).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['library' as const, 'asc' as const, '"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST'],
      ['library' as const, 'desc' as const, '"book_metadata"."sort_title_key" COLLATE "C" DESC NULLS LAST'],
      ['original' as const, 'asc' as const, '"book_metadata"."title_key" COLLATE "C" ASC NULLS LAST'],
      ['original' as const, 'desc' as const, '"book_metadata"."title_key" COLLATE "C" DESC NULLS LAST'],
    ])('orders a title sort by the %s key %s, then by id', async (titleOrder, order, expected) => {
      const dataChain = makeChain([]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(makeChain([{ total: 0 }]));

      await repo.findBookIds({ ...BOOK_PARAMS, sort: 'title', order, titleOrder });

      expect(orderOf(dataChain)).toEqual([expected, '"books"."id" asc']);
    });

    it('files a title sort under the Sort Title when no mode is given', async () => {
      const dataChain = makeChain([]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(makeChain([{ total: 0 }]));

      await repo.findBookIds({ ...BOOK_PARAMS, sort: 'title' });

      expect(orderOf(dataChain)[0]).toBe('"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST');
    });

    it('leaves the series position order alone whatever the mode', async () => {
      const [library, original] = [makeChain([]), makeChain([])];
      db.select
        .mockReturnValueOnce(library)
        .mockReturnValueOnce(makeChain([{ total: 0 }]))
        .mockReturnValueOnce(original)
        .mockReturnValueOnce(makeChain([{ total: 0 }]));

      await repo.findBookIds({ ...BOOK_PARAMS, titleOrder: 'library' });
      await repo.findBookIds({ ...BOOK_PARAMS, titleOrder: 'original' });

      expect(orderOf(library)).toEqual(orderOf(original));
      expect(orderOf(library).join(' ')).not.toContain('_key');
    });

    it('sorts by addedAt when sort is addedAt', async () => {
      const dataChain = makeChain([{ id: 5 }]);
      const countChain = makeChain([{ total: 1 }]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      await repo.findBookIds({ ...BOOK_PARAMS, sort: 'addedAt', order: 'desc' });

      expect(dataChain.orderBy).toHaveBeenCalledTimes(1);
    });

    it('sorts by seriesIndex when sort is seriesIndex', async () => {
      const dataChain = makeChain([{ id: 5 }]);
      const countChain = makeChain([{ total: 1 }]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      await repo.findBookIds({ ...BOOK_PARAMS, sort: 'seriesIndex', order: 'asc' });

      expect(dataChain.orderBy).toHaveBeenCalledTimes(1);
    });

    it('coerces total to number', async () => {
      const dataChain = makeChain([]);
      const countChain = makeChain([{ total: '42' }]);
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      const result = await repo.findBookIds(BOOK_PARAMS);

      expect(typeof result.total).toBe('number');
      expect(result.total).toBe(42);
    });

    it.each([
      [
        1928,
        /"book_series_memberships"\."series_order_date" >= make_date\(\$\d+::int, 1, 1\) AND "book_series_memberships"\."series_order_date" < make_date\(\$\d+::int \+ 1, 1, 1\)/,
      ],
      ['none' as const, /"book_series_memberships"\."series_order_date" IS NULL/],
    ])('lists and counts only the year asked for: %s', async (year, filter) => {
      const [dataChain, countChain] = [makeChain([]), makeChain([{ total: 0 }])];
      db.select.mockReturnValueOnce(dataChain).mockReturnValueOnce(countChain);

      await repo.findBookIds({ ...BOOK_PARAMS, year });

      for (const chain of [dataChain, countChain]) {
        expect(render((chain.where as ReturnType<typeof vi.fn>).mock.calls[0]![0]).sql).toMatch(filter);
      }
    });

    it('lists issues by date before number and places year-only issues after precise dates in both directions', async () => {
      const [ascending, descending] = [makeChain([]), makeChain([])];
      db.select
        .mockReturnValueOnce(ascending)
        .mockReturnValueOnce(makeChain([{ total: 0 }]))
        .mockReturnValueOnce(descending)
        .mockReturnValueOnce(makeChain([{ total: 0 }]));

      await repo.findBookIds({ ...BOOK_PARAMS, kind: 'periodical' });
      await repo.findBookIds({ ...BOOK_PARAMS, kind: 'periodical', order: 'desc' });

      const [oldestFirst, newestFirst] = [orderOf(ascending), orderOf(descending)];
      expect(oldestFirst.slice(1, 3)).toEqual([
        'extract(year FROM "book_series_memberships"."series_order_date") ASC',
        '"book_metadata"."published_date" ASC NULLS LAST',
      ]);
      expect(oldestFirst.at(-1)).toBe('"books"."id" asc');
      expect(newestFirst.slice(1, 3)).toEqual([
        '"book_series_memberships"."series_order_date" DESC',
        '("book_metadata"."published_date" IS NULL) ASC',
      ]);
      // Issues alike in date and number swap places too, while book series keep the order they always had.
      expect(newestFirst.at(-2)).toBe('CASE WHEN "book_series_memberships"."series_order_date" IS NOT NULL THEN "books"."id" END DESC');
      expect(newestFirst.at(-1)).toBe('"books"."id" asc');
    });
  });

  describe('findNextReadableBook', () => {
    const PARAMS = { seriesId: 42, bookId: 90, libraryIds: [1], formats: ['pdf'] };
    const DATE = '"book_series_memberships"."series_order_date"';
    const issueRow = {
      bookId: 91,
      title: null,
      seriesIndex: null,
      seriesUnit: 'issue',
      seriesVolumeIndex: null,
      fileId: 501,
      format: 'pdf',
      publishedDate: '1928-08-01',
      publishedYear: 1928,
      publishedDatePrecision: 'month',
      issueEndDate: null,
      issueNumberEnd: null,
      issueLabel: null,
      issueSpecial: null,
    };

    async function next(current: unknown, row: unknown = null) {
      const nextChain = makeChain(row ? [row] : []);
      db.select.mockReturnValueOnce(makeChain(current ? [current] : [])).mockReturnValueOnce(nextChain);
      const result = await repo.findNextReadableBook(PARAMS);
      const where = (nextChain.where as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as SQL | undefined;
      return { result, where: where ? new PgDialect().sqlToQuery(where) : null };
    }

    it('follows the date of a dated issue, and its number only among issues of that date', async () => {
      const { where } = await next({
        seriesIndex: '4',
        unit: 'issue',
        volumeIndex: '3',
        orderDate: '1928-07-01',
        publishedDate: '1928-07-01',
        kind: 'periodical',
      });

      const position = `(extract(year FROM ${DATE}), coalesce("book_metadata"."published_date", 'infinity'::date))`;
      expect(where!.sql).toContain(`${position} > (`);
      expect(where!.sql).toContain(`${position} = (`);
      expect(where!.params.filter((param) => param === '1928-07-01')).toHaveLength(4);
    });

    it('never leads from a dated issue to an undated one', async () => {
      const { where } = await next({ seriesIndex: null, unit: 'issue', volumeIndex: null, orderDate: '1930-12-01', kind: 'periodical' });

      expect(where!.sql).not.toContain(`${DATE} is null`);
    });

    it('leads from an undated issue to undated ones only, and from a book as it always did', async () => {
      const undated = await next({ seriesIndex: '4', unit: 'issue', volumeIndex: null, orderDate: null, kind: 'periodical' });
      const book = await next({ seriesIndex: '4', unit: null, volumeIndex: null, orderDate: null, kind: 'books' });

      for (const { where } of [undated, book]) {
        expect(where!.sql).toContain(`${DATE} is null`);
        expect(where!.sql).not.toContain(`${DATE} >`);
      }
    });

    it('says which issue it found, and nothing of issues for a book', async () => {
      const magazine = await next({ seriesIndex: null, unit: 'issue', volumeIndex: null, orderDate: '1928-07-01', kind: 'periodical' }, issueRow);
      const book = await next({ seriesIndex: '1', unit: null, volumeIndex: null, orderDate: null, kind: 'books' }, issueRow);

      expect(magazine.result).toMatchObject({ bookId: 91, issue: { date: '1928-08-01', precision: 'month', number: null, special: false } });
      expect(book.result).toMatchObject({ bookId: 91, issue: null });
    });

    it('finds nothing after a book that is not in the series', async () => {
      const { result } = await next(null);

      expect(result).toBeNull();
      expect(db.select).toHaveBeenCalledTimes(1);
    });
  });

  describe('series Sort Name writes', () => {
    it('reads the libraries holding a member, narrowed to what the reader may see when asked', async () => {
      const chain = makeChain([{ libraryId: 3 }, { libraryId: 5 }]);
      db.select = vi.fn();
      (db as unknown as { selectDistinct: unknown }).selectDistinct = vi.fn().mockReturnValue(chain);
      const visible = { visible: true } as unknown as SQL;

      await expect(repo.findMemberLibraryIds(42, visible)).resolves.toEqual([3, 5]);
      expect(chain.where).toHaveBeenCalledOnce();
    });

    it('finds nothing for a series with no member', async () => {
      (db as unknown as { selectDistinct: unknown }).selectDistinct = vi.fn().mockReturnValue(makeChain([]));

      await expect(repo.findMemberLibraryIds(42)).resolves.toEqual([]);
    });

    it('reads the stored Sort Name row, or null for an unknown series', async () => {
      db.select.mockReturnValueOnce(makeChain([{ id: 42, name: 'X', sortName: null, sortNameSource: 'auto' }])).mockReturnValueOnce(makeChain([]));

      await expect(repo.findSortNameRow(42)).resolves.toEqual({ id: 42, name: 'X', sortName: null, sortNameSource: 'auto' });
      await expect(repo.findSortNameRow(43)).resolves.toBeNull();
    });

    it('writes a manual Sort Name inside one transaction through the shared helper', async () => {
      const executed: string[] = [];
      const tx = {
        execute: vi.fn((query: SQL) => {
          executed.push(new PgDialect().sqlToQuery(query).sql);
          return Promise.resolve({ rows: [], rowCount: 1 });
        }),
      };
      (db as unknown as { transaction: unknown }).transaction = vi.fn((work: (tx: unknown) => Promise<unknown>) => work(tx));

      await repo.setSortName(42, '  Hobbit Saga, The ');

      expect(db.transaction).toHaveBeenCalledOnce();
      expect(executed).toHaveLength(1);
      expect(executed[0]).toContain('UPDATE book_series');
      expect(executed[0]).toContain("sort_name_source = 'manual'");
    });

    it('returns the series to automatic for a blank value and regenerates the name in the same transaction', async () => {
      const executed: string[] = [];
      const tx = {
        execute: vi.fn((query: SQL) => {
          executed.push(new PgDialect().sqlToQuery(query).sql);
          return Promise.resolve({ rows: [], rowCount: 0 });
        }),
      };
      (db as unknown as { transaction: unknown }).transaction = vi.fn((work: (tx: unknown) => Promise<unknown>) => work(tx));

      await repo.setSortName(42, null);

      expect(executed[0]).toContain("sort_name_source = 'auto'");
      expect(executed[0]).toContain('sort_name = NULL');
      expect(executed.length).toBeGreaterThan(1);
    });
  });
});
