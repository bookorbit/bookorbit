import { randomUUID } from 'crypto';
import { hash } from 'bcryptjs';
import type {
  ReadingTimelineCalendar,
  ReadingTimelineDay,
  ReadingTimelineDayResponse,
  ReadingTimelineDaysPage,
  ReadingTimelineOrder,
} from '@bookorbit/types';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { PUBLIC_DEMO_BROWSE_ROUTES } from '../src/common/guards/public-demo.guard';
import { addDateKeyDays, aggregateReadingSessionDailyStats } from '../src/common/utils/reading-daily-stats.utils';
import * as schema from '../src/db/schema';
import { BookRepository } from '../src/modules/book/book.repository';
import { UserStatisticsService } from '../src/modules/user-statistics/user-statistics.service';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

const TIMEOUT = 120_000;
const E2E_ROOT = `/tmp/bookorbit-timeline-${randomUUID()}`;
const ZONE = 'America/New_York';
const ORDERS: ReadingTimelineOrder[] = ['newest', 'oldest'];

type Reader = { id: number; token: string };
type Library = { libraryId: number; libraryFolderId: number };
type Book = { bookId: number; fileId: number };

/**
 * The Timeline routes against real SQL. The calendar and the pages come from different queries, so most
 * checks walk every page and hold it against the calendar: the same days, the same totals, none twice.
 *
 * The reader is in New York in March 2025, across the change to summer time on the 9th.
 */
