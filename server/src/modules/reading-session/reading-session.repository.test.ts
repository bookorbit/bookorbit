import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SQL } from 'drizzle-orm';

import { books, koreaderSessionTombstones, readingSessionDeletions, readingSessions, userReadingDailyStats } from '../../db/schema';
import { ReadingSessionRepository } from './reading-session.repository';

/** The query for the libraries with a part in the touched days. */
function selectLibraries(ids: number[]) {
  const answer = vi.fn().mockResolvedValue(ids.map((id) => ({ id })));
  const chain: Record<string, unknown> = { union: answer };
  for (const step of ['from', 'innerJoin', 'where']) chain[step] = vi.fn().mockReturnValue(chain);
  return vi.fn(() => chain);
}

function makeDbHarness(options?: {
  fileRow?: { bookId: number; libraryId: number } | null;
  insertedIds?: Array<{ id: number }>;
  /// The row a conflicting sessionId already occupies. `saveSession` reads it to decide whether the
  /// incoming write supersedes a checkpoint or is a sync-queue retry of one already stored.
  existingSession?: {
    id: number;
    durationSeconds: number;
    progressDelta: number | null;
    startedAt?: Date;
    endedAt?: Date;
    editedAt?: Date | null;
  } | null;
  /** What the daily totals of the touched days are made of, before and after the write. */
  dailyTotals?: unknown[];
  dailySessions?: unknown[];
  deletedSessionIds?: string[];
}) {
  const fileRow = options?.fileRow === undefined ? { bookId: 7, libraryId: 11 } : options.fileRow;
  const insertedIds = options?.insertedIds ?? [{ id: 1 }];
  const existingSession = options?.existingSession === undefined ? null : options.existingSession;

  const limit = vi.fn().mockResolvedValue(fileRow == null ? [] : [fileRow]);
  const where = vi.fn().mockReturnValue({ limit });
  const innerJoin = vi.fn().mockReturnValue({ where });
  const from = vi.fn().mockReturnValue({ innerJoin });
  const select = vi.fn().mockReturnValue({ from });

  const sessionReturning = vi.fn().mockResolvedValue(insertedIds);
  const sessionConflict = vi.fn().mockReturnValue({ returning: sessionReturning });
  const sessionValues = vi.fn().mockReturnValue({ onConflictDoNothing: sessionConflict });

  const dailyConflictUpdate = vi.fn().mockResolvedValue(undefined);
  const dailyValues = vi.fn().mockReturnValue({ onConflictDoUpdate: dailyConflictUpdate });

  const existingLock = vi.fn().mockResolvedValue(existingSession == null ? [] : [existingSession]);
  const existingWhere = vi.fn().mockReturnValue({ limit: vi.fn().mockReturnValue({ for: existingLock }) });
  const deletionWhere = vi.fn().mockResolvedValue((options?.deletedSessionIds ?? []).map((sessionId) => ({ sessionId })));
  const dailySessionsWhere = vi.fn().mockResolvedValue(options?.dailySessions ?? []);
  const txSelect = vi.fn().mockReturnValue({
    from: vi.fn((table: unknown) => {
      if (table === readingSessionDeletions) return { where: deletionWhere };
      if (table === books) return { where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue(fileRow == null ? [] : [fileRow]) }) };
      if (table === userReadingDailyStats) return { where: vi.fn().mockResolvedValue(options?.dailyTotals ?? []) };
      return { where: existingWhere, innerJoin: vi.fn().mockReturnValue({ where: dailySessionsWhere }) };
    }),
  });
  const deleteFn = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });

  const updateWhere = vi.fn().mockResolvedValue(undefined);
  const updateSet = vi.fn().mockReturnValue({ where: updateWhere });
  const txUpdate = vi.fn().mockReturnValue({ set: updateSet });

  const tx = {
    execute: vi.fn().mockResolvedValue(undefined),
    select: txSelect,
    selectDistinct: selectLibraries([]),
    update: txUpdate,
    delete: deleteFn,
    insert: vi.fn((table: unknown) => {
      if (table === readingSessions) return { values: sessionValues };
      if (table === userReadingDailyStats) return { values: dailyValues };
      throw new Error('Unexpected table in insert');
    }),
  };

  const transaction = vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx));

  const db = { select, transaction };
  const repo = new ReadingSessionRepository(db as never);

  return {
    repo,
    select,
    transaction,
    sessionValues,
    sessionConflict,
    sessionReturning,
    dailyValues,
    dailyConflictUpdate,
    updateSet,
    updateWhere,
    existingLock,
    deleteFn,
    tx,
  };
}

