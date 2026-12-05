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
    expect((repo as any).formatDayKey(new Date('2026-04-15T00:00:00.000Z'))).toBe('2026-04-15');
    expect((repo as any).sinceDateForDays(3).toISOString()).toBe('2026-04-13T00:00:00.000Z');
  });

  it('returns summary defaults when aggregate rows are missing', async () => {
    const db = makeDb([[], [], []]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getSummary(5, [1, 2, 3], [1])).resolves.toEqual({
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

    await expect(repo.getSummary(5, null)).resolves.toMatchObject({ trackedBooks: 4, completedBooks: 2 });

    const fields = db.select.mock.calls[0]![0] as Record<string, SQL>;
    const dialect = new PgDialect();
    expect(dialect.sqlToQuery(fields.completedBooks).sql.replace(/\s+/g, ' ')).toBe(
      `count(distinct coalesce('g' || (SELECT bl.group_id FROM book_links bl WHERE bl.book_id = "user_book_status"."book_id"), 'b' || "user_book_status"."book_id")) filter (where "user_book_status"."status" = 'read')::int`,
    );
    expect(dialect.sqlToQuery(fields.trackedBooks).sql).toBe('count(*)::int');
  });

  it('returns daily/peak/favorite aggregates and monthly completion timeline', async () => {
    const db = makeDb([
      [{ day: '2026-04-15', readingSeconds: 120, progressDelta: 1.5, eventsCount: 2 }],
      [],
      [{ hour: 9, format: 'EPUB', source: 'koreader', readingSeconds: 500, eventsCount: 3 }],
      [{ dayOfWeek: 2, source: 'manual', format: 'EPUB', readingSeconds: 900, eventsCount: 4 }],
      [{ year: 2026, month: 4, count: 2 }],
      [{ year: 2026, month: 4, count: 2 }],
    ]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getDailyReadingStats(5, [1, 2, 3], [2], 30)).resolves.toEqual([
      { day: '2026-04-15', readingSeconds: 120, progressDelta: 1.5, eventsCount: 2 },
    ]);
    await expect(repo.getPeakReadingHours(5, [1, 2, 3], [2], 30)).resolves.toEqual([
      { hour: 9, format: 'EPUB', source: 'koreader', readingSeconds: 500, eventsCount: 3 },
    ]);
    await expect(repo.getFavoriteReadingDays(5, [1, 2, 3], [2], 30)).resolves.toEqual([
      { dayOfWeek: 2, source: 'manual', format: 'EPUB', readingSeconds: 900, eventsCount: 4 },
    ]);
    await expect(repo.getCompletionTimeline(5, [1, 2, 3], [2], 365)).resolves.toEqual([{ year: 2026, month: 4, count: 2 }]);
    await expect(repo.getMonthlyCompletions(5, [1, 2, 3], [2], 365)).resolves.toEqual([{ year: 2026, month: 4, count: 2 }]);
  });

  it('counts completed reading attempts when their sessions finish below 99 percent', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
        calls.push({ text: cfg.text, params });
        const count = cfg.text.includes('"reading_attempts"') ? 3 : 1;
        return Promise.resolve({ rows: [[2026, 8, count]] });
      }),
    };
    const db = drizzle({ client: fakeClient as never, schema });
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getCompletionTimeline(5, null, undefined, 365)).resolves.toEqual([{ year: 2026, month: 8, count: 3 }]);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain('"reading_attempts"');
    expect(calls[0]!.text).not.toContain('"reading_sessions"."end_progress"');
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

    await expect(repo.getActivityCompletionTimeline(5, [2])).resolves.toEqual([{ year: 2026, month: 9, count: 5 }]);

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

    await repo.getActivityCompletionTimeline(5, [2, 7]);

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

    await expect(repo.getActivityCompletionTimeline(5, [])).resolves.toEqual([]);
    expect(calls[0]!.text).toContain('false');
  });

  it('uses completed reading attempt dates for completion latency', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
        calls.push({ text: cfg.text, params });
        return Promise.resolve({ rows: [[2]] });
      }),
    };
    const db = drizzle({ client: fakeClient as never, schema });
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getCompletionLatencyDays(5, null, undefined, 365)).resolves.toEqual([2]);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain('"reading_attempts"');
    expect(calls[0]!.text).toContain('"reading_attempts"."deleted_at" is null');
    expect(calls[0]!.params).toContain('completed');
  });

  it('returns peak reading hour buckets in the provided timezone', async () => {
    const db = makeDb([[], [{ hour: 23, format: 'EPUB', source: 'kobo', readingSeconds: 1800, eventsCount: 1 }]]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getPeakReadingHours(5, [1, 2, 3], [2], 30, 'Australia/Brisbane')).resolves.toEqual([
      { hour: 23, format: 'EPUB', source: 'kobo', readingSeconds: 1800, eventsCount: 1 },
    ]);
  });

  it('compiles peak reading hour SQL with a single timezone parameter in grouped queries', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
        calls.push({ text: cfg.text, params });
        return Promise.resolve({ rows: [] });
      }),
    };
    const db = drizzle({ client: fakeClient as never, schema });
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getPeakReadingHours(5, null, [2], 30, 'Australia/Brisbane')).resolves.toEqual([]);

    expect(calls).toHaveLength(1);
    const [{ text, params }] = calls;
    expect(params.filter((param) => param === 'Australia/Brisbane')).toHaveLength(1);
    expect(text).toContain('"reading_sessions"."started_at" AT TIME ZONE $1');
    expect(text).toContain('from (select');
    expect(text).toContain('group by "hour", "format", "session_buckets"."source"');
    expect(text.match(/AT TIME ZONE/g)).toHaveLength(1);
  });

  it('derives session archetype hour and weekday in the provided timezone', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn().mockImplementation((cfg: { text: string }, params: unknown[]) => {
        calls.push({ text: cfg.text, params });
        return Promise.resolve({ rows: [] });
      }),
    };
    const db = drizzle({ client: fakeClient as never, schema });
    const repo = new UserStatisticsRepository(db as never);

    await repo.getSessionArchetypePoints(5, null, [2], 30, 'Australia/Brisbane');
    await repo.getSessionArchetypePoints(5, null, [2], 30, 'Not/AZone');
    await repo.getSessionArchetypePoints(5, null, [2], 30);

    expect(calls).toHaveLength(3);
    const [brisbane, invalid, fallback] = calls;
    expect(brisbane!.text).toMatch(/extract\(hour from \("reading_sessions"\."started_at" AT TIME ZONE \$\d+\)\)/);
    expect(brisbane!.text).toMatch(/extract\(minute from \("reading_sessions"\."started_at" AT TIME ZONE \$\d+\)\)/);
    expect(brisbane!.text).toMatch(/extract\(dow from \("reading_sessions"\."started_at" AT TIME ZONE \$\d+\)\)/);
    expect(brisbane!.text).not.toMatch(/extract\(\w+ from "reading_sessions"\."started_at"\)/);
    expect(brisbane!.params.filter((param) => param === 'Australia/Brisbane')).toHaveLength(3);
    expect(invalid!.params).not.toContain('Not/AZone');
    expect(invalid!.params.filter((param) => param === 'UTC')).toHaveLength(3);
    expect(fallback!.params.filter((param) => param === 'UTC')).toHaveLength(3);
  });

  it('returns per-source daily reading seconds for the heatmap tooltip', async () => {
    const db = makeDb([
      [
        { day: '2026-04-15', source: 'web', readingSeconds: 120 },
        { day: '2026-04-15', source: 'kobo', readingSeconds: 60 },
      ],
    ]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getDailyReadingSecondsBySource(5, [1, 2, 3], [2], 30)).resolves.toEqual([
      { day: '2026-04-15', source: 'web', readingSeconds: 120 },
      { day: '2026-04-15', source: 'kobo', readingSeconds: 60 },
    ]);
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
      repo.getSessionTimelineItems(5, [1, 2, 3], [3], new Date('2026-04-15T00:00:00.000Z'), new Date('2026-04-16T00:00:00.000Z'), 100),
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
    await expect(repo.getSessionTimelineSessionById(5, [1, 2, 3], [3], 10)).resolves.toEqual(sessionRow);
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
      repo.getProgressFunnelInRange(5, [1, 2, 3], [1], new Date('2026-04-01T00:00:00.000Z'), new Date('2026-05-01T00:00:00.000Z')),
    ).resolves.toEqual({
      started: 5,
      reached25: 4,
      reached50: 3,
      reached75: 2,
      completed: 1,
    });

    await expect(repo.getProgressFunnelInRange(5, [1, 2, 3], [1], new Date('2026-04-01T00:00:00.000Z'))).resolves.toEqual({
      started: 0,
      reached25: 0,
      reached50: 0,
      reached75: 0,
      completed: 0,
    });
  });

  it('normalizes completion latency, reading pace, survival, race, and archetype points', async () => {
    const db = makeDb([
      [{ days: '3.5' }, { days: -1 }, { days: 'not-a-number' }, { days: 7 }],
      [{ durationSeconds: 300, progressDelta: 1.25, source: 'kobo', format: 'PDF' }],
      [],
      [{ maxProgress: 50 }, { maxProgress: 'bad' }],
      [{ bookId: 1 }],
      [
        { bookId: 1, title: 'Dune', startedAt: new Date('2026-04-01T10:00:00.000Z'), endProgress: 40 },
        { bookId: 1, title: 'Dune', startedAt: new Date('2026-04-02T10:00:00.000Z'), endProgress: 70 },
      ],
      [{ hour: '9.5', durationMinutes: '15', dayOfWeek: '2' }],
      [{ genre: 'Sci-Fi', source: 'web', readingSeconds: 1200 }],
    ]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getCompletionLatencyDays(5, [1, 2, 3], [1], 365)).resolves.toEqual([3.5, 7]);
    await expect(repo.getReadingPacePoints(5, [1, 2, 3], [1], 365)).resolves.toEqual([
      { durationSeconds: 300, progressDelta: 1.25, bucket: 'kobo', format: 'PDF' },
    ]);
    await expect(repo.getReadingSurvivalMaxProgress(5, [1, 2, 3], [1], 365)).resolves.toEqual([50]);
    await expect(repo.getCompletionRaceRawSessions(5, [1, 2, 3], [1], 365, 15)).resolves.toEqual([
      { bookId: 1, title: 'Dune', startedAt: new Date('2026-04-01T10:00:00.000Z'), endProgress: 40 },
      { bookId: 1, title: 'Dune', startedAt: new Date('2026-04-02T10:00:00.000Z'), endProgress: 70 },
    ]);
    await expect(repo.getSessionArchetypePoints(5, [1, 2, 3], [1], 365)).resolves.toEqual([{ hour: 9.5, durationMinutes: 15, dayOfWeek: 2 }]);
    await expect(repo.getGenreReadingTime(5, [1, 2, 3], [1], 365)).resolves.toEqual([{ genre: 'Sci-Fi', source: 'web', readingSeconds: 1200 }]);
  });

  it('returns empty completion race when no top books exist', async () => {
    const db = makeDb([[]]);
    const repo = new UserStatisticsRepository(db as never);

    await expect(repo.getCompletionRaceRawSessions(5, [1, 2, 3], [1], 365, 15)).resolves.toEqual([]);
  });

  it('builds chord diagram nodes/links and returns empty chord when no rows exist', async () => {
    const emptyDb = makeDb([], [{ rows: [] }]);
    const emptyRepo = new UserStatisticsRepository(emptyDb as never);
    await expect(emptyRepo.getAuthorGenreChord(5, [1, 2, 3], [1], 365)).resolves.toEqual({ nodes: [], links: [] });

    const filledDb = makeDb([], [{ rows: [{ author: 'Author A', genre: 'Sci-Fi', reading_seconds: 600 }] }]);
    const filledRepo = new UserStatisticsRepository(filledDb as never);
    await expect(filledRepo.getAuthorGenreChord(5, [1, 2, 3], [1], 365)).resolves.toEqual({
      nodes: [{ name: 'Author A' }, { name: 'Sci-Fi' }],
      links: [{ source: 'Author A', target: 'Sci-Fi', value: 600 }],
    });
  });

  it('joins chord metadata for ranking and uses the book alias for library filtering', async () => {
    const execute = vi.fn<(query: SQL) => Promise<{ rows: [] }>>().mockResolvedValue({ rows: [] });
    const repo = new UserStatisticsRepository({ execute } as never);

    await repo.getAuthorGenreChord(5, [2, 3], [2, 4]);

    const { sql: query, params } = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.match(/join book_authors ba on/g) ?? []).toHaveLength(1);
    expect(query.match(/join book_genres bg on/g) ?? []).toHaveLength(1);
    expect(query.match(/b\.library_id in \(\$\d+\)/g) ?? []).toHaveLength(3);
    expect(params.filter((param) => param === 2)).toHaveLength(3);
    expect(params).not.toContain(4);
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
