import { EMPTY_CONTENT_FILTER_RULES, type ReadStatus } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import type { WidgetBookRow } from './dashboard-book-widget.repository';
import { DashboardBookWidgetService } from './dashboard-book-widget.service';

const TODAY = new Date('2026-12-14T18:00:00Z');

const user = {
  id: 42,
  isSuperuser: false,
  settings: {},
  permissions: [],
  contentFilters: EMPTY_CONTENT_FILTER_RULES,
} as unknown as RequestUser;

function row(bookId: number, overrides: Partial<WidgetBookRow> = {}): WidgetBookRow {
  return {
    book: { bookId, title: `Book ${bookId}`, authors: [], hasCover: true, fileId: bookId * 10, fileFormat: 'epub' },
    status: null,
    progress: 0,
    lastReadAt: null,
    pageCount: 100,
    durationSeconds: null,
    addedAt: new Date('2026-12-04T18:00:00Z'),
    rating: null,
    seriesName: null,
    seriesIndex: null,
    ...overrides,
  };
}

function makeService(rows: WidgetBookRow[] = []) {
  const repository = {
    getBooks: vi.fn((_scope: unknown, ids: number[]) =>
      Promise.resolve(new Map(rows.filter((r) => ids.includes(r.book.bookId)).map((r) => [r.book.bookId, r]))),
    ),
    getAudioFiles: vi.fn().mockResolvedValue(new Map()),
    getSecondsPerPage: vi.fn().mockResolvedValue(60),
    getOldestOpenBookIds: vi.fn().mockResolvedValue([]),
    getUnreadSuggestions: vi.fn().mockResolvedValue([]),
    getBooksReadByDay: vi.fn().mockResolvedValue([]),
    getActiveSeriesIds: vi.fn().mockResolvedValue([]),
    getLargestSeriesIds: vi.fn().mockResolvedValue([]),
    getMostReadAuthors: vi.fn().mockResolvedValue([]),
    getMostOwnedAuthors: vi.fn().mockResolvedValue([]),
    getAuthorBooks: vi.fn().mockResolvedValue([]),
  };
  const shelves = { findUpNextInSeriesBookIds: vi.fn().mockResolvedValue([]), findWantToReadBookIds: vi.fn().mockResolvedValue([]) };
  const widgets = {
    getReadingGoal: vi.fn().mockResolvedValue({ goalBooks: 12, completedBooks: 3, year: 2026 }),
    getYearProjection: vi.fn().mockResolvedValue({ projectedBooks: 9 }),
    getFinishedThisYearBookIds: vi.fn().mockResolvedValue([]),
    getReadingStreak: vi.fn().mockResolvedValue({ currentStreak: 1, longestStreak: 2, lastSevenDays: [] }),
    getReadingDays: vi.fn((_user: unknown, days: number) => Promise.resolve({ startDate: '2026-12-01', minutes: new Array<number>(days).fill(10) })),
    getCurrentlyReading: vi.fn().mockResolvedValue({ books: [] }),
  };
  const statistics = { getNightstand: vi.fn().mockResolvedValue({ total: 0, books: [] }) };
  const series = { findLadders: vi.fn().mockResolvedValue([]) };
  const authorImages = { getThumbnailUrlIfExists: vi.fn((id: number) => Promise.resolve(`/api/v1/authors/${id}/thumbnail`)) };
  const coverStore = { versionsFor: vi.fn().mockResolvedValue(new Map()) };
  const libraryService = { findAccessibleLibraryIds: vi.fn().mockResolvedValue([1, 2]) };
  const service = new DashboardBookWidgetService(
    repository as never,
    shelves as never,
    widgets as never,
    statistics as never,
    series as never,
    authorImages as never,
    libraryService as never,
    new ReadingAttemptEventsService(),
    coverStore as never,
  );
  return { service, repository, shelves, widgets, statistics, series, coverStore };
}