describe('ReadingSessionRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips when duration is below the minimum threshold', async () => {
    const { repo, select, transaction } = makeDbHarness();

    const result = await repo.saveSession(1, 2, 'short', new Date('2026-04-15T10:00:00.000Z'), new Date('2026-04-15T10:00:09.000Z'), 9, null, null);

    expect(result).toEqual({ kind: 'skipped', reason: 'duration_below_minimum' });
    expect(select).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('skips when no book file row is found', async () => {
    const { repo, transaction } = makeDbHarness({ fileRow: null });

    const result = await repo.saveSession(
      1,
      9999,
      'missing-file',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:00:20.000Z'),
      20,
      null,
      null,
    );

    expect(result).toEqual({ kind: 'skipped', reason: 'book_file_not_found' });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('skips when session id already exists (idempotent duplicate)', async () => {
    // A sync-queue retry of a write already stored: same id, same duration. It must stay a no-op.
    const { repo, dailyValues } = makeDbHarness({
      insertedIds: [],
      existingSession: { id: 42, durationSeconds: 60, progressDelta: 3.2 },
    });

    const result = await repo.saveSession(
      5,
      8,
      'duplicate-id',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:01:00.000Z'),
      60,
      3.2,
      12.5,
    );

    expect(result).toEqual({ kind: 'skipped', reason: 'duplicate_session_id' });
    expect(dailyValues).not.toHaveBeenCalled();
  });

  it('supersedes a checkpointed session when the later write carries more time', async () => {
    // The iOS player checkpoints a session when the app is backgrounded, because `willTerminate`
    // is not delivered if it is then killed, and the later close carries the same sessionId
    // deliberately to replace that partial row. Dropping the second write capped every
    // backgrounded session at the checkpoint: a measured 50s listen recorded 17s.
    const { repo, dailyValues, updateSet } = makeDbHarness({
      fileRow: { bookId: 9, libraryId: 3 },
      insertedIds: [],
      existingSession: {
        id: 77,
        durationSeconds: 17,
        progressDelta: 1.0,
        startedAt: new Date('2026-04-15T10:00:00.000Z'),
        endedAt: new Date('2026-04-15T10:00:17.000Z'),
      },
      dailyTotals: [{ libraryId: 3, day: '2026-04-15', readingSeconds: 17, progressDelta: 1, sessionsCount: 1 }],
      dailySessions: [
        {
          libraryId: 3,
          startedAt: new Date('2026-04-15T10:00:00.000Z'),
          endedAt: new Date('2026-04-15T10:01:00.000Z'),
          durationSeconds: 56,
          progressDelta: 4,
        },
      ],
    });

    const result = await repo.saveSession(
      5,
      8,
      'checkpointed-id',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:01:00.000Z'),
      56,
      4.0,
      12.5,
    );

    expect(result).toEqual({ kind: 'superseded', addedSeconds: 39 });
    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ durationSeconds: 56 }));
    // The day is counted again from its sessions, so the checkpoint's seconds are not in it twice.
    expect(dailyValues).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ day: '2026-04-15', libraryId: 3, readingSeconds: 56, progressDelta: 4, sessionsCount: 1 }),
    ]);
  });

  it('does not let a stale retry shrink a session', async () => {
    const { repo, dailyValues, updateSet } = makeDbHarness({
      insertedIds: [],
      existingSession: { id: 78, durationSeconds: 90, progressDelta: 2.0 },
    });

    const result = await repo.saveSession(
      5,
      8,
      'already-longer',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:02:00.000Z'),
      30,
      1.0,
      5.0,
    );

    expect(result).toEqual({ kind: 'skipped', reason: 'duplicate_session_id' });
    expect(updateSet).not.toHaveBeenCalled();
    expect(dailyValues).not.toHaveBeenCalled();
  });

  it('leaves a session its reader changed as it is, however long the later write is', async () => {
    const { repo, dailyValues, updateSet, existingLock } = makeDbHarness({
      insertedIds: [],
      existingSession: { id: 79, durationSeconds: 90, progressDelta: 2.0, editedAt: new Date('2026-04-16T08:00:00.000Z') },
    });

    const result = await repo.saveSession(
      5,
      8,
      'changed-by-reader',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T11:00:00.000Z'),
      3600,
      20.0,
      50.0,
    );

    expect(result).toEqual({ kind: 'skipped', reason: 'changed_by_reader' });
    expect(existingLock).toHaveBeenCalledWith('update');
    expect(updateSet).not.toHaveBeenCalled();
    expect(dailyValues).not.toHaveBeenCalled();
  });

  it('takes a session its reader deleted out again and counts none of its time', async () => {
    const { repo, dailyValues, deleteFn } = makeDbHarness({ insertedIds: [{ id: 80 }], deletedSessionIds: ['deleted-by-reader'] });

    const result = await repo.saveSession(
      5,
      8,
      'deleted-by-reader',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:10:00.000Z'),
      600,
      2.0,
      5.0,
    );

    expect(result).toEqual({ kind: 'skipped', reason: 'deleted_by_reader' });
    expect(deleteFn).toHaveBeenCalledExactlyOnceWith(readingSessions);
    expect(dailyValues).not.toHaveBeenCalled();
  });

  it('persists session with bookId and explicit source, then upserts daily stats', async () => {
    const { repo, sessionValues, sessionConflict, dailyValues, dailyConflictUpdate, tx } = makeDbHarness({
      fileRow: { bookId: 9, libraryId: 3 },
      insertedIds: [{ id: 99 }],
    });

    const result = await repo.saveSession(
      2,
      4,
      'new-session',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:01:00.000Z'),
      60,
      null,
      42.5,
      'kobo',
    );

    expect(result).toEqual({ kind: 'saved' });
    expect(sessionValues).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 2,
        bookFileId: 4,
        bookId: 9,
        sessionId: 'new-session',
        durationSeconds: 60,
        progressDelta: null,
        endProgress: 42.5,
        source: 'kobo',
      }),
    );
    expect(sessionConflict).toHaveBeenCalledWith({ target: [readingSessions.userId, readingSessions.sessionId] });
    expect(tx.execute).toHaveBeenCalledOnce();
    expect(dailyValues).toHaveBeenCalledWith([
      expect.objectContaining({
        userId: 2,
        libraryId: 3,
        day: '2026-04-15',
        readingSeconds: 60,
        progressDelta: 0,
        sessionsCount: 1,
        updatedAt: expect.any(Date),
      }),
    ]);
    expect(dailyConflictUpdate).toHaveBeenCalledOnce();
  });

  it('persists the provided source (e.g. kobo) instead of the web default', async () => {
    const { repo, sessionValues } = makeDbHarness({ fileRow: { bookId: 9, libraryId: 3 }, insertedIds: [{ id: 100 }] });

    const result = await repo.saveSession(
      2,
      4,
      'kobo-session',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:01:00.000Z'),
      60,
      null,
      null,
      'kobo',
    );

    expect(result).toEqual({ kind: 'saved' });
    expect(sessionValues).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'kobo-session', source: 'kobo' }));
  });
});

