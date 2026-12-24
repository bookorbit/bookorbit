import { randomUUID } from 'crypto';
import { hash } from 'bcryptjs';
import { and, eq } from 'drizzle-orm';
import type {
  BookReadingSessionListResponse,
  FinishedBooksResponse,
  ReadingHistoryItem,
  ReadingHistoryMarks,
  ReadingHistoryPage,
  ReadingHistoryRatingResponse,
  ReadingHistorySummary,
} from '@bookorbit/types';

import { deleteBookFilesWithHashInvalidation } from '../src/db/book-file-hash-history';
import * as schema from '../src/db/schema';
import { AchievementRepository } from '../src/modules/achievement/achievement.repository';
import { BookRepository } from '../src/modules/book/book.repository';
import { DashboardWidgetRepository } from '../src/modules/dashboard/dashboard-widget.repository';
import { ScannerRepository } from '../src/modules/scanner/scanner.repository';
import { UserStatisticsRepository } from '../src/modules/user-statistics/user-statistics.repository';
import { YearReviewRepository } from '../src/modules/year-review/year-review.repository';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

const TIMEOUT = 120_000;
const E2E_ROOT = `/tmp/bookorbit-reading-history-${randomUUID()}`;

type Outcome = 'completed' | 'skimmed' | 'abandoned';

