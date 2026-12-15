import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';

import {
  ANNOTATION_IMPORT_ERROR_CODES,
  ANNOTATION_IMPORT_MAX_FILE_BYTES,
  type AnnotationHubResponse,
  type AnnotationImportBookSearchResponse,
  type AnnotationImportFile,
  type AnnotationImportResult,
  type AnnotationListResponse,
  type DashboardWidgetBatchResponse,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { AchievementRepository } from '../src/modules/achievement/achievement.repository';
import { AnnotationSyncRepository } from '../src/modules/annotation/annotation-sync.repository';
import { ReadwiseRepository } from '../src/modules/readwise/readwise.repository';

import { createCbzFixture, createEpubFixture, createPdfFixture } from './e2e/reader-state-isolation/reader-state-isolation-fixture-builder';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type LocatedBookFile,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

const FIXTURE_CFI = 'epubcfi(/6/2!/4/2,/1:0,/1:7)';

describe('Annotations hub (e2e)', { timeout: 120_000 }, () => {
  let ctx!: ReaderStateIsolationE2EContext;
  let epub!: LocatedBookFile;
  let library!: Awaited<ReturnType<typeof createLibraryWithFolder>>;
  let owner!: TestUserSession;
  let outsider!: TestUserSession;
  const createdIds: number[] = [];

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext({ multipart: true });
    library = await createLibraryWithFolder(ctx, { name: `annotations-hub-${randomUUID()}` });
    const epubPath = await createEpubFixture(library.folderPath, 'hub-book.epub', {
      title: `Hub Book ${randomUUID()}`,
      uid: `urn:uuid:${randomUUID()}`,
    });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    epub = await locateBookByAbsolutePath(ctx, epubPath);

    owner = await createUserAndLogin(ctx);
    outsider = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, owner.userId, library.libraryId, 'viewer');

    for (const note of ['first', 'second', 'third']) {
      const created = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/books/${epub.bookId}/annotations`,
        headers: authHeader(owner.accessToken),
        payload: { cfi: FIXTURE_CFI, text: 'fixture', color: '#FACC15', style: 'highlight', note },
      });
      expect(created.statusCode).toBe(201);
      createdIds.push((created.json() as { id: number }).id);
    }
  }, 120_000);

  afterAll(async () => {
    if (ctx) await closeReaderStateIsolationE2EContext(ctx);
  });

  it('lists annotations across books with book titles and filters', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/annotations?status=active&search=second',
      headers: authHeader(owner.accessToken),
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { items: { note: string | null; bookTitle: string | null; jumpFileId: number | null }[]; total: number };
    expect(body.total).toBe(1);
    expect(body.items[0].note).toBe('second');
    // The e2e harness mocks metadata extraction, so the title may be null here.
    expect(body.items[0]).toHaveProperty('bookTitle');
    expect(body.items[0].jumpFileId).toBe(epub.bookFileId);
  });

  it('links the dashboard highlight to one active annotation owned by the current reader', async () => {
    const dashboard = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/dashboard/widgets/batch',
      headers: authHeader(owner.accessToken),
      payload: { widgets: ['highlight-of-the-day'] },
    });
    expect(dashboard.statusCode).toBe(200);
    const { items } = dashboard.json<DashboardWidgetBatchResponse>();
    const daily = items[0];
    if (daily?.type !== 'highlight-of-the-day' || !daily.data) throw new Error('Expected the daily highlight');
    expect(daily.data.bookId).toBe(epub.bookId);
    expect(createdIds).toContain(daily.data.annotationId);

    for (const annotationId of new Set([daily.data.annotationId, createdIds[2]])) {
      const url = `/api/v1/books/${epub.bookId}/annotations?page=1&pageSize=1&annotationId=${annotationId}`;
      const owned = await ctx.app.inject({ method: 'GET', url, headers: authHeader(owner.accessToken) });
      expect(owned.statusCode).toBe(200);
      expect(owned.json<AnnotationListResponse>()).toMatchObject({ total: 1, items: [{ id: annotationId }], stats: { totalHighlights: 1 } });

      const other = await ctx.app.inject({ method: 'GET', url, headers: authHeader(ctx.adminToken) });
      expect(other.statusCode).toBe(200);
      expect(other.json<AnnotationListResponse>()).toMatchObject({ total: 0, items: [] });
    }
  });

  it('surfaces a PDF highlight in the hub with the fields a page deep link needs', async () => {
    const marker = `pdfmarker-${randomUUID()}`;
    const pdfPath = await createPdfFixture(library.folderPath, `hub-pdf-${randomUUID()}.pdf`, `Hub PDF ${randomUUID()}`);
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const pdf = await locateBookByAbsolutePath(ctx, pdfPath);

    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${pdf.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: {
        pdf: { page: 3, rect: { x: 10, y: 20, width: 100, height: 12 }, rects: [{ x: 10, y: 20, width: 100, height: 12 }] },
        bookFileId: pdf.bookFileId,
        text: marker,
        color: '#FACC15',
        style: 'highlight',
      },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as { cfi: string | null; pageno: number | null; pdf: { page: number } | null };
    expect(createdBody.cfi).toBeNull();
    expect(createdBody.pageno).toBe(4);
    expect(createdBody.pdf).toMatchObject({ page: 3 });

    const filePage = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/books/${pdf.bookId}/annotations?page=1&pageSize=100&bookFileId=${pdf.bookFileId}&sortBy=position&sortDir=asc`,
      headers: authHeader(owner.accessToken),
    });
    expect(filePage.statusCode).toBe(200);
    const filePageBody = filePage.json() as { items: { jumpFileId: number | null; pdf: { page: number } | null }[]; total: number };
    expect(filePageBody.total).toBe(1);
    expect(filePageBody.items[0]).toMatchObject({ jumpFileId: pdf.bookFileId, pdf: { page: 3 } });

    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/annotations?status=active&search=${marker}`,
      headers: authHeader(owner.accessToken),
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      items: { cfi: string | null; jumpFileId: number | null; jumpFileFormat: string | null; pageno: number | null }[];
      total: number;
    };
    expect(body.total).toBe(1);
    // These are exactly the fields annotationReaderRoute() uses to build ?format=pdf&page=4.
    expect(body.items[0]).toMatchObject({ jumpFileId: pdf.bookFileId, jumpFileFormat: 'pdf', cfi: null, pageno: 4 });

    const geometry = { page: 0, rect: { x: 1, y: 2, width: 3, height: 4 }, rects: [{ x: 1, y: 2, width: 3, height: 4 }] };
    const missingFile = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${pdf.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: { pdf: geometry, text: 'missing file id' },
    });
    expect(missingFile.statusCode).toBe(400);

    const wrongBook = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${pdf.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: { pdf: geometry, bookFileId: epub.bookFileId, text: 'wrong book' },
    });
    expect(wrongBook.statusCode).toBe(400);

    const wrongFormat = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${epub.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: { pdf: geometry, bookFileId: epub.bookFileId, text: 'wrong format' },
    });
    expect(wrongFormat.statusCode).toBe(400);
  });

  it('keeps a note on a comic page and surfaces it with the fields a page deep link needs', async () => {
    const marker = `pagemarker-${randomUUID()}`;
    const comicPath = await createCbzFixture(library.folderPath, `hub-comic-${randomUUID()}.cbz`, { title: `Hub Comic ${randomUUID()}` });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const comic = await locateBookByAbsolutePath(ctx, comicPath);

    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${comic.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: { page: { page: 2 }, bookFileId: comic.bookFileId, text: '', note: marker, color: '#F472B6' },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as {
      id: number;
      cfi: string | null;
      text: string;
      pageno: number | null;
      pdf: unknown;
      page: { page: number } | null;
    };
    expect(createdBody).toMatchObject({ cfi: null, text: '', pageno: 3, pdf: null, page: { page: 2 } });

    const [position] = await ctx.db
      .select()
      .from(schema.annotationPositions)
      .where(and(eq(schema.annotationPositions.annotationId, createdBody.id), eq(schema.annotationPositions.format, 'page')));
    expect(position).toMatchObject({ bookFileId: comic.bookFileId, pos0: '2', status: 'exact', extras: { pageno: 3 } });

    const filePage = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/books/${comic.bookId}/annotations?page=1&pageSize=100&bookFileId=${comic.bookFileId}&sortBy=position&sortDir=asc`,
      headers: authHeader(owner.accessToken),
    });
    expect(filePage.statusCode).toBe(200);
    const filePageBody = filePage.json() as {
      items: { id: number; jumpFileId: number | null; page: { page: number } | null; positionStatus: string | null }[];
    };
    expect(filePageBody.items).toEqual([
      expect.objectContaining({ id: createdBody.id, jumpFileId: comic.bookFileId, page: { page: 2 }, positionStatus: null }),
    ]);

    const hub = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/annotations?status=active&search=${marker}`,
      headers: authHeader(owner.accessToken),
    });
    expect(hub.statusCode).toBe(200);
    const hubBody = hub.json() as { items: Record<string, unknown>[]; total: number };
    expect(hubBody.total).toBe(1);
    // These are exactly the fields annotationReaderRoute() uses to build ?format=cbz&page=3.
    expect(hubBody.items[0]).toMatchObject({ jumpFileId: comic.bookFileId, jumpFileFormat: 'cbz', cfi: null, pageno: 3, page: { page: 2 } });

    const reviewNeeded = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/books/${comic.bookId}/annotations?page=1&pageSize=10&needsReview=true`,
      headers: authHeader(owner.accessToken),
    });
    expect((reviewNeeded.json() as { total: number }).total).toBe(0);

    const onEpub = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${epub.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: { page: { page: 0 }, bookFileId: epub.bookFileId, text: '', note: 'not a comic' },
    });
    expect(onEpub.statusCode).toBe(400);

    const blank = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${comic.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: { page: { page: 0 }, bookFileId: comic.bookFileId, text: '', note: '  ' },
    });
    expect(blank.statusCode).toBe(400);

    const byOutsider = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${comic.bookId}/annotations`,
      headers: authHeader(outsider.accessToken),
      payload: { page: { page: 0 }, bookFileId: comic.bookFileId, text: '', note: 'no access' },
    });
    expect([403, 404]).toContain(byOutsider.statusCode);
  });

  it('is isolated per user', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/annotations',
      headers: authHeader(outsider.accessToken),
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { total: number }).total).toBe(0);

    const bulk = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/annotations/bulk',
      headers: authHeader(outsider.accessToken),
      payload: { ids: createdIds, action: 'trash' },
    });
    expect(bulk.statusCode).toBe(200);
    expect((bulk.json() as { affected: number }).affected).toBe(0);
  });

  it('bulk trashes, lists in trash, restores and purges', async () => {
    const bulk = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/annotations/bulk',
      headers: authHeader(owner.accessToken),
      payload: { ids: [createdIds[0], createdIds[1]], action: 'trash' },
    });
    expect(bulk.statusCode).toBe(200);
    expect((bulk.json() as { affected: number }).affected).toBe(2);

    const trash = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/annotations?status=trashed',
      headers: authHeader(owner.accessToken),
    });
    expect((trash.json() as { total: number }).total).toBe(2);

    const restore = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/annotations/${createdIds[0]}/restore`,
      headers: authHeader(owner.accessToken),
    });
    expect(restore.statusCode).toBe(200);
    expect((restore.json() as { deletedAt: string | null }).deletedAt).toBeNull();

    // No device ever synced these, so the purge is not blocked.
    const purge = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/annotations/${createdIds[1]}`,
      headers: authHeader(owner.accessToken),
    });
    expect(purge.statusCode).toBe(204);

    const trashAfter = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/annotations?status=trashed',
      headers: authHeader(owner.accessToken),
    });
    expect((trashAfter.json() as { total: number }).total).toBe(0);
  });

  it('bulk recolors active annotations', async () => {
    const bulk = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/annotations/bulk',
      headers: authHeader(owner.accessToken),
      payload: { ids: createdIds, action: 'restyle', color: '#4ADE80' },
    });
    expect(bulk.statusCode).toBe(200);
    expect((bulk.json() as { affected: number }).affected).toBeGreaterThan(0);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/annotations?colors=%234ADE80',
      headers: authHeader(owner.accessToken),
    });
    expect((list.json() as { total: number }).total).toBeGreaterThan(0);
  });

  it('exports markdown with attachment headers', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/annotations/export?format=md',
      headers: authHeader(owner.accessToken),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('markdown');
    expect(response.headers['content-disposition']).toContain('attachment');
    expect(response.body).toContain('# Annotations');
    expect(response.body).toContain('> fixture');
  });

  it('leaves highlights on a book the user can no longer open out of the hub until access returns', async () => {
    const reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${epub.bookId}/annotations`,
      headers: authHeader(reader.accessToken),
      payload: { cfi: FIXTURE_CFI, text: 'fixture', color: '#FACC15', style: 'highlight', note: 'revoked reader' },
    });
    const id = (created.json() as { id: number }).id;
    const hub = (url: string) => ctx.app.inject({ method: 'GET', url, headers: authHeader(reader.accessToken) });

    await ctx.db
      .delete(schema.userLibraryAccess)
      .where(and(eq(schema.userLibraryAccess.userId, reader.userId), eq(schema.userLibraryAccess.libraryId, library.libraryId)));

    expect(((await hub('/api/v1/annotations')).json() as { total: number }).total).toBe(0);
    expect(((await hub('/api/v1/annotations/overview')).json() as { total: number; shelf: unknown[] }).shelf).toEqual([]);
    expect((await hub('/api/v1/annotations/books')).json()).toEqual([]);
    expect((await hub('/api/v1/annotations/export?format=md')).body).not.toContain('revoked reader');
    expect((await hub(`/api/v1/annotations/${id}/sync-detail`)).statusCode).toBe(404);
    const bulk = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/annotations/bulk',
      headers: authHeader(reader.accessToken),
      payload: { ids: [id], action: 'trash' },
    });
    expect((bulk.json() as { affected: number }).affected).toBe(0);

    await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');
    expect(((await hub('/api/v1/annotations')).json() as { total: number }).total).toBe(1);
    expect((await hub(`/api/v1/annotations/${id}/sync-detail`)).statusCode).toBe(200);
  });

  describe('import from a file', () => {
    const BODY =
      'The mass of men lead lives of quiet desperation. I went to the woods because I wished to live deliberately, ' +
      'to front only the essential facts of life. Simplify, simplify. The end.';
    let reader!: TestUserSession;
    let walden!: LocatedBookFile;

    const post = (url: string, payload: object, session = reader) =>
      ctx.app.inject({ method: 'POST', url: `/api/v1/annotations/import${url}`, headers: authHeader(session.accessToken), payload });

    const readFile = (content: string, session = reader) => {
      const boundary = `----import-${randomUUID()}`;
      return ctx.app.inject({
        method: 'POST',
        url: '/api/v1/annotations/import/read',
        headers: { ...authHeader(session.accessToken), 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="highlights.csv"\r\nContent-Type: text/csv\r\n\r\n${content}\r\n--${boundary}--\r\n`,
      });
    };

    const addBook = async (title: string, author: string, bodyText?: string): Promise<LocatedBookFile> => {
      const path = await createEpubFixture(library.folderPath, `${randomUUID()}.epub`, { title, bodyText });
      await triggerAndWaitForLibraryScan(ctx, library.libraryId);
      const book = await locateBookByAbsolutePath(ctx, path);
      // The e2e harness mocks metadata extraction, so the title and author are written here.
      await ctx.db
        .insert(schema.bookMetadata)
        .values({ bookId: book.bookId, title })
        .onConflictDoUpdate({ target: schema.bookMetadata.bookId, set: { title } });
      const [row] = await ctx.db.insert(schema.authors).values({ name: author }).onConflictDoNothing().returning({ id: schema.authors.id });
      const authorId = row?.id ?? (await ctx.db.select({ id: schema.authors.id }).from(schema.authors).where(eq(schema.authors.name, author)))[0].id;
      await ctx.db.insert(schema.bookAuthors).values({ bookId: book.bookId, authorId });
      return book;
    };

    beforeAll(async () => {
      reader = await createUserAndLogin(ctx);
      await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');
      walden = await addBook('Walden; or, Life in the Woods', 'Henry David Thoreau', BODY);
    }, 120_000);

    it('matches books by title and author, only among those the reader can open', async () => {
      await addBook('Twice on the Shelf', 'Ada Parker');
      await addBook('Twice on the Shelf', 'Ada Parker');
      const csv =
        'book,author,text\nWALDEN,"Thoreau, Henry David",One\nTwice on the shelf,Ada Parker,Two\nNowhere at All,Nobody,Three\nWalden,Somebody Else,Four\n,,Five\n';

      const file = (await readFile(csv)).json() as AnnotationImportFile;
      expect(file.skippedRows).toBe(1);
      expect(file.books.map((book) => [book.title, book.match, book.candidates.length])).toEqual([
        ['WALDEN', 'title', 1],
        ['Twice on the shelf', 'several', 2],
        ['Nowhere at All', 'none', 0],
        ['Walden', 'none', 0],
      ]);
      expect(file.books[0].candidates[0]).toMatchObject({ bookId: walden.bookId, author: 'Henry David Thoreau', format: 'epub' });

      const theirs = (await readFile(csv, outsider)).json() as AnnotationImportFile;
      expect(theirs.books.map((book) => book.match)).toEqual(['none', 'none', 'none', 'none']);
    });

    it('finds a book from a typed title, a misspelt one, and the author the file names', async () => {
      const search = async (query: string, session = reader) => {
        const response = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/annotations/import/books?${query}`,
          headers: authHeader(session.accessToken),
        });
        return (response.json() as AnnotationImportBookSearchResponse).items.map((item) => item.bookId);
      };
      expect((await search('q=life+woods'))[0]).toBe(walden.bookId);
      expect((await search('q=Waldn+or+Life+in+Woods'))[0]).toBe(walden.bookId);
      expect((await search('q=Civil+Disobedience&author=Thoreau,+Henry+David'))[0]).toBe(walden.bookId);
      expect(await search('q=walden', outsider)).toEqual([]);
    });

    it('imports highlights with their places and dates, and adds nothing the second time', async () => {
      const csv =
        'book,text,note,color,highlightedAt\n' +
        'Walden,I wished to live deliberately,A note,pink,2019-05-04T10:20:30Z\n' +
        'Walden,"Simplify, simplify.",,,\n' +
        'Walden,Words that are nowhere in this book at all whatever,,,\n';
      const [book] = ((await readFile(csv)).json() as AnnotationImportFile).books;

      const check = await post('/check', { bookId: walden.bookId, rows: book.rows.map(({ text, cfi }) => ({ text, cfi })) });
      expect(check.json()).toEqual({
        bookId: walden.bookId,
        format: 'epub',
        searchable: true,
        added: 3,
        present: 0,
        deleted: 0,
        addedPlaced: 2,
        deletedPlaced: 0,
      });

      const [first, second] = await Promise.all([
        post('', { bookId: walden.bookId, rows: book.rows }),
        post('', { bookId: walden.bookId, rows: book.rows }),
      ]);
      const results = [first.json(), second.json()] as AnnotationImportResult[];
      expect(results.map((result) => result.added).sort()).toEqual([0, 3]);
      expect(results.reduce((sum, result) => sum + result.unplaced, 0)).toBe(1);

      const hub = await ctx.app.inject({ method: 'GET', url: '/api/v1/annotations?origins=import', headers: authHeader(reader.accessToken) });
      const list = hub.json() as AnnotationHubResponse;
      expect(list.total).toBe(3);
      expect(list.stats.originBreakdown).toEqual([{ origin: 'import', count: 3 }]);
      const dated = list.items.find((item) => item.note === 'A note')!;
      expect(dated).toMatchObject({ color: '#F472B6', origin: 'import', positionStatus: 'exact', highlightedAt: '2019-05-04T10:20:30.000Z' });
      expect(dated.cfi).toMatch(/^epubcfi\(\/6\/2!/);
      const review = await ctx.app.inject({ method: 'GET', url: '/api/v1/annotations?needsReview=true', headers: authHeader(reader.accessToken) });
      expect((review.json() as AnnotationHubResponse).items.map((item) => item.text)).toEqual([
        'Words that are nowhere in this book at all whatever',
      ]);
    });

    it('reads its own export back without adding anything', async () => {
      const exported = await ctx.app.inject({ method: 'GET', url: '/api/v1/annotations/export?format=csv', headers: authHeader(reader.accessToken) });
      const [book] = ((await readFile(exported.body)).json() as AnnotationImportFile).books;
      expect(book.candidates.map((candidate) => candidate.bookId)).toEqual([walden.bookId]);
      expect((await post('/check', { bookId: walden.bookId, rows: book.rows.map(({ text, cfi }) => ({ text, cfi })) })).json()).toMatchObject({
        added: 0,
        present: 3,
      });
    });

    it('counts for neither Readwise nor achievements, and offers devices only highlights with a place', async () => {
      expect(await ctx.app.get(ReadwiseRepository, { strict: false }).findNewHighlights(reader.userId, 0, 100)).toEqual([]);
      const achievements = ctx.app.get(AchievementRepository, { strict: false });
      expect(await achievements.countAnnotations(reader.userId, null)).toBe(0);
      expect(await achievements.hasAnyDayWithAnnotationCount(reader.userId, null, 1)).toBe(false);

      const sync = ctx.app.get(AnnotationSyncRepository, { strict: false });
      const offered = await sync.findAddCandidates(reader.userId, 'koreader', 'device', walden.bookId, 10, ['xpointer', 'cfi']);
      expect(offered.map((row) => row.text)).toEqual(['I wished to live deliberately', 'Simplify, simplify.']);
    });

    it('leaves deleted highlights in the trash unless they are asked back', async () => {
      const rows = [{ text: 'Simplify, simplify.' }];
      const [trashed] = await ctx.db
        .update(schema.annotations)
        .set({ deletedAt: new Date() })
        .where(and(eq(schema.annotations.userId, reader.userId), eq(schema.annotations.text, rows[0].text)))
        .returning({ id: schema.annotations.id });

      expect((await post('', { bookId: walden.bookId, rows })).json()).toMatchObject({ added: 0, restored: 0, unchanged: 1 });
      expect((await post('', { bookId: walden.bookId, rows, restoreDeleted: true })).json()).toMatchObject({ added: 0, restored: 1, unplaced: 0 });
      const [row] = await ctx.db.select().from(schema.annotations).where(eq(schema.annotations.id, trashed.id));
      expect(row.deletedAt).toBeNull();
    });

    it('refuses a book the account cannot open and a file it cannot read', async () => {
      const rows = [{ text: 'One' }];
      expect((await post('', { bookId: walden.bookId, rows }, outsider)).statusCode).toBe(404);
      expect((await post('/check', { bookId: walden.bookId, rows }, outsider)).statusCode).toBe(404);
      const unreadable = await readFile('nothing,useful\n1,2');
      expect(unreadable.statusCode).toBe(400);
      expect(unreadable.json()).toMatchObject({ errorCode: ANNOTATION_IMPORT_ERROR_CODES.missingColumns });
      expect((await readFile(`book,text\nWalden,${'x'.repeat(ANNOTATION_IMPORT_MAX_FILE_BYTES)}`)).statusCode).toBe(413);
    });

    it('takes one book with more rows than the usual body limit allows', async () => {
      const book = await addBook('A Very Long Read', 'Ada Parker', BODY);
      const rows = Array.from({ length: 4_000 }, (_, index) => ({ text: `Highlight number ${index} ${'of a long list '.repeat(25)}` }));
      const response = await post('', { bookId: book.bookId, rows });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ added: 4_000, unplaced: 4_000 });
    });
  });

  it('rejects unauthenticated access', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/annotations' });
    expect(response.statusCode).toBe(401);
  });
});
