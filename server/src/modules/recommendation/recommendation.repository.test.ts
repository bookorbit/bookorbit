import { createCapturingDb } from '../../common/test-utils/capture-sql-db';
import { RecommendationRepository } from './recommendation.repository';

type SelectStep = {
  terminal: 'where' | 'limit' | 'groupBy';
  result: unknown;
};

function makeDb(steps: SelectStep[]) {
  const chains: Array<Record<string, vi.Mock>> = [];

  const select = vi.fn().mockImplementation(() => {
    const step = steps.shift();
    if (!step) throw new Error('No mocked select step available');

    const chain = {
      from: vi.fn(),
      where: vi.fn(),
      limit: vi.fn(),
      innerJoin: vi.fn(),
      leftJoin: vi.fn(),
      orderBy: vi.fn(),
      groupBy: vi.fn(),
    };

    chain.from.mockReturnValue(chain);
    chain.innerJoin.mockReturnValue(chain);
    chain.leftJoin.mockReturnValue(chain);
    chain.orderBy.mockReturnValue(chain);
    chain.groupBy.mockImplementation(() => {
      if (step.terminal === 'groupBy') return Promise.resolve(step.result);
      return chain;
    });
    chain.where.mockImplementation(() => {
      if (step.terminal === 'where') return Promise.resolve(step.result);
      return chain;
    });
    chain.limit.mockImplementation(() => Promise.resolve(step.result));

    chains.push(chain);
    return chain;
  });

  return {
    db: { select } as never,
    select,
    chains,
  };
}

