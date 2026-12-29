import { randomUUID } from 'crypto';
import { mkdir, rename, writeFile } from 'fs/promises';
import { dirname, join } from 'path';

import { eq, inArray } from 'drizzle-orm';

import {
  FOLDER_SERIES_REGEX_METADATA,
  ISSUE_DATE_EDIT_LIMIT,
  LIBRARY_STATS_ROUTES,
  MAGAZINES_REGEX_METADATA,
  Permission,
  type BookDetail,
  type BookIssue,
  type BookRecommendation,
  type CurrentlyReadingWidgetData,
  type DashboardScrollerResponse,
  type DashboardWidgetBatchResponse,
  type IssueDatesPage,
  type LibraryStatsStorageResponse,
  type NightstandResponse,
  type ReadingHistoryPage,
  type RegexMetadataConfig,
  type SeriesBooksPage,
  type SeriesNextBookResponse,
  type SeriesPage,
  type SeriesYears,
  type UpdateIssueDatesResult,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  triggerAndWaitForLibraryScan,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const SCENARIO_TIMEOUT_MS = 90_000;

/** The smallest file PDF readers open, with a comment that makes each one a different file. */
function pdf(name: string): string {
  return `%PDF-1.4
% ${name}
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;
}

const month = (date: string, number?: string): Partial<BookIssue> => ({ date, precision: 'month', ...(number ? { number } : {}) });

describe('Magazines (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let magazines!: CreatedLibrary;
  let abroad!: CreatedLibrary;
  let comics!: CreatedLibrary;
  let admin!: TestUserSession;
  let editor!: TestUserSession;
  let viewer!: TestUserSession;
  let stranger!: TestUserSession;

  async function addLibrary(regexMetadata: RegexMetadataConfig, paths: string[]): Promise<CreatedLibrary> {
    const library = await createLibraryWithFolder(ctx, { name: `magazines-${randomUUID()}` });
    await ctx.db.update(schema.libraries).set({ regexMetadata }).where(eq(schema.libraries.id, library.libraryId));
    await addFiles(library, paths);
    return library;
  }

  async function addFiles(library: CreatedLibrary, paths: string[]): Promise<void> {
    for (const path of paths) {
      const target = join(library.folderPath, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, pdf(path));
    }
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
  }

  async function request(method: 'GET' | 'PUT' | 'PATCH', url: string, payload?: object, user = admin) {
    return ctx.app.inject({ method, url: `/api/v1${url}`, headers: authHeader(user.accessToken), ...(payload ? { payload } : {}) });
  }

  async function get<T>(url: string, user = admin): Promise<T> {
    const response = await request('GET', url, undefined, user);
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as T;
  }

  async function magazineId(name: string): Promise<number> {
    const { items } = await get<SeriesPage>(`/series?kind=periodical&size=100`);
    return items.find((series) => series.name === name)!.id;
  }

  const issuesOf = async (id: number, query = '') => (await get<SeriesBooksPage>(`/series/${id}/books?size=100${query}`)).items;
  const datesOf = async (id: number) => (await issuesOf(id)).map((book) => book.issue?.date ?? null);

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext({ readsFiles: true });
    admin = await createUserAndLogin(ctx, { isSuperuser: true });
    magazines = await addLibrary(MAGAZINES_REGEX_METADATA, [
      'Amazing Stories/1926/Amazing Stories 1926-05 No 2.pdf',
      'Amazing Stories/1926/Amazing Stories 1926-04 No 1.pdf',
      'Amazing Stories/1927/Amazing Stories 1927-01 No 3.pdf',
      'Amazing Stories/Specials/Amazing Stories Annual July 1927.pdf',
      'Amazing Stories/Amazing Stories found in a box.pdf',
      'Edge/Edge 07-1993.pdf',
      'Edge/Edge 08-1993.pdf',
      ...['No 10', 'No 9', 'Special', 'No 11'].map((name) => `Weekly/Weekly March 1923 ${name}.pdf`),
    ]);
    await addLibrary(MAGAZINES_REGEX_METADATA, [
      ...[
        'Annual 2024',
        'Annual 2025',
        'January-February 2025',
        'March 2025',
        '2025-12-31',
        'Special Issue - Spring Recipes - 2025',
        'Annual 2026',
        'January 2026',
      ].map((name) => `Monthly Journal/Monthly Journal - ${name}.pdf`),
    ]);
    abroad = await addLibrary(MAGAZINES_REGEX_METADATA, ['Edge/Edge 09-1993.pdf']);
    comics = await addLibrary(FOLDER_SERIES_REGEX_METADATA, ['Edge/Edge 01.pdf', 'Edge/Edge 03.pdf']);
    editor = await createUserAndLogin(ctx, { permissions: [Permission.LibraryEditMetadata] });
    await grantLibraryAccess(ctx, editor.userId, magazines.libraryId, 'editor');
    viewer = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, viewer.userId, magazines.libraryId);
    stranger = await createUserAndLogin(ctx);
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('lists a magazine issue by issue, and newest first in exactly the reverse order', async () => {
    const id = await magazineId('Amazing Stories');

    const issues = await issuesOf(id);

    expect(issues.map((book) => book.issue)).toMatchObject([
      month('1926-04-01', '1'),
      month('1926-05-01', '2'),
      month('1927-01-01', '3'),
      { ...month('1927-07-01'), label: 'Annual', special: true },
      { date: null, number: null },
    ]);
    const newestFirst = (await issuesOf(id, '&order=desc')).map((book) => book.id);
    const [undated, ...dated] = newestFirst;
    expect([...dated.reverse(), undated]).toEqual(issues.map((book) => book.id));
  });

  it('places the issues of one month by number in both directions, however the list is sorted by date', async () => {
    const id = await magazineId('Weekly');
    const names = async (query: string) => (await issuesOf(id, query)).map((book) => book.issue!.number ?? book.issue!.label);

    for (const sort of ['seriesIndex', 'publishedDate']) {
      expect(await names(`&sort=${sort}`)).toEqual(['9', '10', '11', 'Special']);
      expect(await names(`&sort=${sort}&order=desc`)).toEqual(['Special', '11', '10', '9']);
    }
    const { items } = await get<SeriesPage>('/series?kind=periodical&q=Weekly');
    expect(items[0]!.latestIssue?.issue.label).toBe('Special');
  });

  it('places year-only specials after known dates within their year in both date sort directions', async () => {
    const id = await magazineId('Monthly Journal');
    const position = (issue: BookIssue | null | undefined) => [issue?.date, issue?.precision];
    const yearOnly = ['2025-01-01', 'year'];
    const january = ['2025-01-01', 'month'];
    const march = ['2025-03-01', 'month'];
    const december = ['2025-12-31', 'day'];
    const ascending = [january, march, december, yearOnly, yearOnly];
    const descending = [december, march, january, yearOnly, yearOnly];

    for (const sort of ['seriesIndex', 'publishedDate']) {
      expect((await issuesOf(id, `&sort=${sort}&year=2025`)).map((book) => position(book.issue))).toEqual(ascending);
      expect((await issuesOf(id, `&sort=${sort}&year=2025&order=desc&collapseLinked=true`)).map((book) => position(book.issue))).toEqual(descending);
    }

    const paged = await get<SeriesBooksPage>(`/series/${id}/books?size=2&page=1&order=desc&collapseLinked=true&year=2025`);
    expect(paged.items.map((book) => position(book.issue))).toEqual([january, yearOnly]);

    const all = await get<SeriesBooksPage>(`/series/${id}/books?order=desc`);
    expect(all.items.map((book) => position(book.issue))).toEqual([
      ['2026-01-01', 'month'],
      ['2026-01-01', 'year'],
      ...descending,
      ['2024-01-01', 'year'],
    ]);
    expect(all.seriesInfo.latestIssue?.issue).toMatchObject(month('2026-01-01'));
  });

  it('uses the chronological issues for the year range and reads the specials after them', async () => {
    const id = await magazineId('Monthly Journal');
    const { years } = await get<SeriesYears>(`/series/${id}/years?collapseLinked=true`);
    expect(years.find(({ year }) => year === 2025)).toMatchObject({
      first: { ...month('2025-01-01'), endDate: '2025-02-01' },
      last: { date: '2025-12-31', precision: 'day' },
      next: { issue: month('2025-01-01') },
    });

    const [january, march, december, firstSpecial, lastSpecial] = await issuesOf(id, '&year=2025');
    const next = async (bookId: number) => (await get<SeriesNextBookResponse>(`/series/${id}/books/${bookId}/next`)).next;
    expect((await next(january!.id))?.bookId).toBe(march!.id);
    expect((await next(december!.id))?.bookId).toBe(firstSpecial!.id);
    expect((await next(firstSpecial!.id))?.bookId).toBe(lastSpecial!.id);
    expect((await next(lastSpecial!.id))?.issue).toMatchObject(month('2026-01-01'));

    const { items } = await get<IssueDatesPage>(`/series/${id}/issue-dates?scope=all`);
    expect(items.filter(({ issue }) => issue.date?.startsWith('2025-')).map(({ bookId }) => bookId)).toEqual([
      january!.id,
      march!.id,
      december!.id,
      firstSpecial!.id,
      lastSpecial!.id,
    ]);
  });

  it('keeps a magazine and a book series of one name apart', async () => {
    const byKind = async (kind: string) => (await get<SeriesPage>(`/series?kind=${kind}&size=100`)).items.filter((series) => series.name === 'Edge');

    const [[magazine], [series]] = await Promise.all([byKind('periodical'), byKind('books')]);

    expect(magazine).toMatchObject({ kind: 'periodical', bookCount: 3, gaps: [] });
    expect(series).toMatchObject({ kind: 'books', bookCount: 2, gaps: [2] });
    expect(magazine!.id).not.toBe(series!.id);
    expect((await issuesOf(series!.id)).every((book) => !book.issue)).toBe(true);
  });

  it('sums a magazine up by year, the undated apart', async () => {
    const { years, undated } = await get<SeriesYears>(`/series/${await magazineId('Amazing Stories')}/years`);

    expect(years.map(({ year, bookCount, specialCount }) => [year, bookCount, specialCount])).toEqual([
      [1927, 2, 1],
      [1926, 2, 0],
    ]);
    expect(years[1]).toMatchObject({ first: month('1926-04-01'), last: month('1926-05-01'), next: { issue: month('1926-04-01', '1') } });
    expect(undated).toMatchObject({ year: null, bookCount: 1 });
  });

  it('goes on to the issue that came out next, and to none from the newest or an undated one', async () => {
    const id = await magazineId('Amazing Stories');
    const [first, second, , newest, undated] = await issuesOf(id);
    const next = async (book: { id: number }) => (await get<SeriesNextBookResponse>(`/series/${id}/books/${book.id}/next`)).next;

    expect((await next(first!))?.bookId).toBe(second!.id);
    expect(await next(newest!)).toBeNull();
    expect(await next(undated!)).toBeNull();
  });

  describe('the dates window', () => {
    it('is for those who may edit, and covers only what they may edit', async () => {
      const id = await magazineId('Edge');

      expect((await request('GET', `/series/${id}/issue-dates`, undefined, viewer)).statusCode).toBe(403);
      expect((await request('PUT', `/series/${id}/issue-dates`, { answers: { 'NN-YYYY': 'month' } }, viewer)).statusCode).toBe(403);
      const page = await get<IssueDatesPage>(`/series/${id}/issue-dates`, editor);
      expect(page).toMatchObject({ total: 2, undatedCount: 2 });
      const [abroadIssue] = await ctx.db.select({ id: schema.books.id }).from(schema.books).where(eq(schema.books.libraryId, abroad.libraryId));
      const refused = await request('PUT', `/series/${id}/issue-dates`, { edits: [{ bookId: abroadIssue!.id, special: true }] }, editor);
      expect(refused.statusCode).toBe(404);
    });

    it('asks once for names that read two ways, and the answer dates them all and every file that follows', async () => {
      const id = await magazineId('Edge');
      const page = await get<IssueDatesPage>(`/series/${id}/issue-dates`, editor);
      expect(page.questions).toMatchObject([{ shape: 'NN-YYYY', count: 2, answer: null }]);
      expect(await datesOf(id)).toEqual([null, null, null]);

      const answered = await request('PUT', `/series/${id}/issue-dates`, { answers: { 'NN-YYYY': 'month' } }, editor);
      expect(answered.json<UpdateIssueDatesResult>()).toMatchObject({ updated: 2, undatedCount: 0 });
      // The names of one magazine are read one way everywhere, though the editor hears only of their own.
      expect(await datesOf(id)).toEqual(['1993-07-01', '1993-08-01', '1993-09-01']);

      await addFiles(magazines, ['Edge/Edge 10-1993.pdf']);
      expect(await datesOf(id)).toEqual(['1993-07-01', '1993-08-01', '1993-09-01', '1993-10-01']);
    });

    it('stores dates as exactly as they are given, and a later scan leaves them', async () => {
      const id = await magazineId('Amazing Stories');
      const undated = (await issuesOf(id)).at(-1)!;
      const set = async (edit: object) => {
        const response = await request('PUT', `/series/${id}/issue-dates`, { edits: [{ bookId: undated.id, ...edit }] });
        expect(response.statusCode, response.body).toBe(200);
        return (await get<BookDetail>(`/books/${undated.id}`)).issue;
      };

      expect(await set({ date: { date: '1926-05-17', precision: 'day', endDate: null } })).toMatchObject({ date: '1926-05-17', precision: 'day' });
      expect(await set({ date: { date: '1926-01-01', precision: 'year', endDate: null } })).toMatchObject({ date: '1926-01-01', precision: 'year' });
      const double = { date: '1926-11-01', precision: 'month', endDate: '1926-12-01' };
      expect(await set({ date: double, number: '9', numberEnd: '10', label: ' Winter Number ' })).toMatchObject({
        ...double,
        number: '9',
        numberEnd: '10',
        label: 'Winter Number',
      });

      await addFiles(magazines, ['Amazing Stories/1927/Amazing Stories 1927-02.pdf']);
      expect((await get<BookDetail>(`/books/${undated.id}`)).issue).toMatchObject({ ...double, number: '9' });
      expect((await issuesOf(id)).map((book) => book.id).indexOf(undated.id)).toBe(2);

      expect(await set({ date: null, number: null, numberEnd: null, label: null })).toMatchObject({ date: null, number: null, label: null });
      expect((await issuesOf(id)).at(-1)!.id).toBe(undated.id);
    });

    it.each([
      ['a date that is not in the calendar', { date: { date: '1926-02-30', precision: 'day', endDate: null } }],
      ['an unknown precision', { date: { date: '1926-02-01', precision: 'week', endDate: null } }],
      ['an end before the start', { date: { date: '1926-02-01', precision: 'month', endDate: '1926-01-01' } }],
      ['a number that is none', { number: 'twelve' }],
    ])('refuses %s', async (_case, edit) => {
      const id = await magazineId('Amazing Stories');
      const [issue] = await issuesOf(id);

      const response = await request('PUT', `/series/${id}/issue-dates`, { edits: [{ bookId: issue!.id, ...edit }] });

      expect(response.statusCode).toBe(400);
    });

    it('refuses one book twice, and more books than one request may change', async () => {
      const id = await magazineId('Amazing Stories');
      const [issue] = await issuesOf(id);
      const tooMany = Array.from({ length: ISSUE_DATE_EDIT_LIMIT + 1 }, (_, index) => ({ bookId: index + 1, special: true }));

      for (const edits of [[issue, issue].map((book) => ({ bookId: book!.id, special: true })), tooMany]) {
        expect((await request('PUT', `/series/${id}/issue-dates`, { edits })).statusCode).toBe(400);
      }
    });

    it('is not there for a series of books', async () => {
      const { items } = await get<SeriesPage>('/series?kind=books&size=100');
      const { id } = items.find((series) => series.name === 'Edge')!;

      for (const path of ['years', 'issue-dates']) expect((await request('GET', `/series/${id}/${path}`)).statusCode).toBe(404);
    });
  });

  it('shows a person only the magazines of their libraries', async () => {
    const mine = await get<SeriesPage>('/series?kind=periodical&size=100', viewer);
    expect(mine.items.map((series) => series.name).sort()).toEqual(['Amazing Stories', 'Edge', 'Weekly']);
    expect(mine.items.find((series) => series.name === 'Edge')!.bookCount).toBe(3);

    expect((await get<SeriesPage>('/series?kind=periodical&size=100', stranger)).items).toEqual([]);
    expect((await request('GET', `/series/${await magazineId('Edge')}/years`, undefined, stranger)).statusCode).toBe(404);
  });

  it('says which issue a book is on every list of a reader, and adds nothing to a book of a series', async () => {
    const reader = await createUserAndLogin(ctx);
    for (const { libraryId } of [magazines, comics]) await grantLibraryAccess(ctx, reader.userId, libraryId);
    const [issue, similarTo] = await issuesOf(await magazineId('Amazing Stories'));
    const undated = (await issuesOf(await magazineId('Amazing Stories'))).at(-1)!;
    const [comic] = await ctx.db.select({ id: schema.books.id }).from(schema.books).where(eq(schema.books.libraryId, comics.libraryId)).limit(1);
    const bookIds = [issue!.id, comic!.id];
    const reading = { userId: reader.userId, status: 'reading', source: 'manual' } as const;
    await ctx.db.insert(schema.userBookStatus).values(bookIds.map((bookId) => ({ ...reading, bookId })));
    const finished = { userId: reader.userId, startedOn: '2026-01-02', endedOn: '2026-01-03', outcome: 'completed', origin: 'manual' } as const;
    await ctx.db.insert(schema.readingAttempts).values(bookIds.map((bookId) => ({ ...finished, bookId })));
    await ctx.db
      .update(schema.bookMetadata)
      .set({ embedding: Array.from({ length: 256 }, () => 1 / 16) })
      .where(inArray(schema.bookMetadata.bookId, [...bookIds, similarTo!.id]));
    const april = { seriesName: 'Amazing Stories', issue: month('1926-04-01', '1') };
    const post = async <T>(url: string, payload: object) => {
      const response = await ctx.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: authHeader(reader.accessToken), payload });
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as T;
    };

    const shelf = await get<DashboardScrollerResponse>('/dashboard/scrollers/recently-added?limit=50', reader);
    const onShelf = (id: number) => shelf.books.find((book) => book.id === id)!;
    expect(onShelf(issue!.id)).toMatchObject({ ...april, seriesMemberships: [{ seriesName: 'Amazing Stories', kind: 'periodical' }] });
    expect(onShelf(undated.id)).toMatchObject({ issue: { date: null }, issueFileName: 'Amazing Stories found in a box.pdf' });
    expect(onShelf(comic!.id)).toMatchObject({ seriesName: 'Edge', seriesMemberships: [] });
    expect(onShelf(comic!.id)).not.toHaveProperty('issue');

    const { items } = await post<DashboardWidgetBatchResponse>('/dashboard/widgets/batch', { widgets: ['currently-reading'] });
    const { books: current } = items[0]!.data as CurrentlyReadingWidgetData;
    expect(current).toHaveLength(2);
    expect(current.find((book) => book.bookId === issue!.id)).toMatchObject(april);
    const currentComic = current.find((book) => book.bookId === comic!.id);
    expect(currentComic).not.toHaveProperty('issue');
    expect(currentComic).not.toHaveProperty('seriesName');

    const { books: nightstand } = await get<NightstandResponse>('/user-statistics/nightstand', reader);
    expect(nightstand).toHaveLength(2);
    expect(nightstand.find((book) => book.bookId === issue!.id)).toMatchObject(april);
    expect(nightstand.find((book) => book.bookId === comic!.id)).not.toHaveProperty('issue');

    const { biggest } = await get<LibraryStatsStorageResponse>(`/statistics/${LIBRARY_STATS_ROUTES.storage}`, reader);
    expect(biggest.find((book) => book.bookId === issue!.id)).toMatchObject(april);
    const bigComic = biggest.find((book) => book.bookId === comic!.id);
    expect(bigComic).toBeDefined();
    expect(bigComic).not.toHaveProperty('issue');

    const history = await get<ReadingHistoryPage>('/reading-history', reader);
    expect(history.items).toHaveLength(2);
    expect(history.items.find((read) => read.bookId === issue!.id)).toMatchObject(april);
    const comicRead = history.items.find((read) => read.bookId === comic!.id);
    expect(comicRead).toMatchObject({ seriesName: 'Edge' });
    expect(comicRead).not.toHaveProperty('issue');

    const similar = await get<BookRecommendation[]>(`/books/${similarTo!.id}/recommendations`, reader);
    expect(similar.find((book) => book.id === issue!.id)).toMatchObject(april);
    const similarComic = similar.find((book) => book.id === comic!.id);
    expect(similarComic).toBeDefined();
    expect(similarComic).not.toHaveProperty('issue');
    expect(similarComic).not.toHaveProperty('seriesName');
  });

  it('keeps an issue in its magazine when an app that knows no magazines edits it', async () => {
    const id = await magazineId('Amazing Stories');
    const [first] = await issuesOf(id);

    for (const payload of [{ title: 'Amazing Stories, April 1926' }, { seriesName: 'Amazing Stories', seriesIndex: '1' }]) {
      expect((await request('PATCH', `/books/${first!.id}/metadata`, payload)).statusCode).toBe(200);
    }

    const [still] = await issuesOf(id);
    expect(still).toMatchObject({ id: first!.id, title: 'Amazing Stories, April 1926', issue: month('1926-04-01', '1') });
  });

  it('takes a book into a magazine and out of it again, with the numbers of a double issue', async () => {
    const id = await magazineId('Weekly');
    const [issue] = await issuesOf(id);
    const save = async (membership: object) => {
      const payload = { metadata: { seriesMemberships: [{ seriesName: 'Weekly', seriesIndex: '7', ...membership }] }, lockedFields: [] };
      const response = await request('PATCH', `/books/${issue!.id}/metadata-and-locks`, payload);
      expect(response.statusCode, response.body).toBe(200);
      return get<BookDetail>(`/books/${issue!.id}`);
    };

    expect(await save({ kind: 'periodical', seriesIndexEnd: '8' })).toMatchObject({ seriesId: id, issue: { number: '7', numberEnd: '8' } });
    expect((await save({})).issue).toMatchObject({ number: '7', numberEnd: '8' });

    const book = await save({ kind: 'books' });
    expect(book.issue).toBeUndefined();
    expect(book.seriesId).not.toBe(id);
    expect((await issuesOf(id)).map((other) => other.id)).not.toContain(issue!.id);

    expect(await save({ kind: 'periodical', seriesIndexEnd: null })).toMatchObject({ seriesId: id, issue: { number: '7', numberEnd: null } });
    expect(
      (
        await request('PATCH', `/books/${issue!.id}/metadata-and-locks`, {
          metadata: { seriesMemberships: [{ seriesName: 'Weekly', kind: 'comic' }] },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('follows a file to its new name, and forgets what only the old one said', async () => {
    const library = await addLibrary(MAGAZINES_REGEX_METADATA, ['Monthly/Monthly 1950-01 No 4.pdf', 'Monthly/Monthly 1950-02 No 5.pdf']);
    const id = await magazineId('Monthly');
    const [first] = await issuesOf(id);

    await rename(join(library.folderPath, 'Monthly/Monthly 1950-01 No 4.pdf'), join(library.folderPath, 'Monthly/Monthly 1950-03.pdf'));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);

    const issues = await issuesOf(id);
    expect(issues.map((book) => book.issue)).toMatchObject([month('1950-02-01', '5'), { ...month('1950-03-01'), number: null }]);
    expect(issues[1]!.id).toBe(first!.id);
  });

  it('leaves no magazine behind once its last issue is gone', async () => {
    const library = await addLibrary(MAGAZINES_REGEX_METADATA, ['Short Lived/Short Lived 1999-01.pdf']);
    const id = await magazineId('Short Lived');
    const gone = await ctx.db.select({ id: schema.books.id }).from(schema.books).where(eq(schema.books.libraryId, library.libraryId));

    await ctx.db.delete(schema.books).where(
      inArray(
        schema.books.id,
        gone.map((book) => book.id),
      ),
    );

    expect(await magazineId('Short Lived').catch(() => null)).toBeNull();
    expect((await request('GET', `/series/${id}/years`)).statusCode).toBe(404);
    expect(comics.libraryId).not.toBe(library.libraryId);
  });
});