type SessionRow = typeof readingSessions.$inferSelect;

function sessionRow(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 5,
    userId: 1,
    bookFileId: 16,
    bookId: 2,
    attemptId: 30,
    sessionId: 'web-5',
    source: 'web',
    sourceDeviceKey: null,
    sessionType: 'read',
    fileFormatSnapshot: null,
    startedAt: new Date('2026-04-15T10:00:00.000Z'),
    endedAt: new Date('2026-04-15T10:30:00.000Z'),
    durationSeconds: 1800,
    progressDelta: 5,
    endProgress: 25,
    syncIntervalStartedAt: null,
    editedAt: null,
    originalStartedAt: null,
    originalEndedAt: null,
    originalDurationSeconds: null,
    ...overrides,
  } as SessionRow;
}

/** A transaction whose reads of the sessions answer from `sessionReads` in call order, then with nothing. */
function makeChangeHarness(sessionReads: unknown[][], dailyTotals: unknown[] = []) {
  const answers = [...sessionReads];
  const query = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {};
    for (const step of ['innerJoin', 'where', 'orderBy', 'limit', 'for']) chain[step] = vi.fn().mockReturnValue(chain);
    chain['then'] = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(rows).then(resolve, reject);
    return chain;
  };
  const select = vi.fn(() => ({
    from: vi.fn((table: unknown) =>
      query(table === books ? [{ libraryId: 3 }] : table === userReadingDailyStats ? dailyTotals : (answers.shift() ?? [])),
    ),
  }));

  const inserted = new Map<unknown, unknown[]>();
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn((values: unknown) => {
      inserted.set(table, [...(inserted.get(table) ?? []), values]);
      return {
        onConflictDoNothing: vi.fn().mockResolvedValue(undefined),
        onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
        returning: vi.fn().mockResolvedValue([sessionRow({ ...(values as Partial<SessionRow>), id: 321, attemptId: null })]),
      };
    }),
  }));
  const updates: Record<string, unknown>[] = [];
  const update = vi.fn(() => ({
    set: vi.fn((values: Record<string, unknown>) => {
      updates.push(values);
      return { where: vi.fn().mockResolvedValue(undefined) };
    }),
  }));
  const deleteFn = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
  const tx = { execute: vi.fn().mockResolvedValue(undefined), select, selectDistinct: selectLibraries([3]), insert, update, delete: deleteFn };
  return { repo: new ReadingSessionRepository({} as never), tx: tx as never, execute: tx.execute, inserted, updates, deleteFn, insert };
}

const READER = { userId: 1, bookId: 2, timeZone: 'UTC' };

describe('ReadingSessionRepository - insertManualSession', () => {
  const session = {
    bookFileId: null,
    sessionId: 'manual:abc',
    startedAt: new Date('2026-04-15T10:00:00.000Z'),
    endedAt: new Date('2026-04-15T10:30:00.000Z'),
    durationSeconds: 1800,
    progressDelta: 12.5,
    endProgress: 60,
  };

  it('stores it as entered by hand, without a read, and adds its time to the day', async () => {
    const { repo, tx, inserted, updates } = makeChangeHarness([[], [{ ...session, libraryId: 3 }]]);

    const result = await repo.insertManualSession(tx, READER, session);

    expect(result).toEqual({
      id: 321,
      sessionId: 'manual:abc',
      attemptId: null,
      before: null,
      after: { startedAt: session.startedAt, endedAt: session.endedAt },
    });
    expect(inserted.get(readingSessions)).toEqual([{ ...session, userId: 1, bookId: 2, source: 'manual' }]);
    expect(inserted.get(userReadingDailyStats)).toEqual([
      [expect.objectContaining({ userId: 1, libraryId: 3, day: '2026-04-15', readingSeconds: 1800, progressDelta: 12.5, sessionsCount: 1 })],
    ]);
    expect(updates).toEqual([]);
  });

  it('works out the gain of the next one entered by hand again', async () => {
    const next = sessionRow({
      id: 9,
      source: 'manual',
      startedAt: new Date('2026-04-16T10:00:00.000Z'),
      endedAt: new Date('2026-04-16T10:30:00.000Z'),
      endProgress: 80,
      progressDelta: 80,
    });
    const { repo, tx, updates } = makeChangeHarness([[next], [{ endProgress: 60 }]]);

    await repo.insertManualSession(tx, READER, session);

    expect(updates).toEqual([{ progressDelta: 20 }]);
  });
});

describe('ReadingSessionRepository - findLatestEndProgressBefore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeLookupHarness(rows: Array<{ endProgress: number | null }>) {
    const limit = vi.fn().mockResolvedValue(rows);
    const orderBy = vi.fn().mockReturnValue({ limit });
    const where = vi.fn().mockReturnValue({ orderBy });
    const from = vi.fn().mockReturnValue({ where });
    const select = vi.fn().mockReturnValue({ from });
    const db = { select };
    return new ReadingSessionRepository(db as never);
  }

  it('returns the latest end progress when present', async () => {
    const repo = makeLookupHarness([{ endProgress: 42.5 }]);
    await expect(repo.findLatestEndProgressBefore(1, 2, new Date())).resolves.toBe(42.5);
  });

  it('returns null when no prior session exists', async () => {
    const repo = makeLookupHarness([]);
    await expect(repo.findLatestEndProgressBefore(1, 2, new Date())).resolves.toBeNull();
  });
});