describe('RecommendationRepository', () => {
  it('returns null target data when metadata does not exist', async () => {
    const { db, select } = makeDb([{ terminal: 'limit', result: [] }]);
    const repo = new RecommendationRepository(db);

    const result = await repo.getTargetBookData(100);

    expect(result).toBeNull();
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('combines metadata, authors, genres, and tags for target book data', async () => {
    const { db, select } = makeDb([
      { terminal: 'limit', result: [{ embedding: [0.1, 0.2], seriesId: 42, seriesName: 'Saga', rating: 4.5 }] },
      {
        terminal: 'where',
        result: [
          { bookId: 7, name: 'Author A' },
          { bookId: 7, name: 'Author B' },
        ],
      },
      { terminal: 'where', result: [{ bookId: 7, name: 'Fantasy' }] },
      {
        terminal: 'where',
        result: [
          { bookId: 7, name: 'Epic' },
          { bookId: 7, name: 'Classic' },
        ],
      },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.getTargetBookData(7);

    expect(select).toHaveBeenCalledTimes(4);
    expect(result).toEqual({
      embedding: [0.1, 0.2],
      seriesId: 42,
      seriesName: 'Saga',
      rating: 4.5,
      authorNames: ['Author A', 'Author B'],
      genreTagNames: ['Fantasy', 'Epic', 'Classic'],
    });
  });

  it('returns empty ANN candidates when libraryIds is empty', async () => {
    const { db, select } = makeDb([]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findAnnCandidates([0.2, 0.3], 10, []);

    expect(result).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it('returns empty ANN candidates for invalid embeddings', async () => {
    const { db, select } = makeDb([]);
    const repo = new RecommendationRepository(db);

    await expect(repo.findAnnCandidates([], 10, [1])).resolves.toEqual([]);
    await expect(repo.findAnnCandidates([1, Number.NaN], 10, [1])).resolves.toEqual([]);
    await expect(repo.findAnnCandidates([1, Number.POSITIVE_INFINITY], 10, [1])).resolves.toEqual([]);

    expect(select).not.toHaveBeenCalled();
  });

  it('queries ANN candidates with expected query shape when input is valid', async () => {
    const rows = [{ bookId: 11, cosineSim: 0.77, seriesId: null, seriesName: null, rating: 3.8 }];
    const { db, select, chains } = makeDb([{ terminal: 'limit', result: rows }]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findAnnCandidates([0.15, 0.45], 1, [3, 4]);

    expect(result).toEqual(rows);
    expect(select).toHaveBeenCalledTimes(1);
    expect(chains[0].from).toHaveBeenCalledTimes(1);
    expect(chains[0].innerJoin).toHaveBeenCalledTimes(1);
    expect(chains[0].where).toHaveBeenCalledTimes(1);
    expect(chains[0].orderBy).toHaveBeenCalledTimes(1);
    expect(chains[0].limit).toHaveBeenCalledWith(100);
  });

  it('returns empty metadata quickly when no book ids are requested', async () => {
    const { db, select } = makeDb([]);
    const repo = new RecommendationRepository(db);

    const result = await repo.getCandidateMetadata([]);

    expect(result).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it('groups candidate metadata by book and preserves requested order', async () => {
    const { db } = makeDb([
      {
        terminal: 'where',
        result: [
          { bookId: 10, name: 'Author A' },
          { bookId: 10, name: 'Author B' },
          { bookId: 11, name: 'Author C' },
        ],
      },
      {
        terminal: 'where',
        result: [
          { bookId: 10, name: 'Fantasy' },
          { bookId: 11, name: 'History' },
        ],
      },
      {
        terminal: 'where',
        result: [{ bookId: 11, name: 'Award Winner' }],
      },
    ]);

    const repo = new RecommendationRepository(db);

    const result = await repo.getCandidateMetadata([11, 10, 99]);

    expect(result).toEqual([
      {
        bookId: 11,
        authorNames: ['Author C'],
        genreTagNames: ['History', 'Award Winner'],
      },
      {
        bookId: 10,
        authorNames: ['Author A', 'Author B'],
        genreTagNames: ['Fantasy'],
      },
      {
        bookId: 99,
        authorNames: [],
        genreTagNames: [],
      },
    ]);
  });

  it('returns null for getSeriesIdentity when no metadata exists', async () => {
    const { db, select } = makeDb([{ terminal: 'limit', result: [] }]);
    const repo = new RecommendationRepository(db);

    const result = await repo.getSeriesIdentity(100);

    expect(result).toBeNull();
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('returns id and trimmed name for getSeriesIdentity', async () => {
    const { db } = makeDb([{ terminal: 'limit', result: [{ seriesId: 88, seriesName: '  Dune Saga  ', kind: 'books', orderDate: null }] }]);
    const repo = new RecommendationRepository(db);

    const result = await repo.getSeriesIdentity(7);

    expect(result).toEqual({ id: 88, name: 'Dune Saga', kind: 'books', orderDate: null });
  });

  it('returns the date an issue has in its magazine with the identity', async () => {
    const { db } = makeDb([
      { terminal: 'limit', result: [{ seriesId: 88, seriesName: 'Amazing Stories', kind: 'periodical', orderDate: '1928-07-01' }] },
    ]);

    expect(await new RecommendationRepository(db).getSeriesIdentity(7)).toEqual({
      id: 88,
      name: 'Amazing Stories',
      kind: 'periodical',
      orderDate: '1928-07-01',
    });
  });

  it('returns identity with null name when series name is empty or whitespace', async () => {
    const { db } = makeDb([{ terminal: 'limit', result: [{ seriesId: 88, seriesName: '   ', kind: 'books', orderDate: null }] }]);
    const repo = new RecommendationRepository(db);

    expect(await repo.getSeriesIdentity(7)).toEqual({ id: 88, name: null, kind: 'books', orderDate: null });
  });

  it('returns empty series books when libraryIds is empty', async () => {
    const { db, select } = makeDb([]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findSeriesBooks(88, []);

    expect(result).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it('returns null series identity when the metadata row has no series id', async () => {
    const { db, select } = makeDb([{ terminal: 'limit', result: [{ seriesId: null, seriesName: 'Dune' }] }]);
    const repo = new RecommendationRepository(db);

    const result = await repo.getSeriesIdentity(7);

    expect(result).toBeNull();
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('queries series books with expected shape when input is valid', async () => {
    const rows = [
      { bookId: 1, title: 'Book 1', coverAspectRatio: '2/3', seriesIndex: '1', coverSource: 'extracted', primaryFormat: 'm4b' },
      { bookId: 2, title: 'Book 2', coverAspectRatio: '1/1', seriesIndex: '2', coverSource: null, primaryFormat: 'epub' },
    ];
    const authorRows = [{ bookId: 1, name: 'Frank Herbert' }];
    const { db, select, chains } = makeDb([
      { terminal: 'limit', result: rows },
      { terminal: 'where', result: authorRows },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findSeriesBooks(88, [3, 4]);

    expect(result).toEqual([
      {
        bookId: 1,
        title: 'Book 1',
        coverAspectRatio: '2/3',
        updatedAt: null,
        seriesIndex: '1',
        coverSource: 'extracted',
        authorNames: ['Frank Herbert'],
        isAudiobook: true,
        isComic: false,
      },
      {
        bookId: 2,
        title: 'Book 2',
        coverAspectRatio: '1/1',
        updatedAt: null,
        seriesIndex: '2',
        coverSource: null,
        authorNames: [],
        isAudiobook: false,
        isComic: false,
      },
    ]);
    expect(select).toHaveBeenCalledTimes(2);
    expect(chains[0].from).toHaveBeenCalledTimes(1);
    expect(chains[0].innerJoin).toHaveBeenCalledTimes(1);
    expect(chains[0].leftJoin).toHaveBeenCalledTimes(2);
    expect(chains[0].where).toHaveBeenCalledTimes(1);
    expect(chains[0].orderBy).toHaveBeenCalledTimes(1);
    expect(chains[0].limit).toHaveBeenCalledWith(50);
  });

  it('returns series books with empty authorNames when no authors exist', async () => {
    const rows = [{ bookId: 5, title: 'Solo Book', coverAspectRatio: '2/3', seriesIndex: null, coverSource: null, primaryFormat: null }];
    const { db } = makeDb([
      { terminal: 'limit', result: rows },
      { terminal: 'where', result: [] },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findSeriesBooks(88, [1]);

    expect(result).toEqual([
      {
        bookId: 5,
        title: 'Solo Book',
        coverAspectRatio: '2/3',
        updatedAt: null,
        seriesIndex: null,
        coverSource: null,
        authorNames: [],
        isAudiobook: false,
        isComic: false,
      },
    ]);
  });

  describe('the shelf of a magazine', () => {
    async function shelfQuery(orderDate: string | null) {
      const { db, queries } = createCapturingDb();
      await new RecommendationRepository(db as never).findSeriesBooks(
        88,
        [3],
        undefined,
        { userId: 1, openBookId: 70 },
        { openBookId: 70, orderDate },
      );
      // The reader's id comes first, in the columns that pick an edition.
      return { sql: queries[0]!.sql.replace(/\s+/g, ' '), params: queries[0]!.params.filter((param) => param !== 1) };
    }

    const SAME_DATE_PLACES = /WITH placed AS \(select .*?row_number\(\) OVER \(ORDER BY .*?"books"."id" asc\) as "place".*?\), open AS/;
    const WITHIN_REACH = /placed.place BETWEEN open.place - \$\d+::int AND open.place \+ \$\d+::int/;

    it('takes the issues placed beside a dated one on its own date, and 25 of another date on either side', async () => {
      const { sql, params } = await shelfQuery('1928-07-01');

      const [sameDate, before, after] = sql.slice(sql.indexOf('"books"."id" in (')).split(' UNION ALL ');
      expect(sameDate).toMatch(SAME_DATE_PLACES);
      expect(sameDate).toMatch(/"book_metadata"."series_order_date" = \$\d+/);
      expect(sameDate).toMatch(WITHIN_REACH);
      expect(before).toMatch(
        /"book_metadata"."series_order_date" < \$\d+\) order by "book_metadata"."series_order_date" desc, "books"."id" asc limit \$\d+\)/,
      );
      expect(after).toMatch(
        /\("book_metadata"."series_order_date" > \$\d+ or "book_metadata"."series_order_date" is null\)\) order by "book_metadata"."series_order_date" asc, "books"."id" asc limit \$\d+\)/,
      );
      expect(params).toEqual([3, 88, '1928-07-01', 70, 25, 25, 3, 88, '1928-07-01', 25, 3, 88, '1928-07-01', 25, 101]);
    });

    it('takes the issues placed beside an undated one, and the newest dated ones', async () => {
      const { sql, params } = await shelfQuery(null);

      const [undated, dated, ...others] = sql.slice(sql.indexOf('"books"."id" in (')).split(' UNION ALL ');
      expect(undated).toMatch(SAME_DATE_PLACES);
      expect(undated).toMatch(/"book_metadata"."series_order_date" is null/);
      expect(undated).toMatch(WITHIN_REACH);
      expect(dated).toMatch(
        /"book_metadata"."series_order_date" is not null\) order by "book_metadata"."series_order_date" desc, "books"."id" asc limit/,
      );
      expect(others).toEqual([]);
      expect(params).toEqual([3, 88, 70, 25, 25, 3, 88, 25, 101]);
    });

    it.each([
      ['in the middle of a year of undated scans', 60, 25],
      ['at the start', 0, 0],
      ['at the end', 100, 49],
    ])('keeps the open issue on its shelf %s', async (_case, place, shownAt) => {
      const around = { terminal: 'limit' as const, result: [] };
      const issues = Array.from({ length: 101 }, (_, index) => ({ bookId: index + 1, title: null, coverSource: null, primaryFormat: 'pdf' }));
      const { db } = makeDb([
        { terminal: 'limit' as const, result: issues },
        ...Array.from({ length: 3 }, () => around),
        { terminal: 'where' as const, result: [] },
      ]);

      const shelf = await new RecommendationRepository(db).findSeriesBooks(88, [3], undefined, undefined, {
        openBookId: place + 1,
        orderDate: '1928-01-01',
      });

      expect(shelf).toHaveLength(50);
      expect(shelf.findIndex((issue) => issue.bookId === place + 1)).toBe(shownAt);
    });

    it('says which issue each book is, and says nothing of issues in a book series', async () => {
      const row = {
        bookId: 70,
        title: null,
        coverAspectRatio: '2/3',
        seriesIndex: '4',
        coverSource: null,
        primaryFormat: 'pdf',
        publishedDate: '1928-07-01',
        publishedYear: 1928,
        publishedDatePrecision: 'month',
        issueEndDate: null,
        issueNumberEnd: null,
        issueLabel: null,
        issueSpecial: null,
        seriesVolumeIndex: '3',
      };
      const shelf = { terminal: 'limit' as const, result: [row] };
      const noAuthors = { terminal: 'where' as const, result: [] };
      const around = { terminal: 'limit' as const, result: [] };

      const books = makeDb([shelf, noAuthors]);
      const [inSeries] = await new RecommendationRepository(books.db).findSeriesBooks(88, [3]);
      expect(inSeries).not.toHaveProperty('issue');

      const magazine = makeDb([shelf, around, around, around, noAuthors]);
      const [inMagazine] = await new RecommendationRepository(magazine.db).findSeriesBooks(88, [3], undefined, undefined, {
        openBookId: 70,
        orderDate: '1928-07-01',
      });
      expect(inMagazine!.issue).toEqual({
        date: '1928-07-01',
        precision: 'month',
        endDate: null,
        number: '4',
        numberEnd: null,
        volume: '3',
        label: null,
        special: false,
      });
    });
  });

  it('returns empty author books when libraryIds is empty', async () => {
    const { db, select } = makeDb([]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findAuthorBooks(1, []);

    expect(result).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it('queries author books with expected shape when input is valid', async () => {
    const rows = [{ bookId: 10, title: 'Other Book', coverAspectRatio: '1/1', sharedAuthors: 2, coverSource: 'extracted', primaryFormat: 'MP3' }];
    const authorRows = [{ bookId: 10, name: 'Terry Pratchett' }];
    const { db, select, chains } = makeDb([
      { terminal: 'where', result: undefined },
      { terminal: 'limit', result: rows },
      { terminal: 'where', result: authorRows },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findAuthorBooks(1, [3]);

    expect(result).toEqual([
      {
        bookId: 10,
        title: 'Other Book',
        coverAspectRatio: '1/1',
        updatedAt: null,
        coverSource: 'extracted',
        authorNames: ['Terry Pratchett'],
        isAudiobook: true,
        isComic: false,
      },
    ]);
    expect(select).toHaveBeenCalledTimes(3);
    expect(chains[1].innerJoin).toHaveBeenCalledTimes(2);
    expect(chains[1].leftJoin).toHaveBeenCalledTimes(2);
    expect(chains[1].limit).toHaveBeenCalledWith(25);
  });

  it('folds a viewer’s series shelf to one edition per work, keeping the open book for its own work', async () => {
    const fold = { status: 'present', lastReadAt: null };
    const rows = [
      {
        bookId: 1,
        title: 'Book 1',
        coverAspectRatio: '2/3',
        seriesIndex: '1',
        coverSource: null,
        primaryFormat: 'epub',
        workKey: 'g4',
        leadBookId: 1,
        ...fold,
      },
      {
        bookId: 2,
        title: 'Book 1',
        coverAspectRatio: '2/3',
        seriesIndex: '1',
        coverSource: null,
        primaryFormat: 'm4b',
        workKey: 'g4',
        leadBookId: 1,
        ...fold,
      },
      {
        bookId: 3,
        title: 'Book 2',
        coverAspectRatio: '2/3',
        seriesIndex: '2',
        coverSource: null,
        primaryFormat: 'epub',
        workKey: 'g5',
        leadBookId: 4,
        ...fold,
      },
      {
        bookId: 4,
        title: 'Book 2',
        coverAspectRatio: '2/3',
        seriesIndex: '2',
        coverSource: null,
        primaryFormat: 'epub',
        workKey: 'g5',
        leadBookId: 4,
        ...fold,
      },
    ];
    const { db, chains } = makeDb([
      { terminal: 'limit', result: rows },
      { terminal: 'where', result: [] },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findSeriesBooks(88, [1], undefined, { userId: 7, openBookId: 2 });

    expect(result.map((book) => book.bookId)).toEqual([2, 4]);
    expect(chains[0].limit).toHaveBeenCalledWith(200);
  });

  it('folds a viewer’s author shelf to one edition per work', async () => {
    const fold = { status: 'present', lastReadAt: null, sharedAuthors: 1, coverAspectRatio: '2/3', coverSource: null, primaryFormat: 'epub' };
    const rows = [
      { bookId: 10, title: 'Other', workKey: 'g9', leadBookId: 11, ...fold },
      { bookId: 11, title: 'Other', workKey: 'g9', leadBookId: 11, ...fold },
      { bookId: 12, title: 'Solo', workKey: 'b12', leadBookId: null, ...fold },
    ];
    const { db, chains } = makeDb([
      { terminal: 'where', result: undefined },
      { terminal: 'limit', result: rows },
      { terminal: 'where', result: [] },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findAuthorBooks(1, [3], undefined, { userId: 7, openBookId: 1 });

    expect(result.map((book) => book.bookId)).toEqual([11, 12]);
    expect(chains[1].limit).toHaveBeenCalledWith(100);
  });

  it('groups author books by the same title key expression used in orderBy', async () => {
    const { PgDialect } = await import('drizzle-orm/pg-core');
    const dialect = new PgDialect();
    for (const [titleOrder, expectedColumn] of [
      ['library', '"book_metadata"."sort_title_key"'],
      ['original', '"book_metadata"."title_key"'],
    ] as const) {
      const { db, chains } = makeDb([
        { terminal: 'where', result: undefined },
        { terminal: 'limit', result: [] },
      ]);
      const repo = new RecommendationRepository(db);

      await repo.findAuthorBooks(1, [3], undefined, { userId: 7, openBookId: 1, titleOrder });

      const groupByArgs = chains[1].groupBy.mock.calls[0] ?? [];
      const orderByArgs = chains[1].orderBy.mock.calls[0] ?? [];
      const groupBySql = groupByArgs.map((arg: unknown) =>
        typeof arg === 'object' && arg !== null && 'queryChunks' in arg ? dialect.sqlToQuery(arg as never).sql : '',
      );
      const orderBySql = orderByArgs.map((arg: unknown) =>
        typeof arg === 'object' && arg !== null && 'queryChunks' in arg ? dialect.sqlToQuery(arg as never).sql : '',
      );
      expect(groupBySql).toContain(expectedColumn);
      expect(orderBySql.some((fragment: string) => fragment.includes(expectedColumn))).toBe(true);
    }
  });

  it('returns author books with empty authorNames when no authors exist', async () => {
    const rows = [{ bookId: 7, title: 'Anonymous Work', coverAspectRatio: '2/3', sharedAuthors: 1, coverSource: null, primaryFormat: null }];
    const { db } = makeDb([
      { terminal: 'where', result: undefined },
      { terminal: 'limit', result: rows },
      { terminal: 'where', result: [] },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findAuthorBooks(1, [1]);

    expect(result).toEqual([
      {
        bookId: 7,
        title: 'Anonymous Work',
        coverAspectRatio: '2/3',
        updatedAt: null,
        coverSource: null,
        authorNames: [],
        isAudiobook: false,
        isComic: false,
      },
    ]);
  });

  it('flags comic primary formats as isComic for series books', async () => {
    const rows = [{ bookId: 9, title: 'Comic Issue', coverAspectRatio: '1/1', seriesIndex: '3', coverSource: 'extracted', primaryFormat: 'CBZ' }];
    const { db } = makeDb([
      { terminal: 'limit', result: rows },
      { terminal: 'where', result: [] },
    ]);
    const repo = new RecommendationRepository(db);

    const result = await repo.findSeriesBooks(88, [1]);

    expect(result).toEqual([
      {
        bookId: 9,
        title: 'Comic Issue',
        coverAspectRatio: '1/1',
        updatedAt: null,
        seriesIndex: '3',
        coverSource: 'extracted',
        authorNames: [],
        isAudiobook: false,
        isComic: true,
      },
    ]);
  });
});
