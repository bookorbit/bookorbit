/**
 * CAWPILE ratings over real HTTP and a real Postgres: the book and read routes, the stars they
 * derive, the stored score column, the mirror between a book and its latest finished read, stars
 * set by hand, the `rating` lock, what each answer carries, and the Smart Scope rules and sorts on
 * a reader's scores. Reading history and merges have their own CAWPILE cases in `reading-history`
 * and `book-merge`.
 */

import { randomUUID } from 'crypto';
import { hash } from 'bcryptjs';
import { and, eq } from 'drizzle-orm';
import { CAWPILE_SORT_FIELDS } from '@bookorbit/types';
import type { BookDetail, BooksPage, CawpileScores, ReadingAttempt, ReadingHistoryPage, SmartScope } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

const TIMEOUT = 120_000;
const E2E_ROOT = `/tmp/bookorbit-cawpile-ratings-${randomUUID()}`;
const SLOTS = ['c', 'a', 'w', 'p', 'i', 'l', 'e'] as const;
const EIGHTS: CawpileScores = { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 };
const FIVES: CawpileScores = { c: 5, a: 5, w: 5, p: 5, i: 5, l: 5, e: 5 };

/** Seven whole scores from 1 to 10 adding up to `sum`. */
function scoresSumming(sum: number): CawpileScores {
  let rest = sum - SLOTS.length;
  return Object.fromEntries(
    SLOTS.map((slot) => {
      const extra = Math.min(9, rest);
      rest -= extra;
      return [slot, 1 + extra];
    }),
  ) as CawpileScores;
}