describe('ReadingSessionRepository - findBookContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns libraryId and files for an existing book', async () => {
    const bookLimit = vi.fn().mockResolvedValue([{ libraryId: 3 }]);
    const bookWhere = vi.fn().mockReturnValue({ limit: bookLimit });
    const filesWhere = vi.fn().mockResolvedValue([{ id: 42, format: 'epub' }]);
    const from = vi.fn().mockReturnValueOnce({ where: bookWhere }).mockReturnValueOnce({ where: filesWhere });
    const select = vi.fn().mockReturnValue({ from });
    const repo = new ReadingSessionRepository({ select } as never);

    const result = await repo.findBookContext(10);

    expect(result).toEqual({ libraryId: 3, files: [{ id: 42, format: 'epub' }] });
  });

  it('returns null when the book does not exist', async () => {
    const bookLimit = vi.fn().mockResolvedValue([]);
    const bookWhere = vi.fn().mockReturnValue({ limit: bookLimit });
    const from = vi.fn().mockReturnValue({ where: bookWhere });
    const select = vi.fn().mockReturnValue({ from });
    const repo = new ReadingSessionRepository({ select } as never);

    await expect(repo.findBookContext(10)).resolves.toBeNull();
  });
});

describe('ReadingSessionRepository - listByBook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeQueryChain(result: unknown) {
    const self: Record<string, unknown> = {};
    const terminal = Promise.resolve(result);
    for (const m of ['from', 'innerJoin', 'leftJoin', 'where', 'orderBy', 'limit', 'offset', 'groupBy']) {
      self[m] = vi.fn().mockReturnValue(self);
    }
    self['then'] = (onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) => terminal.then(onFulfilled, onRejected);
    self['catch'] = (onRejected: (e: unknown) => unknown) => terminal.catch(onRejected);
    return self;
  }

  function makeListDb(results: {
    rows?: unknown[];
    count?: unknown[];
    stats?: unknown[];
    summary?: unknown[];
    bySource?: unknown[];
    latest?: unknown[];
  }) {
    const select = vi
      .fn()
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue(makeQueryChain(results.rows ?? [])) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue(makeQueryChain(results.count ?? [])) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue(makeQueryChain(results.stats ?? [])) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue(makeQueryChain(results.summary ?? [])) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue(makeQueryChain(results.bySource ?? [])) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue(makeQueryChain(results.latest ?? [])) });
    return { db: { select }, select };
  }

  it('returns items, total, and stats with correct structure', async () => {
    const now = new Date('2026-04-15T10:00:00.000Z');
    const later = new Date('2026-04-15T10:30:00.000Z');

    const { db } = makeListDb({
      rows: [
        {
          id: 1,
          bookFileId: 42,
          startedAt: now,
          endedAt: later,
          durationSeconds: 1800,
          progressDelta: 5,
          endProgress: 50,
          format: 'epub',
          source: 'web',
        },
      ],
      count: [{ total: 1 }],
      stats: [
        {
          totalSessions: 1,
          totalSeconds: 1800,
          avgDurationSeconds: 1800,
          firstSessionAt: now,
          lastSessionAt: now,
          paceProgressDelta: 5,
          paceDurationSeconds: 1800,
        },
      ],
      summary: [{ startedAt: now, endedAt: later, durationSeconds: 1800, progressDelta: 5, endProgress: 50 }],
    });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.total).toBe(1);
    expect(result.stats.totalSessions).toBe(1);
    expect(result.stats.dailySummary).toEqual([{ day: '2026-04-15', totalMinutes: 30 }]);
    expect(result.stats.paceProgressDelta).toBe(5);
    expect(result.stats.paceDurationSeconds).toBe(1800);
    expect(result.stats.progressSummary).toEqual([{ day: '2026-04-15', endProgress: 50 }]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.bookFileId).toBe(42);
    expect(result.items[0]?.startedAt).toBe(now.toISOString());
    expect(result.items[0]?.source).toBe('web');
  });

  it('returns each session type and reads unknown or missing types as reading', async () => {
    const now = new Date('2026-04-15T10:00:00.000Z');
    const later = new Date('2026-04-15T10:30:00.000Z');
    const base = {
      bookFileId: 42,
      startedAt: now,
      endedAt: later,
      durationSeconds: 1800,
      progressDelta: 1,
      endProgress: 50,
      format: 'epub',
      source: 'ios',
    };
    const { db } = makeListDb({
      rows: [
        { ...base, id: 1, sessionType: 'listen' },
        { ...base, id: 2, sessionType: 'tts' },
        { ...base, id: 3, sessionType: 'read' },
        { ...base, id: 4, sessionType: 'hologram' },
        { ...base, id: 5 },
      ],
      count: [{ total: 5 }],
    });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.items.map((item) => item.sessionType)).toEqual(['listen', 'tts', 'read', 'read', 'read']);
  });

  it('keeps the stored id of each KOReader session for device lookup without returning it on the item', async () => {
    const now = new Date('2026-04-15T10:00:00.000Z');
    const later = new Date('2026-04-15T10:30:00.000Z');
    const base = { bookFileId: 42, startedAt: now, endedAt: later, durationSeconds: 1800, progressDelta: 1, endProgress: 50, format: 'epub' };
    const { db } = makeListDb({
      rows: [
        { ...base, id: 1, source: 'koreader', sessionId: 'kor:v2-aaaa:42:1' },
        { ...base, id: 2, source: 'web', sessionId: '3f1c2f9e-0d6b-4d5e-9a51-2b2c1d8e7f60' },
        { ...base, id: 3, source: 'kobo', sessionId: 'kst:30:42:1:2' },
      ],
      count: [{ total: 3 }],
    });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.koreaderSessionIds).toEqual(new Map([[1, 'kor:v2-aaaa:42:1']]));
    expect(result.items[0]).not.toHaveProperty('sessionId');
  });

  it('fires six select queries', async () => {
    const { db, select } = makeListDb({});
    const repo = new ReadingSessionRepository(db as never);

    await repo.listByBook(1, 2, 2, 25, 'startedAt', 'desc');

    expect(select).toHaveBeenCalledTimes(6);
  });

  it('splits per-book daily summaries across local midnight', async () => {
    const startedAt = new Date('2026-04-16T03:00:00.000Z');
    const endedAt = new Date('2026-04-16T04:30:00.000Z');
    const { db } = makeListDb({
      count: [{ total: 1 }],
      stats: [{ totalSessions: 1, totalSeconds: 5400, avgDurationSeconds: 5400, firstSessionAt: startedAt, lastSessionAt: startedAt }],
      summary: [{ startedAt, endedAt, durationSeconds: 5400, progressDelta: 9, endProgress: 12 }],
    });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc', undefined, undefined, undefined, 'America/New_York');

    expect(result.stats.dailySummary).toEqual([
      { day: '2026-04-15', totalMinutes: 60 },
      { day: '2026-04-16', totalMinutes: 30 },
    ]);
    expect(result.stats.progressSummary).toEqual([{ day: '2026-04-16', endProgress: 12 }]);
  });

  it('returns empty items and zero stats when no data', async () => {
    const { db } = makeListDb({});
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.stats.totalSessions).toBe(0);
    expect(result.stats.dailySummary).toEqual([]);
    expect(result.stats.paceProgressDelta).toBe(0);
    expect(result.stats.paceDurationSeconds).toBe(0);
    expect(result.stats.progressSummary).toEqual([]);
  });

  it('handles null statsRow gracefully', async () => {
    const { db } = makeListDb({});
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.stats.totalSessions).toBe(0);
    expect(result.stats.firstSessionAt).toBeNull();
    expect(result.stats.lastSessionAt).toBeNull();
  });

  it('converts Date stats fields to ISO strings', async () => {
    const now = new Date('2026-04-15T10:00:00.000Z');
    const { db } = makeListDb({
      count: [{ total: 1 }],
      stats: [{ totalSessions: 1, totalSeconds: 60, avgDurationSeconds: 60, firstSessionAt: now, lastSessionAt: now }],
    });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.stats.firstSessionAt).toBe(now.toISOString());
    expect(result.stats.lastSessionAt).toBe(now.toISOString());
  });

  it('maps null format and null source to null in items', async () => {
    const now = new Date('2026-04-15T10:00:00.000Z');
    const { db } = makeListDb({
      rows: [
        {
          id: 1,
          bookFileId: null,
          startedAt: now,
          endedAt: now,
          durationSeconds: 60,
          progressDelta: null,
          endProgress: null,
          format: null,
          source: null,
        },
      ],
      count: [{ total: 1 }],
      stats: [{ totalSessions: 1, totalSeconds: 60, avgDurationSeconds: 60, firstSessionAt: null, lastSessionAt: null }],
    });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.items[0]?.bookFileId).toBeNull();
    expect(result.items[0]?.format).toBeNull();
    expect(result.items[0]?.source).toBeNull();
  });

  it('applies dateFrom and dateTo when provided', async () => {
    const { db } = makeListDb({});
    const repo = new ReadingSessionRepository(db as never);

    await expect(repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc', '2026-01-01', '2026-12-31')).resolves.toBeDefined();
  });

  it('supports asc sort direction', async () => {
    const { db } = makeListDb({});
    const repo = new ReadingSessionRepository(db as never);

    await expect(repo.listByBook(1, 2, 1, 25, 'startedAt', 'asc')).resolves.toBeDefined();
  });

  it('keeps native Apple sources distinct while folding legacy BookOrbit sessions', async () => {
    const { db } = makeListDb({
      count: [{ total: 5 }],
      stats: [{ totalSessions: 5, totalSeconds: 380, avgDurationSeconds: 76, firstSessionAt: null, lastSessionAt: null }],
      bySource: [
        { source: 'web', totalSeconds: 100, totalSessions: 1 },
        { source: 'manual', totalSeconds: 50, totalSessions: 1 },
        { source: null, totalSeconds: 30, totalSessions: 1 },
        { source: 'ios', totalSeconds: 70, totalSessions: 1 },
        { source: 'watchos', totalSeconds: 40, totalSessions: 1 },
        { source: 'kobo', totalSeconds: 200, totalSessions: 2 },
      ],
    });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    // web + manual + null collapse into bookorbit; native clients retain identity.
    expect(result.stats.bySource).toEqual([
      { bucket: 'bookorbit', totalSeconds: 180, totalSessions: 3 },
      { bucket: 'ios', totalSeconds: 70, totalSessions: 1 },
      { bucket: 'watchos', totalSeconds: 40, totalSessions: 1 },
      { bucket: 'kobo', totalSeconds: 200, totalSessions: 2 },
    ]);
  });

  it('returns an empty bySource when there are no sessions', async () => {
    const { db } = makeListDb({});
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.stats.bySource).toEqual([]);
  });

  it('exposes the latest recorded end progress on stats', async () => {
    const { db } = makeListDb({ latest: [{ endProgress: 76.5 }] });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.stats.latestEndProgress).toBe(76.5);
  });

  it('reports a null latest end progress when no session recorded one', async () => {
    const { db } = makeListDb({ latest: [] });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc');

    expect(result.stats.latestEndProgress).toBeNull();
  });

  it('keeps the latest end progress outside the date and format filters', async () => {
    const { db } = makeListDb({ rows: [], count: [{ total: 0 }], summary: [], latest: [{ endProgress: 100 }] });
    const repo = new ReadingSessionRepository(db as never);

    const result = await repo.listByBook(1, 2, 1, 25, 'startedAt', 'desc', '2026-01-01', '2026-01-31', 'EPUB');

    expect(result.stats.progressSummary).toEqual([]);
    expect(result.stats.latestEndProgress).toBe(100);
  });
});

