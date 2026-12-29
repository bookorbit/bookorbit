import { randomUUID } from 'crypto';
import { hash } from 'bcryptjs';
import type {
  ActivityDayDetailResponse,
  ActivityCompletionSpeedResponse,
  ActivityGenreTimeResponse,
  ActivityOverviewResponse,
  FinishedBooksResponse,
  GenreHoursResponse,
  NightstandResponse,
  ReadingCalendarResponse,
  ReadingDayResponse,
  ReadingRhythmResponse,
  ReadingYearResponse,
  SessionLengthResponse,
  StoppedBooksResponse,
  UserReadingSessionTimeline,
  UserStatisticsSummary,
  WhereYouStopResponse,
} from '@bookorbit/types';
import { eq } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import { toDateKeyInTimeZone } from '../src/common/utils/timezone.utils';
import { UserStatisticsService } from '../src/modules/user-statistics/user-statistics.service';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

const TIMEOUT = 120_000;
const E2E_ROOT = `/tmp/bookorbit-my-reading-${randomUUID()}`;
const ZONE = 'America/New_York';

type Reader = { id: number; token: string };
type Book = { bookId: number; fileId: number };

/**
 * The My Reading routes against real SQL: periods cut at the reader's own midnight, the library
 * filter, and another reader's sessions, reads and shelf never counted.
 *
 * The reader is in New York, so two sessions straddle a year end there that UTC would place in the
 * neighbouring year. Most assertions read the fixed year 2025; the nightstand and the usual pace
 * read now, so the one recent session is placed relative to the clock.
 */
