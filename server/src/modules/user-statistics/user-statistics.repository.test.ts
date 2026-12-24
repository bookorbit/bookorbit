import type { ContentFilterRules } from '@bookorbit/types';
import type { SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';

import * as schema from '../../db/schema';
import { UserStatisticsRepository } from './user-statistics.repository';

function makeChain(result: unknown, fields?: Record<string, unknown>) {
  const chain: Record<string, unknown> = {};
  for (const key of Object.keys(fields ?? {})) {
    chain[key] = { key };
  }

  const methods = ['from', 'innerJoin', 'leftJoin', 'where', 'groupBy', 'orderBy', 'limit', 'offset', 'as'] as const;
  for (const method of methods) {
    chain[method] = vi.fn().mockReturnValue(chain);
  }

  chain.then = (onFulfilled: (value: unknown) => unknown, onRejected?: (error: unknown) => unknown) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return chain;
}

function makeDb(selectQueue: unknown[] = [], executeQueue: unknown[] = []) {
  const selects = [...selectQueue];
  const executes = [...executeQueue];

  return {
    select: vi.fn((fields?: Record<string, unknown>) => makeChain(selects.shift() ?? [], fields)),
    execute: vi.fn(() => {
      const next = executes.shift();
      if (next && typeof next === 'object' && 'rows' in (next as Record<string, unknown>)) {
        return Promise.resolve(next);
      }
      return Promise.resolve({ rows: next ?? [] });
    }),
    transaction: vi.fn(async (callback: (tx: { execute: ReturnType<typeof vi.fn> }) => Promise<unknown>) =>
      callback({
        execute: vi.fn().mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rowCount: 0 }),
      }),
    ),
  };
}

