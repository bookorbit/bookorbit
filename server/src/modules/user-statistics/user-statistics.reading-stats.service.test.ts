import { BadRequestException } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { UserStatisticsRepository, type ActivitySessionRow } from './user-statistics.repository';
import { UserStatisticsService } from './user-statistics.service';

const JULY_1928 = {
  date: '1928-07-01',
  precision: 'month',
  endDate: null,
  number: '4',
  numberEnd: null,
  volume: null,
  label: null,
  special: false,
} as const;

function session(
  overrides: Partial<ActivitySessionRow> & Pick<ActivitySessionRow, 'id' | 'startedAt' | 'endedAt' | 'durationSeconds'>,
): ActivitySessionRow {
  return {
    bookId: 10,
    bookFileId: 20,
    bookTitle: 'A Book',
    coverSource: null,
    metadataUpdatedAt: null,
    format: 'EPUB',
    source: 'web',
    sessionType: 'read',
    progressDelta: null,
    blocked: false,
    ...overrides,
  };
}

function makeRepo() {
  return {
    resolveActivityLibraryIds: vi.fn((accessible: number[] | null, requested?: number[]) =>
      requested?.length ? requested.filter((id) => accessible === null || accessible.includes(id)) : accessible,
    ),
    getActivitySessionPage: vi.fn().mockResolvedValue([]),
    getActivityActiveDays: vi.fn().mockResolvedValue([]),
    getActivityAvailableYears: vi.fn().mockResolvedValue([]),
    getActivityCompletionTimeline: vi.fn().mockResolvedValue([]),
    getFinishedInPeriod: vi.fn().mockResolvedValue({ finishedCount: 0, goalReachedOn: null }),
    getFinishedBooksInPeriod: vi.fn().mockResolvedValue([]),
    getReadingRhythmCells: vi.fn().mockResolvedValue([]),
    getNightstandBooks: vi.fn().mockResolvedValue({ total: 0, books: [] }),
    getUsualPaceByMedium: vi.fn().mockResolvedValue({}),
    getGenreHours: vi.fn().mockResolvedValue({ rows: [], totalSeconds: 0, moreGenresCount: 0, moreGenresSeconds: 0 }),
    getStopFunnels: vi.fn().mockResolvedValue({
      all: { started: 0, reached25: 0, reached50: 0, reached75: 0, finished: 0 },
      reading: { started: 0, reached25: 0, reached50: 0, reached75: 0, finished: 0 },
      listening: { started: 0, reached25: 0, reached50: 0, reached75: 0, finished: 0 },
    }),
    getStoppedBooks: vi.fn().mockResolvedValue({ total: 0, books: [] }),
  };
}