describe('Reading timeline (docker e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;
  let libraryA: Library;
  let libraryB: Library;
  let closedLibrary: Library;
  let reader: Reader;
  let stranger: Reader;
  let sequence = 0;
  const tag = randomUUID().slice(0, 8);
  const books = {} as Record<'owl' | 'owlAudio' | 'tide' | 'gone' | 'moved' | 'closed', Book>;

  async function createUser(name: string, libraries: Library[], settings: Record<string, unknown>): Promise<Reader> {
    const username = `timeline-${name}-${tag}`;
    const password = 'ReadingTimeline123!';
    const [user] = await ctx.db
      .insert(schema.users)
      .values({
        username,
        name: 'Timeline Reader',
        passwordHash: await hash(password, 4),
        isDefaultPassword: false,
        provisioningMethod: 'local',
        settings,
      })
      .returning({ id: schema.users.id });
    for (const { libraryId } of libraries) {
      await ctx.db.insert(schema.userLibraryAccess).values({ userId: user.id, libraryId, accessLevel: 'viewer' });
    }
    const login = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(login.statusCode).toBe(200);
    return { id: user.id, token: (login.json() as { accessToken: string }).accessToken };
  }

  async function createBook(library: Library, title: string, format: string, author: string, genre?: string): Promise<Book> {
    sequence++;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ libraryId: library.libraryId, libraryFolderId: library.libraryFolderId, folderPath: `timeline-${sequence}` })
      .returning({ id: schema.books.id });
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId: book.id,
        libraryFolderId: library.libraryFolderId,
        absolutePath: `${E2E_ROOT}/timeline-${sequence}.${format}`,
        relPath: `timeline-${sequence}.${format}`,
        ino: BigInt(400_000 + sequence),
        sizeBytes: 1024,
        format,
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.update(schema.books).set({ primaryFileId: file.id }).where(eq(schema.books.id, book.id));
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title, pageCount: 320, coverSource: 'extracted' });
    const [writer] = await ctx.db
      .insert(schema.authors)
      .values({ name: author })
      .onConflictDoUpdate({ target: schema.authors.name, set: { name: author } })
      .returning({ id: schema.authors.id });
    await ctx.db.insert(schema.bookAuthors).values({ bookId: book.id, authorId: writer.id, displayOrder: 0 });
    if (genre) {
      const [row] = await ctx.db.insert(schema.genres).values({ name: genre }).returning({ id: schema.genres.id });
      await ctx.db.insert(schema.bookGenres).values({ bookId: book.id, genreId: row.id });
    }
    return { bookId: book.id, fileId: file.id };
  }

  async function addSession(
    who: Reader,
    book: Book,
    startedAt: string,
    seconds: number,
    fields: Partial<typeof schema.readingSessions.$inferInsert> = {},
  ): Promise<number> {
    const start = new Date(startedAt);
    const [row] = await ctx.db
      .insert(schema.readingSessions)
      .values({
        userId: who.id,
        bookId: book.bookId,
        bookFileId: book.fileId,
        sessionId: `timeline-${randomUUID()}`,
        source: 'web',
        startedAt: start,
        endedAt: new Date(start.getTime() + seconds * 1000),
        durationSeconds: seconds,
        ...fields,
      })
      .returning({ id: schema.readingSessions.id });
    return row.id;
  }

  async function addRead(who: Reader, book: Book, fields: Partial<typeof schema.readingAttempts.$inferInsert>): Promise<number> {
    const [row] = await ctx.db
      .insert(schema.readingAttempts)
      .values({ userId: who.id, bookId: book.bookId, origin: 'manual', ...fields })
      .returning({ id: schema.readingAttempts.id });
    return row.id;
  }

  async function addHighlight(
    who: Reader,
    book: Book,
    text: string,
    createdAt: string,
    fields: Partial<typeof schema.annotations.$inferInsert> = {},
  ) {
    await ctx.db.insert(schema.annotations).values({ userId: who.id, bookId: book.bookId, text, createdAt: new Date(createdAt), ...fields });
  }

  async function addJournal(who: Reader, book: Book, body: string, createdAt: string, deletedAt: Date | null = null) {
    await ctx.db
      .insert(schema.bookJournalEntries)
      .values({ clientId: randomUUID(), userId: who.id, bookId: book.bookId, body, createdAt: new Date(createdAt), deletedAt });
  }

  async function request(who: Reader | null, path: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/v1/reading-timeline/${path}`,
      headers: who ? { authorization: `Bearer ${who.token}` } : {},
    });
  }

  async function get<T>(who: Reader, path: string): Promise<T> {
    const response = await request(who, path);
    expect(response.statusCode, `${path}: ${response.body}`).toBe(200);
    return response.json() as T;
  }

  const calendarOf = (who: Reader, filter = '') => get<ReadingTimelineCalendar>(who, `calendar?${filter}`);
  const dayOf = async (who: Reader, day: string, filter = '') => (await get<ReadingTimelineDayResponse>(who, `days/${day}?${filter}`)).day;

  /** Every page, in the order it was asked for. */
  async function walk(who: Reader, filter: string, order: ReadingTimelineOrder, limit: number): Promise<ReadingTimelineDaysPage[]> {
    const pages: ReadingTimelineDaysPage[] = [];
    let cursor: string | null = null;
    do {
      const page: ReadingTimelineDaysPage = await get(who, `days?${filter}&order=${order}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor && pages.length < 100);
    expect(cursor).toBeNull();
    return pages;
  }

  const totals = (days: { day: string; seconds: number; listeningSeconds: number }[]) =>
    days.map(({ day, seconds, listeningSeconds }) => ({ day, seconds, listeningSeconds }));

  /** The pages hold exactly the calendar's days, once each and in order, and `days/:day` agrees with them. */
  async function expectPagesToMatchCalendar(who: Reader, filter = '', limits = [1, 2, 31]): Promise<ReadingTimelineDay[]> {
    const calendar = await calendarOf(who, filter);
    let newest: ReadingTimelineDay[] = [];
    for (const order of ORDERS) {
      for (const limit of limits) {
        const pages = await walk(who, filter, order, limit);
        const days = pages.flatMap((page) => page.days);
        const expected = order === 'newest' ? calendar.days.toReversed() : calendar.days;
        expect(totals(days), `${filter} ${order} by ${limit}`).toEqual(totals(expected));
        for (const page of pages) {
          const named = new Set(page.books.map((book) => book.id));
          for (const day of page.days) for (const sitting of day.sittings) expect(named.has(sitting.bookId)).toBe(true);
        }
        if (order === 'newest') newest = days;
      }
    }
    for (const day of newest) expect(await dayOf(who, day.day, filter), `${filter} ${day.day}`).toEqual(day);
    return newest;
  }

  const secondsByDay = (calendar: ReadingTimelineCalendar) => Object.fromEntries(calendar.days.map((day) => [day.day, day.seconds]));

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
    libraryA = await seedLibrary(ctx.db, { rootPath: `${E2E_ROOT}/a`, mode: 'book_per_file', watch: false, name: `Shelf A ${tag}` });
    libraryB = await seedLibrary(ctx.db, { rootPath: `${E2E_ROOT}/b`, mode: 'book_per_file', watch: false });
    closedLibrary = await seedLibrary(ctx.db, { rootPath: `${E2E_ROOT}/c`, mode: 'book_per_file', watch: false });
    reader = await createUser('reader', [libraryA, libraryB], { timezone: ZONE });
    stranger = await createUser('stranger', [libraryA, libraryB], { timezone: 'Asia/Tokyo' });

    books.owl = await createBook(libraryA, 'Night Owl', 'epub', `Ada Example ${tag}`);
    books.owlAudio = await createBook(libraryB, 'Night Owl (Unabridged)', 'm4b', `Ada Example ${tag}`);
    books.tide = await createBook(libraryB, 'Low Tide 100%', 'epub', `Ben Example ${tag}`);
    books.gone = await createBook(libraryA, 'Gone Book', 'epub', `Cy Example ${tag}`);
    books.moved = await createBook(libraryA, 'Moved Book', 'pdf', `Dee Example ${tag}`);
    books.closed = await createBook(closedLibrary, 'Closed Shelf', 'epub', `Ada Example ${tag}`);
    const linked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/links',
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: { bookIds: [books.owl.bookId, books.owlAudio.bookId] },
    });
    expect(linked.statusCode, linked.body).toBe(201);

    await addRead(reader, books.owlAudio, { startedOn: '2025-01-01', endedOn: '2025-01-10', outcome: 'completed' });
    await addRead(reader, books.owl, { startedOn: '2025-03-03', endedOn: '2025-03-10', outcome: 'completed' });
    await ctx.db.insert(schema.userBookRatings).values({ userId: reader.id, bookId: books.owl.bookId, rating: 5, ratingExact: 4.5 });
    await addRead(reader, books.tide, { startedOn: '2025-03-01', endedOn: '2025-03-14', outcome: 'completed', rating: 3 });
    await addRead(reader, books.gone, { startedOn: '2025-03-16', endedOn: '2025-03-17', outcome: 'completed' });
    await addRead(reader, books.moved, { startedOn: '2025-03-20' });
    await addRead(reader, books.tide, { startedOn: '2025-03-28', endedOn: '2025-03-29', outcome: 'abandoned', deletedAt: new Date() });

    await addSession(reader, books.owl, '2025-03-03T15:00:00Z', 1800, { progressDelta: 10, endProgress: 40 });
    // 23:30 to 00:30: the 6th has nothing but its second half.
    await addSession(reader, books.tide, '2025-03-06T04:30:00Z', 3600, { progressDelta: 10, endProgress: 30 });
    // 23:00 to 03:30 over the hour the clock skips: three and a half hours.
    await addSession(reader, books.owl, '2025-03-09T04:00:00Z', 12_600, { endProgress: 90 });
    await addSession(reader, books.owl, '2025-03-10T13:00:00Z', 2400, { progressDelta: 10, endProgress: 100, source: 'koreader' });
    await addSession(reader, books.owlAudio, '2025-03-10T16:00:00Z', 1800, { sessionType: 'listen', source: 'ios' });
    await addSession(reader, books.gone, '2025-03-16T15:00:00Z', 1200);
    await addSession(reader, books.gone, '2025-03-17T15:00:00Z', 1200);
    await addSession(reader, books.tide, '2025-03-17T18:00:00Z', 600);
    await addSession(reader, books.moved, '2025-03-20T15:00:00Z', 2400);
    await addSession(reader, books.closed, '2025-03-22T15:00:00Z', 3000);
    await addSession(reader, books.tide, '2025-03-24T15:00:00Z', 30);
    await addSession(reader, books.tide, '2025-03-26T15:00:00Z', 900, { source: 'kobo' });
    await addSession(reader, books.tide, '2025-03-27T15:00:00Z', 900, { source: null });
    // 22:00 on the last of March in New York, already April in UTC.
    await addSession(reader, books.tide, '2025-04-01T02:00:00Z', 600);

    await addHighlight(reader, books.owl, 'Made while reading', '2025-03-10T13:10:00Z', { note: 'kept' });
    await addHighlight(reader, books.tide, 'Made offline', '2025-05-01T12:00:00Z', { sourceCreatedAt: new Date('2025-03-12T15:00:00Z') });
    await addHighlight(reader, books.tide, 'Thrown away', '2025-03-29T15:00:00Z', { deletedAt: new Date() });
    await addJournal(reader, books.owl, 'What an ending', '2025-03-10T13:50:00Z');
    await addJournal(reader, books.tide, 'Written late', '2025-03-14T02:00:00Z');
    await addJournal(reader, books.tide, 'Thrown away', '2025-03-29T15:00:00Z', new Date());
    await ctx.db.insert(schema.achievements).values({
      key: `timeline-${tag}`,
      category: 'reading',
      name: 'First Finish',
      description: 'd',
      iconName: 'book',
      rarity: 'common',
      sortOrder: 1,
    });
    await ctx.db
      .insert(schema.userAchievements)
      .values({ userId: reader.id, achievementKey: `timeline-${tag}`, awardedAt: new Date('2025-03-12T01:00:00Z') });

    await addSession(stranger, books.owl, '2025-03-04T16:00:00Z', 1800);
    await addRead(stranger, books.tide, { startedOn: '2025-03-04', endedOn: '2025-03-29', outcome: 'completed' });
    await addHighlight(stranger, books.tide, 'Not yours', '2025-03-10T13:10:00Z');
    await addJournal(stranger, books.tide, 'Not yours either', '2025-03-10T13:10:00Z');

    await ctx.app.get(UserStatisticsService).rebuildDailyStatsForUser(reader.id, ZONE);
    await ctx.app.get(BookRepository).deleteByIdsAndInvalidateScanState([books.gone.bookId]);
    await ctx.db
      .update(schema.books)
      .set({ libraryId: libraryB.libraryId, libraryFolderId: libraryB.libraryFolderId })
      .where(eq(schema.books.id, books.moved.bookId));
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  it('lists every day with something on it in the reader zone, deleted entries and closed libraries left out', async () => {
    const calendar = await calendarOf(reader);
    expect(calendar).toMatchObject({ timezone: ZONE, timezoneSet: true });
    expect(secondsByDay(calendar)).toEqual({
      '2025-01-01': 0,
      '2025-01-10': 0,
      '2025-03-01': 0,
      '2025-03-03': 1800,
      '2025-03-05': 1800,
      '2025-03-06': 1800,
      '2025-03-08': 3600,
      '2025-03-09': 9000,
      '2025-03-10': 4200,
      '2025-03-11': 0,
      '2025-03-12': 0,
      '2025-03-13': 0,
      '2025-03-14': 0,
      '2025-03-16': 1200,
      '2025-03-17': 1800,
      '2025-03-20': 2400,
      '2025-03-24': 30,
      '2025-03-26': 900,
      '2025-03-27': 900,
      '2025-03-31': 600,
    });
    expect(calendar.days.every((day) => day.lines > 0)).toBe(true);
    expect(calendar.months.map((month) => month.month)).toEqual(['2025-01', '2025-03']);
    expect(calendar.months[1]).toEqual({
      month: '2025-03',
      seconds: 30_030,
      readingSeconds: 30_030 - 1800 - 2400,
      listeningSeconds: 1800,
      daysRead: 13,
      books: 3,
      finished: 3,
      highlights: 2,
      devices: [
        { device: 'web', seconds: 1800 + 3600 + 12_600 + 600 + 2400 + 30 + 600 },
        { device: 'koreader', seconds: 2400 },
        { device: 'ios', seconds: 1800 },
        { device: 'kobo', seconds: 900 },
        { device: 'unknown', seconds: 900 },
      ].toSorted((a, b) => b.seconds - a.seconds),
      longestDay: { day: '2025-03-09', seconds: 9000 },
    });
  });

  it('has the totals the streak and Statistics use', async () => {
    const stats = await ctx.db
      .select({ day: schema.userReadingDailyStats.day, seconds: sql<number>`sum(${schema.userReadingDailyStats.readingSeconds})::int` })
      .from(schema.userReadingDailyStats)
      .where(
        and(
          eq(schema.userReadingDailyStats.userId, reader.id),
          inArray(schema.userReadingDailyStats.libraryId, [libraryA.libraryId, libraryB.libraryId]),
        ),
      )
      .groupBy(schema.userReadingDailyStats.day);
    const read = (await calendarOf(reader)).days.filter((day) => day.seconds > 0);
    expect(Object.fromEntries(read.map((day) => [day.day, day.seconds]))).toEqual(Object.fromEntries(stats.map((day) => [day.day, day.seconds])));
  });

  it('pages through exactly the days of the calendar in both orders', async () => {
    const days = await expectPagesToMatchCalendar(reader, '', [1, 2, 3, 5, 14, 31]);
    expect(days).toHaveLength(20);
  });

  it('keeps a day that only the second half of a session is on, wherever a page is cut', async () => {
    for (const order of ORDERS) {
      const around =
        order === 'newest' ? ['2025-03-08', '2025-03-06', '2025-03-05', '2025-03-03'] : ['2025-03-03', '2025-03-05', '2025-03-06', '2025-03-08'];
      const [first, ...rest] = around;
      for (const limit of [1, 2]) {
        let cursor = first!;
        const days: string[] = [];
        while (days.length < rest.length) {
          const page = await get<ReadingTimelineDaysPage>(reader, `days?order=${order}&limit=${limit}&cursor=${cursor}`);
          days.push(...page.days.map((day) => day.day));
          cursor = page.nextCursor!;
        }
        expect(days.slice(0, rest.length), `${order} by ${limit}`).toEqual(rest);
      }
      const from = order === 'newest' ? '2025-03-07' : '2025-03-05';
      const page = await get<ReadingTimelineDaysPage>(reader, `days?order=${order}&limit=1&cursor=${from}`);
      expect(page.days[0]!.day).toBe('2025-03-06');
    }
    const late = (await dayOf(reader, '2025-03-06'))!;
    expect(late.sittings).toHaveLength(1);
    expect(late.sittings[0]).toMatchObject({
      bookId: books.tide.bookId,
      startedAt: '2025-03-06T05:00:00.000Z',
      endedAt: '2025-03-06T05:30:00.000Z',
      crossesMidnight: true,
      seconds: 1800,
      progressFrom: 25,
      progressTo: 30,
    });
    expect((await dayOf(reader, '2025-03-05'))!.sittings[0]).toMatchObject({ crossesMidnight: true, progressFrom: 20, progressTo: 25 });
  });

  it('shows a day with linked editions, its finish, highlight, note and stars', async () => {
    const response = await get<ReadingTimelineDayResponse>(reader, 'days/2025-03-10');
    const day = response.day!;
    expect(day).toMatchObject({
      seconds: 4200,
      readingSeconds: 2400,
      listeningSeconds: 1800,
      removedSeconds: 0,
      milestones: [],
      more: null,
      brief: null,
    });
    const titleDay = { seconds: 4200, listeningSeconds: 1800, sittings: 2, progressFrom: null, progressTo: null };
    expect(day.sittings).toEqual([
      expect.objectContaining({
        bookId: books.owlAudio.bookId,
        medium: 'listening',
        devices: ['ios'],
        formats: ['M4B'],
        titleDay,
        highlightCount: 0,
        // The finish is on the title's last sitting. The audiobook finished in January makes it a reread.
        milestones: [
          expect.objectContaining({
            kind: 'completed',
            bookId: books.owl.bookId,
            startedOn: '2025-03-03',
            endedOn: '2025-03-10',
            days: 8,
            rating: 4.5,
            earlierReads: 1,
          }),
        ],
      }),
      expect.objectContaining({
        bookId: books.owl.bookId,
        medium: 'reading',
        startedAt: '2025-03-10T13:00:00.000Z',
        progressFrom: 90,
        progressTo: 100,
        devices: ['koreader'],
        formats: ['EPUB'],
        titleDay,
        milestones: [],
        highlightCount: 1,
        highlights: [expect.objectContaining({ text: 'Made while reading', note: 'kept', createdAt: '2025-03-10T13:10:00.000Z' })],
      }),
    ]);
    expect(day.journal).toEqual([
      { id: expect.any(Number), bookId: books.owl.bookId, body: 'What an ending', createdAt: '2025-03-10T13:50:00.000Z' },
    ]);
    expect(response.books.toSorted((a, b) => a.id - b.id)[0]).toEqual({
      id: books.owl.bookId,
      title: 'Night Owl',
      authors: [`Ada Example ${tag}`],
      hasCover: true,
      coverVersion: expect.any(String),
      libraryId: libraryA.libraryId,
      libraryName: `Shelf A ${tag}`,
      pageCount: 320,
    });
  });

  it('gives days without reading their one thing: an achievement, a highlight made offline, a note, an imported read', async () => {
    expect((await dayOf(reader, '2025-03-11'))!.achievements).toEqual([
      { key: `timeline-${tag}`, name: 'First Finish', description: 'd', iconName: 'book', awardedAt: '2025-03-12T01:00:00.000Z' },
    ]);
    expect((await dayOf(reader, '2025-03-12'))!.highlights).toEqual([
      { bookId: books.tide.bookId, highlightCount: 1, highlights: [expect.objectContaining({ text: 'Made offline' })] },
    ]);
    expect((await dayOf(reader, '2025-03-13'))!.journal.map((entry) => entry.body)).toEqual(['Written late']);
    expect((await dayOf(reader, '2025-03-14'))!.milestones).toEqual([
      expect.objectContaining({ kind: 'completed', bookId: books.tide.bookId, days: 14, rating: 3, earlierReads: 0 }),
    ]);
    expect((await dayOf(reader, '2025-03-24'))!.brief).toMatchObject({ books: 1, seconds: 30 });
    expect(await dayOf(reader, '2025-03-29')).toBeNull();
    expect(await dayOf(reader, '2025-03-22')).toBeNull();
  });

  it('leaves a deleted book’s read as a milestone and its time as removed time', async () => {
    expect(await dayOf(reader, '2025-03-16')).toMatchObject({
      seconds: 1200,
      readingSeconds: 0,
      removedSeconds: 1200,
      sittings: [],
      milestones: [{ kind: 'started', bookId: null, title: 'Gone Book' }],
    });
    expect(await dayOf(reader, '2025-03-17')).toMatchObject({
      seconds: 1800,
      readingSeconds: 600,
      removedSeconds: 1200,
      sittings: [{ bookId: books.tide.bookId, milestones: [] }],
      milestones: [{ kind: 'completed', bookId: null, title: 'Gone Book', days: 2 }],
    });
  });

  describe('filters', () => {
    it('by library: time and notes of that library, a removed book’s time with the library it was in', async () => {
      const inA = await expectPagesToMatchCalendar(reader, `libraryId=${libraryA.libraryId}`);
      expect(inA.map((day) => [day.day, day.seconds, day.removedSeconds]).reverse()).toEqual([
        ['2025-03-03', 1800, 0],
        ['2025-03-08', 3600, 0],
        ['2025-03-09', 9000, 0],
        ['2025-03-10', 2400, 0],
        ['2025-03-16', 1200, 1200],
        ['2025-03-17', 1200, 1200],
      ]);
      expect(inA.flatMap((day) => day.achievements)).toEqual([]);

      const inB = await expectPagesToMatchCalendar(reader, `libraryId=${libraryB.libraryId}`);
      // The moved book was read in the first library: its time is here now and is not "removed" there.
      expect(inB.find((day) => day.day === '2025-03-20')).toMatchObject({
        seconds: 2400,
        removedSeconds: 0,
        sittings: [{ bookId: books.moved.bookId, formats: ['PDF'], milestones: [{ kind: 'started' }] }],
      });
      expect(inB.every((day) => day.removedSeconds === 0)).toBe(true);
      expect(inB.map((day) => day.day)).not.toContain('2025-03-16');
    });

    it('by a library the reader cannot open or that does not exist: nothing', async () => {
      for (const libraryId of [closedLibrary.libraryId, 2_000_000_000]) {
        expect(await expectPagesToMatchCalendar(reader, `libraryId=${libraryId}`, [2])).toEqual([]);
      }
    });

    it('by title or author, wildcards taken literally, a removed book found by its saved title', async () => {
      const daysOf = async (search: string) =>
        (await expectPagesToMatchCalendar(reader, `search=${encodeURIComponent(search)}`, [1, 14])).map((day) => day.day).reverse();
      const owlDays = ['2025-01-01', '2025-01-10', '2025-03-03', '2025-03-08', '2025-03-09', '2025-03-10'];
      expect(await daysOf('night OWL')).toEqual(owlDays);
      expect(await daysOf(`ada example ${tag}`)).toEqual(owlDays);
      expect(await daysOf('100%')).toEqual([
        '2025-03-01',
        '2025-03-05',
        '2025-03-06',
        '2025-03-12',
        '2025-03-13',
        '2025-03-14',
        '2025-03-17',
        '2025-03-24',
        '2025-03-26',
        '2025-03-27',
        '2025-03-31',
      ]);
      expect(await daysOf('100_')).toEqual([]);
      expect(await daysOf('gone book')).toEqual(['2025-03-16', '2025-03-17']);
      expect(await dayOf(reader, '2025-03-16', 'search=gone')).toMatchObject({ seconds: 0, removedSeconds: 0, milestones: [{ title: 'Gone Book' }] });
      expect(await daysOf('closed shelf')).toEqual([]);
      expect(await daysOf('no such book')).toEqual([]);
    });

    it('by one book: every linked edition, whichever is asked for', async () => {
      const byText = await expectPagesToMatchCalendar(reader, `bookId=${books.owl.bookId}`);
      expect(byText.map((day) => [day.day, day.seconds]).reverse()).toEqual([
        ['2025-01-01', 0],
        ['2025-01-10', 0],
        ['2025-03-03', 1800],
        ['2025-03-08', 3600],
        ['2025-03-09', 9000],
        ['2025-03-10', 4200],
      ]);
      expect(await expectPagesToMatchCalendar(reader, `bookId=${books.owlAudio.bookId}`)).toEqual(byText);
      const onlyA = await calendarOf(reader, `bookId=${books.owlAudio.bookId}&libraryId=${libraryA.libraryId}`);
      expect(secondsByDay(onlyA)).toEqual({ '2025-03-03': 1800, '2025-03-08': 3600, '2025-03-09': 9000, '2025-03-10': 2400 });
      expect(await expectPagesToMatchCalendar(reader, `bookId=${books.closed.bookId}`, [2])).toEqual([]);
      expect(await expectPagesToMatchCalendar(reader, 'bookId=2000000000', [2])).toEqual([]);
    });

    it('by medium and device: sessions alone', async () => {
      const plain = (days: ReadingTimelineDay[]) =>
        days.every(
          (day) => !day.milestones.length && !day.highlights.length && !day.journal.length && !day.achievements.length && !day.removedSeconds,
        ) && days.every((day) => day.sittings.every((sitting) => !sitting.milestones.length && !sitting.highlightCount));
      const listened = await expectPagesToMatchCalendar(reader, 'medium=listening');
      expect(listened.map((day) => [day.day, day.seconds, day.listeningSeconds])).toEqual([['2025-03-10', 1800, 1800]]);
      const read = await expectPagesToMatchCalendar(reader, 'medium=reading');
      expect(read.map((day) => day.day)).toEqual([
        '2025-03-31',
        '2025-03-27',
        '2025-03-26',
        '2025-03-24',
        '2025-03-20',
        '2025-03-17',
        '2025-03-10',
        '2025-03-09',
        '2025-03-08',
        '2025-03-06',
        '2025-03-05',
        '2025-03-03',
      ]);
      const kobo = await expectPagesToMatchCalendar(reader, 'device=kobo');
      expect(kobo.map((day) => day.day)).toEqual(['2025-03-26']);
      const unknown = await expectPagesToMatchCalendar(reader, 'device=unknown');
      expect(unknown.map((day) => [day.day, day.sittings[0]!.devices])).toEqual([['2025-03-27', ['unknown']]]);
      expect([listened, read, kobo, unknown].every(plain)).toBe(true);
      expect(await expectPagesToMatchCalendar(reader, `device=kobo&medium=listening&search=tide&libraryId=${libraryB.libraryId}`, [2])).toEqual([]);
    });
  });

  it('never mixes readers, and counts each in their own zone', async () => {
    // 16:00 UTC on the 4th is 01:00 on the 5th in Tokyo.
    expect(secondsByDay(await calendarOf(stranger))).toEqual({ '2025-03-04': 0, '2025-03-05': 1800, '2025-03-10': 0, '2025-03-29': 0 });
    const theirs = JSON.stringify(await expectPagesToMatchCalendar(stranger));
    expect(theirs).toContain('Not yours');
    expect(theirs).not.toContain('Made while reading');

    const mine = JSON.stringify(await walk(reader, '', 'newest', 31));
    expect(mine).not.toContain('Not yours');
    expect(await dayOf(reader, '2025-03-04')).toBeNull();
    expect(await dayOf(reader, '2025-03-29')).toBeNull();
  });

  it('shows nothing to a reader whose library access was taken away', async () => {
    const leaver = await createUser('leaver', [], { timezone: ZONE });
    await addSession(leaver, books.owl, '2025-03-03T15:00:00Z', 1800);
    await addRead(leaver, books.owl, { startedOn: '2025-03-03', endedOn: '2025-03-04', outcome: 'completed' });
    await addHighlight(leaver, books.owl, 'Left behind', '2025-03-05T15:00:00Z');
    await ctx.app.get(UserStatisticsService).rebuildDailyStatsForUser(leaver.id, ZONE);
    for (const filter of ['', `libraryId=${libraryA.libraryId}`, `bookId=${books.owl.bookId}`, 'search=owl']) {
      expect(await calendarOf(leaver, filter), filter).toMatchObject({ days: [], months: [] });
      expect(await expectPagesToMatchCalendar(leaver, filter, [2])).toEqual([]);
    }
    expect(await dayOf(leaver, '2025-03-03')).toBeNull();
  });

  it('leaves out a library hidden from Statistics until it or one of its books is asked for', async () => {
    const hider = await createUser('hider', [libraryA, libraryB], {
      timezone: ZONE,
      libraryVisibility: { hidden: { stats: [libraryB.libraryId] } },
    });
    await addSession(hider, books.owl, '2025-03-03T15:00:00Z', 1800);
    await addSession(hider, books.tide, '2025-03-04T15:00:00Z', 600);
    await ctx.app.get(UserStatisticsService).rebuildDailyStatsForUser(hider.id, ZONE);
    expect((await expectPagesToMatchCalendar(hider)).map((day) => day.day)).toEqual(['2025-03-03']);
    expect((await expectPagesToMatchCalendar(hider, `libraryId=${libraryB.libraryId}`)).map((day) => day.day)).toEqual(['2025-03-04']);
    expect((await expectPagesToMatchCalendar(hider, `bookId=${books.tide.bookId}`)).map((day) => day.day)).toEqual(['2025-03-04']);
  });

  it('never shows a restricted account a blocked title, its time, or that something was removed', async () => {
    const restricted = await createUser('restricted', [libraryA], { timezone: ZONE });
    const blocked = await createBook(libraryA, 'Blocked Tale', 'epub', `Barred Author ${tag}`, `Barred ${tag}`);
    const deleted = await createBook(libraryA, 'Deleted Tale', 'epub', `Barred Author ${tag}`);
    await addSession(restricted, blocked, '2025-05-01T15:00:00Z', 1800);
    await addSession(restricted, blocked, '2025-05-02T15:00:00Z', 1800);
    await addSession(restricted, books.owl, '2025-05-02T18:00:00Z', 600);
    await addRead(restricted, blocked, { startedOn: '2025-05-01', endedOn: '2025-05-03', outcome: 'completed' });
    await addHighlight(restricted, blocked, 'Blocked line', '2025-05-04T15:00:00Z');
    await addJournal(restricted, blocked, 'Blocked note', '2025-05-05T15:00:00Z');
    await addSession(restricted, deleted, '2025-05-06T15:00:00Z', 1800);
    await ctx.app.get(UserStatisticsService).rebuildDailyStatsForUser(restricted.id, ZONE);
    await ctx.app.get(BookRepository).deleteByIdsAndInvalidateScanState([deleted.bookId]);

    expect(secondsByDay(await calendarOf(restricted))).toEqual({
      '2025-05-01': 1800,
      '2025-05-02': 2400,
      '2025-05-03': 0,
      '2025-05-04': 0,
      '2025-05-05': 0,
      '2025-05-06': 1800,
    });

    const [barred] = await ctx.db
      .select({ id: schema.genres.id })
      .from(schema.genres)
      .where(eq(schema.genres.name, `Barred ${tag}`));
    const saved = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/users/${restricted.id}/content-filters`,
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: { excludeGenreIds: [barred.id] },
    });
    expect(saved.statusCode, saved.body).toBe(204);

    for (const filter of ['', `libraryId=${libraryA.libraryId}`]) {
      const calendar = await calendarOf(restricted, filter);
      expect(secondsByDay(calendar)).toEqual({ '2025-05-02': 600 });
      expect(calendar.months).toEqual([expect.objectContaining({ seconds: 600, books: 1, finished: 0, highlights: 0 })]);
      const days = await expectPagesToMatchCalendar(restricted, filter);
      expect(days[0]).toMatchObject({ seconds: 600, removedSeconds: 0, sittings: [{ bookId: books.owl.bookId }], milestones: [] });
      expect(JSON.stringify(await walk(restricted, filter, 'newest', 31))).not.toMatch(/blocked/i);
    }
    for (const filter of [`bookId=${blocked.bookId}`, 'search=blocked', `search=${encodeURIComponent(`Barred Author ${tag}`)}`]) {
      expect(await expectPagesToMatchCalendar(restricted, filter, [2]), filter).toEqual([]);
    }
    for (const day of ['2025-05-01', '2025-05-03', '2025-05-04', '2025-05-05', '2025-05-06']) expect(await dayOf(restricted, day)).toBeNull();
  });

  it('keeps pages short where the clock goes back over midnight and the day’s first hour comes twice', async () => {
    const islander = await createUser('islander', [libraryA], { timezone: 'Atlantic/Azores' });
    const change = '2025-10-26';
    for (const daysBefore of [3, 7, 12]) await addSession(islander, books.owl, `${addDateKeyDays(change, -daysBefore)}T12:00:00Z`, 600);
    await addSession(islander, books.owl, `${change}T00:20:00Z`, 600);
    await addSession(islander, books.owl, `${change}T01:20:00Z`, 600);
    await expectPagesToMatchCalendar(islander);
    for (const order of ORDERS)
      expect(
        (await walk(islander, '', order, 1)).map((page) => page.days.length),
        order,
      ).toEqual([1, 1, 1, 1]);
  });

  it('shows a session left open for days on each of them, asked for alone too', async () => {
    const sleeper = await createUser('sleeper', [libraryA], {});
    const session = {
      startedAt: new Date('2025-04-07T20:00:00Z'),
      endedAt: new Date('2025-04-11T08:00:00Z'),
      durationSeconds: 8400,
      progressDelta: null,
    };
    await addSession(sleeper, books.owl, session.startedAt.toISOString(), session.durationSeconds, { endedAt: session.endedAt });
    const totals = aggregateReadingSessionDailyStats([session], 'UTC');
    await ctx.db
      .insert(schema.userReadingDailyStats)
      .values(totals.map((total) => ({ ...total, userId: sleeper.id, libraryId: libraryA.libraryId })));

    await expectPagesToMatchCalendar(sleeper);
    expect(totals).toHaveLength(5);
    for (const { day, readingSeconds } of totals) {
      expect(await dayOf(sleeper, day), day).toMatchObject({ seconds: readingSeconds, removedSeconds: 0, sittings: [{ bookId: books.owl.bookId }] });
    }
  });

  it('refuses days that are none, values out of range and requests without a reader', async () => {
    for (const path of [
      'days/2025-02-30',
      'days/9999-12-31',
      'days/today',
      'days?cursor=2025-02-30',
      'days?cursor=9999-12-31&order=oldest',
      'days?limit=0',
      'days?limit=32',
      'days?order=random',
      'days?page=2',
      'calendar?medium=watching',
      'calendar?device=toaster',
      'calendar?bookId=99999999999',
      'calendar?libraryId=x',
      `calendar?search=${'x'.repeat(201)}`,
    ]) {
      expect((await request(reader, path)).statusCode, path).toBe(400);
    }
    for (const path of ['calendar', 'days', 'days/2025-03-10']) expect((await request(null, path)).statusCode, path).toBe(401);
  });

  it('is open to visitors of the public demo', () => {
    for (const route of ['calendar', 'days', 'days/:day']) expect(PUBLIC_DEMO_BROWSE_ROUTES.has(`GET reading-timeline/${route}`), route).toBe(true);
  });
});