describe('UserStatisticsRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('handles library scope helper methods and day helpers', () => {
    const repo = new UserStatisticsRepository(makeDb([]) as never);

    expect(repo.resolveActivityLibraryIds(null, [4])).toEqual([4]);
    expect(repo.resolveActivityLibraryIds([1, 3], [3, 9])).toEqual([3]);

    expect((repo as any).intersectLibraryIds(null, undefined)).toBeNull();
    expect((repo as any).intersectLibraryIds(null, [4, 5])).toEqual([4, 5]);
    expect((repo as any).intersectLibraryIds([1, 2, 3], [2, 9])).toEqual([2]);

    expect((repo as any).libraryFilter(null)).toBeUndefined();
    expect((repo as any).libraryFilter([])).toBeDefined();
    expect((repo as any).dailyStatsLibraryFilter([2])).toBeDefined();
    expect((repo as any).sinceDateForDays(3).toISOString()).toBe('2026-04-13T00:00:00.000Z');
  });

  it('returns summary defaults when aggregate rows are missing', async () => {
    const db = makeDb([[], [], []]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getSummary(5, [1, 2, 3], [1], undefined)).resolves.toEqual({
      trackedBooks: 0,
      startedBooks: 0,
      inProgressBooks: 0,
      completedBooks: 0,
      meanProgressPercent: 0,
    });
  });

  it('counts linked editions of one book once among completed books, and every status row elsewhere', async () => {
    const db = makeDb([[{ trackedBooks: 4, startedBooks: 4, inProgressBooks: 1, completedBooks: 2 }], [], [{ meanProgressPercent: 40 }]]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getSummary(5, null, undefined, undefined)).resolves.toMatchObject({ trackedBooks: 4, completedBooks: 2 });

    const fields = db.select.mock.calls[0]![0] as Record<string, SQL>;
    const dialect = new PgDialect();
    expect(dialect.sqlToQuery(fields.completedBooks).sql.replace(/\s+/g, ' ')).toBe(
      `count(distinct coalesce('g' || (SELECT bl.group_id FROM book_links bl WHERE bl.book_id = "user_book_status"."book_id"), 'b' || "user_book_status"."book_id")) filter (where "user_book_status"."status" = 'read')::int`,
    );
    expect(dialect.sqlToQuery(fields.trackedBooks).sql).toBe('count(*)::int');
  });

  it('counts completed reading attempts for the activity completion timeline', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
        calls.push({ text: cfg.text, params });
        const count = cfg.text.includes('"reading_attempts"') ? 5 : 2;
        return Promise.resolve({ rows: [[2026, 9, count]] });
      }),
    };
    const db = drizzle({ client: fakeClient as never, schema });
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getActivityCompletionTimeline(5, [2], undefined)).resolves.toEqual([{ year: 2026, month: 9, count: 5 }]);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain('"reading_attempts"');
    expect(calls[0]!.text).not.toContain('"reading_sessions"."end_progress"');
    expect(calls[0]!.text).not.toContain('AT TIME ZONE');
  });

  it('scopes and filters the activity completion timeline the way the reading-goal widget does', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
        calls.push({ text: cfg.text, params });
        return Promise.resolve({ rows: [] });
      }),
    };
    const db = drizzle({ client: fakeClient as never, schema });
    const repo = new UserStatisticsRepository(db as never);

    await repo.getActivityCompletionTimeline(5, [2, 7], undefined);

    const { text, params } = calls[0]!;
    expect(text).toContain('"reading_attempts"."outcome" =');
    expect(text).toContain('"reading_attempts"."ended_on" is not null');
    expect(text).toContain('"reading_attempts"."deleted_at" is null');
    expect(text).toContain('"books"."library_id" in');
    expect(params).toContain('completed');
    expect(params).toEqual(expect.arrayContaining([5, 2, 7]));
  });

  it('returns nothing for the activity completion timeline when no library is in scope', async () => {
    const calls: Array<{ text: string }> = [];
    const fakeClient = {
      query: vi.fn().mockImplementation((cfg: { text: string }) => {
        calls.push({ text: cfg.text });
        return Promise.resolve({ rows: [] });
      }),
    };
    const db = drizzle({ client: fakeClient as never, schema });
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getActivityCompletionTimeline(5, [], undefined)).resolves.toEqual([]);
    expect(calls[0]!.text).toContain('false');
  });

  it('returns timeline items and timeline session by id', async () => {
    const timelineRow = {
      sessionId: 10,
      bookId: 4,
      bookTitle: 'Dune',
      bookFormat: 'EPUB',
      source: 'koreader',
      startedAt: new Date('2026-04-15T10:00:00.000Z'),
      endedAt: new Date('2026-04-15T10:30:00.000Z'),
      durationSeconds: 1800,
    };
    const sessionRow = {
      ...timelineRow,
      libraryId: 3,
    };
    const db = makeDb([[timelineRow], [sessionRow]]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(
      repo.getSessionTimelineItems(5, [1, 2, 3], [3], undefined, new Date('2026-04-15T00:00:00.000Z'), new Date('2026-04-16T00:00:00.000Z'), 100),
    ).resolves.toEqual([
      {
        sessionId: 10,
        bookId: 4,
        bookTitle: 'Dune',
        bookFormat: 'EPUB',
        source: 'koreader',
        startedAt: new Date('2026-04-15T10:00:00.000Z'),
        endedAt: new Date('2026-04-15T10:30:00.000Z'),
        durationSeconds: 1800,
      },
    ]);
    await expect(repo.getSessionTimelineSessionById(5, [1, 2, 3], [3], undefined, 10)).resolves.toEqual(sessionRow);
  });

  it('returns conflict when moving timeline sessions into an overlap', async () => {
    const txSelectQueue = [[{ sessionId: 88, startedAt: new Date('2026-04-15T10:10:00.000Z'), endedAt: new Date('2026-04-15T10:40:00.000Z') }]];
    const tx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: vi.fn((fields?: Record<string, unknown>) => makeChain(txSelectQueue.shift() ?? [], fields)),
      update: vi.fn(),
      delete: vi.fn(),
    };
    const db = {
      transaction: vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const repo = new UserStatisticsRepository(db as never);

    const result = await repo.moveSessionTimelineSessionAtomic(
      5,
      10,
      3,
      new Date('2026-04-15T09:00:00.000Z'),
      new Date('2026-04-15T09:30:00.000Z'),
      new Date('2026-04-15T10:20:00.000Z'),
      new Date('2026-04-15T10:50:00.000Z'),
      1800,
    );

    expect(result.updated).toBeNull();
    expect(result.conflict).toEqual({
      sessionId: 88,
      startedAt: new Date('2026-04-15T10:10:00.000Z'),
      endedAt: new Date('2026-04-15T10:40:00.000Z'),
    });
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('returns null updated session when touched row disappears before update', async () => {
    const txSelectQueue = [[]];
    const returning = vi.fn().mockResolvedValue([]);
    const tx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: vi.fn((fields?: Record<string, unknown>) => makeChain(txSelectQueue.shift() ?? [], fields)),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning,
          }),
        }),
      }),
      delete: vi.fn(),
    };
    const db = {
      transaction: vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const repo = new UserStatisticsRepository(db as never);

    const result = await repo.moveSessionTimelineSessionAtomic(
      5,
      10,
      3,
      new Date('2026-04-15T09:00:00.000Z'),
      new Date('2026-04-15T09:30:00.000Z'),
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:30:00.000Z'),
      1800,
    );

    expect(result).toEqual({ updated: null, conflict: null });
    expect(tx.delete).not.toHaveBeenCalled();
  });

  it('moves session atomically, refreshes affected daily stats, and returns updated row', async () => {
    const updatedRow = {
      sessionId: 10,
      libraryId: 3,
      bookId: 4,
      bookTitle: 'Dune',
      bookFormat: 'EPUB',
      source: 'web',
      startedAt: new Date('2026-04-15T11:00:00.000Z'),
      endedAt: new Date('2026-04-15T11:30:00.000Z'),
      durationSeconds: 1800,
    };
    const txSelectQueue = [
      [],
      [{ startedAt: new Date('2026-04-15T11:00:00.000Z'), endedAt: new Date('2026-04-15T11:30:00.000Z'), durationSeconds: 1800, progressDelta: 3 }],
      [updatedRow],
    ];
    const returning = vi.fn().mockResolvedValue([{ id: 10 }]);
    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const dailyValues = vi.fn().mockReturnValue({ onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) });
    const tx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: vi.fn((fields?: Record<string, unknown>) => makeChain(txSelectQueue.shift() ?? [], fields)),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning,
          }),
        }),
      }),
      delete: vi.fn().mockReturnValue({
        where: deleteWhere,
      }),
      insert: vi.fn().mockReturnValue({
        values: dailyValues,
      }),
    };
    const db = {
      transaction: vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const repo = new UserStatisticsRepository(db as never);

    const result = await repo.moveSessionTimelineSessionAtomic(
      5,
      10,
      3,
      new Date('2026-04-14T09:00:00.000Z'),
      new Date('2026-04-14T09:30:00.000Z'),
      new Date('2026-04-15T11:00:00.000Z'),
      new Date('2026-04-15T11:30:00.000Z'),
      1800,
    );

    expect(result).toEqual({ updated: updatedRow, conflict: null });
    expect(deleteWhere).toHaveBeenCalledOnce();
    expect(dailyValues).toHaveBeenCalledWith([
      expect.objectContaining({ day: '2026-04-15', readingSeconds: 1800, progressDelta: 3, sessionsCount: 1 }),
    ]);
  });

  it('returns progress funnel values and defaults when aggregate row is missing', async () => {
    const db = makeDb([[], [{ started: 5, reached25: 4, reached50: 3, reached75: 2, completed: 1 }], [], []]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(
      repo.getProgressFunnelInRange(5, [1, 2, 3], [1], undefined, new Date('2026-04-01T00:00:00.000Z'), new Date('2026-05-01T00:00:00.000Z')),
    ).resolves.toEqual({
      started: 5,
      reached25: 4,
      reached50: 3,
      reached75: 2,
      completed: 1,
    });

    await expect(repo.getProgressFunnelInRange(5, [1, 2, 3], [1], undefined, new Date('2026-04-01T00:00:00.000Z'))).resolves.toEqual({
      started: 0,
      reached25: 0,
      reached50: 0,
      reached75: 0,
      completed: 0,
    });
  });

  it('recomputes recent daily stats with timezone-aware day segments inside a transaction', async () => {
    const dailyValues = vi.fn().mockReturnValue({ onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) });
    const txSelectQueue = [
      [],
      [{ userId: 5, libraryId: 3, settings: { timezone: 'Asia/Kolkata' } }],
      [
        {
          startedAt: new Date('2026-04-13T19:00:00.000Z'),
          endedAt: new Date('2026-04-13T20:00:00.000Z'),
          durationSeconds: 3600,
          progressDelta: 2,
        },
      ],
    ];
    const tx = {
      execute: vi.fn().mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rowCount: 4 }),
      select: vi.fn((fields?: Record<string, unknown>) => makeChain(txSelectQueue.shift() ?? [], fields)),
      insert: vi.fn().mockReturnValue({ values: dailyValues }),
    };
    const db = {
      transaction: vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.recomputeRecentDailyStats(2)).resolves.toEqual({
      deleted: 4,
      inserted: 1,
      since: '2026-04-14',
    });
    expect(tx.execute).toHaveBeenCalledTimes(2);
    expect(dailyValues).toHaveBeenCalledWith([
      expect.objectContaining({
        userId: 5,
        libraryId: 3,
        day: '2026-04-14',
        readingSeconds: 3600,
        progressDelta: 2,
        sessionsCount: 1,
      }),
    ]);
  });
  it('takes the shared advisory locks in one global order', async () => {
    // rebuildDailyStatsForUser locks ascending inside its own transaction. Walking the group map
    // in query order can invert that for a user holding two libraries, and Postgres resolves the
    // cycle by aborting one side: the rebuild logs and moves on, this pass loses the whole hour.
    const txSelectQueue = [
      [
        { userId: 5, libraryId: 9, settings: { timezone: 'UTC' } },
        { userId: 5, libraryId: 3, settings: { timezone: 'UTC' } },
      ],
      [],
    ];
    const tx = {
      execute: vi.fn().mockResolvedValue({ rowCount: 0 }),
      select: vi.fn((fields?: Record<string, unknown>) => makeChain(txSelectQueue.shift() ?? [], fields)),
      insert: vi.fn().mockReturnValue({ values: vi.fn().mockReturnValue({ onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) }) }),
    };
    const db = { transaction: vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx)) };
    const repo = new UserStatisticsRepository(db as never);
    const lock = vi.spyOn(repo as any, 'lockDailyStats').mockResolvedValue(undefined);

    await repo.recomputeRecentDailyStats(2);

    expect(lock.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [5, 3],
      [5, 9],
    ]);
  });

  describe('My Reading queries', () => {
    const since = new Date('2026-01-01T05:00:00.000Z');
    const until = new Date('2027-01-01T05:00:00.000Z');

    function executeRepo(rows: unknown[]) {
      const execute = vi.fn<(query: SQL) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows });
      return { execute, repo: new UserStatisticsRepository({ execute } as never) };
    }

    function compiled(execute: ReturnType<typeof executeRepo>['execute'], call = 0) {
      const query = new PgDialect().sqlToQuery(execute.mock.calls[call]![0]);
      return { text: query.sql.replace(/\s+/g, ' '), params: query.params };
    }

    function capturingDrizzle(rowsFor: (text: string) => unknown[][]) {
      const calls: Array<{ text: string; params: unknown[] }> = [];
      const fakeClient = {
        query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
          calls.push({ text: cfg.text, params });
          return Promise.resolve({ rows: rowsFor(cfg.text) });
        }),
      };
      return { calls, repo: new UserStatisticsRepository(drizzle({ client: fakeClient as never, schema }) as never) };
    }

    it('groups rhythm by local weekday and hour with the zone bound as a parameter', async () => {
      const { execute, repo } = executeRepo([{ dayOfWeek: '2', hour: '21', readingSeconds: '1800', listeningSeconds: 600, sessionsCount: '3' }]);

      await expect(repo.getReadingRhythmCells(5, [2], 'America/New_York', since, until)).resolves.toEqual([
        { dayOfWeek: 2, hour: 21, readingSeconds: 1800, listeningSeconds: 600, sessionsCount: 3 },
      ]);

      const { text, params } = compiled(execute);
      expect(text).toMatch(/\("reading_sessions"\."started_at" at time zone \$\d+\)/);
      expect(text).not.toContain('America/New_York');
      expect(params).toContain('America/New_York');
      expect(text).toContain('"books"."library_id" in');
      expect(text).toContain('"reading_sessions"."duration_seconds" > 0');
      expect(text).toContain('group by 1, 2');
    });

    it('reads nothing when no library is in scope', async () => {
      const { execute, repo } = executeRepo([]);

      await repo.getReadingRhythmCells(5, [], 'UTC', since, until);
      await repo.getStopFunnels(5, [], undefined, since, until, 99);

      expect(compiled(execute, 0).text).toContain('and false');
      expect(compiled(execute, 1).text).toContain('and false');
    });

    it('counts finished reads of a period and finds the day the goal was reached', async () => {
      const { calls, repo } = capturingDrizzle((text) => (text.includes('offset') ? [['2026-03-14']] : [[4]]));

      await expect(repo.getFinishedInPeriod(5, [2], undefined, '2026-01-01', '2026-12-31', 3)).resolves.toEqual({
        finishedCount: 4,
        goalReachedOn: '2026-03-14',
      });

      expect(calls).toHaveLength(2);
      expect(calls[0]!.text).toContain('"reading_attempts"."deleted_at" is null');
      expect(calls[0]!.text).toContain('"reading_attempts"."ended_on" >=');
      expect(calls[0]!.text).toContain('"reading_attempts"."ended_on" <=');
      expect(calls[0]!.params).toEqual(expect.arrayContaining([5, 'completed', '2026-01-01', '2026-12-31', 2]));
      expect(calls[1]!.text).toContain('order by "reading_attempts"."ended_on" asc, "reading_attempts"."id" asc');
      expect(calls[1]!.params).toEqual(expect.arrayContaining([2]));
    });

    it('skips the goal lookup when the goal is unset or not yet reached', async () => {
      const { calls, repo } = capturingDrizzle(() => [[2]]);

      await expect(repo.getFinishedInPeriod(5, null, undefined, '2026-01-01', '2026-12-31', null)).resolves.toEqual({
        finishedCount: 2,
        goalReachedOn: null,
      });
      await expect(repo.getFinishedInPeriod(5, null, undefined, '2026-01-01', '2026-12-31', 3)).resolves.toEqual({
        finishedCount: 2,
        goalReachedOn: null,
      });

      expect(calls).toHaveLength(2);
      expect(calls.every((call) => !call.text.includes('offset'))).toBe(true);
    });

    it('lists finished reads newest first, naming a removed book by its snapshot', async () => {
      const { calls, repo } = capturingDrizzle(() => [
        [12, null, 'Gone Book', null, null, '2026-02-01', '2026-02-10', true],
        [11, 7, 'Kept Book', 'extracted', '2026-01-05 10:00:00+00', null, '2026-01-20', false],
      ]);

      await expect(repo.getFinishedBooksInPeriod(5, [2], undefined, '2026-01-01', '2026-12-31', 1001)).resolves.toEqual([
        {
          id: 12,
          bookId: null,
          title: 'Gone Book',
          coverSource: null,
          metadataUpdatedAt: null,
          startedOn: '2026-02-01',
          endedOn: '2026-02-10',
          listened: true,
        },
        {
          id: 11,
          bookId: 7,
          title: 'Kept Book',
          coverSource: 'extracted',
          metadataUpdatedAt: new Date('2026-01-05T10:00:00.000Z'),
          startedOn: null,
          endedOn: '2026-01-20',
          listened: false,
        },
      ]);

      const { text, params } = calls[0]!;
      expect(text).toContain('coalesce("book_metadata"."title", "reading_attempts"."book_title_snapshot")');
      expect(text).toContain('"reading_sessions"."attempt_id" = "reading_attempts"."id"');
      expect(text).toContain('order by "reading_attempts"."ended_on" desc, "reading_attempts"."id" desc');
      expect(params).toContain(1001);
    });

    it('maps nightstand rows and reads the total from the window count', async () => {
      const { execute, repo } = executeRepo([
        {
          bookId: 9,
          total: '31',
          title: 'Dune',
          coverSource: 'custom',
          metadataUpdatedAt: '2026-04-01 08:00:00+00',
          percentage: '42.5',
          lastReadAt: '2026-04-14 21:30:00.250+00',
          lastSessionType: 'listen',
          secondsInBook: '5400',
          authors: ['Frank Herbert'],
        },
        {
          bookId: 10,
          total: '31',
          title: null,
          coverSource: null,
          metadataUpdatedAt: null,
          percentage: 0,
          lastReadAt: '2026-01-01 00:00:00+00',
          lastSessionType: null,
          secondsInBook: 0,
          authors: null,
        },
      ]);

      const result = await repo.getNightstandBooks(5, [2], undefined, 25);

      expect(execute).toHaveBeenCalledTimes(1);
      expect(result.total).toBe(31);
      expect(result.books[0]).toEqual({
        bookId: 9,
        title: 'Dune',
        authors: ['Frank Herbert'],
        coverSource: 'custom',
        metadataUpdatedAt: new Date('2026-04-01T08:00:00.000Z'),
        percentage: 42.5,
        lastReadAt: new Date('2026-04-14T21:30:00.250Z'),
        lastSessionType: 'listen',
        secondsInBook: 5400,
      });
      expect(result.books[1]).toEqual(expect.objectContaining({ authors: [], metadataUpdatedAt: null, lastSessionType: null }));

      const { text, params } = compiled(execute);
      expect(text).toContain(`"user_book_status"."status" in ('reading', 'rereading')`);
      expect(text).toContain('count(*) over () as total');
      expect(text).toContain('left join lateral');
      expect(params).toContain(25);

      const empty = executeRepo([]);
      await expect(empty.repo.getNightstandBooks(5, null, undefined, 25)).resolves.toEqual({ total: 0, books: [] });
    });

    it('says which issue of its magazine a book on the nightstand is, and adds nothing to a book of a series', async () => {
      const row = { total: 2, coverSource: null, metadataUpdatedAt: null, percentage: 5, lastReadAt: '2026-01-01 00:00:00+00', secondsInBook: 0 };
      const dates = { publishedDate: '1928-07-01', publishedYear: 1928, publishedDatePrecision: 'month', issueEndDate: null, issueNumberEnd: null };
      const issue = { ...row, ...dates, issueLabel: null, issueSpecial: false, seriesIndex: '4', seriesVolumeIndex: null, authors: null };
      const { execute, repo } = executeRepo([
        { ...issue, bookId: 1, title: 'scan', seriesKind: 'periodical', seriesName: 'Amazing Stories' },
        { ...issue, bookId: 2, title: 'Dune', seriesKind: 'books', seriesName: 'Dune' },
      ]);

      const { books } = await repo.getNightstandBooks(5, null, undefined, 25);

      expect(books[0]).toMatchObject({ seriesName: 'Amazing Stories', issue: { date: '1928-07-01', precision: 'month', number: '4' } });
      expect(books[1]).not.toHaveProperty('issue');
      expect(books[1]).not.toHaveProperty('seriesName');
      expect(compiled(execute).text).toContain('"metadata".published_date::text as "publishedDate"');
    });

    it('keeps only positive usual paces per medium', async () => {
      const { calls, repo } = capturingDrizzle(() => [
        ['reading', 36.5],
        ['listening', null],
      ]);

      await expect(repo.getUsualPaceByMedium(5, [2], since)).resolves.toEqual({ reading: 36.5 });
      expect(calls[0]!.text).toContain('"reading_sessions"."progress_delta" >=');
      expect(calls[0]!.text).toContain('"reading_sessions"."progress_delta" <=');
      expect(calls[0]!.params).toEqual(expect.arrayContaining([0.05, 60]));
    });

    it('returns ranked genre hours rows with the folded totals of the first row', async () => {
      const { execute, repo } = executeRepo([
        {
          genre: null,
          genreSeconds: '7200',
          author: 'A. Writer',
          authorSeconds: '7200',
          moreAuthorsCount: '0',
          moreAuthorsSeconds: '0',
          bookId: 4,
          title: 'Untagged',
          bookSeconds: '7200',
          totalSeconds: '9000',
          moreGenresCount: '1',
          moreGenresSeconds: '1800',
        },
      ]);

      await expect(repo.getGenreHours(5, [2], undefined, since, until, { genres: 6, authors: 5, books: 8 })).resolves.toEqual({
        rows: [
          {
            genre: null,
            genreSeconds: 7200,
            author: 'A. Writer',
            authorSeconds: 7200,
            moreAuthorsCount: 0,
            moreAuthorsSeconds: 0,
            bookId: 4,
            title: 'Untagged',
            bookSeconds: 7200,
          },
        ],
        totalSeconds: 9000,
        moreGenresCount: 1,
        moreGenresSeconds: 1800,
      });

      const { text, params } = compiled(execute);
      expect(text).toContain('order by link.book_id, coalesce(genre_reach.books_count, 0) desc, genre.name');
      expect(text).toContain('author_row.genre is not distinct from genre_row.genre');
      expect(text.match(/"books"\."library_id" in/g) ?? []).toHaveLength(2);
      expect(params).toEqual(expect.arrayContaining([6, 5, 8]));

      const empty = executeRepo([]);
      await expect(empty.repo.getGenreHours(5, null, undefined, since, until, { genres: 6, authors: 5, books: 8 })).resolves.toEqual({
        rows: [],
        totalSeconds: 0,
        moreGenresCount: 0,
        moreGenresSeconds: 0,
      });
    });

    it('builds the stop funnels for every medium from one pass', async () => {
      const { execute, repo } = executeRepo([
        {
          allStarted: 5,
          allReached25: 4,
          allReached50: 3,
          allReached75: 2,
          allFinished: 1,
          readingStarted: 3,
          readingReached25: 2,
          readingReached50: 2,
          readingReached75: 1,
          readingFinished: 1,
          listeningStarted: 2,
          listeningReached25: 2,
          listeningReached50: 1,
          listeningReached75: 1,
          listeningFinished: 0,
        },
      ]);

      await expect(repo.getStopFunnels(5, [2], undefined, since, until, 99)).resolves.toEqual({
        all: { started: 5, reached25: 4, reached50: 3, reached75: 2, finished: 1 },
        reading: { started: 3, reached25: 2, reached50: 2, reached75: 1, finished: 1 },
        listening: { started: 2, reached25: 2, reached50: 1, reached75: 1, finished: 0 },
      });
      const { text, params } = compiled(execute);
      expect(text).toContain('"reading_sessions"."end_progress" is not null');
      expect(params).toContain(99);

      const empty = executeRepo([]);
      await expect(empty.repo.getStopFunnels(5, null, undefined, since, until, 99)).resolves.toEqual({
        all: { started: 0, reached25: 0, reached50: 0, reached75: 0, finished: 0 },
        reading: { started: 0, reached25: 0, reached50: 0, reached75: 0, finished: 0 },
        listening: { started: 0, reached25: 0, reached50: 0, reached75: 0, finished: 0 },
      });
    });

    it('lists the books of one stop band for the chosen medium', async () => {
      const { execute, repo } = executeRepo([
        { bookId: 3, total: '12', progress: '31.5', title: 'Half Read', coverSource: null, metadataUpdatedAt: '2026-02-02 02:02:02+00' },
      ]);

      await expect(repo.getStoppedBooks(5, [2], undefined, since, until, 'listening', { min: 25, max: 50 }, 50)).resolves.toEqual({
        total: 12,
        books: [{ bookId: 3, title: 'Half Read', coverSource: null, metadataUpdatedAt: new Date('2026-02-02T02:02:02.000Z'), progress: 31.5 }],
      });
      await repo.getStoppedBooks(5, [2], undefined, since, until, 'reading', { min: 0, max: 25 }, 50);
      await repo.getStoppedBooks(5, [2], undefined, since, until, 'all', { min: 75, max: 99 }, 50);

      const listening = compiled(execute, 0);
      expect(listening.text).toContain(`"reading_sessions"."session_type" in ('tts', 'listen')`);
      expect(listening.params).toEqual(expect.arrayContaining([25, 50]));
      expect(compiled(execute, 1).text).toContain(`"reading_sessions"."session_type" not in ('tts', 'listen')`);
      expect(compiled(execute, 2).text).not.toContain('"reading_sessions"."session_type"');
      expect(compiled(execute, 2).params).toEqual(expect.arrayContaining([75, 99]));
    });
  });

  describe('content filters', () => {
    const since = new Date('2026-01-01T00:00:00.000Z');
    const until = new Date('2027-01-01T00:00:00.000Z');
    const rules: ContentFilterRules = { includeTagIds: [], excludeTagIds: [901], includeGenreIds: [], excludeGenreIds: [902] };
    const EXCLUDES = /not exists \(select 1 from "(book_tags|book_genres)"/g;

    function capturingRepo() {
      const calls: Array<{ text: string; params: unknown[] }> = [];
      const fakeClient = {
        query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
          calls.push({ text: cfg.text.replace(/\s+/g, ' '), params });
          return Promise.resolve({ rows: [] });
        }),
      };
      return { calls, repo: new UserStatisticsRepository(drizzle({ client: fakeClient as never, schema }) as never) };
    }

    type Filtered = (repo: UserStatisticsRepository, contentFilters: ContentFilterRules | undefined) => Promise<unknown>;
    const filtered: Array<[string, number, Filtered]> = [
      ['getActivityGenreTimeRows', 1, (repo, filters) => repo.getActivityGenreTimeRows(5, [2], filters, since)],
      ['getFinishedBooksInPeriod', 1, (repo, filters) => repo.getFinishedBooksInPeriod(5, [2], filters, '2026-01-01', '2026-12-31', 10)],
      ['getNightstandBooks', 1, (repo, filters) => repo.getNightstandBooks(5, [2], filters, 25)],
      // Once for the books read, once for the reach that picks each book's genre.
      ['getGenreHours', 2, (repo, filters) => repo.getGenreHours(5, [2], filters, since, until, { genres: 6, authors: 5, books: 8 })],
      ['getStoppedBooks', 1, (repo, filters) => repo.getStoppedBooks(5, [2], filters, since, until, 'all', { min: 0, max: 25 }, 50)],
      ['getSessionTimelineItems', 1, (repo, filters) => repo.getSessionTimelineItems(5, [2], undefined, filters, since, until)],
      ['getActivityCompletionTimeline', 1, (repo, filters) => repo.getActivityCompletionTimeline(5, [2], filters)],
      ['getActivityCompletionSpeedRows', 1, (repo, filters) => repo.getActivityCompletionSpeedRows(5, [2], filters, since)],
      ['getFinishedInPeriod', 1, (repo, filters) => repo.getFinishedInPeriod(5, [2], filters, '2026-01-01', '2026-12-31', null)],
      ['getStopFunnels', 1, (repo, filters) => repo.getStopFunnels(5, [2], filters, since, until, 99)],
      ['getProgressFunnelInRange', 1, (repo, filters) => repo.getProgressFunnelInRange(5, [2], undefined, filters, since, until)],
      ['getSessionTimelineSessionById', 1, (repo, filters) => repo.getSessionTimelineSessionById(5, [2], undefined, filters, 10)],
    ];

    it.each(filtered)('%s leaves blocked books out in SQL, and adds nothing without rules', async (_name, scopes, run) => {
      const { calls, repo } = capturingRepo();

      await run(repo, rules);
      await run(repo, undefined);

      expect(calls[0]!.text.match(EXCLUDES)).toHaveLength(scopes * 2);
      expect(calls[0]!.params).toEqual(expect.arrayContaining([5, 2, 901, 902]));
      expect(calls[1]!.text).not.toMatch(EXCLUDES);
    });

    it('getSummary leaves blocked books out of its counts and of the mean progress', async () => {
      const { calls, repo } = capturingRepo();

      await repo.getSummary(5, [2], undefined, rules);
      await repo.getSummary(5, [2], undefined, undefined);

      expect(calls.map(({ text }) => text.match(EXCLUDES)?.length ?? 0)).toEqual([2, 2, 0, 0]);
    });

    it('marks the sessions of blocked books instead of leaving them out of a page', async () => {
      const { calls, repo } = capturingRepo();

      await repo.getActivitySessionPage(5, [2], since, until, 0, 100, rules);
      await repo.getActivitySessionPage(5, [2], since, until, 0, 100);

      const [marked, plain] = calls.map(({ text }) => text.split(' from "reading_sessions"'));
      expect(marked![0]).toMatch(/, not \(\(?not exists \(select 1 from "book_tags"/);
      expect(marked!.slice(1).join()).not.toMatch(EXCLUDES);
      expect(plain![0]).toMatch(/, false$/);
    });
  });

  describe('rebuildDailyStatsForUser', () => {
    function makeRebuildTx(distinctResults: unknown[], sessionPages: unknown[], deletedRowCount = 0) {
      const distinct = [...distinctResults];
      const pages = [...sessionPages];
      const dailyValues = vi.fn().mockReturnValue({ onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) });
      const tx = {
        // One pair per library: the advisory lock, then the delete whose count is reported.
        execute: vi.fn().mockResolvedValue({ rowCount: deletedRowCount }),
        selectDistinct: vi.fn((fields?: Record<string, unknown>) => makeChain(distinct.shift() ?? [], fields)),
        select: vi.fn((fields?: Record<string, unknown>) => makeChain(pages.shift() ?? [], fields)),
        insert: vi.fn().mockReturnValue({ values: dailyValues }),
      };
      const db = { transaction: vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx)) };
      return { tx, db, dailyValues };
    }

    it('re-attributes history to the local day of the new timezone', async () => {
      // The reported failure: a session at 00:49 UTC is the previous evening in Halifax, so a
      // UTC-built row starts the streak a day late and leaves the real reading day empty.
      const { db, tx, dailyValues } = makeRebuildTx(
        [[{ libraryId: 3 }], [{ libraryId: 3 }]],
        [
          [
            {
              id: 11,
              startedAt: new Date('2026-07-01T00:49:37.000Z'),
              endedAt: new Date('2026-07-01T02:00:06.000Z'),
              durationSeconds: 3941,
              progressDelta: 4,
            },
          ],
        ],
        6,
      );
      const repo = new UserStatisticsRepository(db as never);

      await expect(repo.rebuildDailyStatsForUser(5, 'America/Halifax')).resolves.toEqual({ deleted: 6, inserted: 1, libraries: 1 });

      expect(dailyValues).toHaveBeenCalledWith([
        expect.objectContaining({ userId: 5, libraryId: 3, day: '2026-06-30', readingSeconds: 3941, progressDelta: 4, sessionsCount: 1 }),
      ]);
      expect(tx.execute).toHaveBeenCalledTimes(2);
    });

    it('rebuilds libraries that only still hold rows, so stale days are dropped rather than kept', async () => {
      const { db, tx, dailyValues } = makeRebuildTx([[{ libraryId: 9 }, { libraryId: 2 }], [{ libraryId: 2 }]], [[], []], 3);
      const repo = new UserStatisticsRepository(db as never);

      // Libraries are locked in ascending order so concurrent writers cannot deadlock on them.
      await expect(repo.rebuildDailyStatsForUser(5, 'UTC')).resolves.toEqual({ deleted: 6, inserted: 0, libraries: 2 });
      expect(tx.execute).toHaveBeenCalledTimes(4);
      expect(dailyValues).not.toHaveBeenCalled();
    });

    it('accumulates across pages instead of stopping at the first batch', async () => {
      const pageSize = 5_000;
      const firstPage = Array.from({ length: pageSize }, (_, index) => ({
        id: index + 1,
        startedAt: new Date('2026-04-15T08:00:00.000Z'),
        endedAt: new Date('2026-04-15T08:01:00.000Z'),
        durationSeconds: 60,
        progressDelta: null,
      }));
      const secondPage = [
        {
          id: pageSize + 1,
          startedAt: new Date('2026-04-15T09:00:00.000Z'),
          endedAt: new Date('2026-04-15T09:00:30.000Z'),
          durationSeconds: 30,
          progressDelta: null,
        },
      ];
      const { db, tx, dailyValues } = makeRebuildTx([[{ libraryId: 1 }], []], [firstPage, secondPage]);
      const repo = new UserStatisticsRepository(db as never);

      await expect(repo.rebuildDailyStatsForUser(5, 'UTC')).resolves.toEqual({ deleted: 0, inserted: 1, libraries: 1 });

      expect(tx.select).toHaveBeenCalledTimes(2);
      expect(dailyValues).toHaveBeenCalledWith([
        expect.objectContaining({ day: '2026-04-15', readingSeconds: pageSize * 60 + 30, sessionsCount: pageSize + 1 }),
      ]);
    });

    it('does nothing for a user with no reading history at all', async () => {
      const { db, tx, dailyValues } = makeRebuildTx([[], []], []);
      const repo = new UserStatisticsRepository(db as never);

      await expect(repo.rebuildDailyStatsForUser(5, 'Europe/Berlin')).resolves.toEqual({ deleted: 0, inserted: 0, libraries: 0 });
      expect(tx.execute).not.toHaveBeenCalled();
      expect(dailyValues).not.toHaveBeenCalled();
    });

    it('falls back to UTC rather than trusting an unusable timezone', async () => {
      const { db, dailyValues } = makeRebuildTx(
        [[{ libraryId: 1 }], []],
        [
          [
            {
              id: 1,
              startedAt: new Date('2026-07-01T00:49:37.000Z'),
              endedAt: new Date('2026-07-01T01:00:00.000Z'),
              durationSeconds: 623,
              progressDelta: null,
            },
          ],
        ],
      );
      const repo = new UserStatisticsRepository(db as never);

      await repo.rebuildDailyStatsForUser(5, 'Not/AZone');

      expect(dailyValues).toHaveBeenCalledWith([expect.objectContaining({ day: '2026-07-01' })]);
    });
  });
});