describe('CAWPILE ratings (e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;
  let libraryId: number;
  let libraryFolderId: number;
  let sequence = 0;
  let reader: { id: number; token: string };
  let other: { id: number; token: string };
  let outsider: { id: number; token: string };

  async function createUser(withAccess: boolean) {
    const username = `cawpile-${randomUUID()}`;
    const password = 'CawpileUser123!';
    const [user] = await ctx.db
      .insert(schema.users)
      .values({ username, name: 'Cawpile Reader', passwordHash: await hash(password, 4), isDefaultPassword: false, provisioningMethod: 'local' })
      .returning({ id: schema.users.id });
    if (withAccess) await ctx.db.insert(schema.userLibraryAccess).values({ userId: user.id, libraryId, accessLevel: 'viewer' });
    const login = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    return { id: user.id, token: (login.json() as { accessToken: string }).accessToken };
  }

  async function createBook(title: string) {
    sequence++;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ libraryId, libraryFolderId, folderPath: `cawpile-${sequence}` })
      .returning({ id: schema.books.id });
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId: book.id,
        libraryFolderId,
        absolutePath: `${E2E_ROOT}/cawpile-${sequence}.epub`,
        relPath: `cawpile-${sequence}.epub`,
        ino: BigInt(400_000 + sequence),
        sizeBytes: 1024,
        format: 'epub',
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.update(schema.books).set({ primaryFileId: file.id }).where(eq(schema.books.id, book.id));
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title });
    return book.id;
  }

  async function addRead(userId: number, bookId: number, startedOn: string, endedOn: string | null, outcome: 'completed' | 'abandoned' | null) {
    const [row] = await ctx.db
      .insert(schema.readingAttempts)
      .values({ userId, bookId, startedOn, endedOn, outcome, origin: 'manual' })
      .returning({ id: schema.readingAttempts.id });
    return row.id;
  }

  async function call<T = Record<string, unknown>>(token: string | null, method: string, url: string, payload?: unknown) {
    const response = await ctx.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload: payload as Record<string, unknown> | undefined,
    });
    return { status: response.statusCode, body: (response.body ? response.json() : null) as T };
  }

  const columns = {
    rating: schema.readingAttempts.rating,
    variant: schema.readingAttempts.cawpileVariant,
    c: schema.readingAttempts.cawpileC,
    e: schema.readingAttempts.cawpileE,
    tenths: schema.readingAttempts.cawpileScoreTenths,
  };

  async function storedRead(attemptId: number) {
    const [row] = await ctx.db.select(columns).from(schema.readingAttempts).where(eq(schema.readingAttempts.id, attemptId));
    return row;
  }

  async function storedBook(userId: number, bookId: number) {
    const [row] = await ctx.db
      .select({
        rating: schema.userBookRatings.rating,
        ratingExact: schema.userBookRatings.ratingExact,
        variant: schema.userBookRatings.cawpileVariant,
        c: schema.userBookRatings.cawpileC,
        e: schema.userBookRatings.cawpileE,
        tenths: schema.userBookRatings.cawpileScoreTenths,
      })
      .from(schema.userBookRatings)
      .where(and(eq(schema.userBookRatings.userId, userId), eq(schema.userBookRatings.bookId, bookId)));
    return row ?? null;
  }

  const scored = (rating: number | null, scores: CawpileScores | null, tenths: number | null) => ({
    rating,
    variant: scores ? expect.any(String) : null,
    c: scores?.c ?? null,
    e: scores?.e ?? null,
    tenths,
  });

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
    const library = await seedLibrary(ctx.db, { rootPath: E2E_ROOT, mode: 'book_per_file', watch: false });
    libraryId = library.libraryId;
    libraryFolderId = library.libraryFolderId;
    reader = await createUser(true);
    other = await createUser(true);
    outsider = await createUser(false);
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  it('saves on a book: derives the stars, answers the book detail, and only the latest finished read follows', async () => {
    const bookId = await createBook('Saved on the Book');
    const older = await addRead(reader.id, bookId, '2025-01-01', '2025-01-10', 'completed');
    const latest = await addRead(reader.id, bookId, '2025-03-01', '2025-03-05', 'completed');
    const abandoned = await addRead(reader.id, bookId, '2025-04-01', '2025-04-02', 'abandoned');
    const open = await addRead(reader.id, bookId, '2025-05-01', null, null);

    const saved = await call<BookDetail>(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: EIGHTS });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ id: bookId, rating: 4, cawpile: { variant: 'fiction', scores: EIGHTS, score: 8.4 } });
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 4, ratingExact: null, variant: 'fiction', tenths: 84 });
    expect(await storedRead(latest)).toEqual(scored(4, EIGHTS, 84));
    for (const untouched of [older, abandoned, open]) expect(await storedRead(untouched)).toEqual(scored(null, null, null));

    const detail = await call<BookDetail>(reader.token, 'GET', `/books/${bookId}`);
    expect(detail.body.cawpile).toEqual({ variant: 'fiction', scores: EIGHTS, score: 8.4 });

    const log = await call<{ items: ReadingAttempt[] }>(reader.token, 'GET', `/books/${bookId}/reading-attempts`);
    expect(log.status).toBe(200);
    expect(Object.fromEntries(log.body.items.map((item) => [item.id, item.cawpile]))).toEqual({
      [older]: null,
      [latest]: { variant: 'fiction', scores: EIGHTS, score: 8.4 },
      [abandoned]: null,
      [open]: null,
    });
    for (const item of log.body.items) expect(Object.keys(item).filter((key) => key.startsWith('cawpile') && key !== 'cawpile')).toEqual([]);
  });

  it('derives half the whole-number score as stars, at every step, and stores the tenths the answer shows', async () => {
    const bookId = await createBook('Half Steps');
    const steps: Array<[sum: number, score: number, rating: number, ratingExact: number | null]> = [
      [7, 1, 1, 0.5],
      [10, 1.4, 1, 0.5],
      [11, 1.6, 1, null],
      [18, 2.6, 2, 1.5],
      [35, 5, 3, 2.5],
      [45, 6.4, 3, null],
      [46, 6.6, 4, 3.5],
      [49, 7, 4, 3.5],
      [59, 8.4, 4, null],
      [60, 8.6, 5, 4.5],
      [63, 9, 5, 4.5],
      [66, 9.4, 5, 4.5],
      [67, 9.6, 5, null],
      [70, 10, 5, null],
    ];
    for (const [sum, score, rating, ratingExact] of steps) {
      const scores = scoresSumming(sum);
      const saved = await call<BookDetail>(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'nonfiction', scores });
      expect([sum, saved.status, saved.body.rating, saved.body.ratingExact ?? null, saved.body.cawpile]).toEqual([
        sum,
        200,
        rating,
        ratingExact,
        { variant: 'nonfiction', scores, score },
      ]);
      expect([sum, await storedBook(reader.id, bookId)]).toMatchObject([sum, { rating, ratingExact, tenths: Math.round(score * 10) }]);
    }
  });

  it('answers 400 for every invalid body on both save routes and writes nothing', async () => {
    const bookId = await createBook('Invalid Bodies');
    const read = await addRead(reader.id, bookId, '2025-02-01', '2025-02-02', 'completed');
    const bodies: Array<[string, unknown]> = [
      ['a missing slot', { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8 } }],
      ['an extra score key', { variant: 'fiction', scores: { ...EIGHTS, x: 5 } }],
      ['an extra top-level key', { variant: 'fiction', scores: EIGHTS, score: 8.4 }],
      ['a zero', { variant: 'fiction', scores: { ...EIGHTS, c: 0 } }],
      ['an eleven', { variant: 'fiction', scores: { ...EIGHTS, c: 11 } }],
      ['a half', { variant: 'fiction', scores: { ...EIGHTS, c: 5.5 } }],
      ['a string', { variant: 'fiction', scores: { ...EIGHTS, c: '5' } }],
      ['a null score', { variant: 'fiction', scores: { ...EIGHTS, c: null } }],
      ['a bad kind', { variant: 'poetry', scores: EIGHTS }],
      ['no kind', { scores: EIGHTS }],
      ['no scores', { variant: 'fiction' }],
      ['scores as a list', { variant: 'fiction', scores: [9, 8, 9, 7, 8, 8, 10] }],
      ['an empty body', {}],
    ];
    for (const [label, body] of bodies) {
      const onBook = await call(reader.token, 'PUT', `/books/${bookId}/cawpile`, body);
      const onRead = await call(reader.token, 'PUT', `/reading-history/${read}/cawpile`, body);
      expect([label, onBook.status, onRead.status]).toEqual([label, 400, 400]);
    }
    expect(await storedBook(reader.id, bookId)).toBeNull();
    expect(await storedRead(read)).toEqual(scored(null, null, null));
  });

  it('answers 401 without a login on all four routes', async () => {
    const bookId = await createBook('Signed Out');
    const read = await addRead(reader.id, bookId, '2025-02-01', '2025-02-02', 'completed');
    const body = { variant: 'fiction', scores: EIGHTS };
    const statuses = [
      (await call(null, 'PUT', `/books/${bookId}/cawpile`, body)).status,
      (await call(null, 'DELETE', `/books/${bookId}/cawpile`)).status,
      (await call(null, 'PUT', `/reading-history/${read}/cawpile`, body)).status,
      (await call(null, 'DELETE', `/reading-history/${read}/cawpile`)).status,
    ];
    expect(statuses).toEqual([401, 401, 401, 401]);
    expect(await storedBook(reader.id, bookId)).toBeNull();
  });

  it('refuses another user’s book and read as the star routes do, and never shows one user’s scores to another', async () => {
    const bookId = await createBook('Two Readers');
    const read = await addRead(reader.id, bookId, '2025-02-01', '2025-02-02', 'completed');
    expect((await call(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: EIGHTS })).status).toBe(200);

    const starOnBook = await call(outsider.token, 'PATCH', `/books/${bookId}/personal-rating`, { rating: 2 });
    expect(starOnBook.status).toBe(404);
    expect((await call(outsider.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: FIVES })).status).toBe(starOnBook.status);
    expect((await call(outsider.token, 'DELETE', `/books/${bookId}/cawpile`)).status).toBe(starOnBook.status);

    const starOnRead = await call(other.token, 'PATCH', `/reading-history/${read}/rating`, { rating: 2 });
    expect(starOnRead.status).toBe(404);
    expect((await call(other.token, 'PUT', `/reading-history/${read}/cawpile`, { variant: 'fiction', scores: FIVES })).status).toBe(
      starOnRead.status,
    );
    expect((await call(other.token, 'DELETE', `/reading-history/${read}/cawpile`)).status).toBe(starOnRead.status);
    expect(await storedRead(read)).toEqual(scored(4, EIGHTS, 84));
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 4, tenths: 84 });

    const theirView = await call<BookDetail>(other.token, 'GET', `/books/${bookId}`);
    expect(theirView.body).toMatchObject({ rating: null, cawpile: null });
    expect((await call<{ items: ReadingAttempt[] }>(other.token, 'GET', `/books/${bookId}/reading-attempts`)).body.items).toEqual([]);
    expect((await call<ReadingHistoryPage>(other.token, 'GET', `/reading-history?bookId=${bookId}`)).body.items).toEqual([]);

    expect((await call(other.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'nonfiction', scores: FIVES })).status).toBe(200);
    expect((await call<BookDetail>(other.token, 'GET', `/books/${bookId}`)).body.cawpile).toEqual({ variant: 'nonfiction', scores: FIVES, score: 5 });
    expect((await call<BookDetail>(reader.token, 'GET', `/books/${bookId}`)).body).toMatchObject({
      rating: 4,
      cawpile: { variant: 'fiction', scores: EIGHTS, score: 8.4 },
    });
    expect(await storedRead(read)).toEqual(scored(4, EIGHTS, 84));
  });

  it('keeps the scores when stars are set by hand: star PATCH, bulk set and clearing, on the book and its latest finished read', async () => {
    const bookId = await createBook('Stars by Hand');
    const latest = await addRead(reader.id, bookId, '2025-03-01', '2025-03-05', 'completed');
    await call(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: EIGHTS });

    const star = await call<BookDetail>(reader.token, 'PATCH', `/books/${bookId}/personal-rating`, { rating: 2 });
    expect(star.body).toMatchObject({ rating: 2, cawpile: { variant: 'fiction', scores: EIGHTS, score: 8.4 } });
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 2, tenths: 84 });
    expect(await storedRead(latest)).toEqual(scored(2, EIGHTS, 84));

    const bulk = await call(reader.token, 'POST', '/books/bulk-set-rating', { bookIds: [bookId], rating: 5 });
    expect(bulk.status).toBe(204);
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 5, tenths: 84 });
    expect(await storedRead(latest)).toEqual(scored(5, EIGHTS, 84));

    const cleared = await call<BookDetail>(reader.token, 'PATCH', `/books/${bookId}/personal-rating`, { rating: null });
    expect(cleared.body).toMatchObject({ rating: null, cawpile: { variant: 'fiction', scores: EIGHTS, score: 8.4 } });
    expect(await storedRead(latest)).toEqual(scored(null, EIGHTS, 84));

    expect((await call(reader.token, 'POST', '/books/bulk-set-rating', { bookIds: [bookId], rating: null })).status).toBe(204);
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: null, tenths: 84 });

    const matched = await call<BookDetail>(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: EIGHTS });
    expect(matched.body.rating).toBe(4);
    expect(await storedRead(latest)).toEqual(scored(4, EIGHTS, 84));
  });

  it('removes the scores from the book and its latest finished read, keeps the stars, and leaves older reads alone', async () => {
    const bookId = await createBook('Removed');
    const older = await addRead(reader.id, bookId, '2025-01-01', '2025-01-10', 'completed');
    const latest = await addRead(reader.id, bookId, '2025-03-01', '2025-03-05', 'completed');
    expect((await call(reader.token, 'PUT', `/reading-history/${older}/cawpile`, { variant: 'nonfiction', scores: FIVES })).status).toBe(200);
    await call(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: EIGHTS });

    const removed = await call<BookDetail>(reader.token, 'DELETE', `/books/${bookId}/cawpile`);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ id: bookId, rating: 4, cawpile: null });
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 4, variant: null, tenths: null });
    expect(await storedRead(latest)).toEqual(scored(4, null, null));
    expect(await storedRead(older)).toEqual(scored(3, FIVES, 50));

    const again = await call<BookDetail>(reader.token, 'DELETE', `/books/${bookId}/cawpile`);
    expect([again.status, again.body.rating, again.body.cawpile]).toEqual([200, 4, null]);
  });

  it('honours the rating lock: 409 on the book routes, while the read routes save the read and skip the book', async () => {
    const bookId = await createBook('Locked Rating');
    const latest = await addRead(reader.id, bookId, '2025-03-01', '2025-03-05', 'completed');
    await call(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: EIGHTS });
    const lock = await call(ctx.adminToken, 'PATCH', `/books/${bookId}/metadata-locks`, { lockedFields: ['rating'] });
    expect(lock.status).toBe(200);

    expect((await call(reader.token, 'PATCH', `/books/${bookId}/personal-rating`, { rating: 1 })).status).toBe(409);
    expect((await call(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: FIVES })).status).toBe(409);
    expect((await call(reader.token, 'DELETE', `/books/${bookId}/cawpile`)).status).toBe(409);
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 4, tenths: 84 });

    const onRead = await call(reader.token, 'PUT', `/reading-history/${latest}/cawpile`, { variant: 'nonfiction', scores: FIVES });
    expect(onRead).toMatchObject({ status: 200, body: { rating: 3, cawpile: { variant: 'nonfiction', scores: FIVES, score: 5 } } });
    expect(await storedRead(latest)).toEqual(scored(3, FIVES, 50));
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 4, variant: 'fiction', tenths: 84 });

    const removedRead = await call(reader.token, 'DELETE', `/reading-history/${latest}/cawpile`);
    expect(removedRead.status).toBe(200);
    expect(await storedRead(latest)).toEqual(scored(3, null, null));
    expect(await storedBook(reader.id, bookId)).toMatchObject({ rating: 4, variant: 'fiction', tenths: 84 });

    expect((await call(ctx.adminToken, 'PATCH', `/books/${bookId}/metadata-locks`, { lockedFields: [] })).status).toBe(200);
  });

  it('keeps every field the star answers carried before, whether or not scores exist', async () => {
    const bookId = await createBook('Released Apps');
    const latest = await addRead(reader.id, bookId, '2025-03-01', '2025-03-05', 'completed');
    const plain = await call<BookDetail>(reader.token, 'PATCH', `/books/${bookId}/personal-rating`, { rating: 3.5 });
    const plainLog = await call<{ items: ReadingAttempt[] }>(reader.token, 'GET', `/books/${bookId}/reading-attempts`);
    const plainHistory = await call<ReadingHistoryPage>(reader.token, 'GET', `/reading-history?bookId=${bookId}`);

    await call(reader.token, 'PUT', `/books/${bookId}/cawpile`, { variant: 'fiction', scores: EIGHTS });
    const withScores = await call<BookDetail>(reader.token, 'PATCH', `/books/${bookId}/personal-rating`, { rating: 3.5 });
    const scoredLog = await call<{ items: ReadingAttempt[] }>(reader.token, 'GET', `/books/${bookId}/reading-attempts`);
    const scoredHistory = await call<ReadingHistoryPage>(reader.token, 'GET', `/reading-history?bookId=${bookId}`);
    const readStar = await call(reader.token, 'PATCH', `/reading-history/${latest}/rating`, { rating: 3.5 });

    expect(plain.status).toBe(200);
    expect(withScores.status).toBe(200);
    expect(Object.keys(withScores.body).sort()).toEqual(Object.keys(plain.body).sort());
    expect([withScores.body.rating, withScores.body.ratingExact]).toEqual([4, 3.5]);
    expect([plain.body.rating, plain.body.ratingExact, plain.body.cawpile]).toEqual([4, 3.5, null]);
    expect(Object.keys(scoredLog.body.items[0]).sort()).toEqual(Object.keys(plainLog.body.items[0]).sort());
    expect(scoredLog.body.items[0]).toMatchObject({ id: latest, rating: 4, ratingExact: 3.5 });
    expect(Object.keys(scoredHistory.body.items[0]).sort()).toEqual(Object.keys(plainHistory.body.items[0]).sort());
    expect(scoredHistory.body.items[0]).toMatchObject({ id: latest, rating: 4, ratingExact: 3.5 });
    expect(readStar).toEqual({
      status: 200,
      body: { rating: 4, ratingExact: 3.5, bookRatingChanged: true, cawpile: { variant: 'fiction', scores: EIGHTS, score: 8.4 } },
    });
  });

  describe('Smart Scope rules and sorts', () => {
    const SEVENS: CawpileScores = { c: 7, a: 7, w: 7, p: 7, i: 7, l: 7, e: 7 };
    const TENS: CawpileScores = { c: 10, a: 10, w: 10, p: 10, i: 10, l: 10, e: 10 };
    let rulesLibraryId: number;
    let rulesLibraryName: string;
    const ids: Record<string, number> = {};
    const names = new Map<number, string>();
    /** The reader's own ratings, keyed by book name, as the rules and sorts must read them. */
    const readerScores = new Map<string, { variant: string; scores: CawpileScores; tenths: number }>();

    async function createRulesBook(name: string, libraryFolderId: number, series?: { id: number; name: string; index: string }) {
      sequence++;
      const [book] = await ctx.db
        .insert(schema.books)
        .values({ libraryId: rulesLibraryId, libraryFolderId, folderPath: `cawpile-rules-${sequence}` })
        .returning({ id: schema.books.id });
      const [file] = await ctx.db
        .insert(schema.bookFiles)
        .values({
          bookId: book.id,
          libraryFolderId,
          absolutePath: `${E2E_ROOT}-rules/cawpile-rules-${sequence}.epub`,
          relPath: `cawpile-rules-${sequence}.epub`,
          ino: BigInt(410_000 + sequence),
          sizeBytes: 1024,
          format: 'epub',
          role: 'content',
        })
        .returning({ id: schema.bookFiles.id });
      await ctx.db.update(schema.books).set({ primaryFileId: file.id }).where(eq(schema.books.id, book.id));
      await ctx.db
        .insert(schema.bookMetadata)
        .values({ bookId: book.id, title: name, seriesId: series?.id ?? null, seriesName: series?.name ?? null, seriesIndex: series?.index ?? null });
      ids[name] = book.id;
      names.set(book.id, name);
      return book.id;
    }

    async function score(user: { token: string }, name: string, variant: 'fiction' | 'nonfiction', scores: CawpileScores) {
      const saved = await call<BookDetail>(user.token, 'PUT', `/books/${ids[name]}/cawpile`, { variant, scores });
      expect(saved.status).toBe(200);
      if (user === reader) readerScores.set(name, { variant, scores, tenths: Math.round(saved.body.cawpile!.score * 10) });
    }

    function group(join: 'AND' | 'OR', rules: Array<Record<string, unknown>>) {
      return { type: 'group', join, rules: rules.map((rule) => ({ type: 'rule', ...rule })) };
    }

    async function listNames(token: string, filter: unknown): Promise<string[]> {
      const page = await call<BooksPage>(token, 'POST', `/libraries/${rulesLibraryId}/books`, { filter, pagination: { page: 0, size: 100 } });
      expect(page.status, JSON.stringify(page.body)).toBe(201);
      return page.body.items.map((item) => names.get(item.id)!).sort();
    }

    async function sortedNames(sort: Array<{ field: string; dir: 'asc' | 'desc' }>, collapseSeries: boolean): Promise<string[]> {
      const page = await call<BooksPage>(reader.token, 'POST', `/libraries/${rulesLibraryId}/books`, {
        sort,
        pagination: { page: 0, size: 100 },
        ...(collapseSeries ? { collapseSeries: true } : {}),
      });
      expect(page.status, JSON.stringify(page.body)).toBe(201);
      return page.body.items.map((item) => names.get(item.id)!);
    }

    beforeAll(async () => {
      rulesLibraryName = `cawpile-rules-${randomUUID()}`;
      const library = await seedLibrary(ctx.db, { name: rulesLibraryName, rootPath: `${E2E_ROOT}-rules`, mode: 'book_per_file', watch: false });
      rulesLibraryId = library.libraryId;
      for (const user of [reader, other]) {
        await ctx.db.insert(schema.userLibraryAccess).values({ userId: user.id, libraryId: rulesLibraryId, accessLevel: 'viewer' });
      }
      const [saga] = await ctx.db
        .insert(schema.bookSeries)
        .values({ name: 'Rules Saga', normalizedName: `rules saga ${randomUUID()}` })
        .returning({ id: schema.bookSeries.id });

      for (const name of ['A', 'B', 'C', 'D', 'E', 'F']) await createRulesBook(name, library.libraryFolderId);
      await createRulesBook('S1', library.libraryFolderId, { id: saga.id, name: 'Rules Saga', index: '1' });
      await createRulesBook('S2', library.libraryFolderId, { id: saga.id, name: 'Rules Saga', index: '2' });

      await score(reader, 'A', 'fiction', EIGHTS);
      await score(reader, 'B', 'nonfiction', { c: 8, a: 6, w: 9, p: 9, i: 7, l: 8, e: 8 });
      await score(reader, 'C', 'fiction', FIVES);
      await score(reader, 'D', 'fiction', { c: 8, a: 9, w: 8, p: 4, i: 9, l: 9, e: 9 });
      await score(reader, 'S1', 'fiction', SEVENS);
      await score(reader, 'S2', 'fiction', TENS);
      expect((await call(reader.token, 'PATCH', `/books/${ids.E}/personal-rating`, { rating: 4 })).status).toBe(200);

      await score(other, 'A', 'nonfiction', { c: 9, a: 9, w: 9, p: 9, i: 9, l: 9, e: 9 });
      await score(other, 'C', 'fiction', { c: 8, a: 8, w: 8, p: 8, i: 9, l: 9, e: 9 });
      await score(other, 'F', 'fiction', { c: 6, a: 6, w: 6, p: 6, i: 6, l: 6, e: 6 });

      await ctx.db
        .insert(schema.userBookStatus)
        .values(['A', 'E'].map((name) => ({ userId: reader.id, bookId: ids[name], status: 'read' as const, source: 'manual' as const })));

      expect([...readerScores.entries()].map(([name, rating]) => [name, rating.tenths])).toEqual([
        ['A', 84],
        ['B', 79],
        ['C', 50],
        ['D', 80],
        ['S1', 70],
        ['S2', 100],
      ]);
    });

    it('filters on the reader’s own slots, score and kind, and never matches an unscored book on a comparison', async () => {
      const nested = group('OR', [
        group('AND', [
          { field: 'cawpileKind', operator: 'eq', value: 'nonfiction' },
          { field: 'cawpileW', operator: 'gte', value: 9 },
        ]),
        group('AND', [
          { field: 'readStatus', operator: 'includesAny', value: ['read'] },
          { field: 'cawpileScore', operator: 'isEmpty' },
        ]),
        { field: 'cawpileP', operator: 'lte', value: 4 },
      ]);
      const cases: Array<[string, unknown, string[]]> = [
        ['slot gte', group('AND', [{ field: 'cawpileC', operator: 'gte', value: 8 }]), ['A', 'B', 'D', 'S2']],
        ['slot notEq', group('AND', [{ field: 'cawpileC', operator: 'notEq', value: 8 }]), ['A', 'C', 'S1', 'S2']],
        ['slot lte', group('AND', [{ field: 'cawpileP', operator: 'lte', value: 5 }]), ['C', 'D']],
        ['slot between', group('AND', [{ field: 'cawpileA', operator: 'between', value: 6, valueTo: 8 }]), ['A', 'B', 'S1']],
        ['score eq in tenths', group('AND', [{ field: 'cawpileScore', operator: 'eq', value: 7.9 }]), ['B']],
        ['score between', group('AND', [{ field: 'cawpileScore', operator: 'between', value: 8, valueTo: 8.9 }]), ['A', 'D']],
        ['score gt', group('AND', [{ field: 'cawpileScore', operator: 'gt', value: 8.4 }]), ['S2']],
        ['score lt', group('AND', [{ field: 'cawpileScore', operator: 'lt', value: 7 }]), ['C']],
        ['kind eq', group('AND', [{ field: 'cawpileKind', operator: 'eq', value: 'nonfiction' }]), ['B']],
        ['kind notEq', group('AND', [{ field: 'cawpileKind', operator: 'notEq', value: 'fiction' }]), ['B']],
        ['score isEmpty', group('AND', [{ field: 'cawpileScore', operator: 'isEmpty' }]), ['E', 'F']],
        ['slot isNotEmpty', group('AND', [{ field: 'cawpileE', operator: 'isNotEmpty' }]), ['A', 'B', 'C', 'D', 'S1', 'S2']],
        [
          'read and not scored',
          group('AND', [
            { field: 'readStatus', operator: 'includesAny', value: ['read'] },
            { field: 'cawpileScore', operator: 'isEmpty' },
          ]),
          ['E'],
        ],
        [
          'two slots and a kind',
          group('AND', [
            { field: 'cawpileC', operator: 'gte', value: 8 },
            { field: 'cawpileE', operator: 'gte', value: 8 },
            { field: 'cawpileKind', operator: 'eq', value: 'fiction' },
          ]),
          ['A', 'D', 'S2'],
        ],
        [
          'an OR group',
          group('OR', [
            { field: 'cawpileW', operator: 'gte', value: 9 },
            { field: 'cawpileP', operator: 'lte', value: 5 },
          ]),
          ['A', 'B', 'C', 'D', 'S2'],
        ],
        [
          'unscored or high',
          group('OR', [
            { field: 'cawpileScore', operator: 'isEmpty' },
            { field: 'cawpileScore', operator: 'gte', value: 9 },
          ]),
          ['E', 'F', 'S2'],
        ],
        ['nested groups', nested, ['B', 'D', 'E']],
      ];
      for (const [label, filter, expected] of cases) {
        expect([label, await listNames(reader.token, filter)]).toEqual([label, expected]);
        const facets = await call<{ total: number; libraryTotal: number }>(reader.token, 'POST', `/libraries/${rulesLibraryId}/books/facets`, {
          filter,
          sort: [{ field: 'cawpileScore', dir: 'desc' }],
        });
        expect([label, facets.status, facets.body.total, facets.body.libraryTotal]).toEqual([label, 201, expected.length, 8]);
      }

      expect(await listNames(other.token, group('AND', [{ field: 'cawpileScore', operator: 'isEmpty' }]))).toEqual(['B', 'D', 'E', 'S1', 'S2']);
      expect(await listNames(other.token, group('AND', [{ field: 'cawpileScore', operator: 'gte', value: 8.4 }]))).toEqual(['A', 'C']);
      expect(await listNames(other.token, nested)).toEqual(['A']);
    });

    it('runs a scope with slot, score and kind rules for its owner, and with each reader’s own scores when shared', async () => {
      const created = await call<SmartScope>(reader.token, 'POST', '/smart-scopes', {
        name: `CAWPILE favourites ${randomUUID()}`,
        icon: 'star',
        isPublic: true,
        filter: group('AND', [
          { field: 'library', operator: 'includesAny', value: [rulesLibraryName] },
          { field: 'cawpileC', operator: 'gte', value: 8 },
          { field: 'cawpileKind', operator: 'eq', value: 'fiction' },
          { field: 'cawpileScore', operator: 'between', value: 8, valueTo: 8.9 },
        ]),
        defaultSort: [{ field: 'cawpileScore', dir: 'desc' }],
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const scopeId = created.body.id;

      const scopeNames = async (token: string) => {
        const page = await call<BooksPage>(token, 'POST', `/smart-scopes/${scopeId}/books/query`, { pagination: { page: 0, size: 100 } });
        expect(page.status, JSON.stringify(page.body)).toBe(201);
        return page.body.items.map((item) => names.get(item.id));
      };
      expect(await scopeNames(reader.token)).toEqual(['A', 'D']);
      expect(await scopeNames(other.token)).toEqual(['C']);

      const counts = async (token: string) =>
        (await call<SmartScope[]>(token, 'GET', '/smart-scopes')).body.find((scope) => scope.id === scopeId)?.bookCount;
      expect(await counts(reader.token)).toBe(2);
      expect(await counts(other.token)).toBe(1);

      const shelf = await call<{ items: Array<{ id: string; books: Array<{ id: number }>; failed: boolean }> }>(
        reader.token,
        'POST',
        '/dashboard/scrollers/batch',
        { items: [{ id: 'cawpile', type: 'smart-scope', limit: 10, smartScopeId: scopeId }] },
      );
      expect(shelf.status).toBe(200);
      expect(shelf.body.items[0]).toMatchObject({ id: 'cawpile', failed: false });
      expect(shelf.body.items[0]!.books.map((book) => names.get(book.id))).toEqual(['A', 'D']);
    });

    it('sorts on the score and each slot with unscored books last both ways, flat and collapsed', async () => {
      const flat = ['A', 'B', 'C', 'D', 'E', 'F', 'S1', 'S2'];
      const collapsed = flat.filter((name) => name !== 'S2');
      const valueOf = (name: string, field: string) => {
        const rating = readerScores.get(name);
        if (!rating) return null;
        return field === 'cawpileScore' ? rating.tenths : rating.scores[field.slice(-1).toLowerCase() as keyof CawpileScores];
      };
      const expected = (books: string[], field: string, dir: 'asc' | 'desc') =>
        [...books].sort((left, right) => {
          const [a, b] = [valueOf(left, field), valueOf(right, field)];
          if (a !== b) {
            if (a === null) return 1;
            if (b === null) return -1;
            return dir === 'asc' ? a - b : b - a;
          }
          return ids[left] - ids[right];
        });

      for (const field of CAWPILE_SORT_FIELDS) {
        for (const dir of ['asc', 'desc'] as const) {
          const label = `${field} ${dir}`;
          expect([label, await sortedNames([{ field, dir }], false)]).toEqual([label, expected(flat, field, dir)]);
          expect([`${label} collapsed`, await sortedNames([{ field, dir }], true)]).toEqual([`${label} collapsed`, expected(collapsed, field, dir)]);
        }
      }
      expect((await sortedNames([{ field: 'cawpileScore', dir: 'asc' }], false)).slice(-2)).toEqual(['E', 'F']);
    });

    it('serves a CAWPILE second sort level on jump rails, flat and collapsed, and refuses it as the rail field', async () => {
      const buckets = (sort: unknown, collapseSeries: boolean) =>
        call<{ buckets: unknown[]; total: number }>(reader.token, 'POST', `/libraries/${rulesLibraryId}/books/jump-buckets`, {
          sort,
          maxBuckets: 32,
          ...(collapseSeries ? { collapseSeries: true } : {}),
        });

      const collapsed = await buckets(
        [
          { field: 'title', dir: 'asc' },
          { field: 'cawpileScore', dir: 'desc' },
        ],
        true,
      );
      expect([collapsed.status, collapsed.body.total]).toEqual([201, 7]);
      const flat = await buckets(
        [
          { field: 'title', dir: 'asc' },
          { field: 'cawpileC', dir: 'desc' },
        ],
        false,
      );
      expect([flat.status, flat.body.total]).toEqual([201, 8]);
      expect((await buckets([{ field: 'cawpileScore', dir: 'desc' }], false)).status).toBe(400);
      expect((await buckets([{ field: 'rating', dir: 'desc' }], false)).status).toBe(400);
    });

    it('answers 400 for CAWPILE rules the server cannot read, on listings and on saved scopes', async () => {
      const refused: Array<[string, Record<string, unknown>]> = [
        ['a half slot', { field: 'cawpileC', operator: 'gte', value: 8.5 }],
        ['a slot of 0', { field: 'cawpileA', operator: 'gte', value: 0 }],
        ['a slot of 11', { field: 'cawpileW', operator: 'lte', value: 11 }],
        ['a slot as text', { field: 'cawpileP', operator: 'eq', value: '8' }],
        ['a slot list', { field: 'cawpileI', operator: 'eq', value: [8] }],
        ['a slot between without an end', { field: 'cawpileL', operator: 'between', value: 4 }],
        ['a score with two decimals', { field: 'cawpileScore', operator: 'gte', value: 8.65 }],
        ['a score above 10', { field: 'cawpileScore', operator: 'lt', value: 10.5 }],
        ['a score as text', { field: 'cawpileScore', operator: 'gte', value: '8.6' }],
        ['a score between with a text end', { field: 'cawpileScore', operator: 'between', value: 7, valueTo: '9' }],
        ['an unknown kind', { field: 'cawpileKind', operator: 'eq', value: 'poetry' }],
        ['a kind list', { field: 'cawpileKind', operator: 'eq', value: ['fiction'] }],
        ['a kind isEmpty', { field: 'cawpileKind', operator: 'isEmpty' }],
        ['an operator no app knows', { field: 'cawpileE', operator: 'includesAny', value: [8] }],
      ];
      for (const [label, rule] of refused) {
        const filter = group('AND', [rule]);
        const listing = await call(reader.token, 'POST', '/books/query', { filter, pagination: { page: 0, size: 10 } });
        const scope = await call(reader.token, 'POST', '/smart-scopes', { name: `Refused ${randomUUID()}`, icon: 'star', filter });
        expect([label, listing.status, scope.status]).toEqual([label, 400, 400]);
      }
    });

    it('advertises cawpile-rules beside cawpile-ratings', async () => {
      const info = await call<{ features: string[] }>(reader.token, 'GET', '/app-info');
      expect(info.status).toBe(200);
      expect(info.body.features).toEqual(expect.arrayContaining(['cawpile-ratings', 'cawpile-rules']));
    });
  });
});