describe('Reading history (docker e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;
  let libraryId: number;
  let libraryFolderId: number;
  let sequence = 0;
  let reader: { id: number; token: string };
  let stranger: { id: number; token: string };

  async function createUser(withAccess: boolean) {
    const username = `history-${randomUUID()}`;
    const password = 'HistoryUser123!';
    const [user] = await ctx.db
      .insert(schema.users)
      .values({ username, name: 'History Reader', passwordHash: await hash(password, 4), isDefaultPassword: false, provisioningMethod: 'local' })
      .returning({ id: schema.users.id });
    if (withAccess) await ctx.db.insert(schema.userLibraryAccess).values({ userId: user.id, libraryId, accessLevel: 'viewer' });
    const login = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    return { id: user.id, token: (login.json() as { accessToken: string }).accessToken };
  }

  async function createBook(title: string, authorNames: string[] = [], pageCount: number | null = null) {
    sequence++;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ libraryId, libraryFolderId, folderPath: `history-${sequence}` })
      .returning({ id: schema.books.id });
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId: book.id,
        libraryFolderId,
        absolutePath: `${E2E_ROOT}/history-${sequence}.epub`,
        relPath: `history-${sequence}.epub`,
        ino: BigInt(200_000 + sequence),
        sizeBytes: 1024,
        format: 'epub',
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.update(schema.books).set({ primaryFileId: file.id }).where(eq(schema.books.id, book.id));
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title, pageCount });
    for (const [index, name] of authorNames.entries()) {
      const [author] = await ctx.db
        .insert(schema.authors)
        .values({ name: `${name} ${randomUUID().slice(0, 6)}` })
        .returning({ id: schema.authors.id, name: schema.authors.name });
      await ctx.db.insert(schema.bookAuthors).values({ bookId: book.id, authorId: author.id, displayOrder: index });
    }
    return book.id;
  }

  async function addRead(userId: number, bookId: number, startedOn: string | null, endedOn: string | null, outcome: Outcome = 'completed') {
    const [row] = await ctx.db
      .insert(schema.readingAttempts)
      .values({ userId, bookId, startedOn, endedOn, outcome, origin: 'manual' })
      .returning({ id: schema.readingAttempts.id });
    return row.id;
  }

  async function get<T>(token: string, url: string) {
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${token}` } });
    return { status: response.statusCode, body: response.json() as T };
  }

  async function rate(token: string, attemptId: number, rating: number | null) {
    return ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/reading-history/${attemptId}/rating`,
      headers: { authorization: `Bearer ${token}` },
      payload: { rating },
    });
  }

  async function cawpile(token: string, method: 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    const response = await ctx.app.inject({ method, url: `/api/v1${url}/cawpile`, headers: { authorization: `Bearer ${token}` }, payload });
    return { status: response.statusCode, body: response.json() as ReadingHistoryRatingResponse };
  }

  async function storedRating(attemptId: number) {
    const [row] = await ctx.db
      .select({
        rating: schema.readingAttempts.rating,
        variant: schema.readingAttempts.cawpileVariant,
        tenths: schema.readingAttempts.cawpileScoreTenths,
      })
      .from(schema.readingAttempts)
      .where(eq(schema.readingAttempts.id, attemptId));
    return row;
  }

  async function storedBookRating(userId: number, bookId: number) {
    const [row] = await ctx.db
      .select({
        rating: schema.userBookRatings.rating,
        variant: schema.userBookRatings.cawpileVariant,
        tenths: schema.userBookRatings.cawpileScoreTenths,
      })
      .from(schema.userBookRatings)
      .where(and(eq(schema.userBookRatings.userId, userId), eq(schema.userBookRatings.bookId, bookId)));
    return row ?? null;
  }

  async function removeRead(attemptId: number, token?: string) {
    return ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/reading-history/${attemptId}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  let comfort: number;
  let comfortReads: number[];
  let novel: number;
  let novelRead: number;
  let dropped: number;

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
    const library = await seedLibrary(ctx.db, { rootPath: E2E_ROOT, mode: 'book_per_file', watch: false });
    libraryId = library.libraryId;
    libraryFolderId = library.libraryFolderId;
    reader = await createUser(true);
    stranger = await createUser(true);

    comfort = await createBook('Comfort Read', ['Ada Example'], 200);
    novel = await createBook('A Novel, Unabridged', ['Vaillant, John'], 500);
    dropped = await createBook('Dropped Book', [], 300);
    comfortReads = [
      await addRead(reader.id, comfort, null, null),
      await addRead(reader.id, comfort, '2025-12-20', '2026-01-04'),
      await addRead(reader.id, comfort, '2026-05-01', '2026-05-02'),
    ];
    novelRead = await addRead(reader.id, novel, '2026-04-10', '2026-04-30');
    await addRead(reader.id, dropped, '2026-05-05', '2026-05-06', 'abandoned');
    await addRead(stranger.id, novel, '2026-03-01', '2026-03-02');
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  it('lists every finish newest first, counting each reread of a book', async () => {
    const { status, body } = await get<ReadingHistoryPage>(reader.token, '/reading-history?year=2026');
    expect(status).toBe(200);
    expect(body.total).toBe(3);
    expect(body.items.map((item) => [item.title, item.endedOn, item.readNumber, item.completedReads])).toEqual([
      ['Comfort Read', '2026-05-02', 3, 3],
      ['A Novel, Unabridged', '2026-04-30', 1, 1],
      ['Comfort Read', '2026-01-04', 2, 3],
    ]);
    expect(body.items[1].authors[0]).toMatch(/^Vaillant, John /);
    expect(body.months?.map((month) => [month.month, month.reads, month.rereads, month.pages])).toEqual([
      ['2026-05', 1, 1, 200],
      ['2026-04', 1, 0, 500],
      ['2026-01', 1, 1, 200],
    ]);
  });

  it('keeps undated finishes for All time, last, and counts them first among a book’s reads', async () => {
    const { body } = await get<ReadingHistoryPage>(reader.token, '/reading-history');
    expect(body.total).toBe(4);
    const last = body.items.at(-1) as ReadingHistoryItem;
    expect([last.id, last.endedOn, last.readNumber]).toEqual([comfortReads[0], null, 1]);
    expect(body.months?.at(-1)).toMatchObject({ month: 'undated', reads: 1 });
  });

  it('filters by outcome, quarter, search and book', async () => {
    expect(
      (await get<ReadingHistoryPage>(reader.token, '/reading-history?year=2026&outcomes=abandoned')).body.items.map((item) => item.title),
    ).toEqual(['Dropped Book']);
    expect((await get<ReadingHistoryPage>(reader.token, '/reading-history?year=2026&quarter=2')).body.total).toBe(2);
    expect((await get<ReadingHistoryPage>(reader.token, '/reading-history?search=vaillant')).body.items.map((item) => item.id)).toEqual([novelRead]);
    expect((await get<ReadingHistoryPage>(reader.token, '/reading-history?search=%25')).body.total).toBe(0);
    expect((await get<ReadingHistoryPage>(reader.token, `/reading-history?bookId=${comfort}`)).body.total).toBe(3);
  });

  it('narrows the list and the summary to one library, and to nothing for one the reader cannot open', async () => {
    const all = (await get<ReadingHistoryPage>(reader.token, '/reading-history?year=2026')).body;
    const other = await seedLibrary(ctx.db, { rootPath: `${E2E_ROOT}/other`, mode: 'book_per_file', watch: false });
    expect((await get<ReadingHistoryPage>(reader.token, `/reading-history?year=2026&libraryId=${libraryId}`)).body.total).toBe(all.total);
    expect((await get<ReadingHistoryPage>(reader.token, `/reading-history?year=2026&libraryId=${other.libraryId}`)).body).toMatchObject({
      total: 0,
      items: [],
    });

    const summaryOf = async (id: number) =>
      (await get<ReadingHistorySummary>(reader.token, `/reading-history/summary?year=2026&libraryId=${id}`)).body;
    expect(await summaryOf(libraryId)).toMatchObject({ reads: 3, pages: 900 });
    expect(await summaryOf(other.libraryId)).toMatchObject({ reads: 0, pages: 0, seconds: 0, years: [], goal: null });
    expect((await get(reader.token, '/reading-history?libraryId=0')).status).toBe(400);
  });

  it('summarises the year: reads, books, rereads, pages, and what was left out', async () => {
    const { body } = await get<ReadingHistorySummary>(reader.token, '/reading-history/summary?year=2026');
    expect(body).toMatchObject({ reads: 3, books: 2, rereads: 2, pages: 900, notCounted: 1, undatedReads: 1 });
    expect(body.years).toEqual([{ year: 2026, reads: 3 }]);
    expect(body.months).toHaveLength(12);
    expect(body.records.mostReread).toMatchObject({ item: { bookId: comfort }, value: 2 });
    expect(body.records.longestBook).toMatchObject({ item: { bookId: novel }, value: 500 });
  });

  it('rates a read, and the latest finish carries the book rating both ways', async () => {
    expect((await rate(reader.token, comfortReads[1], 3)).json()).toEqual({ rating: 3, bookRatingChanged: false, cawpile: null });
    expect((await rate(reader.token, comfortReads[2], 4.5)).json()).toEqual({ rating: 5, ratingExact: 4.5, bookRatingChanged: true, cawpile: null });
    const [bookRating] = await ctx.db
      .select({ rating: schema.userBookRatings.rating, ratingExact: schema.userBookRatings.ratingExact })
      .from(schema.userBookRatings)
      .where(and(eq(schema.userBookRatings.userId, reader.id), eq(schema.userBookRatings.bookId, comfort)));
    expect(bookRating).toEqual({ rating: 5, ratingExact: 4.5 });
    const page = (await get<ReadingHistoryPage>(reader.token, `/reading-history?bookId=${comfort}`)).body;
    expect(page.items.find((item) => item.id === comfortReads[2])).toMatchObject({ rating: 5, ratingExact: 4.5 });

    await ctx.app.get(BookRepository).bulkSetRating([comfort], 4, reader.id);
    const ratings = await ctx.db
      .select({ id: schema.readingAttempts.id, rating: schema.readingAttempts.rating, ratingExact: schema.readingAttempts.ratingExact })
      .from(schema.readingAttempts)
      .where(eq(schema.readingAttempts.bookId, comfort));
    expect(Object.fromEntries(ratings.map((row) => [row.id, row.rating]))).toMatchObject({ [comfortReads[1]]: 3, [comfortReads[2]]: 4 });
    expect(ratings.find((row) => row.id === comfortReads[2])?.ratingExact).toBeNull();
    expect((await rate(reader.token, comfortReads[1], 9)).statusCode).toBe(400);
  });

  it('shows only the reader own reads, and only in libraries they can open', async () => {
    const mine = await get<ReadingHistoryPage>(stranger.token, '/reading-history');
    expect(mine.body.items.map((item) => item.bookId)).toEqual([novel]);
    expect((await rate(stranger.token, novelRead, 1)).statusCode).toBe(404);
    expect((await get(stranger.token, `/reading-history/${novelRead}/marks`)).status).toBe(404);

    await ctx.db
      .delete(schema.userLibraryAccess)
      .where(and(eq(schema.userLibraryAccess.userId, stranger.id), eq(schema.userLibraryAccess.libraryId, libraryId)));
    expect((await get<ReadingHistoryPage>(stranger.token, '/reading-history')).body.total).toBe(0);
  });

  it('returns the highlights and journal entries made during a read, in the reader’s days', async () => {
    const at = (iso: string) => new Date(iso);
    await ctx.db.insert(schema.annotations).values([
      { userId: reader.id, bookId: novel, text: 'Inside the read', createdAt: at('2026-04-15T12:00:00Z'), note: 'kept' },
      { userId: reader.id, bookId: novel, text: 'Before it began', createdAt: at('2026-04-01T12:00:00Z') },
      { userId: reader.id, bookId: novel, text: 'Late on the last day', createdAt: at('2026-04-30T22:00:00Z') },
    ]);
    await ctx.db
      .insert(schema.bookJournalEntries)
      .values({ clientId: randomUUID(), userId: reader.id, bookId: novel, body: 'A thought', createdAt: at('2026-04-20T08:00:00Z') });
    const { body } = await get<ReadingHistoryMarks>(reader.token, `/reading-history/${novelRead}/marks`);
    expect(body.highlightCount).toBe(2);
    expect(body.highlights[0]).toMatchObject({ text: 'Inside the read', note: 'kept' });
    expect(body.journalCount).toBe(1);
    const list = await get<ReadingHistoryPage>(reader.token, `/reading-history?bookId=${novel}`);
    expect(list.body.items[0]).toMatchObject({ highlightCount: 2, journalCount: 1 });
  });

  it('keeps a finished read when its book is deleted, named by its snapshot and still counted toward the goal', async () => {
    const goalBefore = await ctx.app.get(DashboardWidgetRepository).countCompletedBooks(reader.id, [libraryId], '2026-01-01', '2027-01-01');
    await ctx.app.get(BookRepository).deleteByIdsAndInvalidateScanState([novel]);

    const { body } = await get<ReadingHistoryPage>(reader.token, '/reading-history?year=2026');
    const kept = body.items.find((item) => item.id === novelRead);
    expect(kept).toMatchObject({ bookId: null, title: 'A Novel, Unabridged', format: 'epub', pageCount: 500, highlightCount: 0 });
    expect(kept?.authors[0]).toMatch(/^Vaillant, John /);
    expect(kept?.removedAt).toEqual(expect.any(String));
    await expect(ctx.app.get(DashboardWidgetRepository).countCompletedBooks(reader.id, [libraryId], '2026-01-01', '2027-01-01')).resolves.toBe(
      goalBefore,
    );

    const strangerReads = await ctx.db.select().from(schema.readingAttempts).where(eq(schema.readingAttempts.userId, stranger.id));
    expect(strangerReads).toHaveLength(1);
    expect(strangerReads[0]).toMatchObject({ bookId: null, bookTitleSnapshot: 'A Novel, Unabridged' });
  });

  it('removes only the chosen retained read and refreshes cached completion totals', async () => {
    const owner = await createUser(true);
    const otherReader = await createUser(true);
    const bookId = await createBook('A Read Entered by Mistake', [], 220);
    const today = new Date().toISOString().slice(0, 10);
    const year = today.slice(0, 4);
    const month = Number(today.slice(5, 7));
    const keptRead = await addRead(owner.id, bookId, today, today);
    const removedRead = await addRead(owner.id, bookId, today, today);
    const otherRead = await addRead(otherReader.id, bookId, today, today);

    expect((await removeRead(removedRead, owner.token)).statusCode).toBe(404);
    await ctx.app.get(BookRepository).deleteByIdsAndInvalidateScanState([bookId]);
    expect((await removeRead(removedRead)).statusCode).toBe(401);
    expect((await removeRead(removedRead, otherReader.token)).statusCode).toBe(404);

    const summary = () => get<ReadingHistorySummary>(owner.token, `/reading-history/summary?year=${year}`);
    const completions = async () => {
      const { body, status } = await get<FinishedBooksResponse>(owner.token, '/user-statistics/finished-books');
      expect(status).toBe(200);
      return body.months.find((point) => point.year === Number(year) && point.month === month)?.count;
    };
    const goal = () =>
      ctx.app.get(DashboardWidgetRepository).countCompletedBooks(owner.id, [libraryId], `${year}-01-01`, `${Number(year) + 1}-01-01`);

    expect((await summary()).body).toMatchObject({ reads: 2, pages: 440 });
    await expect(completions()).resolves.toBe(2);
    await expect(goal()).resolves.toBe(2);

    const response = await removeRead(removedRead, owner.token);
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect((await removeRead(removedRead, owner.token)).statusCode).toBe(404);
    expect((await removeRead(2_147_483_648, owner.token)).statusCode).toBe(404);
    expect((await get<ReadingHistoryPage>(owner.token, '/reading-history')).body.items.map((item) => item.id)).toEqual([keptRead]);
    expect((await get<ReadingHistoryPage>(otherReader.token, '/reading-history')).body.items.map((item) => item.id)).toEqual([otherRead]);
    expect((await summary()).body).toMatchObject({ reads: 1, pages: 220 });
    await expect(completions()).resolves.toBe(1);
    await expect(goal()).resolves.toBe(1);

    await ctx.db
      .delete(schema.userLibraryAccess)
      .where(and(eq(schema.userLibraryAccess.userId, otherReader.id), eq(schema.userLibraryAccess.libraryId, libraryId)));
    expect((await removeRead(otherRead, otherReader.token)).statusCode).toBe(404);
  });

  it('counts two linked editions as one work, the later finish a re-read, and splits them again on unlink', async () => {
    const ebook = await createBook('Kindred', ['Octavia Example'], 300);
    const audiobook = await createBook('Kindred (Unabridged)', ['Octavia Example'], 260);
    const ebookRead = await addRead(reader.id, ebook, '2024-03-01', '2024-03-10');
    const audiobookRead = await addRead(reader.id, audiobook, '2024-06-01', '2024-06-20');
    const year = async () => ({
      summary: (await get<ReadingHistorySummary>(reader.token, '/reading-history/summary?year=2024')).body,
      list: (await get<ReadingHistoryPage>(reader.token, '/reading-history?year=2024')).body,
    });
    const finishedInYear = () =>
      ctx.app
        .get(YearReviewRepository)
        .getFinishedBooks(
          { userId: reader.id, libraryIds: null, contentFilters: undefined },
          { start: new Date('2024-01-01T00:00:00Z'), end: new Date('2025-01-01T00:00:00Z'), from: '2024-01-01', until: '2025-01-01' },
        );

    const apart = await year();
    expect(apart.summary).toMatchObject({ reads: 2, books: 2, rereads: 0, pages: 560 });

    const linked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/links',
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: { bookIds: [ebook, audiobook] },
    });
    expect(linked.statusCode).toBe(201);

    // E10: past reads regroup at once, past the summary cache; time and pages still count every edition.
    const together = await year();
    expect(together.summary).toMatchObject({ reads: 2, books: 1, rereads: 1, pages: 560 });
    expect(together.summary.months[5]).toMatchObject({ month: 6, reads: 1, rereads: 1 });
    expect(together.list.items.map((item) => [item.id, item.readNumber, item.completedReads])).toEqual([
      [audiobookRead, 2, 2],
      [ebookRead, 1, 2],
    ]);
    expect(together.list.months?.map((month) => [month.month, month.rereads])).toEqual([
      ['2024-06', 1],
      ['2024-03', 0],
    ]);
    expect(together.summary.records.mostReread).toMatchObject({ item: { bookId: audiobook }, value: 2 });
    // E12: the year review recomputes from live data, so the work is finished once, in March.
    expect((await finishedInYear()).map((book) => [book.bookId, book.endedOn])).toEqual([[ebook, '2024-03-10']]);
    // Each edition keeps its own rating: the e-book's only finish still carries the e-book's rating.
    expect((await rate(reader.token, ebookRead, 4)).json()).toEqual({ rating: 4, bookRatingChanged: true, cawpile: null });

    const unlinked = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/books/${audiobook}/link`,
      headers: { authorization: `Bearer ${ctx.adminToken}` },
    });
    expect(unlinked.statusCode).toBe(204);

    // E11: unlinking splits the work back into two books, each read once.
    const split = await year();
    expect(split.summary).toMatchObject({ reads: 2, books: 2, rereads: 0, pages: 560 });
    expect(split.list.items.map((item) => [item.id, item.readNumber, item.completedReads])).toEqual([
      [audiobookRead, 1, 1],
      [ebookRead, 1, 1],
    ]);
    expect(split.summary.records.mostReread).toBeNull();
    expect((await finishedInYear()).map((book) => book.bookId)).toEqual([ebook, audiobook]);
  });

  it('keeps the sessions read on a deleted file, with its format, but lets KOReader and merge deletes take theirs', async () => {
    const bookId = await createBook('Read-Aloud Edition', [], 320);
    const addFile = async (name: string, format: string) => {
      sequence++;
      const [file] = await ctx.db
        .insert(schema.bookFiles)
        .values({
          bookId,
          libraryFolderId,
          absolutePath: `${E2E_ROOT}/${name}`,
          relPath: name,
          ino: BigInt(300_000 + sequence),
          sizeBytes: 2048,
          format,
          role: 'content',
        })
        .returning({ id: schema.bookFiles.id });
      return file.id;
    };
    const readAloud = await addFile('read-aloud.epub', 'epub');
    const goneFromDisk = await addFile('gone.pdf', 'pdf');
    const mergedAway = await addFile('duplicate.mobi', 'mobi');
    const session = (bookFileId: number, sessionId: string, source: 'web' | 'koreader', startedAt: string) => ({
      userId: reader.id,
      bookId,
      bookFileId,
      sessionId,
      source,
      startedAt: new Date(startedAt),
      endedAt: new Date(Date.parse(startedAt) + 30 * 60_000),
      durationSeconds: 1800,
      progressDelta: 5,
    });
    await ctx.db
      .insert(schema.readingSessions)
      .values([
        session(readAloud, randomUUID(), 'web', '2026-06-01T10:00:00Z'),
        session(readAloud, `kor:device:${readAloud}:1780394400`, 'koreader', '2026-06-02T10:00:00Z'),
        session(goneFromDisk, randomUUID(), 'web', '2026-06-03T10:00:00Z'),
        session(mergedAway, randomUUID(), 'web', '2026-06-04T10:00:00Z'),
      ]);
    const pagesBefore = await ctx.app.get(AchievementRepository).getMaxSessionPages(reader.id);

    await ctx.app.get(BookRepository).deleteBookFile(readAloud);
    await ctx.app.get(ScannerRepository).deleteBookFile(goneFromDisk);
    await deleteBookFilesWithHashInvalidation(ctx.db, eq(schema.bookFiles.id, mergedAway));

    const kept = await ctx.db
      .select({
        source: schema.readingSessions.source,
        bookFileId: schema.readingSessions.bookFileId,
        fileFormatSnapshot: schema.readingSessions.fileFormatSnapshot,
      })
      .from(schema.readingSessions)
      .where(eq(schema.readingSessions.bookId, bookId))
      .orderBy(schema.readingSessions.startedAt);
    expect(kept).toEqual([
      { source: 'web', bookFileId: null, fileFormatSnapshot: 'epub' },
      { source: 'web', bookFileId: null, fileFormatSnapshot: 'pdf' },
    ]);

    const { status, body } = await get<BookReadingSessionListResponse>(reader.token, `/books/${bookId}/sessions?format=EPUB`);
    expect(status).toBe(200);
    expect(body.items).toEqual([expect.objectContaining({ bookFileId: null, format: 'epub', source: 'web' })]);

    const timeline = await ctx.app
      .get(UserStatisticsRepository)
      .getSessionTimelineItems(reader.id, null, undefined, undefined, new Date('2026-06-01T00:00:00Z'), new Date('2026-06-05T00:00:00Z'));
    expect(timeline.filter((item) => item.bookId === bookId).map((item) => item.bookFormat)).toEqual(['epub', 'pdf']);

    // 5% of 320 pages: the kept session still counts toward page achievements.
    expect(pagesBefore).toBe(16);
    await expect(ctx.app.get(AchievementRepository).getMaxSessionPages(reader.id)).resolves.toBe(16);
  });

  describe('CAWPILE ratings on reads', () => {
    const FIVES = { c: 5, a: 5, w: 5, p: 5, i: 5, l: 5, e: 5 };
    const TENS = { c: 10, a: 10, w: 10, p: 10, i: 10, l: 10, e: 10 };
    const EIGHTS = { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 };

    it('keeps a save on an older read there, carries one on the latest finish to the book, and lists each read’s own', async () => {
      const bookId = await createBook('Scored Twice', [], 250);
      const older = await addRead(reader.id, bookId, '2025-01-01', '2025-01-20');
      const latest = await addRead(reader.id, bookId, '2025-06-01', '2025-06-10');

      const onOlder = await cawpile(reader.token, 'PUT', `/reading-history/${older}`, { variant: 'nonfiction', scores: FIVES });
      expect(onOlder).toEqual({
        status: 200,
        body: { rating: 3, ratingExact: 2.5, bookRatingChanged: false, cawpile: { variant: 'nonfiction', scores: FIVES, score: 5 } },
      });
      expect(await storedRating(older)).toEqual({ rating: 3, variant: 'nonfiction', tenths: 50 });
      expect(await storedBookRating(reader.id, bookId)).toBeNull();

      const onLatest = await cawpile(reader.token, 'PUT', `/reading-history/${latest}`, { variant: 'fiction', scores: TENS });
      expect(onLatest).toEqual({
        status: 200,
        body: { rating: 5, bookRatingChanged: true, cawpile: { variant: 'fiction', scores: TENS, score: 10 } },
      });
      expect(await storedBookRating(reader.id, bookId)).toEqual({ rating: 5, variant: 'fiction', tenths: 100 });
      expect(await storedRating(older)).toEqual({ rating: 3, variant: 'nonfiction', tenths: 50 });

      const listed = (await get<ReadingHistoryPage>(reader.token, `/reading-history?bookId=${bookId}`)).body.items;
      expect(listed.map((item) => [item.id, item.rating, item.cawpile])).toEqual([
        [latest, 5, { variant: 'fiction', scores: TENS, score: 10 }],
        [older, 3, { variant: 'nonfiction', scores: FIVES, score: 5 }],
      ]);

      // Stars set by hand on the read keep its scores, here and on the book.
      expect((await rate(reader.token, latest, 4)).json()).toEqual({
        rating: 4,
        bookRatingChanged: true,
        cawpile: { variant: 'fiction', scores: TENS, score: 10 },
      });
      expect(await storedRating(latest)).toEqual({ rating: 4, variant: 'fiction', tenths: 100 });
      expect(await storedBookRating(reader.id, bookId)).toEqual({ rating: 4, variant: 'fiction', tenths: 100 });
      expect((await rate(reader.token, latest, null)).json()).toEqual({
        rating: null,
        bookRatingChanged: true,
        cawpile: { variant: 'fiction', scores: TENS, score: 10 },
      });
      expect(await storedBookRating(reader.id, bookId)).toEqual({ rating: null, variant: 'fiction', tenths: 100 });

      expect(await cawpile(reader.token, 'DELETE', `/reading-history/${older}`)).toEqual({
        status: 200,
        body: { rating: 3, ratingExact: 2.5, bookRatingChanged: false, cawpile: null },
      });
      expect(await storedBookRating(reader.id, bookId)).toEqual({ rating: null, variant: 'fiction', tenths: 100 });

      await cawpile(reader.token, 'PUT', `/reading-history/${latest}`, { variant: 'fiction', scores: EIGHTS });
      expect(await cawpile(reader.token, 'DELETE', `/reading-history/${latest}`)).toEqual({
        status: 200,
        body: { rating: 4, bookRatingChanged: true, cawpile: null },
      });
      expect(await storedRating(latest)).toEqual({ rating: 4, variant: null, tenths: null });
      expect(await storedBookRating(reader.id, bookId)).toEqual({ rating: 4, variant: null, tenths: null });
    });

    it('shows the book’s scores on the latest finish that has no stars or scores of its own, and only there', async () => {
      const bookId = await createBook('Scored Before Finishing', [], 180);
      const saved = await ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/books/${bookId}/cawpile`,
        headers: { authorization: `Bearer ${reader.token}` },
        payload: { variant: 'fiction', scores: EIGHTS },
      });
      expect(saved.statusCode).toBe(200);
      const older = await addRead(reader.id, bookId, '2025-02-01', '2025-02-10');
      const latest = await addRead(reader.id, bookId, '2025-08-01', '2025-08-10');

      const listed = (await get<ReadingHistoryPage>(reader.token, `/reading-history?bookId=${bookId}`)).body.items;
      expect(listed.map((item) => [item.id, item.rating, item.cawpile])).toEqual([
        [latest, 4, { variant: 'fiction', scores: EIGHTS, score: 8.4 }],
        [older, null, null],
      ]);
      const log = await get<{ items: Array<{ id: number; cawpile: unknown }> }>(reader.token, `/books/${bookId}/reading-attempts`);
      expect(log.body.items.map((item) => [item.id, item.cawpile])).toEqual(
        expect.arrayContaining([
          [latest, null],
          [older, null],
        ]),
      );

      expect((await rate(reader.token, latest, 2)).json()).toEqual({ rating: 2, bookRatingChanged: true, cawpile: null });
      const rated = (await get<ReadingHistoryPage>(reader.token, `/reading-history?bookId=${bookId}`)).body.items;
      expect(rated.find((item) => item.id === latest)).toMatchObject({ rating: 2, cawpile: null });
      expect(await storedBookRating(reader.id, bookId)).toEqual({ rating: 2, variant: 'fiction', tenths: 84 });
    });
  });
});
