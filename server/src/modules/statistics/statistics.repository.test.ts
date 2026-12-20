import { StatisticsRepository } from './statistics.repository';

function makeChain(result: unknown) {
  const chain: Record<string, unknown> = {
    from: vi.fn(),
    where: vi.fn(),
    innerJoin: vi.fn(),
    leftJoin: vi.fn(),
    groupBy: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    offset: vi.fn(),
    as: vi.fn(),
    then: (onFulfilled: (value: unknown) => unknown, onRejected?: (error: unknown) => unknown) =>
      Promise.resolve(result).then(onFulfilled, onRejected),
    catch: (onRejected: (error: unknown) => unknown) => Promise.resolve(result).catch(onRejected),
  };

  for (const key of ['from', 'where', 'innerJoin', 'leftJoin', 'groupBy', 'orderBy', 'limit', 'offset', 'as']) {
    (chain[key] as ReturnType<typeof vi.fn>).mockReturnValue(chain);
  }

  return chain;
}

function makeDb(selectQueue: unknown[] = [], executeQueue: unknown[] = []) {
  const selects = [...selectQueue];
  const executes = [...executeQueue];

  return {
    select: vi.fn(() => makeChain(selects.shift() ?? [])),
    execute: vi.fn(() => Promise.resolve({ rows: executes.shift() ?? [] })),
  };
}

describe('StatisticsRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('intersects requested libraries with the accessible ones', () => {
    const repo = new StatisticsRepository(makeDb([]) as never);

    expect((repo as any).intersectLibraryIds(null, undefined)).toBeNull();
    expect((repo as any).intersectLibraryIds(null, [5, 6])).toEqual([5, 6]);
    expect((repo as any).intersectLibraryIds([1, 2, 3], [2, 8])).toEqual([2]);

    expect((repo as any).libraryFilter(null)).toBeUndefined();
    expect((repo as any).libraryFilter([])).toBeDefined();
    expect((repo as any).libraryFilter([1])).toBeDefined();
  });

  it('shapes the metadata score distribution', async () => {
    const db = makeDb([
      [{ minScore: 20, count: 7 }],
      [{ unknownCount: 1 }],
      [{ totalCount: 7, percentile25: 10, percentile50: 20, percentile75: 30, percentile90: 40 }],
    ]);
    const repo = new StatisticsRepository(db as never);

    await expect(repo.metadataScoreDistribution([1], false, [1])).resolves.toEqual({
      bins: [{ minScore: 20, count: 7 }],
      unknownCount: 1,
      totalCount: 7,
      percentile25: 10,
      percentile50: 20,
      percentile75: 30,
      percentile90: 40,
    });
  });

  it('falls back to empty percentiles when no row comes back', async () => {
    const repo = new StatisticsRepository(makeDb([[], [], []]) as never);

    await expect(repo.metadataScoreDistribution(null, true)).resolves.toEqual({
      bins: [],
      unknownCount: 0,
      totalCount: 0,
      percentile25: null,
      percentile50: null,
      percentile75: null,
      percentile90: null,
    });
  });

  it('returns genre counts with the count of books carrying none', async () => {
    const db = makeDb([[{ id: 21, genre: 'Sci-Fi', count: 7 }], [{ unknownCount: 3 }]]);
    const repo = new StatisticsRepository(db as never);

    await expect(repo.genreDistribution([1], false, undefined, [1])).resolves.toEqual({
      items: [{ id: 21, genre: 'Sci-Fi', count: 7 }],
      unknownCount: 3,
    });
  });
});