describe('ReadingSessionRepository - findLatestEndProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeLatestHarness(rows: Array<{ endProgress: number | null }>) {
    const limit = vi.fn().mockResolvedValue(rows);
    const orderBy = vi.fn().mockReturnValue({ limit });
    const where = vi.fn().mockReturnValue({ orderBy });
    const from = vi.fn().mockReturnValue({ where });
    const select = vi.fn().mockReturnValue({ from });
    const repo = new ReadingSessionRepository({ select } as never);
    return { repo, orderBy, limit, where };
  }

  it('returns the end progress of the most recent session that recorded one', async () => {
    const { repo, orderBy, limit } = makeLatestHarness([{ endProgress: 42.5 }]);

    await expect(repo.findLatestEndProgress(1, 2)).resolves.toBe(42.5);
    expect(orderBy).toHaveBeenCalledTimes(1);
    expect(orderBy.mock.calls[0]).toHaveLength(2);
    expect(limit).toHaveBeenCalledWith(1);
  });

  it('returns null when the book has no session with an end progress', async () => {
    const { repo } = makeLatestHarness([]);

    await expect(repo.findLatestEndProgress(1, 2)).resolves.toBeNull();
  });

  it('returns null when the most recent row carries a null end progress', async () => {
    const { repo } = makeLatestHarness([{ endProgress: null }]);

    await expect(repo.findLatestEndProgress(1, 2)).resolves.toBeNull();
  });
});