describe('DashboardBookWidgetService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: TODAY });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds the wall of finished books and the projection to the goal', async () => {
    const { service, widgets, coverStore } = makeService([row(5), row(6)]);
    widgets.getFinishedThisYearBookIds.mockResolvedValue([6, 99, 5]);
    coverStore.versionsFor.mockResolvedValue(new Map([[5, 'v5']]));

    const goal = await service.getReadingGoal(user);

    expect(goal).toMatchObject({ goalBooks: 12, completedBooks: 3, projectedBooks: 9 });
    expect(goal.finishedBooks?.map((book) => [book.bookId, book.coverVersion])).toEqual([
      [6, undefined],
      [5, 'v5'],
    ]);
  });

  it('adds whole weeks of days to the streak', async () => {
    const streak = await makeService().service.getReadingStreak(user);

    expect(streak.startDate).toBe('2026-12-01');
    expect(streak.dailyMinutes).toHaveLength(53 * 7);
  });

  it('adds the time left, the audio file and the pace to the open books', async () => {
    const { service, repository, widgets, statistics } = makeService();
    widgets.getCurrentlyReading.mockResolvedValue({
      books: [
        { bookId: 1, hasAudio: true },
        { bookId: 2, hasAudio: false },
      ],
    });
    statistics.getNightstand.mockResolvedValue({ total: 1, books: [{ bookId: 1, timeLeftSeconds: 900 }] });
    repository.getAudioFiles.mockResolvedValue(new Map([[1, { fileId: 7, format: 'm4b' }]]));

    const { books, dailySeconds } = await service.getCurrentlyReading(user);

    expect(repository.getAudioFiles).toHaveBeenCalledWith([1]);
    expect(books).toEqual([
      { bookId: 1, hasAudio: true, audioFileId: 7, audioFileFormat: 'm4b', secondsLeft: 900 },
      { bookId: 2, hasAudio: false, audioFileId: null, audioFileFormat: null, secondsLeft: null },
    ]);
    expect(dailySeconds).toBe(600);
  });

  describe('getMonthlyChallenge', () => {
    const challenge = { title: '', description: '', progress: 0, target: 1, completed: false, month: 12, year: 2026 };

    it('suggests short books with their reading time', async () => {
      const { service, repository } = makeService([row(1), row(2, { progress: 50 })]);
      repository.getUnreadSuggestions.mockResolvedValue([
        { bookId: 1, workKey: 'b1' },
        { bookId: 2, workKey: 'b2' },
      ]);

      const { books } = await service.getMonthlyChallenge(user, { ...challenge, challengeType: 'short-read' });

      expect(repository.getUnreadSuggestions).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'short', maxPages: 200 }), 16);
      expect(books?.map((book) => book.secondsLeft)).toEqual([6_000, null]);
    });

    it.each([
      ['genre-explorer', 'new-genre'],
      ['new-author', 'new-author'],
    ] as const)('looks for unread books that win %s', async (challengeType, kind) => {
      const { service, repository } = makeService();

      await service.getMonthlyChallenge(user, { ...challenge, challengeType });

      expect(repository.getUnreadSuggestions).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind }), 16);
    });

    it('offers the oldest open books to finish', async () => {
      const { service, repository } = makeService([row(8, { progress: 40 })]);
      repository.getOldestOpenBookIds.mockResolvedValue([8]);

      const { books } = await service.getMonthlyChallenge(user, { ...challenge, challengeType: 'finish-oldest' });

      expect(books).toMatchObject([{ bookId: 8, progress: 40 }]);
    });

    it.each(['streak-builder', 'page-milestone'] as const)('fills %s with open books, then waiting ones', async (challengeType) => {
      const { service, repository, widgets } = makeService([row(1), row(2)]);
      widgets.getCurrentlyReading.mockResolvedValue({ books: [{ bookId: 2 }] });
      repository.getUnreadSuggestions.mockResolvedValue([{ bookId: 1, workKey: 'b1' }]);

      const { books } = await service.getMonthlyChallenge(user, { ...challenge, challengeType });

      expect(books?.map((book) => book.bookId)).toEqual([2, 1]);
    });
  });

  it('offers open books with their time left, then short unread ones', async () => {
    const { service, repository, widgets, statistics } = makeService([row(1, { progress: 70 }), row(2, { progress: 10 }), row(3)]);
    widgets.getCurrentlyReading.mockResolvedValue({ books: [{ bookId: 1 }, { bookId: 2 }] });
    statistics.getNightstand.mockResolvedValue({
      books: [
        { bookId: 1, timeLeftSeconds: 1_200 },
        { bookId: 2, timeLeftSeconds: null },
      ],
    });
    repository.getUnreadSuggestions.mockResolvedValue([{ bookId: 3, workKey: 'b3' }]);

    const { books } = await service.getTimeToRead(user);

    expect(books.map((book) => [book.bookId, book.progress, book.secondsLeft])).toEqual([
      [1, 70, 1_200],
      [3, 0, 6_000],
    ]);
  });

  it('fills up with longer unread books when there is little open and nothing short', async () => {
    const { service, repository } = makeService([row(1), row(2), row(3)]);
    repository.getUnreadSuggestions.mockImplementation((_scope: unknown, suggestion: { maxPages: number }) =>
      Promise.resolve(suggestion.maxPages > 1_000 ? [1, 2, 3].map((bookId) => ({ bookId, workKey: `b${bookId}` })) : [{ bookId: 2, workKey: 'b2' }]),
    );

    const { books } = await service.getTimeToRead(user);

    expect(books.map((book) => book.bookId)).toEqual([2, 1, 3]);
  });

  describe('getPickForMe', () => {
    it('gives each book the first reason found for it', async () => {
      const { service, repository, shelves } = makeService([row(1, { seriesName: 'Dune', seriesIndex: '2' }), row(2), row(3, { rating: 5 })]);
      shelves.findUpNextInSeriesBookIds.mockResolvedValue([1]);
      shelves.findWantToReadBookIds.mockResolvedValue([1, 2]);
      repository.getUnreadSuggestions.mockImplementation((_scope: unknown, suggestion: { kind: string }) =>
        Promise.resolve(suggestion.kind === 'rated' ? [{ bookId: 3, workKey: 'b3' }] : []),
      );

      const { books } = await service.getPickForMe(user);

      const reasons = new Map(books.map((book) => [book.bookId, book.reason]));
      expect(reasons).toEqual(
        new Map([
          [1, 'next-in-series'],
          [2, 'want-to-read'],
          [3, 'rated'],
        ]),
      );
      expect(books.find((book) => book.bookId === 1)).toMatchObject({ seriesName: 'Dune', seriesIndex: '2', waitingDays: 10, secondsTotal: 6_000 });
    });

    it('never picks two editions of one work', async () => {
      const { service, repository } = makeService([row(1), row(2)]);
      repository.getUnreadSuggestions.mockImplementation((_scope: unknown, suggestion: { kind: string }) =>
        Promise.resolve([{ bookId: suggestion.kind === 'longest-wait' ? 1 : 2, workKey: 'g1' }]),
      );

      const { books } = await service.getPickForMe(user);

      expect(books.map((book) => book.bookId)).toEqual([1]);
    });
  });

  it('sets the week against the one before, with the books of each day', async () => {
    const { service, repository, widgets } = makeService([row(1), row(2)]);
    widgets.getReadingDays.mockResolvedValue({ startDate: '2026-12-01', minutes: [1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 20, 10] });
    repository.getBooksReadByDay.mockResolvedValue([
      { day: '2026-12-13', bookId: 2 },
      { day: '2026-12-13', bookId: 1 },
      { day: '2026-12-14', bookId: 404 },
    ]);

    const week = await service.getYourWeek(user);

    expect(week.days.map((day) => day.date)).toEqual([
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
    ]);
    expect(week.days[5]).toMatchObject({ seconds: 1_200, books: [{ bookId: 2 }, { bookId: 1 }] });
    expect(week.days[6]?.books).toEqual([]);
    expect(week).toMatchObject({ totalSeconds: 1_800, previousSeconds: 420 });
  });

  describe('getYourSeries', () => {
    const entry = (seriesId: number, overrides: object = {}) => ({
      seriesId,
      name: `Series ${seriesId}`,
      unit: null,
      slots: [
        { index: 1, bookId: 1, title: null, status: 'read' },
        { index: 2, bookId: null, title: null, status: 'missing' },
        { index: 3, bookId: 3, title: null, status: 'reading' },
      ],
      nextBookId: 3,
      ownedCount: 2,
      finishedCount: 1,
      missingCount: 1,
      ...overrides,
    });

    it('draws the books in order with the missing ones between them', async () => {
      const { service, series } = makeService([row(1, { status: 'read' }), row(3, { status: 'reading', progress: 40 })]);
      series.findLadders.mockResolvedValue([entry(9)]);

      const { series: shown } = await service.getYourSeries(user);

      expect(shown).toHaveLength(1);
      expect(shown[0]).toMatchObject({ seriesId: 9, currentBookId: 3, currentStarted: true, missingCount: 1 });
      expect(shown[0]!.slots.map((slot) => [slot.seriesIndex, slot.book?.progress ?? null])).toEqual([
        ['1', 100],
        ['2', null],
        ['3', 40],
      ]);
    });

    it('numbers a book by its place in this series, not by the series it leads with', async () => {
      const { service, series } = makeService([row(1, { status: 'read' }), row(3, { seriesIndex: '7' }), row(4, { seriesIndex: '8' })]);
      const slots = [
        { index: 1, bookId: 1, title: null, status: 'read' },
        { index: null, seriesIndex: '1.5', bookId: 3, title: null, status: 'unread' },
        { index: null, bookId: 4, title: null, status: 'unread' },
      ];
      series.findLadders.mockResolvedValue([entry(9, { slots, ownedCount: 3, missingCount: 0 })]);

      const { series: shown } = await service.getYourSeries(user);

      expect(shown[0]!.slots.map((slot) => slot.seriesIndex)).toEqual(['1', '1.5', null]);
    });

    it('passes over a series with one owned book and leaves finished series to the end', async () => {
      const { service, series } = makeService([row(1), row(3)]);
      series.findLadders.mockResolvedValue([entry(1, { ownedCount: 1 }), entry(2, { nextBookId: null }), entry(3), entry(4)]);

      const { series: shown } = await service.getYourSeries(user);

      expect(shown.map((item) => item.seriesId)).toEqual([3, 4, 2]);
    });

    it('shows the fullest series of a reader who follows none with more than one book', async () => {
      const { service, series, repository } = makeService([row(1), row(3)]);
      repository.getActiveSeriesIds.mockResolvedValue([4]);
      repository.getLargestSeriesIds.mockResolvedValue([8]);
      series.findLadders.mockResolvedValueOnce([entry(4, { ownedCount: 1 })]).mockResolvedValueOnce([entry(8)]);

      const { series: shown } = await service.getYourSeries(user);

      expect(series.findLadders.mock.calls.map((call) => call[2] as number[])).toEqual([[4], [8]]);
      expect(shown.map((item) => item.seriesId)).toEqual([8]);
    });

    it('keeps to the series that are followed, even a single one', async () => {
      const { service, series, repository } = makeService([row(1), row(3)]);
      series.findLadders.mockResolvedValue([entry(4)]);

      expect((await service.getYourSeries(user)).series).toHaveLength(1);
      expect(repository.getLargestSeriesIds).not.toHaveBeenCalled();
    });
  });

  it('shows the authors a new reader owns most of, and those alone once they have read', async () => {
    const { service, repository } = makeService([row(1)]);
    repository.getMostOwnedAuthors.mockResolvedValue([{ authorId: 9, name: 'Owned', hasPhoto: false }]);
    repository.getAuthorBooks.mockResolvedValue([{ authorId: 9, bookId: 1, workKey: 'b1', status: null }]);

    expect((await service.getYourAuthors(user)).authors.map((author) => author.name)).toEqual(['Owned']);

    const reader = makeService([row(1)]);
    reader.repository.getMostReadAuthors.mockResolvedValue([{ authorId: 2, name: 'Read', hasPhoto: false }]);
    await reader.service.getYourAuthors(user);
    expect(reader.repository.getMostOwnedAuthors).not.toHaveBeenCalled();
  });

  it('puts unread books first, counts a work once and prefers authors with a full row', async () => {
    const { service, repository } = makeService([1, 2, 3, 4, 5, 6].map((id) => row(id)));
    const books = (authorId: number, entries: Array<[number, string, ReadStatus | null]>) =>
      entries.map(([bookId, workKey, status]) => ({ authorId, bookId, workKey, status }));
    repository.getMostReadAuthors.mockResolvedValue([
      { authorId: 1, name: 'One', hasPhoto: false },
      { authorId: 2, name: 'Two', hasPhoto: true },
    ]);
    repository.getAuthorBooks.mockResolvedValue([
      ...books(1, [[1, 'g1', null]]),
      ...books(2, [
        [2, 'g2', null],
        [3, 'g2', 'read'],
        [4, 'b4', 'reading'],
        [5, 'b5', 'unread'],
        [6, 'b6', 'read'],
      ]),
    ]);

    const { authors } = await service.getYourAuthors(user);

    expect(authors.map((author) => [author.name, author.bookCount, author.unreadCount, author.imageUrl])).toEqual([
      ['Two', 4, 1, '/api/v1/authors/2/thumbnail'],
      ['One', 1, 1, null],
    ]);
    expect(authors[0]!.books.map((book) => [book.bookId, book.unread])).toEqual([
      [5, true],
      [4, false],
      [3, false],
      [6, false],
    ]);
  });
});
