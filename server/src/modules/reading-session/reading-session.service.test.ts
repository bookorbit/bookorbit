import { BadRequestException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { ReadingSessionRepository, type ReadingSessionSyncOptions, type SaveReadingSessionResult } from './reading-session.repository';
import { ReadingSessionService } from './reading-session.service';
import { EMPTY_CONTENT_FILTER_RULES, type ReadingSessionSource } from '@bookorbit/types';

function makeUser(overrides?: Partial<RequestUser>): RequestUser {
  return {
    id: 7,
    username: 'reader',
    name: 'Reader',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    ...overrides,

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

const mockRepo = {
  saveSession:
    vi.fn<
      (
        ...args: [
          number,
          number,
          string,
          Date,
          Date,
          number,
          number | null,
          number | null,
          ReadingSessionSource,
          string,
          ReadingSessionSyncOptions | undefined,
          'read' | 'tts' | 'listen',
        ]
      ) => Promise<SaveReadingSessionResult>
    >(),
};

const mockBookService = {
  verifyFileAccess: vi.fn<(...args: [number, RequestUser]) => Promise<void>>(),
};

const mockUserStatistics = { invalidateUser: vi.fn() };
const mockKoreaderDevices = { describeSessionDevices: vi.fn() };

const TX = { transaction: true };
type Persist = (tx: typeof TX) => Promise<unknown[]>;
const mockRelink = { recordChange: vi.fn((_scope: unknown, persist: Persist) => persist(TX).then(() => undefined)) };

describe('ReadingSessionService', () => {
  let service: ReadingSessionService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRepo.saveSession.mockResolvedValue({ kind: 'saved' });
    mockBookService.verifyFileAccess.mockResolvedValue(undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    service = new ReadingSessionService(
      mockRepo as unknown as ReadingSessionRepository,
      mockBookService as unknown as BookService,
      { emit: vi.fn() } as never,
      mockUserStatistics as never,
      mockKoreaderDevices as never,
      mockRelink as never,
    );
  });

  it('verifies access and persists a session with wall-clock clamped duration', async () => {
    await service.save(
      42,
      {
        sessionId: 'session-1',
        startedAt: '2026-04-15T10:00:00.000Z',
        endedAt: '2026-04-15T10:02:00.000Z',
        durationSeconds: 999,
        progressDelta: 2.5,
        endProgress: 10,
      },
      makeUser({ id: 12 }),
    );

    expect(mockBookService.verifyFileAccess).toHaveBeenCalledWith(42, expect.objectContaining({ id: 12 }));
    expect(mockRepo.saveSession).toHaveBeenCalledWith(
      12,
      42,
      'session-1',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:02:00.000Z'),
      120,
      2.5,
      10,
      'web',
      'UTC',
      undefined,
      'read',
    );
    expect(mockUserStatistics.invalidateUser).toHaveBeenCalledWith(12);
  });

  it('passes nullable progress values through as null', async () => {
    await service.save(
      42,
      {
        sessionId: 'session-2',
        startedAt: '2026-04-15T10:00:00.000Z',
        endedAt: '2026-04-15T10:00:30.000Z',
        durationSeconds: 30,
        progressDelta: null,
        endProgress: null,
      },
      makeUser({ id: 21 }),
    );

    expect(mockRepo.saveSession).toHaveBeenCalledWith(
      21,
      42,
      'session-2',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:00:30.000Z'),
      30,
      null,
      null,
      'web',
      'UTC',
      undefined,
      'read',
    );
  });

  it('forwards an explicit source to the repository', async () => {
    await service.save(
      42,
      {
        sessionId: 'kobo-session',
        startedAt: '2026-04-15T10:00:00.000Z',
        endedAt: '2026-04-15T10:01:00.000Z',
        durationSeconds: 60,
        progressDelta: null,
        endProgress: null,
      },
      makeUser({ id: 33 }),
      'kobo',
    );

    expect(mockRepo.saveSession).toHaveBeenCalledWith(
      33,
      42,
      'kobo-session',
      new Date('2026-04-15T10:00:00.000Z'),
      new Date('2026-04-15T10:01:00.000Z'),
      60,
      null,
      null,
      'kobo',
      'UTC',
      undefined,
      'read',
    );
  });

  it('rejects sessions where endedAt is before startedAt', async () => {
    await expect(
      service.save(
        42,
        {
          sessionId: 'bad-order',
          startedAt: '2026-04-15T10:00:30.000Z',
          endedAt: '2026-04-15T10:00:00.000Z',
          durationSeconds: 10,
        },
        makeUser(),
      ),
    ).rejects.toThrow(BadRequestException);

    expect(mockRepo.saveSession).not.toHaveBeenCalled();
  });

  it('rejects invalid timestamp payloads', async () => {
    await expect(
      service.save(
        42,
        {
          sessionId: 'bad-date',
          startedAt: 'not-a-date',
          endedAt: '2026-04-15T10:00:00.000Z',
          durationSeconds: 10,
        },
        makeUser(),
      ),
    ).rejects.toThrow(BadRequestException);

    expect(mockRepo.saveSession).not.toHaveBeenCalled();
  });

  it('does not persist when access verification fails', async () => {
    mockBookService.verifyFileAccess.mockRejectedValueOnce(new ForbiddenException());

    await expect(
      service.save(
        42,
        {
          sessionId: 'forbidden',
          startedAt: '2026-04-15T10:00:00.000Z',
          endedAt: '2026-04-15T10:00:20.000Z',
          durationSeconds: 20,
        },
        makeUser(),
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(mockRepo.saveSession).not.toHaveBeenCalled();
  });

  it('does not throw when repository reports skipped outcomes', async () => {
    mockRepo.saveSession.mockResolvedValueOnce({ kind: 'skipped', reason: 'duration_below_minimum' });

    await expect(
      service.save(
        42,
        {
          sessionId: 'skip',
          startedAt: '2026-04-15T10:00:00.000Z',
          endedAt: '2026-04-15T10:00:05.000Z',
          durationSeconds: 5,
        },
        makeUser(),
      ),
    ).resolves.toBeUndefined();
  });
});

const mockRepoExtended = {
  saveSession: vi.fn(),
  listByBook: vi.fn(),
  changeSession: vi.fn(),
  moveSessions: vi.fn(),
  deleteSessions: vi.fn(),
  findBookSession: vi.fn(),
  findBookContext: vi.fn(),
  findLatestEndProgressBefore: vi.fn(),
  insertManualSession: vi.fn(),
};

const mockBookServiceExtended = {
  verifyFileAccess: vi.fn(),
  verifyBookAccess: vi.fn(),
  autoUpdateReadStatusForProgress: vi.fn(),
};

function makeServiceExtended() {
  return new ReadingSessionService(
    mockRepoExtended as unknown as ReadingSessionRepository,
    mockBookServiceExtended as unknown as BookService,
    { emit: vi.fn() } as never,
    mockUserStatistics as never,
    mockKoreaderDevices as never,
    mockRelink as never,
  );
}

describe('ReadingSessionService - listByBook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBookServiceExtended.verifyBookAccess.mockResolvedValue(undefined);
    mockKoreaderDevices.describeSessionDevices.mockResolvedValue(new Map());
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('verifies access and returns result', async () => {
    const mockResult = {
      items: [],
      total: 0,
      page: 1,
      pageSize: 25,
      stats: { totalSessions: 0, totalSeconds: 0, avgDurationSeconds: 0, firstSessionAt: null, lastSessionAt: null },
    };
    mockRepoExtended.listByBook.mockResolvedValue({ ...mockResult, koreaderSessionIds: new Map() });

    const svc = makeServiceExtended();
    const result = await svc.listByBook(10, makeUser({ id: 5 }), { page: 1, pageSize: 25, sortBy: 'startedAt', sortDir: 'desc' });

    expect(mockBookServiceExtended.verifyBookAccess).toHaveBeenCalledWith(10, expect.objectContaining({ id: 5 }));
    expect(result).toEqual(mockResult);
  });

  describe('session devices', () => {
    const base = {
      bookFileId: 42,
      startedAt: '2026-04-15T10:00:00.000Z',
      endedAt: '2026-04-15T10:30:00.000Z',
      durationSeconds: 1800,
      progressDelta: 1,
      endProgress: 50,
      format: 'epub',
      attemptId: null,
      sessionType: 'read' as const,
    };
    const page = {
      items: [
        { ...base, id: 1, source: 'koreader' as const },
        { ...base, id: 2, source: 'web' as const },
        { ...base, id: 3, source: 'koreader' as const },
      ],
      total: 3,
      page: 1,
      pageSize: 25,
      stats: { totalSessions: 3 },
      koreaderSessionIds: new Map([
        [1, 'kor:v2-aaaa:42:1'],
        [3, 'kor:old:42:2'],
      ]),
    };

    it('labels each KOReader session with its device and leaves the rest without one', async () => {
      const device = { deviceId: 'phone-1', model: 'husky', name: 'Pixel' };
      mockRepoExtended.listByBook.mockResolvedValue(page);
      mockKoreaderDevices.describeSessionDevices.mockResolvedValue(new Map([['kor:v2-aaaa:42:1', device]]));

      const result = await makeServiceExtended().listByBook(10, makeUser({ id: 5 }), {});

      expect(mockKoreaderDevices.describeSessionDevices).toHaveBeenCalledWith(5, ['kor:v2-aaaa:42:1', 'kor:old:42:2']);
      expect(result.items.map((item) => item.device)).toEqual([device, null, null]);
      expect(result).not.toHaveProperty('koreaderSessionIds');
    });

    it('still lists the sessions when their devices cannot be looked up', async () => {
      mockRepoExtended.listByBook.mockResolvedValue(page);
      mockKoreaderDevices.describeSessionDevices.mockRejectedValue(new Error('connection reset'));

      const result = await makeServiceExtended().listByBook(10, makeUser({ id: 5 }), {});

      expect(result.items.map((item) => item.id)).toEqual([1, 2, 3]);
      expect(result.items.every((item) => item.device === null)).toBe(true);
      expect(result.total).toBe(3);
    });
  });

  it('rethrows when access check fails', async () => {
    mockBookServiceExtended.verifyBookAccess.mockRejectedValueOnce(new ForbiddenException());

    const svc = makeServiceExtended();
    await expect(svc.listByBook(10, makeUser(), { page: 1, pageSize: 25, sortBy: 'startedAt', sortDir: 'desc' })).rejects.toThrow(ForbiddenException);
  });

  it('passes all query params to repo including optional dateFrom, dateTo, format', async () => {
    const emptyStats = { totalSessions: 0, totalSeconds: 0, avgDurationSeconds: 0, firstSessionAt: null, lastSessionAt: null, dailySummary: [] };
    mockRepoExtended.listByBook.mockResolvedValue({ items: [], total: 0, page: 2, pageSize: 10, stats: emptyStats, koreaderSessionIds: new Map() });

    const svc = makeServiceExtended();
    await svc.listByBook(10, makeUser({ id: 5, settings: { timezone: 'Asia/Kolkata' } }), {
      page: 2,
      pageSize: 10,
      sortBy: 'durationSeconds',
      sortDir: 'asc',
      dateFrom: '2026-01-01',
      dateTo: '2026-12-31',
      format: 'EPUB',
    });

    expect(mockRepoExtended.listByBook).toHaveBeenCalledWith(
      5,
      10,
      2,
      10,
      'durationSeconds',
      'asc',
      '2026-01-01',
      '2026-12-31',
      'EPUB',
      'Asia/Kolkata',
    );
  });

  it('uses defaults when optional params are missing', async () => {
    const emptyStats = { totalSessions: 0, totalSeconds: 0, avgDurationSeconds: 0, firstSessionAt: null, lastSessionAt: null, dailySummary: [] };
    mockRepoExtended.listByBook.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25, stats: emptyStats, koreaderSessionIds: new Map() });

    const svc = makeServiceExtended();
    await svc.listByBook(10, makeUser({ id: 5 }), {});

    expect(mockRepoExtended.listByBook).toHaveBeenCalledWith(5, 10, 1, 25, 'startedAt', 'desc', undefined, undefined, undefined, 'UTC');
  });
});

const STORED = {
  id: 555,
  bookFileId: 42,
  startedAt: '2026-04-15T10:00:00.000Z',
  endedAt: '2026-04-15T10:45:00.000Z',
  durationSeconds: 2700,
  progressDelta: null,
  endProgress: null,
  format: 'epub',
  source: 'manual' as const,
  attemptId: 30,
  sessionType: 'read' as const,
};

describe('ReadingSessionService - createManualSession', () => {
  const achievementEmit = vi.fn();

  function makeManualService() {
    return new ReadingSessionService(
      mockRepoExtended as unknown as ReadingSessionRepository,
      mockBookServiceExtended as unknown as BookService,
      { emit: achievementEmit } as never,
      mockUserStatistics as never,
      mockKoreaderDevices as never,
      mockRelink as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockBookServiceExtended.verifyBookAccess.mockResolvedValue(undefined);
    mockRepoExtended.findBookContext.mockResolvedValue({ libraryId: 3, files: [{ id: 42, format: 'epub' }] });
    mockRepoExtended.findLatestEndProgressBefore.mockResolvedValue(null);
    mockRepoExtended.insertManualSession.mockResolvedValue({ id: 555 });
    mockRepoExtended.findBookSession.mockResolvedValue({ session: STORED, koreaderSessionId: null });
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('verifies access and inserts a manual session with server-computed duration', async () => {
    const svc = makeManualService();
    const result = await svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 45 }, makeUser({ id: 5 }));

    expect(mockBookServiceExtended.verifyBookAccess).toHaveBeenCalledWith(10, expect.objectContaining({ id: 5 }));
    expect(mockRelink.recordChange).toHaveBeenCalledWith({ userId: 5, bookId: 10, timeZone: 'UTC' }, expect.any(Function));
    expect(mockRepoExtended.insertManualSession).toHaveBeenCalledWith(
      TX,
      { userId: 5, bookId: 10, timeZone: 'UTC' },
      expect.objectContaining({
        bookFileId: 42,
        startedAt: new Date('2026-04-15T10:00:00.000Z'),
        endedAt: new Date('2026-04-15T10:45:00.000Z'),
        durationSeconds: 2700,
        progressDelta: null,
        endProgress: null,
      }),
    );
    const { sessionId } = mockRepoExtended.insertManualSession.mock.calls[0][2] as { sessionId: string };
    expect(sessionId.startsWith('manual:')).toBe(true);
    expect(mockRepoExtended.findBookSession).toHaveBeenCalledWith(5, 10, 555);
    expect(result).toBe(STORED);
  });

  it('computes progressDelta from the latest prior endProgress', async () => {
    mockRepoExtended.findLatestEndProgressBefore.mockResolvedValue(40);

    const svc = makeManualService();
    await svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30, endProgress: 55.5 }, makeUser({ id: 5 }));

    expect(mockRepoExtended.findLatestEndProgressBefore).toHaveBeenCalledWith(5, 10, new Date('2026-04-15T10:00:00.000Z'));
    expect(mockRepoExtended.insertManualSession).toHaveBeenCalledWith(
      TX,
      expect.anything(),
      expect.objectContaining({ progressDelta: 15.5, endProgress: 55.5 }),
    );
  });

  it('treats missing prior progress as zero', async () => {
    mockRepoExtended.findLatestEndProgressBefore.mockResolvedValue(null);

    const svc = makeManualService();
    await svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30, endProgress: 20 }, makeUser({ id: 5 }));

    expect(mockRepoExtended.insertManualSession).toHaveBeenCalledWith(TX, expect.anything(), expect.objectContaining({ progressDelta: 20 }));
  });

  it('skips the prior-progress lookup when endProgress is omitted', async () => {
    const svc = makeManualService();
    await svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30 }, makeUser({ id: 5 }));

    expect(mockRepoExtended.findLatestEndProgressBefore).not.toHaveBeenCalled();
  });

  it('rejects a future startedAt', async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const svc = makeManualService();
    await expect(svc.createManualSession(10, { startedAt: future, durationMinutes: 30 }, makeUser())).rejects.toThrow(BadRequestException);
    expect(mockRepoExtended.insertManualSession).not.toHaveBeenCalled();
  });

  it('rejects an unknown format', async () => {
    const svc = makeManualService();
    await expect(
      svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30, format: 'pdf' }, makeUser()),
    ).rejects.toThrow(BadRequestException);
    expect(mockRepoExtended.insertManualSession).not.toHaveBeenCalled();
  });

  it('resolves the file case-insensitively when a format is given', async () => {
    mockRepoExtended.findBookContext.mockResolvedValue({
      libraryId: 3,
      files: [
        { id: 42, format: 'epub' },
        { id: 43, format: 'pdf' },
      ],
    });

    const svc = makeManualService();
    await svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30, format: 'PDF' }, makeUser({ id: 5 }));

    expect(mockRepoExtended.insertManualSession).toHaveBeenCalledWith(TX, expect.anything(), expect.objectContaining({ bookFileId: 43 }));
  });

  it('leaves bookFileId null for multi-format books without a format hint', async () => {
    mockRepoExtended.findBookContext.mockResolvedValue({
      libraryId: 3,
      files: [
        { id: 42, format: 'epub' },
        { id: 43, format: 'pdf' },
      ],
    });

    const svc = makeManualService();
    await svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30 }, makeUser({ id: 5 }));

    expect(mockRepoExtended.insertManualSession).toHaveBeenCalledWith(TX, expect.anything(), expect.objectContaining({ bookFileId: null }));
  });

  it('throws NotFoundException when the book context is missing', async () => {
    mockRepoExtended.findBookContext.mockResolvedValue(null);

    const svc = makeManualService();
    await expect(svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30 }, makeUser())).rejects.toThrow(
      NotFoundException,
    );
  });

  it('does not emit achievement events for manual sessions', async () => {
    const svc = makeManualService();
    await svc.createManualSession(10, { startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30 }, makeUser({ id: 5 }));

    expect(achievementEmit).not.toHaveBeenCalled();
  });
});