describe('My Reading statistics (docker e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;
  let libraryA: { libraryId: number; libraryFolderId: number };
  let libraryB: { libraryId: number; libraryFolderId: number };
  let reader: Reader;
  let stranger: Reader;
  let sequence = 0;
  const tag = randomUUID().slice(0, 8);
  const names = {
    ada: `Ada Example ${tag}`,
    ben: `Ben Example ${tag}`,
    cy: `Cy Example ${tag}`,
    alpha: `Alpha ${tag}`,
    zulu: `Zulu ${tag}`,
    kilo: `Kilo ${tag}`,
  };
  const books = {} as Record<'a1' | 'a2' | 'a3' | 'a4' | 'a5' | 'b1', Book>;

  async function createUser(username: string, libraryIds: number[], settings: Record<string, unknown>, isSuperuser = false): Promise<Reader> {
    const password = 'MyReadingStats123!';
    const [user] = await ctx.db
      .insert(schema.users)
      .values({
        username,
        name: 'My Reading',
        passwordHash: await hash(password, 4),
        isDefaultPassword: false,
        provisioningMethod: 'local',
        isSuperuser,
        settings,
      })
      .returning({ id: schema.users.id });
    for (const libraryId of libraryIds) {
      await ctx.db.insert(schema.userLibraryAccess).values({ userId: user.id, libraryId, accessLevel: 'viewer' });
    }
    const login = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(login.statusCode).toBe(200);
    return { id: user.id, token: (login.json() as { accessToken: string }).accessToken };
  }

  async function createBook(
    library: { libraryId: number; libraryFolderId: number },
    input: { title: string; format: string; author?: string; genres?: string[]; cover?: boolean },
  ): Promise<Book> {
    sequence++;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ libraryId: library.libraryId, libraryFolderId: library.libraryFolderId, folderPath: `my-reading-${sequence}` })
      .returning({ id: schema.books.id });
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId: book.id,
        libraryFolderId: library.libraryFolderId,
        absolutePath: `${E2E_ROOT}/my-reading-${sequence}.${input.format}`,
        relPath: `my-reading-${sequence}.${input.format}`,
        ino: BigInt(300_000 + sequence),
        sizeBytes: 1024,
        format: input.format,
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.update(schema.books).set({ primaryFileId: file.id }).where(eq(schema.books.id, book.id));
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title: input.title, coverSource: input.cover ? 'extracted' : null });
    if (input.author) {
      const [author] = await ctx.db
        .insert(schema.authors)
        .values({ name: input.author })
        .onConflictDoUpdate({ target: schema.authors.name, set: { name: input.author } })
        .returning({ id: schema.authors.id });
      await ctx.db.insert(schema.bookAuthors).values({ bookId: book.id, authorId: author.id, displayOrder: 0 });
    }
    for (const genreName of input.genres ?? []) {
      const [genre] = await ctx.db
        .insert(schema.genres)
        .values({ name: genreName })
        .onConflictDoUpdate({ target: schema.genres.name, set: { name: genreName } })
        .returning({ id: schema.genres.id });
      await ctx.db.insert(schema.bookGenres).values({ bookId: book.id, genreId: genre.id });
    }
    return { bookId: book.id, fileId: file.id };
  }

  async function addSession(
    userId: number,
    book: Book,
    startedAt: string | Date,
    endedAt: string | Date,
    fields: {
      source?: 'web' | 'ios' | 'koreader';
      sessionType?: string;
      endProgress?: number | null;
      progressDelta?: number | null;
      attemptId?: number;
    } = {},
  ): Promise<number> {
    const start = new Date(startedAt);
    const end = new Date(endedAt);
    const [row] = await ctx.db
      .insert(schema.readingSessions)
      .values({
        userId,
        bookId: book.bookId,
        bookFileId: book.fileId,
        sessionId: `my-reading-${randomUUID()}`,
        source: fields.source ?? 'web',
        sessionType: fields.sessionType ?? 'read',
        startedAt: start,
        endedAt: end,
        durationSeconds: Math.round((end.getTime() - start.getTime()) / 1000),
        progressDelta: fields.progressDelta ?? null,
        endProgress: fields.endProgress ?? null,
        attemptId: fields.attemptId ?? null,
      })
      .returning({ id: schema.readingSessions.id });
    return row.id;
  }

  async function addRead(
    userId: number,
    book: Book | null,
    startedOn: string | null,
    endedOn: string,
    outcome: 'completed' | 'abandoned' = 'completed',
  ) {
    const [row] = await ctx.db
      .insert(schema.readingAttempts)
      .values({
        userId,
        bookId: book?.bookId ?? null,
        startedOn,
        endedOn,
        outcome,
        origin: 'manual',
        ...(book
          ? {}
          : { bookTitleSnapshot: 'Gone Book', bookLibraryIdSnapshot: libraryA.libraryId, bookRemovedAt: new Date('2025-09-10T00:00:00Z') }),
      })
      .returning({ id: schema.readingAttempts.id });
    return row.id;
  }

  async function get<T>(who: Reader, path: string): Promise<T> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/user-statistics/${path}`,
      headers: { authorization: `Bearer ${who.token}` },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as T;
  }

  async function status(who: Reader, path: string): Promise<number> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/user-statistics/${path}`,
      headers: { authorization: `Bearer ${who.token}` },
    });
    return response.statusCode;
  }

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
    libraryA = await seedLibrary(ctx.db, { rootPath: `${E2E_ROOT}/a`, mode: 'book_per_file', watch: false });
    libraryB = await seedLibrary(ctx.db, { rootPath: `${E2E_ROOT}/b`, mode: 'book_per_file', watch: false });
    reader = await createUser(`my-reading-${tag}`, [libraryA.libraryId, libraryB.libraryId], {
      timezone: ZONE,
      dashboardConfig: { readingGoal: 2 },
    });
    stranger = await createUser(`my-reading-stranger-${tag}`, [libraryA.libraryId], { timezone: 'UTC' });

    // Zulu is on three books in scope and Alpha on two, so Night Owl counts under Zulu although Alpha sorts first.
    books.a1 = await createBook(libraryA, { title: 'Night Owl', format: 'epub', author: names.ada, genres: [names.alpha, names.zulu], cover: true });
    books.a2 = await createBook(libraryA, { title: 'Second Wind', format: 'epub', author: names.ben, genres: [names.zulu] });
    books.a3 = await createBook(libraryA, { title: 'Spoken', format: 'm4b', author: names.cy, genres: [names.alpha] });
    books.a4 = await createBook(libraryA, { title: 'Untouched', format: 'epub', genres: [names.zulu] });
    books.a5 = await createBook(libraryA, { title: 'Recent', format: 'epub' });
    books.b1 = await createBook(libraryB, { title: 'Other Shelf', format: 'epub', author: names.ada, genres: [names.kilo] });

    const a1Read = await addRead(reader.id, books.a1, '2025-03-01', '2025-03-10');
    const a3Read = await addRead(reader.id, books.a3, null, '2025-07-04');
    await addRead(reader.id, books.b1, '2025-07-20', '2025-08-01');
    await addRead(reader.id, null, '2025-09-01', '2025-09-09');
    await addRead(reader.id, books.a2, '2025-10-01', '2025-10-10', 'abandoned');
    await addRead(reader.id, books.a2, '2024-12-01', '2024-12-31');
    await addRead(stranger.id, books.a1, '2025-05-01', '2025-05-05');

    // 23:30 to 00:30 in New York over New Year: half in 2024, half in 2025, all of it 2025 in UTC.
    await addSession(reader.id, books.a1, '2025-01-01T04:30:00Z', '2025-01-01T05:30:00Z', { endProgress: 10 });
    await addSession(reader.id, books.a1, '2025-03-10T14:00:00Z', '2025-03-10T15:00:00Z', {
      source: 'koreader',
      endProgress: 60,
      progressDelta: 30,
      attemptId: a1Read,
    });
    await addSession(reader.id, books.a2, '2025-06-01T00:30:00Z', '2025-06-01T01:00:00Z', { endProgress: 20 });
    await addSession(reader.id, books.a3, '2025-07-04T16:00:00Z', '2025-07-04T18:00:00Z', {
      source: 'ios',
      sessionType: 'listen',
      endProgress: 99.5,
      attemptId: a3Read,
    });
    await addSession(reader.id, books.b1, '2025-08-01T12:00:00Z', '2025-08-01T12:20:00Z', { endProgress: 80 });
    // 22:00 on New Year's Eve in New York, already 2026 in UTC.
    await addSession(reader.id, books.a2, '2026-01-01T03:00:00Z', '2026-01-01T04:00:00Z', { endProgress: 40 });
    const recentStart = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await addSession(reader.id, books.a5, recentStart, new Date(recentStart.getTime() + 600_000), { progressDelta: 10 });

    await addSession(stranger.id, books.a1, '2025-03-10T16:00:00Z', '2025-03-10T18:00:00Z', { endProgress: 100, progressDelta: 1 });

    await ctx.db.insert(schema.readingProgress).values({
      userId: reader.id,
      bookFileId: books.a2.fileId,
      percentage: 40,
      lastReadAt: new Date('2026-01-01T03:30:00Z'),
    });
    await ctx.db.insert(schema.userBookStatus).values([
      { userId: reader.id, bookId: books.a1.bookId, status: 'read', source: 'manual' },
      { userId: reader.id, bookId: books.a2.bookId, status: 'reading', source: 'manual' },
      { userId: reader.id, bookId: books.a4.bookId, status: 'reading', source: 'manual' },
      { userId: reader.id, bookId: books.b1.bookId, status: 'rereading', source: 'manual', startedAt: new Date('2025-07-15T00:00:00Z') },
      { userId: stranger.id, bookId: books.a3.bookId, status: 'reading', source: 'manual' },
    ]);

    await ctx.app.get(UserStatisticsService).rebuildDailyStatsForUser(reader.id, ZONE);
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  it('cuts a year at midnight in the reader zone and agrees with the calendar', async () => {
    const year = await get<ReadingYearResponse>(reader, 'reading-year?period=2025');
    const calendar = await get<ReadingCalendarResponse>(reader, 'reading-calendar?period=2025');

    expect(year).toMatchObject({
      period: {
        key: '2025',
        startDay: '2025-01-01',
        endDay: '2025-12-31',
        previousStartDay: '2024-01-01',
        previousEndDay: '2024-12-31',
        timezone: ZONE,
      },
      totalSeconds: 1800 + 3600 + 1800 + 7200 + 1200 + 3600,
      previousTotalSeconds: 1800,
      finishedCount: 4,
      goalBooks: 2,
      goalReachedOn: '2025-07-04',
      currentStreak: 1,
      longestStreak: 2,
      longestStreakEnd: '2025-01-01',
      daysRead: 6,
      daysElapsed: 365,
    });
    expect(year.availableYears[0]).toBe(Number(year.period.today.slice(0, 4)));
    expect(year.availableYears).toEqual(expect.arrayContaining([2025, 2024]));
    expect(year.availableYears).toEqual([...year.availableYears].sort((a, b) => b - a));

    expect(calendar.days.reduce((sum, day) => sum + day.readingSeconds + day.listeningSeconds, 0)).toBe(year.totalSeconds);
    expect(calendar.days.map((day) => day.day)).toEqual(['2025-01-01', '2025-03-10', '2025-05-31', '2025-07-04', '2025-08-01', '2025-12-31']);
    expect(calendar.days[0]).toEqual({ day: '2025-01-01', readingSeconds: 1800, listeningSeconds: 0, sessionsCount: 1 });
    expect(calendar.parts).toEqual(
      expect.arrayContaining([
        { day: '2025-03-10', device: 'koreader', medium: 'reading', format: 'epub', seconds: 3600 },
        { day: '2025-07-04', device: 'ios', medium: 'listening', format: 'm4b', seconds: 7200 },
      ]),
    );
    expect(calendar.parts.reduce((sum, part) => sum + part.seconds, 0)).toBe(year.totalSeconds);
  });

  it('resolves the rolling period in the reader zone and refuses periods it cannot show', async () => {
    const today = toDateKeyInTimeZone(new Date(), ZONE);
    const rolling = await get<ReadingYearResponse>(reader, 'reading-year?period=last-12-months');

    expect(rolling.period).toMatchObject({ key: 'last-12-months', endDay: today, today, timezone: ZONE });
    expect(rolling.daysElapsed).toBe(365);
    expect(await status(reader, `reading-year?period=${Number(today.slice(0, 4)) + 1}`)).toBe(400);
    expect(await status(reader, 'reading-year?period=1969')).toBe(400);
    expect(await status(reader, 'reading-calendar?period=2025-01')).toBe(400);
    expect(await status(reader, 'where-you-stop/books?period=2025')).toBe(400);
    expect(await status(reader, 'reading-day/2025-13-01')).toBe(400);
  });

  it('narrows every answer to the requested library, keeping finished reads of removed books', async () => {
    const only = `libraryIds=${libraryA.libraryId}`;
    const year = await get<ReadingYearResponse>(reader, `reading-year?period=2025&${only}`);
    const finished = await get<FinishedBooksResponse>(reader, `finished-books?period=2025&${only}`);
    const stopped = await get<StoppedBooksResponse>(reader, `where-you-stop/books?period=2025&stage=after-75&${only}`);
    const nightstand = await get<NightstandResponse>(reader, `nightstand?${only}`);
    const genres = await get<GenreHoursResponse>(reader, `genre-hours?period=2025&${only}`);

    expect(year).toMatchObject({ totalSeconds: 19_200 - 1200, finishedCount: 3, goalReachedOn: '2025-07-04' });
    expect(finished.books.map((read) => read.title)).toEqual(['Gone Book', 'Spoken', 'Night Owl']);
    expect(stopped).toEqual({ stage: 'after-75', medium: 'all', total: 0, books: [] });
    expect(nightstand.total).toBe(2);
    expect(nightstand.books.map((book) => book.title)).toEqual(['Untouched', 'Second Wind']);
    expect(genres.totalSeconds).toBe(17_400 - 1200);
    expect(genres.genres.map((genre) => genre.name)).toEqual([names.zulu, names.alpha]);
  });

  it('lists the finished reads of the period newest first with every month of all time', async () => {
    const finished = await get<FinishedBooksResponse>(reader, 'finished-books?period=2025');

    expect(finished.goalBooks).toBe(2);
    expect(finished.truncated).toBe(false);
    expect(finished.books).toEqual([
      { bookId: null, title: 'Gone Book', hasCover: false, coverVersion: null, startedOn: '2025-09-01', endedOn: '2025-09-09', listened: false },
      expect.objectContaining({ bookId: books.b1.bookId, title: 'Other Shelf', endedOn: '2025-08-01', listened: false }),
      expect.objectContaining({ bookId: books.a3.bookId, title: 'Spoken', startedOn: null, endedOn: '2025-07-04', listened: true }),
      expect.objectContaining({ bookId: books.a1.bookId, title: 'Night Owl', hasCover: true, coverVersion: expect.any(String), listened: false }),
    ]);
    expect(finished.months).toEqual([
      { year: 2024, month: 12, count: 1 },
      { year: 2025, month: 3, count: 1 },
      { year: 2025, month: 7, count: 1 },
      { year: 2025, month: 8, count: 1 },
      { year: 2025, month: 9, count: 1 },
    ]);
  });

  it('places rhythm and sittings by their local start', async () => {
    const rhythm = await get<ReadingRhythmResponse>(reader, 'reading-rhythm?period=2025');
    const lengths = await get<SessionLengthResponse>(reader, 'session-length?period=2025');

    expect(rhythm.cells).toEqual([
      { dayOfWeek: 1, hour: 10, readingSeconds: 3600, listeningSeconds: 0, sessionsCount: 1 },
      { dayOfWeek: 3, hour: 22, readingSeconds: 3600, listeningSeconds: 0, sessionsCount: 1 },
      { dayOfWeek: 5, hour: 8, readingSeconds: 1200, listeningSeconds: 0, sessionsCount: 1 },
      { dayOfWeek: 5, hour: 12, readingSeconds: 0, listeningSeconds: 7200, sessionsCount: 1 },
      { dayOfWeek: 6, hour: 20, readingSeconds: 1800, listeningSeconds: 0, sessionsCount: 1 },
    ]);
    expect(lengths.typicalSeconds).toBe(3600);
    expect(lengths.buckets).toEqual([
      { bucket: 'short', sessionsCount: 0, totalSeconds: 0 },
      { bucket: 'medium', sessionsCount: 1, totalSeconds: 1200 },
      { bucket: 'long', sessionsCount: 1, totalSeconds: 1800 },
      { bucket: 'extended', sessionsCount: 3, totalSeconds: 14_400 },
    ]);
    expect(lengths.weeks).toHaveLength(53);
    expect(lengths.weeks[0]!.weekStart).toBe('2024-12-30');
    expect(lengths.weeks.at(-1)).toEqual({ weekStart: '2025-12-29', sessionsCount: 1, totalSeconds: 3600, typicalSeconds: 3600 });
  });

  it('shows one local day with its share of a session across midnight', async () => {
    const day = await get<ReadingDayResponse>(reader, 'reading-day/2025-01-01');

    expect(day).toMatchObject({ day: '2025-01-01', timezone: ZONE, readingSeconds: 1800, listeningSeconds: 0, sessionsCount: 1 });
    expect(day.sessions).toEqual([
      expect.objectContaining({
        bookId: books.a1.bookId,
        bookTitle: 'Night Owl',
        device: 'web',
        medium: 'reading',
        format: 'epub',
        secondsOnDay: 1800,
      }),
    ]);
    expect((await get<ReadingDayResponse>(stranger, 'reading-day/2025-01-01')).sessions).toEqual([]);
  });

  it('counts each book once under its most common genre and first author', async () => {
    const hours = await get<GenreHoursResponse>(reader, 'genre-hours?period=2025');

    expect(hours.totalSeconds).toBe(17_400);
    expect(hours.moreGenresCount).toBe(0);
    expect(hours.genres).toEqual([
      {
        name: names.zulu,
        seconds: 9000,
        moreAuthorsCount: 0,
        moreAuthorsSeconds: 0,
        authors: [
          { name: names.ben, seconds: 5400, books: [{ bookId: books.a2.bookId, title: 'Second Wind', seconds: 5400 }] },
          { name: names.ada, seconds: 3600, books: [{ bookId: books.a1.bookId, title: 'Night Owl', seconds: 3600 }] },
        ],
      },
      {
        name: names.alpha,
        seconds: 7200,
        moreAuthorsCount: 0,
        moreAuthorsSeconds: 0,
        authors: [{ name: names.cy, seconds: 7200, books: [{ bookId: books.a3.bookId, title: 'Spoken', seconds: 7200 }] }],
      },
      {
        name: names.kilo,
        seconds: 1200,
        moreAuthorsCount: 0,
        moreAuthorsSeconds: 0,
        authors: [{ name: names.ada, seconds: 1200, books: [{ bookId: books.b1.bookId, title: 'Other Shelf', seconds: 1200 }] }],
      },
    ]);
  });

  it('funnels where books stopped against the year before, and lists each band', async () => {
    const stops = await get<WhereYouStopResponse>(reader, 'where-you-stop?period=2025');

    expect(stops.current).toEqual({
      all: { started: 4, reached25: 4, reached50: 3, reached75: 2, finished: 1 },
      reading: { started: 3, reached25: 3, reached50: 2, reached75: 1, finished: 0 },
      listening: { started: 1, reached25: 1, reached50: 1, reached75: 1, finished: 1 },
    });
    expect(stops.previous.all).toEqual({ started: 1, reached25: 0, reached50: 0, reached75: 0, finished: 0 });

    const band = (stage: string, medium = 'all') =>
      get<StoppedBooksResponse>(reader, `where-you-stop/books?period=2025&stage=${stage}&medium=${medium}`).then((answer) =>
        answer.books.map((book) => [book.title, book.progress]),
      );
    expect(await band('before-25')).toEqual([]);
    expect(await band('25-to-50')).toEqual([['Second Wind', 40]]);
    expect(await band('50-to-75')).toEqual([['Night Owl', 60]]);
    expect(await band('after-75')).toEqual([['Other Shelf', 80]]);
    expect(await band('after-75', 'listening')).toEqual([]);
  });

  it('keeps the nightstand to books in progress, most recently read first, with time left', async () => {
    const nightstand = await get<NightstandResponse>(reader, 'nightstand?period=2025');
    const [untouched, secondWind, otherShelf] = nightstand.books;

    expect(nightstand.total).toBe(3);
    expect(nightstand.books.map((book) => book.title)).toEqual(['Untouched', 'Second Wind', 'Other Shelf']);
    expect(Date.now() - Date.parse(untouched!.lastReadAt)).toBeLessThan(10 * 60 * 1000);
    expect(untouched).toMatchObject({ percentage: 0, medium: 'reading', stalled: false, timeLeftSeconds: 6000, authors: [] });
    // 5,400 seconds for 40% is 135 seconds a percent, for the 60% left.
    expect(secondWind).toMatchObject({
      percentage: 40,
      lastReadAt: '2026-01-01T04:00:00.000Z',
      medium: 'reading',
      stalled: true,
      timeLeftSeconds: 8100,
      authors: [names.ben],
    });
    // Twenty minutes since the reread began is too little, so the recent 60 seconds a percent applies.
    expect(otherShelf).toMatchObject({ percentage: 0, medium: 'reading', stalled: true, timeLeftSeconds: 6000 });
  });

  it('never counts the sessions, reads or shelf of another reader', async () => {
    const year = await get<ReadingYearResponse>(stranger, 'reading-year?period=2025');
    const nightstand = await get<NightstandResponse>(stranger, 'nightstand');
    const finished = await get<FinishedBooksResponse>(stranger, 'finished-books?period=2025');
    const stops = await get<WhereYouStopResponse>(stranger, 'where-you-stop?period=2025');

    expect(year).toMatchObject({ totalSeconds: 7200, previousTotalSeconds: 0, finishedCount: 1, goalBooks: null, daysRead: 1 });
    expect(nightstand.total).toBe(1);
    expect(nightstand.books.map((book) => book.title)).toEqual(['Spoken']);
    expect(finished.books.map((read) => read.title)).toEqual(['Night Owl']);
    expect(finished.months).toEqual([{ year: 2025, month: 5, count: 1 }]);
    expect(stops.current.all).toEqual({ started: 1, reached25: 1, reached50: 1, reached75: 1, finished: 1 });
  });

  /**
   * An account whose admin blocks books by genre or tag, beside one without rules and a superuser
   * whose leftover rules do not count, all three with the same reading. The restricted account asks
   * for every answer once before its rules are set, so an answer cached then must not be served after.
   */
  describe('content filters', () => {
    const DAY = '2025-04-02';
    const SHOWN = 'Shown Tale';
    const BLOCKED_BY_GENRE = 'Genre Blocked Tale';
    const BLOCKED_BY_TAG = 'Tag Blocked Tale';
    const ALL = [SHOWN, BLOCKED_BY_GENRE, BLOCKED_BY_TAG].sort();
    const labels = { shared: `Shared ${tag}`, barred: `Barred ${tag}`, mature: `Mature ${tag}`, author: `Barred Author ${tag}` };
    const bookIds = {} as Record<'shown' | 'byGenre' | 'byTag', number>;
    const accounts = {} as Record<'restricted' | 'open' | 'superuser', Reader>;
    const sessionIds = {} as Record<keyof typeof accounts, Record<'shown' | 'byGenre' | 'byTag', number>>;

    const sorted = (titles: Array<string | null>) => titles.map(String).sort();
    const namingRoutes: Array<{ route: string; path: string; titles: (body: unknown) => string[] }> = [
      {
        route: 'activity-days/:day',
        path: `activity-days/${DAY}`,
        titles: (body) => sorted((body as ActivityDayDetailResponse).sessions.map((item) => item.bookTitle)),
      },
      {
        route: 'activity-details/genre-time',
        path: 'activity-details/genre-time',
        titles: (body) =>
          sorted([
            ...new Set(
              (body as ActivityGenreTimeResponse).genres.flatMap((genre) =>
                genre.authors.flatMap((author) => author.books.map((book) => book.title)),
              ),
            ),
          ]),
      },
      {
        route: 'session-timeline',
        path: 'session-timeline?year=2025&week=14',
        titles: (body) => sorted((body as UserReadingSessionTimeline).items.map((item) => item.bookTitle)),
      },
      {
        route: 'reading-day/:day',
        path: `reading-day/${DAY}`,
        titles: (body) => sorted((body as ReadingDayResponse).sessions.map((item) => item.bookTitle)),
      },
      { route: 'nightstand', path: 'nightstand', titles: (body) => sorted((body as NightstandResponse).books.map((book) => book.title)) },
      {
        route: 'finished-books',
        path: 'finished-books?period=2025',
        titles: (body) => sorted((body as FinishedBooksResponse).books.map((book) => book.title)),
      },
      {
        route: 'genre-hours',
        path: 'genre-hours?period=2025',
        titles: (body) =>
          sorted((body as GenreHoursResponse).genres.flatMap((genre) => genre.authors.flatMap((author) => author.books.map((book) => book.title)))),
      },
      {
        route: 'where-you-stop/books',
        path: 'where-you-stop/books?period=2025&stage=25-to-50',
        titles: (body) => sorted((body as StoppedBooksResponse).books.map((book) => book.title)),
      },
    ];
    const beforeRules = new Map<string, string[]>();
    const aprilReads = (months: Array<{ year: number; month: number; count: number }>) =>
      months.find((item) => item.year === 2025 && item.month === 4)?.count ?? 0;
    const finishedCounts: Array<{ count: string; path: string; of: (body: unknown) => number }> = [
      { count: 'reading-year finishedCount', path: 'reading-year?period=2025', of: (body) => (body as ReadingYearResponse).finishedCount },
      { count: 'finished-books months', path: 'finished-books?period=2025', of: (body) => aprilReads((body as FinishedBooksResponse).months) },
      {
        count: 'where-you-stop started',
        path: 'where-you-stop?period=last-12-months',
        of: (body) => (body as WhereYouStopResponse).current.all.started,
      },
      {
        count: 'where-you-stop finished',
        path: 'where-you-stop?period=last-12-months',
        of: (body) => (body as WhereYouStopResponse).current.all.finished,
      },
      {
        count: 'activity-overview completion months',
        path: 'activity-overview',
        of: (body) => aprilReads((body as ActivityOverviewResponse).completion.months),
      },
      {
        count: 'activity-overview funnel',
        path: 'activity-overview',
        of: (body) => (body as ActivityOverviewResponse).completion.funnel.current.completed,
      },
      { count: 'activity-overview goal', path: 'activity-overview', of: (body) => (body as ActivityOverviewResponse).goal.completedBooks },
      {
        count: 'activity-details/completion-speed',
        path: 'activity-details/completion-speed',
        of: (body) => (body as ActivityCompletionSpeedResponse).sampleCount,
      },
      { count: 'summary', path: 'summary', of: (body) => (body as UserStatisticsSummary).trackedBooks },
    ];

    beforeAll(async () => {
      const library = await seedLibrary(ctx.db, { rootPath: `${E2E_ROOT}/c`, mode: 'book_per_file', watch: false });
      const shown = await createBook(library, { title: SHOWN, format: 'epub', author: names.ada, genres: [labels.shared], cover: true });
      const byGenre = await createBook(library, {
        title: BLOCKED_BY_GENRE,
        format: 'epub',
        author: labels.author,
        genres: [labels.shared, labels.barred],
        cover: true,
      });
      const byTag = await createBook(library, { title: BLOCKED_BY_TAG, format: 'epub', author: labels.author, genres: [labels.shared], cover: true });
      Object.assign(bookIds, { shown: shown.bookId, byGenre: byGenre.bookId, byTag: byTag.bookId });
      const [mature] = await ctx.db.insert(schema.tags).values({ name: labels.mature }).returning({ id: schema.tags.id });
      await ctx.db.insert(schema.bookTags).values({ bookId: byTag.bookId, tagId: mature.id });
      const [barred] = await ctx.db.select({ id: schema.genres.id }).from(schema.genres).where(eq(schema.genres.name, labels.barred));

      const settings = { timezone: 'UTC', dashboardConfig: { readingGoal: 3 } };
      accounts.restricted = await createUser(`my-reading-restricted-${tag}`, [library.libraryId], settings);
      accounts.open = await createUser(`my-reading-open-${tag}`, [library.libraryId], settings);
      accounts.superuser = await createUser(`my-reading-superuser-${tag}`, [], settings, true);
      await ctx.db.insert(schema.userContentFilterGenres).values({ userId: accounts.superuser.id, filterType: 'exclude', genreId: barred.id });

      const recent = Date.now() - 3 * 60 * 60 * 1000;
      for (const [name, account] of Object.entries(accounts) as Array<[keyof typeof accounts, Reader]>) {
        const ids = {} as Record<'shown' | 'byGenre' | 'byTag', number>;
        for (const [index, [key, book]] of Object.entries({ shown, byGenre, byTag }).entries()) {
          ids[key as keyof typeof ids] = await addSession(account.id, book, `${DAY}T1${index}:00:00Z`, `${DAY}T1${index}:30:00Z`, {
            endProgress: 30 + index,
          });
          await addSession(account.id, book, new Date(recent + index * 600_000), new Date(recent + index * 600_000 + 300_000), {
            endProgress: 100,
          });
          await addRead(account.id, book, null, `2025-04-1${index}`);
          await addRead(account.id, book, null, toDateKeyInTimeZone(new Date(), 'UTC'));
          await ctx.db.insert(schema.userBookStatus).values({ userId: account.id, bookId: book.bookId, status: 'reading', source: 'manual' });
        }
        sessionIds[name] = ids;
      }

      for (const { route, path, titles } of namingRoutes) beforeRules.set(route, titles(await get(accounts.restricted, path)));
      for (const { count, path, of } of finishedCounts) expect(of(await get(accounts.restricted, path)), count).toBe(3);
      const saved = await ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/users/${accounts.restricted.id}/content-filters`,
        headers: { authorization: `Bearer ${ctx.adminToken}` },
        payload: { excludeGenreIds: [barred.id], excludeTagIds: [mature.id] },
      });
      expect(saved.statusCode, saved.body).toBe(204);
    });

    it.each(namingRoutes)('$route leaves out the books the account may not see', async ({ route, path, titles }) => {
      expect(beforeRules.get(route)).toEqual(ALL);

      const body = await get(accounts.restricted, path);
      expect(titles(body)).toEqual([SHOWN]);
      const text = JSON.stringify(body);
      expect(text).not.toContain('Blocked Tale');
      expect(text).not.toContain(labels.author);
      expect(text).not.toContain(labels.barred);
      expect(text).not.toMatch(new RegExp(`"bookId":(${bookIds.byGenre}|${bookIds.byTag})\\b`));
    });

    it.each(namingRoutes)('$route stays whole for an account without rules and for a superuser', async ({ path, titles }) => {
      expect(titles(await get(accounts.open, path))).toEqual(ALL);
      expect(titles(await get(accounts.superuser, path))).toEqual(ALL);
    });

    it('counts only the listed books where a count or a time describes the list', async () => {
      const nightstand = await get<NightstandResponse>(accounts.restricted, 'nightstand');
      const stopped = await get<StoppedBooksResponse>(accounts.restricted, 'where-you-stop/books?period=2025&stage=25-to-50');
      const hours = await get<GenreHoursResponse>(accounts.restricted, 'genre-hours?period=2025');
      const genreTime = await get<ActivityGenreTimeResponse>(accounts.restricted, 'activity-details/genre-time');

      expect(nightstand.total).toBe(1);
      expect(stopped.total).toBe(1);
      expect(hours.totalSeconds).toBe(1800);
      expect(hours.genres).toEqual([expect.objectContaining({ name: labels.shared, seconds: 1800, moreAuthorsCount: 0 })]);
      expect(genreTime.totalSeconds).toBe(300);
      expect(genreTime.genres.map((genre) => genre.genre)).toEqual([labels.shared]);
    });

    it.each(finishedCounts)('$count counts only the books the account may see', async ({ path, of }) => {
      expect(of(await get(accounts.restricted, path))).toBe(1);
      expect(of(await get(accounts.open, path))).toBe(3);
      expect(of(await get(accounts.superuser, path))).toBe(3);
    });

    it('reaches the goal on the same finished books as the Home goal tile', async () => {
      const goalTile = async (who: Reader) => {
        const response = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/dashboard/widgets/reading-goal',
          headers: { authorization: `Bearer ${who.token}` },
        });
        expect(response.statusCode, response.body).toBe(200);
        return (response.json() as { completedBooks: number }).completedBooks;
      };

      for (const who of [accounts.restricted, accounts.open]) {
        expect((await get<ActivityOverviewResponse>(who, 'activity-overview')).goal.completedBooks).toBe(await goalTile(who));
      }
      expect((await get<ReadingYearResponse>(accounts.restricted, 'reading-year?period=2025')).goalReachedOn).toBeNull();
      expect((await get<ReadingYearResponse>(accounts.open, 'reading-year?period=2025')).goalReachedOn).toBe('2025-04-12');
    });

    it('keeps the totals of time, days and sessions whole', async () => {
      const day = await get<ReadingDayResponse>(accounts.restricted, `reading-day/${DAY}`);
      const activityDay = await get<ActivityDayDetailResponse>(accounts.restricted, `activity-days/${DAY}`);
      expect(day).toMatchObject({ readingSeconds: 5400, listeningSeconds: 0, sessionsCount: 3 });
      expect(activityDay.totals).toMatchObject({ totalSeconds: 5400, sessionsCount: 3 });

      const finishedOnly = { finishedCount: 0, goalReachedOn: null };
      const year = async (who: Reader) => ({ ...(await get<ReadingYearResponse>(who, 'reading-year?period=2025')), ...finishedOnly });
      expect(await year(accounts.restricted)).toEqual(await year(accounts.open));
      for (const path of ['reading-calendar?period=2025', 'reading-rhythm?period=2025', 'session-length?period=2025', 'activity-calendar/2025']) {
        expect(await get(accounts.restricted, path), path).toEqual(await get(accounts.open, path));
      }
      const [restricted, open] = await Promise.all(
        [accounts.restricted, accounts.open].map((who) => get<ActivityOverviewResponse>(who, 'activity-overview')),
      );
      expect(restricted!.dailyActivity).toEqual(open!.dailyActivity);
      expect(restricted!.rhythm).toEqual(open!.rhythm);
      expect(restricted!.pace).toEqual(open!.pace);
    });

    it('PATCH session-timeline/:sessionId neither moves nor names a session of a blocked book', async () => {
      const move = (who: Reader, sessionId: number, hour: number) =>
        ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/user-statistics/session-timeline/${sessionId}`,
          headers: { authorization: `Bearer ${who.token}` },
          payload: { startedAt: `${DAY}T${hour}:00:00.000Z`, endedAt: `${DAY}T${hour}:30:00.000Z` },
        });

      const refused = await move(accounts.restricted, sessionIds.restricted.byGenre, 11);
      expect(refused.statusCode, refused.body).toBe(404);
      expect(refused.body).not.toContain('Blocked Tale');
      expect((await move(accounts.restricted, sessionIds.restricted.byTag, 12)).statusCode).toBe(404);

      expect((await move(accounts.restricted, sessionIds.restricted.shown, 10)).json()).toMatchObject({ bookTitle: SHOWN });
      expect((await move(accounts.open, sessionIds.open.byGenre, 11)).json()).toMatchObject({ bookTitle: BLOCKED_BY_GENRE });
      expect((await move(accounts.superuser, sessionIds.superuser.byGenre, 11)).json()).toMatchObject({ bookTitle: BLOCKED_BY_GENRE });
    });
  });
});
