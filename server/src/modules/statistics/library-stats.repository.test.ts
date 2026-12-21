import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { METADATA_HEALTH_FIELDS } from '@bookorbit/types';

import { LibraryStatsRepository, type LibraryStatsScope } from './library-stats.repository';

const dialect = new PgDialect();
const scope: LibraryStatsScope = { where: sql`scoped`, lens: { userId: 3, timeZone: 'UTC' } };

function makeChain(result: unknown, calls: { method: string; args: unknown[] }[]) {
  const chain: Record<string, unknown> = {
    then: (onFulfilled: (value: unknown) => unknown, onRejected?: (error: unknown) => unknown) =>
      Promise.resolve(result).then(onFulfilled, onRejected),
  };
  for (const method of ['from', 'where', 'innerJoin', 'leftJoin', 'groupBy', 'orderBy', 'limit']) {
    chain[method] = vi.fn((...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    });
  }
  return chain;
}

function makeDb(selects: unknown[] = [], executes: unknown[] = []) {
  const calls: { method: string; args: unknown[] }[] = [];
  const selectQueue = [...selects];
  const executeQueue = [...executes];
  const db = {
    select: vi.fn((fields: unknown) => {
      calls.push({ method: 'select', args: [fields] });
      return makeChain(selectQueue.shift() ?? [], calls);
    }),
    execute: vi.fn((query: SQL) => {
      calls.push({ method: 'execute', args: [query] });
      return Promise.resolve({ rows: executeQueue.shift() ?? [] });
    }),
  };
  return { db, calls };
}