describe('ReadingSessionService - changing sessions', () => {
  const START = '2026-04-10T20:00:00.000Z';
  const future = () => new Date(Date.now() + 60_000).toISOString();
  const reader = makeUser({ id: 5, settings: { timezone: 'America/Halifax' } });
  const scope = { userId: 5, bookId: 10, timeZone: 'America/Halifax' };
  const changed = { id: 555, sessionId: 'web-555', attemptId: 30, before: null, after: { startedAt: new Date(START), endedAt: new Date(START) } };

  beforeEach(() => {
    vi.clearAllMocks();
    mockBookServiceExtended.verifyBookAccess.mockResolvedValue(undefined);
    mockRepoExtended.changeSession.mockResolvedValue(changed);
    mockRepoExtended.moveSessions.mockResolvedValue([changed]);
    mockRepoExtended.deleteSessions.mockResolvedValue([changed]);
    mockRepoExtended.findBookSession.mockResolvedValue({ session: STORED, koreaderSessionId: null });
    mockKoreaderDevices.describeSessionDevices.mockResolvedValue(new Map());
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  const operations: [string, () => Promise<unknown>, ReturnType<typeof vi.fn>][] = [
    ['updateSession', () => makeServiceExtended().updateSession(10, 555, { startedAt: START }, reader), mockRepoExtended.changeSession],
    ['moveSessions', () => makeServiceExtended().moveSessions(10, { sessionIds: [555], startedAt: START }, reader), mockRepoExtended.moveSessions],
    ['deleteSessions', () => makeServiceExtended().deleteSessions(10, [555], reader), mockRepoExtended.deleteSessions],
  ];

  it.each(operations)('%s changes nothing on a book its caller cannot open', async (_name, operation, repoMethod) => {
    mockBookServiceExtended.verifyBookAccess.mockRejectedValueOnce(new ForbiddenException());

    await expect(operation()).rejects.toThrow(ForbiddenException);
    expect(mockRelink.recordChange).not.toHaveBeenCalled();
    expect(repoMethod).not.toHaveBeenCalled();
  });

  it.each(operations)('%s answers 404 for a session that is not there, inside the transaction', async (_name, operation, repoMethod) => {
    repoMethod.mockResolvedValue(null);

    await expect(operation()).rejects.toThrow(NotFoundException);
    expect(mockRelink.recordChange).toHaveBeenCalledWith(scope, expect.any(Function));
    expect(repoMethod.mock.calls[0]!.slice(0, 2)).toEqual([TX, scope]);
  });

  it('updateSession hands over only what was sent, and null clears the progress', async () => {
    const svc = makeServiceExtended();
    await svc.updateSession(10, 555, { durationSeconds: 600 }, reader);
    await svc.updateSession(10, 555, { startedAt: START, endProgress: null }, reader);

    expect(mockRepoExtended.changeSession).toHaveBeenNthCalledWith(1, TX, scope, 555, {
      startedAt: undefined,
      durationSeconds: 600,
      endProgress: undefined,
    });
    expect(mockRepoExtended.changeSession).toHaveBeenNthCalledWith(2, TX, scope, 555, {
      startedAt: new Date(START),
      durationSeconds: undefined,
      endProgress: null,
    });
  });

  it('updateSession names the device of a KOReader session', async () => {
    const device = { deviceId: 'phone-1', model: 'husky', name: 'Pixel' };
    mockRepoExtended.findBookSession.mockResolvedValue({ session: { ...STORED, source: 'koreader' }, koreaderSessionId: 'kor:v2-aaaa:42:1' });
    mockKoreaderDevices.describeSessionDevices.mockResolvedValue(new Map([['kor:v2-aaaa:42:1', device]]));

    await expect(makeServiceExtended().updateSession(10, 555, { startedAt: START }, reader)).resolves.toMatchObject({ id: 555, device });
    expect(mockKoreaderDevices.describeSessionDevices).toHaveBeenCalledWith(5, ['kor:v2-aaaa:42:1']);
  });

  it('refuses a start in the future before anything is written', async () => {
    const svc = makeServiceExtended();

    await expect(svc.updateSession(10, 555, { startedAt: future() }, reader)).rejects.toThrow(BadRequestException);
    await expect(svc.moveSessions(10, { sessionIds: [555], startedAt: future() }, reader)).rejects.toThrow(BadRequestException);
    expect(mockRelink.recordChange).not.toHaveBeenCalled();
  });

  it('refuses a move that takes a later session of the sitting into the future', async () => {
    const ahead = new Date(Date.now() + 60_000);
    mockRepoExtended.moveSessions.mockResolvedValue([changed, { ...changed, id: 556, after: { startedAt: ahead, endedAt: ahead } }]);

    await expect(makeServiceExtended().moveSessions(10, { sessionIds: [555, 556], startedAt: START }, reader)).rejects.toThrow(BadRequestException);
  });

  it('never touches the read status', async () => {
    const svc = makeServiceExtended();
    await svc.updateSession(10, 555, { endProgress: 100 }, reader);
    await svc.deleteSessions(10, [555], reader);

    expect(mockBookServiceExtended.autoUpdateReadStatusForProgress).not.toHaveBeenCalled();
  });
});

/**
 * Issue #1458: the session itself was filed on the reader's local day while the read status it
 * triggers was filed on UTC's, so an evening finish showed a session on one date and a Finish
 * Date on the next. Both now come off the same timezone.
 */
describe('ReadingSessionService - read status activity', () => {
  const repo = { saveSession: vi.fn() };
  const bookService = {
    verifyFileAccess: vi.fn(),
    autoUpdateReadStatusForProgress: vi.fn(),
  };
  let service: ReadingSessionService;

  // 8:08 PM on the 19th in Chicago, which is already the 20th in UTC.
  const ENDED_AT = '2026-09-20T01:08:15.815Z';
  const chicagoReader = makeUser({ id: 12, settings: { timezone: 'America/Chicago' } });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    repo.saveSession.mockResolvedValue({ kind: 'saved' });
    bookService.verifyFileAccess.mockResolvedValue({ id: 6558, bookId: 2179, libraryId: 1 });
    bookService.autoUpdateReadStatusForProgress.mockResolvedValue(undefined);
    service = new ReadingSessionService(
      repo as never,
      bookService as never,
      { emit: vi.fn() } as never,
      { invalidateUser: vi.fn() } as never,
      mockKoreaderDevices as never,
      mockRelink as never,
    );
  });

  async function saveFinishingSession(user: RequestUser) {
    await service.save(
      6558,
      { sessionId: 'session-1', startedAt: '2026-09-20T01:02:15.815Z', endedAt: ENDED_AT, durationSeconds: 360, progressDelta: 58, endProgress: 100 },
      user,
    );
  }

  it('hands the status update the instant, not a pre-truncated UTC day', async () => {
    await saveFinishingSession(chicagoReader);

    expect(bookService.autoUpdateReadStatusForProgress).toHaveBeenCalledWith(
      12,
      expect.objectContaining({ bookId: 2179 }),
      100,
      expect.objectContaining({ occurredAt: new Date(ENDED_AT), origin: 'bookorbit' }),
    );
  });

  it.each([
    { durationSeconds: 300, endProgress: 8, progressDelta: 3, openingSession: true },
    { durationSeconds: 299, endProgress: 8, progressDelta: 3, openingSession: false },
    { durationSeconds: 300, endProgress: 8, progressDelta: 2, openingSession: false },
    { durationSeconds: 300, endProgress: 87.96, progressDelta: 2, openingSession: false },
    { durationSeconds: 300, endProgress: 5, progressDelta: 0, openingSession: false },
  ])(
    'classifies a $durationSeconds-second session ending at $endProgress% with a $progressDelta-point gain',
    async ({ durationSeconds, endProgress, progressDelta, openingSession }) => {
      await service.save(
        6558,
        { sessionId: 'session-1', startedAt: '2026-09-20T01:02:15.815Z', endedAt: ENDED_AT, durationSeconds, progressDelta, endProgress },
        chicagoReader,
      );

      expect(bookService.autoUpdateReadStatusForProgress).toHaveBeenCalledWith(
        12,
        expect.objectContaining({ bookId: 2179 }),
        endProgress,
        expect.objectContaining({ openingSession }),
      );
    },
  );

  it('files the session and the status against the same timezone', async () => {
    await saveFinishingSession(chicagoReader);

    const sessionTimeZone = repo.saveSession.mock.calls[0]?.[9];
    const statusTimeZone = bookService.autoUpdateReadStatusForProgress.mock.calls[0]?.[3]?.timeZone;
    expect(sessionTimeZone).toBe('America/Chicago');
    expect(statusTimeZone).toBe(sessionTimeZone);
  });

  it('falls back to UTC for a reader who has set no timezone', async () => {
    await saveFinishingSession(makeUser({ id: 12 }));

    expect(bookService.autoUpdateReadStatusForProgress.mock.calls[0]?.[3]?.timeZone).toBe('UTC');
  });
});