describe('ReadingSessionRepository - changeSession', () => {
  const lockedReads = (row: SessionRow) => [[{ source: row.source, bookFileId: row.bookFileId, sourceDeviceKey: row.sourceDeviceKey }], [row]];

  it('answers null for a session that is not the reader’s or not on the book', async () => {
    const { repo, tx, updates, deleteFn } = makeChangeHarness([[], []]);

    await expect(repo.changeSession(tx, READER, 5, { durationSeconds: 60 })).resolves.toBeNull();
    expect(updates).toEqual([]);
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('writes nothing when the values are the ones it has', async () => {
    const row = sessionRow();
    const { repo, tx, updates, deleteFn } = makeChangeHarness(lockedReads(row));

    const change = await repo.changeSession(tx, READER, 5, { startedAt: row.startedAt, durationSeconds: 1800, endProgress: 25 });

    expect(change).toEqual({
      id: 5,
      sessionId: 'web-5',
      attemptId: 30,
      before: { startedAt: row.startedAt, endedAt: row.endedAt },
      after: { startedAt: row.startedAt, endedAt: row.endedAt },
    });
    expect(updates).toEqual([]);
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('moves the end with the start and keeps the pauses inside the session', async () => {
    const row = sessionRow({ endedAt: new Date('2026-04-15T11:00:00.000Z') });
    const { repo, tx, updates } = makeChangeHarness(lockedReads(row));

    await repo.changeSession(tx, READER, 5, { startedAt: new Date('2026-04-14T09:00:00.000Z') });

    expect(updates[0]).toMatchObject({
      startedAt: new Date('2026-04-14T09:00:00.000Z'),
      endedAt: new Date('2026-04-14T10:00:00.000Z'),
      durationSeconds: 1800,
      endProgress: 25,
      progressDelta: 5,
    });
    for (const column of ['editedAt', 'originalStartedAt', 'originalEndedAt', 'originalDurationSeconds']) {
      expect(updates[0]![column]).toBeInstanceOf(SQL);
    }
  });

  it('ends a session whose time changed at its start plus that time', async () => {
    const row = sessionRow({ endedAt: new Date('2026-04-15T11:00:00.000Z') });
    const { repo, tx, updates } = makeChangeHarness(lockedReads(row));

    await repo.changeSession(tx, READER, 5, { durationSeconds: 600 });

    expect(updates[0]).toMatchObject({ startedAt: row.startedAt, endedAt: new Date('2026-04-15T10:10:00.000Z'), durationSeconds: 600 });
  });

  it('counts a new end from where the device said the session began', async () => {
    const { repo, tx, updates } = makeChangeHarness(lockedReads(sessionRow({ endProgress: 25, progressDelta: 5 })));

    await repo.changeSession(tx, READER, 5, { endProgress: 32 });

    expect(updates[0]).toMatchObject({ endProgress: 32, progressDelta: 12 });
  });

  it('counts a session entered by hand from the one before it', async () => {
    const row = sessionRow({ source: 'manual', sessionId: 'manual:5', endProgress: 25, progressDelta: 25 });
    const { repo, tx, updates } = makeChangeHarness([...lockedReads(row), [{ endProgress: 10 }]]);

    await repo.changeSession(tx, READER, 5, { startedAt: new Date('2026-04-20T10:00:00.000Z') });

    expect(updates[0]).toMatchObject({ endProgress: 25, progressDelta: 15 });
  });

  it('drops the gain with the progress', async () => {
    const { repo, tx, updates } = makeChangeHarness(lockedReads(sessionRow()));

    await repo.changeSession(tx, READER, 5, { endProgress: null });

    expect(updates[0]).toMatchObject({ endProgress: null, progressDelta: null });
  });

  it.each([
    ['one entered by hand', 'manual' as const, [{ progressDelta: 48 }]],
    ['one a device measured', 'kobo' as const, []],
  ])('recomputes the next gain only for %s', async (_label, source, expected) => {
    const next = sessionRow({ id: 9, source, startedAt: new Date('2026-04-16T10:00:00.000Z'), endProgress: 80, progressDelta: 55 });
    const reads = [...lockedReads(sessionRow()), [next], ...(source === 'manual' ? [[{ endProgress: 32 }]] : [])];
    const { repo, tx, updates } = makeChangeHarness(reads);

    await repo.changeSession(tx, READER, 5, { endProgress: 32 });

    expect(updates.slice(1)).toEqual(expected);
  });
});

describe('ReadingSessionRepository - moveSessions', () => {
  const first = sessionRow({ id: 5 });
  const second = sessionRow({
    id: 6,
    sessionId: 'web-6',
    startedAt: new Date('2026-04-15T10:35:00.000Z'),
    endedAt: new Date('2026-04-15T10:50:00.000Z'),
    durationSeconds: 900,
  });

  it('moves them by one distance, so the earliest starts at the given time', async () => {
    const { repo, tx, updates } = makeChangeHarness([[], [first, second]]);

    const moved = await repo.moveSessions(tx, READER, [6, 5], new Date('2026-04-10T20:00:00.000Z'));

    expect(moved?.map(({ id, after }) => [id, after?.startedAt.toISOString(), after?.endedAt.toISOString()])).toEqual([
      [5, '2026-04-10T20:00:00.000Z', '2026-04-10T20:30:00.000Z'],
      [6, '2026-04-10T20:35:00.000Z', '2026-04-10T20:50:00.000Z'],
    ]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).not.toHaveProperty('durationSeconds');
    expect(updates[0]!['editedAt']).toBeInstanceOf(SQL);
  });

  it('moves none when one of them is gone', async () => {
    const { repo, tx, updates, deleteFn } = makeChangeHarness([[], [first]]);

    await expect(repo.moveSessions(tx, READER, [5, 6], new Date('2026-04-10T20:00:00.000Z'))).resolves.toBeNull();
    expect(updates).toEqual([]);
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('marks nothing as changed when they already start there', async () => {
    const { repo, tx, updates } = makeChangeHarness([[], [first, second]]);

    await expect(repo.moveSessions(tx, READER, [5, 6], first.startedAt)).resolves.toEqual([]);
    expect(updates).toEqual([]);
  });
});

describe('ReadingSessionRepository - deleteSessions', () => {
  const recorded = {
    userId: 1,
    bookId: 2,
    sessionId: 'web-5',
    source: 'web',
    sourceDeviceKey: null,
    startedAt: new Date('2026-04-15T10:00:00.000Z'),
    endedAt: new Date('2026-04-15T10:30:00.000Z'),
    durationSeconds: 1800,
  };

  it('writes the deletion down, removes the session and recounts its day from what is left', async () => {
    const left = {
      libraryId: 3,
      startedAt: new Date('2026-04-15T11:00:00.000Z'),
      endedAt: new Date('2026-04-15T11:20:00.000Z'),
      durationSeconds: 1200,
      progressDelta: 2,
    };
    const { repo, tx, inserted, deleteFn } = makeChangeHarness([[], [sessionRow()], [], [left]]);

    await expect(repo.deleteSessions(tx, READER, [5])).resolves.toEqual([
      { id: 5, sessionId: 'web-5', attemptId: 30, before: { startedAt: recorded.startedAt, endedAt: recorded.endedAt }, after: null },
    ]);

    expect(inserted.get(readingSessionDeletions)).toEqual([[recorded]]);
    expect(deleteFn).toHaveBeenNthCalledWith(1, readingSessions);
    expect(deleteFn).toHaveBeenNthCalledWith(2, userReadingDailyStats);
    expect(inserted.get(userReadingDailyStats)).toEqual([
      [expect.objectContaining({ day: '2026-04-15', readingSeconds: 1200, progressDelta: 2, sessionsCount: 1 })],
    ]);
  });

  it('leaves the time of a removed book on the day', async () => {
    const total = { libraryId: 3, day: '2026-04-15', readingSeconds: 5400, progressDelta: 11, sessionsCount: 2 };
    const { repo, tx, inserted } = makeChangeHarness([[], [sessionRow()], []], [total]);

    await repo.deleteSessions(tx, READER, [5]);

    expect(inserted.get(userReadingDailyStats)).toEqual([
      [expect.objectContaining({ libraryId: 3, day: '2026-04-15', readingSeconds: 3600, progressDelta: 6, sessionsCount: 1 })],
    ]);
  });

  it('records a changed session as it was first sent', async () => {
    const changed = sessionRow({
      startedAt: new Date('2026-04-01T08:00:00.000Z'),
      endedAt: new Date('2026-04-01T08:05:00.000Z'),
      durationSeconds: 300,
      editedAt: new Date('2026-04-16T08:00:00.000Z'),
      originalStartedAt: recorded.startedAt,
      originalEndedAt: recorded.endedAt,
      originalDurationSeconds: 1800,
    });
    const { repo, tx, inserted } = makeChangeHarness([[], [changed]]);

    await repo.deleteSessions(tx, READER, [5]);

    expect(inserted.get(readingSessionDeletions)).toEqual([[recorded]]);
  });

  it('records a KOReader session like any other and writes no tombstone for its file', async () => {
    const kor = sessionRow({ source: 'koreader', sessionId: 'kor:abcdef12:16:1791594307' });
    const { repo, tx, inserted, insert, execute } = makeChangeHarness([[{ source: 'koreader', bookFileId: 16, sourceDeviceKey: null }], [kor]]);

    await repo.deleteSessions(tx, READER, [5]);

    expect(inserted.get(readingSessionDeletions)).toEqual([[{ ...recorded, source: 'koreader', sessionId: kor.sessionId }]]);
    expect(insert).not.toHaveBeenCalledWith(koreaderSessionTombstones);
    // The lock of the file's derivation, then the one of the daily stats.
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('records nothing for a session entered by hand', async () => {
    const { repo, tx, insert, deleteFn } = makeChangeHarness([[], [sessionRow({ source: 'manual', sessionId: 'manual:5' })]]);

    await repo.deleteSessions(tx, READER, [5]);

    expect(insert).not.toHaveBeenCalledWith(readingSessionDeletions);
    expect(deleteFn).toHaveBeenCalledWith(readingSessions);
  });

  it('deletes none when one of them is gone', async () => {
    const { repo, tx, insert, deleteFn } = makeChangeHarness([[], [sessionRow()]]);

    await expect(repo.deleteSessions(tx, READER, [5, 6])).resolves.toBeNull();
    expect(insert).not.toHaveBeenCalled();
    expect(deleteFn).not.toHaveBeenCalled();
  });
});

describe('ReadingSessionRepository - deleteLegacyKoreaderSyncEstimatesBatch', () => {
  function makeCleanupHarness(
    rows: Array<{
      id: number;
      userId: number;
      libraryId: number;
      startedAt: Date;
      endedAt: Date;
      durationSeconds: number;
      progressDelta: number | null;
      userSettings: Record<string, unknown>;
    }>,
  ) {
    const initialLimit = vi.fn().mockResolvedValue(rows);
    const initialSelect = {
      from: vi.fn().mockReturnValue({
        innerJoin: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            where: vi.fn().mockReturnValue({ orderBy: vi.fn().mockReturnValue({ limit: initialLimit }) }),
          }),
        }),
      }),
    };
    const survivingSessions = [
      {
        startedAt: new Date('2026-07-01T10:00:00.000Z'),
        endedAt: new Date('2026-07-01T10:05:00.000Z'),
        durationSeconds: 300,
        progressDelta: 1,
      },
    ];
    const recomputeWhere = vi.fn().mockResolvedValue(survivingSessions);
    const recomputeSelect = {
      from: vi.fn().mockReturnValue({ innerJoin: vi.fn().mockReturnValue({ where: recomputeWhere }) }),
    };
    const select = vi.fn().mockReturnValue(recomputeSelect).mockReturnValueOnce(initialSelect);
    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteFn = vi.fn().mockReturnValue({ where: deleteWhere });
    const dailyValues = vi.fn().mockReturnValue({ onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) });
    const insert = vi.fn((table: unknown) => {
      if (table === userReadingDailyStats) return { values: dailyValues };
      throw new Error('Unexpected table in insert');
    });
    const tx = { select, delete: deleteFn, insert, execute: vi.fn().mockResolvedValue(undefined) };
    const transaction = vi.fn(async (callback: (trx: typeof tx) => Promise<unknown>) => callback(tx));

    return {
      repo: new ReadingSessionRepository({ transaction } as never),
      deleteFn,
      dailyValues,
      initialLimit,
      recomputeWhere,
      transaction,
    };
  }

  it('deletes one bounded batch and rebuilds the affected daily totals', async () => {
    const { repo, deleteFn, dailyValues, initialLimit } = makeCleanupHarness([
      {
        id: 9,
        userId: 7,
        libraryId: 3,
        startedAt: new Date('2026-07-01T09:45:00.000Z'),
        endedAt: new Date('2026-07-01T10:00:00.000Z'),
        durationSeconds: 900,
        progressDelta: 4,
        userSettings: { timezone: 'UTC' },
      },
    ]);

    await expect(repo.deleteLegacyKoreaderSyncEstimatesBatch(500)).resolves.toEqual({ deleted: 1 });

    expect(initialLimit).toHaveBeenCalledWith(500);
    expect(deleteFn).toHaveBeenCalledWith(readingSessions);
    expect(deleteFn).toHaveBeenCalledWith(userReadingDailyStats);
    expect(dailyValues).toHaveBeenCalledWith([
      expect.objectContaining({ userId: 7, libraryId: 3, day: '2026-07-01', readingSeconds: 300, sessionsCount: 1 }),
    ]);
  });

  it('does not rewrite daily totals when no legacy estimates remain', async () => {
    const { repo, deleteFn, dailyValues, transaction } = makeCleanupHarness([]);

    await expect(repo.deleteLegacyKoreaderSyncEstimatesBatch(500)).resolves.toEqual({ deleted: 0 });

    expect(deleteFn).not.toHaveBeenCalled();
    expect(dailyValues).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledOnce();
  });

  it('recomputes sparse history in bounded date ranges', async () => {
    const row = (id: number, day: string) => ({
      id,
      userId: 7,
      libraryId: 3,
      startedAt: new Date(`${day}T09:45:00.000Z`),
      endedAt: new Date(`${day}T10:00:00.000Z`),
      durationSeconds: 900,
      progressDelta: 4,
      userSettings: { timezone: 'UTC' },
    });
    const { repo, recomputeWhere } = makeCleanupHarness([row(9, '2024-01-01'), row(10, '2026-07-01')]);

    await repo.deleteLegacyKoreaderSyncEstimatesBatch(500);

    expect(recomputeWhere).toHaveBeenCalledTimes(2);
  });
});