describe('LibraryStatsRepository', () => {
  it('reads every shared count and spread off the scoped books in one pass', async () => {
    const { db, calls } = makeDb([
      [
        {
          books: 4,
          addedThisYear: 1,
          medianScore: 72.5,
          lowScoreCount: 1,
          publishers: 2,
          noPublisher: 1,
          noGenre: 3,
          noYear: 0,
          pagesMeasured: 2,
          pagesP25: 100,
          pagesMedian: 150,
          pagesP75: 200,
          pagesP99: 300,
          pagesUnknown: 2,
          audioMeasured: 1,
          audioP25: 3600,
          audioMedian: 3600,
          audioP75: 3600,
          audioP99: 3600,
          audioSeconds: '6442450944',
          noNarrator: 1,
        },
      ],
    ]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.scopeSummary(scope, '2026-01-01')).resolves.toEqual({
      books: 4,
      addedThisYear: 1,
      medianScore: 72.5,
      lowScoreCount: 1,
      publishers: 2,
      noPublisher: 1,
      noGenre: 3,
      noYear: 0,
      pages: { measured: 2, p25: 100, median: 150, p75: 200, p99: 300 },
      pagesUnknown: 2,
      listening: { measured: 1, p25: 3600, median: 3600, p75: 3600, p99: 3600 },
      audioSeconds: 6_442_450_944,
      noNarrator: 1,
    });
    expect(calls.filter((call) => call.method === 'select')).toHaveLength(1);
    const fields = calls.find((call) => call.method === 'select')!.args[0] as Record<string, SQL>;
    expect(dialect.sqlToQuery(fields.addedThisYear!).params).toEqual(['UTC', '2026-01-01']);
  });

  it('turns missing rows into zeros and nulls', async () => {
    const { db } = makeDb([[]], [[], []]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.scopeSummary(scope, '2026-01-01')).resolves.toMatchObject({ books: 0, medianScore: null, pages: { measured: 0, p99: null } });
    await expect(repo.creatorCounts(scope)).resolves.toEqual({ authors: 0, series: 0 });
  });

  it('counts distinct authors and book series', async () => {
    const { db } = makeDb([], [[{ count: 3 }], [{ count: 2 }]]);
    await expect(new LibraryStatsRepository(db as never).creatorCounts(scope)).resolves.toEqual({ authors: 3, series: 2 });
  });

  it('counts every health detail by library in one grouped pass', async () => {
    const row: Record<string, unknown> = { libraryId: 7, name: 'Main', total: 9, unscored: 1, filesMissing: 2 };
    for (const field of METADATA_HEALTH_FIELDS) row[`missing_${field}`] = 1;
    row.grade_excellent = 4;
    row.fetched_never = 5;
    const { db, calls } = makeDb([[row]]);
    const repo = new LibraryStatsRepository(db as never);

    const [library] = await repo.healthByLibrary(scope);

    expect(library).toMatchObject({ libraryId: 7, name: 'Main', total: 9, unscored: 1, filesMissing: 2 });
    expect(library!.missing.isbn).toBe(1);
    expect(library!.grades).toEqual({ excellent: 4, great: 0, good: 0, fair: 0, poor: 0 });
    expect(library!.freshness).toEqual({ never: 5, recent: 0, stale: 0 });
    expect(calls.filter((call) => call.method === 'select')).toHaveLength(1);
    expect(calls.some((call) => call.method === 'groupBy')).toBe(true);
  });

  it('counts a set of lenses with their own conditions and skips the query when there are none', async () => {
    const { db, calls } = makeDb([[{ c0: 2, c1: '5' }]]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.countLenses(scope, [])).resolves.toEqual([]);
    expect(db.select).not.toHaveBeenCalled();

    await expect(
      repo.countLenses(scope, [
        { kind: 'pages', range: { low: 0, high: 50 } },
        { kind: 'hours', range: { low: 1, high: null } },
      ]),
    ).resolves.toEqual([2, 5]);
    const fields = calls.find((call) => call.method === 'select')!.args[0] as Record<string, SQL>;
    expect(dialect.sqlToQuery(fields.c1!).sql).toContain('"book_metadata"."duration_seconds" >= $1');
    expect(dialect.sqlToQuery(fields.c1!).params).toEqual([3600]);
  });

  it('keeps only known reading groups', async () => {
    const { db, calls } = makeDb([
      [
        { libraryId: 1, name: 'A', group: 'finished', books: 2 },
        { libraryId: 1, name: 'A', group: 'bogus', books: 1 },
      ],
    ]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.readGroupsByLibrary(scope)).resolves.toEqual([{ libraryId: 1, name: 'A', group: 'finished', books: 2 }]);
    const fields = calls.find((call) => call.method === 'select')!.args[0] as Record<string, SQL>;
    expect(dialect.sqlToQuery(fields.group!).sql).toMatch(/^\(case "reader_status"\."status" when/);
    expect(calls.filter((call) => call.method === 'leftJoin')).toHaveLength(2);
  });

  it('asks for no genre pairs with fewer than two genres', async () => {
    const { db } = makeDb();
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.genrePairs(scope, [4])).resolves.toEqual([]);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('reads author names in display order for the books given only', async () => {
    const { db, calls } = makeDb([
      [
        { bookId: 1, name: 'Ann' },
        { bookId: 1, name: 'Bo' },
        { bookId: 2, name: 'Cy' },
      ],
    ]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.authorNames([])).resolves.toEqual(new Map());
    const names = await repo.authorNames([1, 2]);

    expect(names).toEqual(
      new Map([
        [1, ['Ann', 'Bo']],
        [2, ['Cy']],
      ]),
    );
    expect(calls.filter((call) => call.method === 'select')).toHaveLength(1);
  });

  it('maps the biggest books with a cover flag and the primary format', async () => {
    const { db } = makeDb([], [[{ book_id: 9, bytes: '12', title: null, cover_source: 'extracted', format: 'epub' }]]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.biggestBooks(scope, 50)).resolves.toEqual([{ bookId: 9, bytes: 12, title: null, hasCover: true, format: 'epub' }]);
  });

  it('says which issue of its magazine a big book is, and adds nothing to a book of a series', async () => {
    const row = { bytes: '12', title: 'scan', cover_source: null, format: 'pdf', publishedDate: '1928-07-01', publishedYear: 1928 };
    const issue = { ...row, publishedDatePrecision: 'month', issueEndDate: null, issueNumberEnd: null, issueLabel: null, issueSpecial: false };
    const numbered = { ...issue, seriesIndex: '4', seriesVolumeIndex: null };
    const { db } = makeDb(
      [],
      [
        [
          { ...numbered, book_id: 1, seriesKind: 'periodical', seriesName: 'Amazing Stories' },
          { ...numbered, book_id: 2, seriesKind: 'books', seriesName: 'Dune' },
        ],
      ],
    );

    const rows = await new LibraryStatsRepository(db as never).biggestBooks(scope, 50);

    expect(rows[0]).toMatchObject({ seriesName: 'Amazing Stories', issue: { date: '1928-07-01', precision: 'month', number: '4' } });
    expect(rows[1]).toEqual({ bookId: 2, bytes: 12, title: 'scan', hasCover: false, format: 'pdf' });
  });

  it('reports the top publishers with the total', async () => {
    const { db } = makeDb([[{ name: 'Tor', books: 4, total: 6 }]]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.topPublishers(scope, 10)).resolves.toEqual({ publishers: [{ name: 'Tor', books: 4 }], total: 6 });
  });

  it('finds the longest audiobook, or none', async () => {
    const { db } = makeDb([[{ bookId: 3, title: null, seconds: '90' }], []]);
    const repo = new LibraryStatsRepository(db as never);

    await expect(repo.longestAudiobook(scope)).resolves.toEqual({ bookId: 3, title: null, seconds: 90 });
    await expect(repo.longestAudiobook(scope)).resolves.toBeNull();
  });
});