describe('UserStatisticsService My Reading routes', () => {
  let repo: ReturnType<typeof makeRepo>;
  let service: UserStatisticsService;
  const user = (settings: Record<string, unknown> = { timezone: 'UTC' }) => ({ id: 7, isSuperuser: false, settings }) as any;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-08T10:00:00.000Z'));
    repo = makeRepo();
    const module = await Test.createTestingModule({
      providers: [
        UserStatisticsService,
        { provide: UserStatisticsRepository, useValue: repo },
        { provide: ReadingAttemptEventsService, useValue: new ReadingAttemptEventsService() },
        { provide: LibraryScopeService, useValue: { visibleIdsOrAll: vi.fn().mockResolvedValue([1, 2]) } },
      ],
    }).compile();
    service = module.get(UserStatisticsService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses a future period before reading anything', async () => {
    await expect(service.getReadingYear(user(), { period: '2027' })).rejects.toThrow(BadRequestException);
    expect(repo.getActivitySessionPage).not.toHaveBeenCalled();
  });

  it('adds up the year band from the same day split as the calendar', async () => {
    repo.getActivitySessionPage.mockResolvedValue([
      session({ id: 1, startedAt: new Date('2025-12-31T23:30:00.000Z'), endedAt: new Date('2026-01-01T00:30:00.000Z'), durationSeconds: 3600 }),
      session({ id: 2, startedAt: new Date('2026-04-07T20:00:00.000Z'), endedAt: new Date('2026-04-07T20:20:00.000Z'), durationSeconds: 1200 }),
      session({
        id: 3,
        startedAt: new Date('2026-04-08T08:00:00.000Z'),
        endedAt: new Date('2026-04-08T09:00:00.000Z'),
        durationSeconds: 3600,
        sessionType: 'listen',
        source: null,
        format: null,
      }),
      session({ id: 4, startedAt: new Date('2025-06-01T08:00:00.000Z'), endedAt: new Date('2025-06-01T08:10:00.000Z'), durationSeconds: 600 }),
    ]);
    repo.getActivityActiveDays.mockResolvedValue(['2024-03-01', '2024-03-02', '2024-03-03', '2024-03-04', '2026-04-06']);
    repo.getActivityAvailableYears.mockResolvedValue([2024, 2025]);
    repo.getFinishedInPeriod.mockResolvedValue({ finishedCount: 3, goalReachedOn: '2026-03-01' });

    const year = await service.getReadingYear(user({ timezone: 'UTC', dashboardConfig: { readingGoal: 2.6 } }), { libraryIds: [2] });
    const calendar = await service.getReadingCalendar(user({ timezone: 'UTC', dashboardConfig: { readingGoal: 2.6 } }), { libraryIds: [2] });

    expect(year).toEqual({
      period: expect.objectContaining({ key: '2026', startDay: '2026-01-01', endDay: '2026-12-31', today: '2026-04-08' }),
      availableYears: [2026, 2025, 2024],
      totalSeconds: 1800 + 1200 + 3600,
      previousTotalSeconds: 1800 + 600,
      finishedCount: 3,
      goalBooks: 3,
      goalReachedOn: '2026-03-01',
      currentStreak: 3,
      longestStreak: 4,
      longestStreakEnd: '2024-03-04',
      daysRead: 3,
      daysElapsed: 98,
    });
    expect(repo.getFinishedInPeriod).toHaveBeenCalledWith(7, [2], undefined, '2026-01-01', '2026-12-31', 3);
    expect(calendar.days.reduce((sum, day) => sum + day.readingSeconds + day.listeningSeconds, 0)).toBe(year.totalSeconds);
    expect(calendar.days).toEqual([
      { day: '2026-01-01', readingSeconds: 1800, listeningSeconds: 0, sessionsCount: 1 },
      { day: '2026-04-07', readingSeconds: 1200, listeningSeconds: 0, sessionsCount: 1 },
      { day: '2026-04-08', readingSeconds: 0, listeningSeconds: 3600, sessionsCount: 1 },
    ]);
    expect(calendar.parts).toEqual([
      { day: '2026-01-01', device: 'web', medium: 'reading', format: 'epub', seconds: 1800 },
      { day: '2026-04-07', device: 'web', medium: 'reading', format: 'epub', seconds: 1200 },
      { day: '2026-04-08', device: 'unknown', medium: 'listening', format: 'unknown', seconds: 3600 },
    ]);
  });

  it('asks for every list and count of books under the content filters, which a superuser has none of', async () => {
    const contentFilters = { includeTagIds: [], excludeTagIds: [901], includeGenreIds: [], excludeGenreIds: [902] };
    const restricted = { ...user(), contentFilters };
    const superuser = { ...restricted, id: 8, isSuperuser: true };

    for (const account of [restricted, superuser]) {
      await service.getNightstand(account, {});
      await service.getFinishedBooks(account, {});
      await service.getGenreHours(account, {});
      await service.getStoppedBooks(account, { stage: 'after-75' });
      await service.getReadingYear(account, {});
      await service.getWhereYouStop(account, {});
      await service.getReadingDay(account, '2026-04-08', {});
    }
    const dayPages = repo.getActivitySessionPage.mock.calls.filter((call) => call[6] !== undefined);
    expect(dayPages.map((call) => [call[0], call[6]])).toEqual([[7, contentFilters]]);

    for (const query of [
      repo.getNightstandBooks,
      repo.getFinishedBooksInPeriod,
      repo.getGenreHours,
      repo.getStoppedBooks,
      repo.getFinishedInPeriod,
      repo.getActivityCompletionTimeline,
    ]) {
      expect(query.mock.calls.map((call) => call[2])).toEqual([contentFilters, undefined]);
    }
    expect(repo.getStopFunnels.mock.calls.map((call) => call[2])).toEqual([contentFilters, contentFilters, undefined, undefined]);
  });

  it('counts a blocked book in the day but leaves its sessions out of the list', async () => {
    const at = (hour: number) => ({
      startedAt: new Date(Date.UTC(2026, 3, 8, hour)),
      endedAt: new Date(Date.UTC(2026, 3, 8, hour, 30)),
      durationSeconds: 1800,
    });
    repo.getActivitySessionPage.mockResolvedValue([
      session({ id: 1, ...at(6) }),
      session({ id: 2, ...at(7), bookId: 11, bookTitle: 'Blocked Book', sessionType: 'listen', blocked: true }),
    ]);

    const day = await service.getReadingDay(user(), '2026-04-08', {});

    expect(day).toMatchObject({ readingSeconds: 1800, listeningSeconds: 1800, sessionsCount: 2 });
    expect(day.sessions.map((item) => item.bookTitle)).toEqual(['A Book']);
  });

  it('reads one day with sessions split at midnight and raw devices', async () => {
    repo.getActivitySessionPage.mockResolvedValue([
      session({
        id: 5,
        startedAt: new Date('2026-04-07T23:30:00.000Z'),
        endedAt: new Date('2026-04-08T00:30:00.000Z'),
        durationSeconds: 3600,
        source: 'manual',
        coverSource: 'custom',
        metadataUpdatedAt: new Date('2026-04-01T00:00:00.000Z'),
        progressDelta: 3,
      }),
    ]);

    await expect(service.getReadingDay(user(), 'not-a-day', {})).rejects.toThrow(BadRequestException);
    const day = await service.getReadingDay(user(), '2026-04-08', { libraryIds: [1] });

    expect(day).toEqual({
      day: '2026-04-08',
      timezone: 'UTC',
      readingSeconds: 1800,
      listeningSeconds: 0,
      sessionsCount: 1,
      sessions: [
        {
          id: 5,
          bookId: 10,
          bookTitle: 'A Book',
          hasCover: true,
          coverVersion: '2026-04-01T00:00:00.000Z',
          format: 'epub',
          medium: 'reading',
          device: 'manual',
          startedAt: '2026-04-07T23:30:00.000Z',
          endedAt: '2026-04-08T00:30:00.000Z',
          secondsOnDay: 1800,
          progressDelta: 3,
        },
      ],
    });
  });

  it('marks stalled books and estimates time left from the right pace', async () => {
    repo.getNightstandBooks.mockResolvedValue({
      total: 30,
      books: [
        {
          bookId: 1,
          title: 'In-book pace',
          authors: ['Writer'],
          coverSource: 'extracted',
          metadataUpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
          percentage: 25,
          lastReadAt: new Date('2026-04-07T21:00:00.000Z'),
          lastSessionType: 'read',
          secondsInBook: 3600,
          issue: JULY_1928,
          seriesName: 'Amazing Stories',
        },
        {
          bookId: 2,
          title: 'Usual pace',
          authors: [],
          coverSource: null,
          metadataUpdatedAt: null,
          percentage: 10,
          lastReadAt: new Date('2026-03-24T12:00:00.000Z'),
          lastSessionType: 'listen',
          secondsInBook: 600,
        },
        {
          bookId: 3,
          title: 'Done',
          authors: [],
          coverSource: null,
          metadataUpdatedAt: null,
          percentage: 104,
          lastReadAt: new Date('2026-03-25T00:00:00.000Z'),
          lastSessionType: null,
          secondsInBook: 9000,
        },
      ],
    });
    repo.getUsualPaceByMedium.mockResolvedValue({ listening: 20 });

    const result = await service.getNightstand(user(), { libraryIds: [1], period: '2025' });

    expect(repo.getNightstandBooks).toHaveBeenCalledWith(7, [1], undefined, 25);
    expect(repo.getUsualPaceByMedium).toHaveBeenCalledWith(7, [1], new Date('2025-04-09T00:00:00.000Z'));
    expect(result.total).toBe(30);
    expect(
      result.books.map(({ bookId, medium, percentage, timeLeftSeconds, stalled }) => ({ bookId, medium, percentage, timeLeftSeconds, stalled })),
    ).toEqual([
      { bookId: 1, medium: 'reading', percentage: 25, timeLeftSeconds: 10_800, stalled: false },
      { bookId: 2, medium: 'listening', percentage: 10, timeLeftSeconds: 1800, stalled: true },
      { bookId: 3, medium: 'reading', percentage: 100, timeLeftSeconds: null, stalled: false },
    ]);
    expect(result.books[0]).toEqual(
      expect.objectContaining({
        hasCover: true,
        coverVersion: '2026-01-01T00:00:00.000Z',
        lastReadAt: '2026-04-07T21:00:00.000Z',
        authors: ['Writer'],
        issue: JULY_1928,
        seriesName: 'Amazing Stories',
      }),
    );
    expect(result.books[1]).not.toHaveProperty('issue');
    expect(result.books[1]).not.toHaveProperty('seriesName');
  });

  it('caps the finished shelf and marks it truncated', async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({
      id: 5000 - index,
      bookId: index === 0 ? null : index,
      title: `Book ${index}`,
      coverSource: index === 0 ? null : 'extracted',
      metadataUpdatedAt: index === 0 ? null : new Date('2026-02-01T00:00:00.000Z'),
      startedOn: null,
      endedOn: '2026-03-01',
      listened: index % 2 === 0,
    }));
    repo.getFinishedBooksInPeriod.mockResolvedValue(rows);
    repo.getActivityCompletionTimeline.mockResolvedValue([{ year: 2026, month: 3, count: 1001 }]);

    const result = await service.getFinishedBooks(user(), { period: 'last-12-months' });

    expect(repo.getFinishedBooksInPeriod).toHaveBeenCalledWith(7, [1, 2], undefined, '2025-04-09', '2026-04-08', 1001);
    expect(result.books).toHaveLength(1000);
    expect(result.truncated).toBe(true);
    expect(result.goalBooks).toBeNull();
    expect(result.months).toEqual([{ year: 2026, month: 3, count: 1001 }]);
    expect(result.books[0]).toEqual({
      bookId: null,
      title: 'Book 0',
      hasCover: false,
      coverVersion: null,
      startedOn: null,
      endedOn: '2026-03-01',
      listened: true,
    });
  });

  it('compares where reading stopped with the period before', async () => {
    await service.getWhereYouStop(user({ timezone: 'America/New_York' }), { period: '2025' });

    expect(repo.getStopFunnels.mock.calls).toEqual([
      [7, [1, 2], undefined, new Date('2025-01-01T05:00:00.000Z'), new Date('2026-01-01T05:00:00.000Z'), 99],
      [7, [1, 2], undefined, new Date('2024-01-01T05:00:00.000Z'), new Date('2025-01-01T05:00:00.000Z'), 99],
    ]);
  });

  it('lists stopped books for one band, every medium unless one is asked for', async () => {
    repo.getStoppedBooks.mockResolvedValue({
      total: 1,
      books: [{ bookId: 4, title: 'Stalled', coverSource: null, metadataUpdatedAt: null, progress: 30 }],
    });

    const all = await service.getStoppedBooks(user(), { stage: '25-to-50' });
    await service.getStoppedBooks(user(), { stage: 'after-75', medium: 'listening' });

    expect(all).toEqual({
      stage: '25-to-50',
      medium: 'all',
      total: 1,
      books: [{ bookId: 4, title: 'Stalled', hasCover: false, coverVersion: null, progress: 30 }],
    });
    expect(repo.getStoppedBooks.mock.calls.map((call) => [call[5], call[6], call[7]])).toEqual([
      ['all', { min: 25, max: 50 }, 50],
      ['listening', { min: 75, max: 99 }, 50],
    ]);
  });

  it('asks for six genres of five authors of eight books and nests the answer', async () => {
    repo.getGenreHours.mockResolvedValue({
      rows: [
        {
          genre: 'Fantasy',
          genreSeconds: 900,
          author: 'Writer',
          authorSeconds: 900,
          moreAuthorsCount: 0,
          moreAuthorsSeconds: 0,
          bookId: 1,
          title: 'One',
          bookSeconds: 900,
        },
      ],
      totalSeconds: 1000,
      moreGenresCount: 1,
      moreGenresSeconds: 100,
    });

    const result = await service.getGenreHours(user(), {});

    expect(repo.getGenreHours).toHaveBeenCalledWith(7, [1, 2], undefined, expect.any(Date), expect.any(Date), { genres: 6, authors: 5, books: 8 });
    expect(result).toEqual({
      period: expect.objectContaining({ key: '2026' }),
      totalSeconds: 1000,
      genres: [
        {
          name: 'Fantasy',
          seconds: 900,
          moreAuthorsCount: 0,
          moreAuthorsSeconds: 0,
          authors: [{ name: 'Writer', seconds: 900, books: [{ bookId: 1, title: 'One', seconds: 900 }] }],
        },
      ],
      moreGenresCount: 1,
      moreGenresSeconds: 100,
    });
  });

  it('buckets sittings by local start day and fills every week up to today', async () => {
    repo.getActivitySessionPage.mockResolvedValue([
      session({ id: 1, startedAt: new Date('2026-03-31T10:00:00.000Z'), endedAt: new Date('2026-03-31T10:01:00.000Z'), durationSeconds: 60 }),
      session({ id: 2, startedAt: new Date('2026-04-01T10:00:00.000Z'), endedAt: new Date('2026-04-01T11:00:00.000Z'), durationSeconds: 3600 }),
      session({ id: 3, startedAt: new Date('2026-04-06T10:00:00.000Z'), endedAt: new Date('2026-04-06T10:20:00.000Z'), durationSeconds: 1200 }),
      session({ id: 4, startedAt: new Date('2025-12-31T23:59:00.000Z'), endedAt: new Date('2026-01-01T00:30:00.000Z'), durationSeconds: 1860 }),
      session({ id: 5, startedAt: new Date('2026-04-06T12:00:00.000Z'), endedAt: new Date('2026-04-06T12:00:00.000Z'), durationSeconds: 0 }),
    ]);

    const result = await service.getSessionLength(user(), {});

    expect(result.typicalSeconds).toBe(3600);
    expect(result.buckets).toEqual([
      { bucket: 'short', sessionsCount: 1, totalSeconds: 60 },
      { bucket: 'medium', sessionsCount: 1, totalSeconds: 1200 },
      { bucket: 'long', sessionsCount: 0, totalSeconds: 0 },
      { bucket: 'extended', sessionsCount: 1, totalSeconds: 3600 },
    ]);
    expect(result.weeks[0]).toEqual({ weekStart: '2025-12-29', sessionsCount: 0, totalSeconds: 0, typicalSeconds: null });
    expect(result.weeks.at(-2)).toEqual({ weekStart: '2026-03-30', sessionsCount: 2, totalSeconds: 3660, typicalSeconds: 3600 });
    expect(result.weeks.at(-1)).toEqual({ weekStart: '2026-04-06', sessionsCount: 1, totalSeconds: 1200, typicalSeconds: 1200 });
    expect(result.weeks).toHaveLength(15);
  });

  it('keeps only non-empty rhythm cells for the period', async () => {
    repo.getReadingRhythmCells.mockResolvedValue([
      { dayOfWeek: 0, hour: 22, readingSeconds: 600, listeningSeconds: 0, sessionsCount: 1 },
      { dayOfWeek: 1, hour: 7, readingSeconds: 0, listeningSeconds: 0, sessionsCount: 0 },
    ]);

    const result = await service.getReadingRhythm(user({ timezone: 'Asia/Tokyo' }), { period: '2025' });

    expect(result.cells).toEqual([{ dayOfWeek: 0, hour: 22, readingSeconds: 600, listeningSeconds: 0, sessionsCount: 1 }]);
    expect(repo.getReadingRhythmCells).toHaveBeenCalledWith(
      7,
      [1, 2],
      'Asia/Tokyo',
      new Date('2024-12-31T15:00:00.000Z'),
      new Date('2025-12-31T15:00:00.000Z'),
    );
  });
});
