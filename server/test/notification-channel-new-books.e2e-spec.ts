import { randomUUID } from 'crypto';
import { readFile, rename } from 'fs/promises';
import { dirname, join } from 'path';

import { eq } from 'drizzle-orm';
import {
  MAGAZINES_REGEX_METADATA,
  NotificationType,
  Permission,
  type BookDockFinalizeResult,
  type BookMergeJob,
  type ChannelDeliveryPage,
  type ChannelEvents,
  type LibraryDockAdminEntry,
  type PersonalChannel,
  type SharedChannel,
  type SharedChannelList,
  type UploadSessionResponse,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { BookDockFinalizeService } from '../src/modules/book-dock/book-dock-finalize.service';
import { directDownloadRoot } from '../src/modules/book-request/fulfillment/direct-download.service';
import { RequestImportService } from '../src/modules/book-request/fulfillment/request-import.service';
import { ChannelDispatcher } from '../src/modules/notification/channels/channel-dispatcher.service';
import { ChannelWorker } from '../src/modules/notification/channels/channel-worker.service';
import { NewBooksAnnouncer } from '../src/modules/notification/channels/new-books-announcer.service';
import { respond, startReceiver, type Receiver } from '../src/modules/notification/channels/testing/receiver';
import { NotificationService } from '../src/modules/notification/notification.service';
import { FileWatcherService } from '../src/modules/scanner/file-watcher.service';
import { triggerAndWaitForLibraryScan as scan, waitForCondition, type E2EContext } from './e2e/app-harness';
import {
  authHeader,
  buildMultipartBody,
  closeBookDockE2EContext,
  createBookDockE2EContext,
  createBookDockRow,
  createLibraryWithFolder,
  createUserAndLogin,
  getBookDockRow,
  grantLibraryAccess,
  type BookDockE2EContext,
  type CreatedLibrary,
} from './e2e/book-dock/book-dock-harness';
import { createCbzFixture, createEpubFixture, createM4bFixture, createPdfFixture } from './e2e/metadata-write/metadata-write-fixture-builder';

const SECRET = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
const NEW_BOOKS: ChannelEvents = { preset: 'custom', requestEvents: [], levels: {}, newBooks: 'all' };

interface Sent {
  type: string;
  data: { library?: { id: number }; count?: number; books?: { title: string | null; author?: string | null }[]; [field: string]: unknown };
}

/** Real files through every way into a library, and what a webhook hears of them. */
describe('Channels and new books (e2e)', { timeout: 90_000 }, () => {
  let ctx!: BookDockE2EContext;
  let receiver!: Receiver;

  beforeAll(async () => {
    ctx = await createBookDockE2EContext();
  }, 240_000);

  afterAll(() => closeBookDockE2EContext(ctx));

  beforeEach(async () => {
    // A file of an earlier test may leave its number on the disk to one of this test, which would then count as moved.
    await ctx.db.delete(schema.libraries);
    await ctx.db.delete(schema.bookRequests);
    receiver = await startReceiver(respond(204));
    await shared();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await settled();
    await ctx.db.delete(schema.notificationChannels);
    await receiver.close();
  });

  async function settled(): Promise<void> {
    // Whatever told the announcer may still be ending, as a scan does after its job is done.
    await ctx.app.get(NewBooksAnnouncer).flush();
    await ctx.app.get(ChannelDispatcher).idle();
    await ctx.app.get(ChannelWorker).idle();
  }

  async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, token = ctx.adminToken) {
    return ctx.app.inject({ method, url: `/api/v1${url}`, headers: authHeader(token), ...(payload ? { payload } : {}) });
  }

  async function shared(events: ChannelEvents = NEW_BOOKS, path = 'shared', settings: object = {}): Promise<SharedChannel> {
    const response = await call('POST', '/notification-channels/shared', {
      service: 'webhook',
      name: path,
      events,
      webhook: { url: `${receiver.url}/${path}`, signingSecret: SECRET, headers: [] },
      ...settings,
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as SharedChannel;
  }

  /** What arrived at a path since the last look, once everything that is under way has been sent. */
  async function heard(path = 'shared'): Promise<Sent[]> {
    await settled();
    const bodies = receiver.requests.filter((request) => request.path === `/${path}`).map(({ body }) => JSON.parse(body.toString()) as Sent);
    receiver.requests.splice(0);
    return bodies;
  }

  const titles = (sent: Sent[]) => sent.map(({ type, data }) => [type, data.count, data.books?.map(({ title }) => title)]);
  const saying = (...books: string[]) => [['books.added', books.length, books]];

  const epub = (library: CreatedLibrary, path: string, title: string) => createEpubFixture(library.folderPath, path, { title, uid: randomUUID() });

  async function scanned(library: CreatedLibrary): Promise<void> {
    await scan(ctx as unknown as E2EContext, library.libraryId);
  }

  async function upload(library: CreatedLibrary, fileName: string, title: string, url = `/libraries/${library.libraryId}/upload`) {
    const file = await createEpubFixture(ctx.fixture.rootPath, `${randomUUID()}.epub`, { title, uid: randomUUID() });
    const { body, boundary } = buildMultipartBody(fileName, await readFile(file), 'application/epub+zip');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1${url}`,
      headers: {
        ...authHeader(ctx.adminToken),
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': String(body.length),
      },
      payload: body,
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as { bookId: number };
  }

  async function filed(library: CreatedLibrary, title: string): Promise<BookDockFinalizeResult> {
    const row = await docked(library, title);
    return (await call('POST', '/book-dock/finalize', { fileIds: [row.id] })).json() as BookDockFinalizeResult;
  }

  const docked = (library: CreatedLibrary, title: string) =>
    createBookDockRow(ctx, {
      fileName: `${randomUUID()}.fb2`,
      selectedMetadata: { title, authors: ['Fixture Author'] },
      embeddedMetadata: { title, authors: ['Fixture Author'] },
      targetLibraryId: library.libraryId,
      targetFolderId: library.libraryFolderId,
    });

  const booksOf = (library: CreatedLibrary) =>
    ctx.db
      .select({ id: schema.books.id, status: schema.books.status })
      .from(schema.books)
      .where(eq(schema.books.libraryId, library.libraryId))
      .orderBy(schema.books.id);

  describe('are told once of what comes in', () => {
    it('with the first scan of a library, and with a later one only of what is new', async () => {
      const library = await createLibraryWithFolder(ctx, { name: `Fiction ${randomUUID()}` });
      for (const title of ['One', 'Two']) await epub(library, `${title}/${title}.epub`, title);
      await scanned(library);
      const [first, ...others] = await heard();
      expect(others).toEqual([]);
      expect(first).toMatchObject({
        type: 'books.added',
        data: { library: { id: library.libraryId, name: expect.stringContaining('Fiction') }, count: 2 },
      });
      expect(first.data.books?.map(({ title }) => title).sort()).toEqual(['One', 'Two']);

      await epub(library, 'Three/Three.epub', 'Three');
      await scanned(library);
      expect(titles(await heard())).toEqual(saying('Three'));
      await scanned(library);
      expect(await heard()).toEqual([]);
    });

    it('with several scans that follow each other', async () => {
      const library = await createLibraryWithFolder(ctx);
      for (const title of ['One', 'Two', 'Three']) {
        await epub(library, `${title}/${title}.epub`, title);
        await scanned(library);
      }
      expect(titles(await heard())).toEqual(saying('One', 'Two', 'Three'));
    });

    it('from the folder that is watched', async () => {
      const library = await createLibraryWithFolder(ctx);
      const watcher = ctx.app.get(FileWatcherService);
      await watcher.startWatcher(library.libraryId, [library.folderPath]);
      try {
        await epub(library, 'Seen/Seen.epub', 'Seen');
        await waitForCondition(async () => expect(await booksOf(library)).toEqual([expect.objectContaining({ status: 'present' })]), 30_000);
        await waitForCondition(async () => expect(titles(await heard())).toEqual(saying('Seen')), 10_000);
      } finally {
        await watcher.stopWatcher(library.libraryId);
      }
    });

    it('from an upload, in one piece and in several, together', async () => {
      const library = await createLibraryWithFolder(ctx);
      await upload(library, 'small.epub', 'Small');

      const bytes = await readFile(await createEpubFixture(ctx.fixture.rootPath, `${randomUUID()}.epub`, { title: 'In pieces', uid: randomUUID() }));
      const created = await call('POST', '/uploads', {
        target: { kind: 'library', libraryId: library.libraryId, folderId: library.libraryFolderId },
        filename: 'pieces.epub',
        sizeBytes: bytes.length,
        idempotencyKey: randomUUID(),
      });
      expect(created.statusCode, created.body).toBe(201);
      const { id } = created.json<UploadSessionResponse>();
      const half = Math.floor(bytes.length / 2);
      for (const [offset, piece] of [
        [0, bytes.subarray(0, half)],
        [half, bytes.subarray(half)],
      ] as const) {
        const { body, boundary } = buildMultipartBody('chunk', piece, 'application/octet-stream');
        const sent = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/uploads/${id}/chunks`,
          headers: {
            ...authHeader(ctx.adminToken),
            'upload-offset': String(offset),
            'content-type': `multipart/form-data; boundary=${boundary}`,
            'content-length': String(body.length),
          },
          payload: body,
        });
        expect(sent.statusCode, sent.body).toBe(201);
      }
      expect((await call('POST', `/uploads/${id}/complete`)).statusCode).toBe(202);
      // Completing it a second time brings no second book.
      await call('POST', `/uploads/${id}/complete`);

      // The title is read from the file a moment after the book is there, and the message long after that.
      const named = () =>
        ctx.db
          .select({ title: schema.bookMetadata.title })
          .from(schema.bookMetadata)
          .innerJoin(schema.books, eq(schema.books.id, schema.bookMetadata.bookId))
          .where(eq(schema.books.libraryId, library.libraryId));
      await waitForCondition(async () => expect((await named()).map(({ title }) => title).sort()).toEqual(['In pieces', 'Small']));
      expect(titles(await heard())).toEqual(saying('Small', 'In pieces'));
      await scanned(library);
      expect(await heard()).toEqual([]);
    });

    it('from the Book Dock, filed by hand and by itself', async () => {
      const library = await createLibraryWithFolder(ctx);
      expect(await filed(library, 'By hand')).toMatchObject({ succeeded: 1 });
      expect(titles(await heard())).toEqual(saying('By hand'));

      const enabled = await call('PUT', `/book-dock/docks/${library.libraryId}`, {
        enabled: true,
        autoFinalizeEnabled: true,
        autoFinalizeMetadataMode: 'embedded_only',
      });
      const { dock } = enabled.json() as LibraryDockAdminEntry;
      const row = await docked(library, 'By itself');
      await ctx.db.update(schema.bookDockFiles).set({ dockId: dock!.id }).where(eq(schema.bookDockFiles.id, row.id));
      await ctx.app.get(BookDockFinalizeService).triggerAutoFinalize(row.id);
      expect(await getBookDockRow(ctx, row.id)).toBeUndefined();
      expect(titles(await heard())).toEqual(saying('By itself'));
    });

    it('from folders of comics and of magazines', async () => {
      const comics = await createLibraryWithFolder(ctx, { mode: 'book_per_file' });
      await createCbzFixture(comics.folderPath, 'Saga/Saga 001.cbz');
      await scanned(comics);
      const magazines = await createLibraryWithFolder(ctx, { mode: 'book_per_file' });
      await ctx.db.update(schema.libraries).set({ regexMetadata: MAGAZINES_REGEX_METADATA }).where(eq(schema.libraries.id, magazines.libraryId));
      await createPdfFixture(magazines.folderPath, 'Amazing Stories/1926/Amazing Stories 1926-05 No 2.pdf');
      await scanned(magazines);

      const sent = await heard();
      expect(sent.map(({ data }) => [data.library?.id, data.count]).sort()).toEqual([
        [comics.libraryId, 1],
        [magazines.libraryId, 1],
      ]);
    });
  });

  describe('hear nothing', () => {
    it('of a book that was away for a while', async () => {
      const library = await createLibraryWithFolder(ctx);
      const path = await epub(library, 'Lost/Lost.epub', 'Lost');
      await scanned(library);
      await heard();

      await rename(dirname(path), join(ctx.fixture.rootPath, 'elsewhere'));
      await scanned(library);
      expect(await booksOf(library)).toEqual([expect.objectContaining({ status: 'missing' })]);
      await rename(join(ctx.fixture.rootPath, 'elsewhere'), dirname(path));
      await scanned(library);
      expect(await booksOf(library)).toEqual([expect.objectContaining({ status: 'present' })]);
      expect(await heard()).toEqual([]);
    });

    it('of a move to another library, by hand or on the disk', async () => {
      const [from, to] = [await createLibraryWithFolder(ctx), await createLibraryWithFolder(ctx)];
      await epub(from, 'Moved/Moved.epub', 'Moved');
      await epub(from, 'Dragged/Dragged.epub', 'Dragged');
      await scanned(from);
      expect(await heard()).toHaveLength(1);
      const [moved] = await booksOf(from);

      const answer = await call('POST', '/books/move', {
        selection: { bookIds: [moved.id] },
        targetLibraryId: to.libraryId,
        targetFolderId: to.libraryFolderId,
        collisionPolicy: 'suggested',
      });
      expect(answer.body).toContain('"succeeded":1');
      const [{ folderPath }] = await ctx.db.select().from(schema.books).where(eq(schema.books.libraryId, from.libraryId));
      await rename(folderPath, join(to.folderPath, 'Dragged'));
      await scanned(to);
      await scanned(from);
      expect((await booksOf(to)).map(({ status }) => status)).toEqual(['present', 'present']);
      expect(await heard()).toEqual([]);
    });

    it('of a file that joins a book, by upload, from the dock, or found by a scan', async () => {
      const library = await createLibraryWithFolder(ctx);
      const { bookId } = await upload(library, 'joined.epub', 'Joined');
      await heard();
      const [{ folderPath }] = await ctx.db.select().from(schema.books).where(eq(schema.books.id, bookId));

      const pdf = await readFile(await createPdfFixture(ctx.fixture.rootPath, `${randomUUID()}.pdf`, 'Joined'));
      const { body, boundary } = buildMultipartBody('joined.pdf', pdf, 'application/pdf');
      const attached = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/books/${bookId}/files`,
        headers: {
          ...authHeader(ctx.adminToken),
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': String(body.length),
        },
        payload: body,
      });
      expect(attached.statusCode, attached.body).toBeLessThan(300);

      const row = await docked(library, 'Joined');
      const joined = await call('POST', '/book-dock/finalize', { fileIds: [row.id], overrides: [{ fileId: row.id, joinBook: { bookId } }] });
      expect(joined.json()).toMatchObject({ succeeded: 1, results: [{ bookId }] });

      await createCbzFixture(folderPath, 'joined.cbz');
      await scanned(library);
      expect(await booksOf(library)).toEqual([expect.objectContaining({ id: bookId })]);
      expect(await heard()).toEqual([]);
    });

    it('of a filing that was taken back, or a book that is merged away before the message', async () => {
      const library = await createLibraryWithFolder(ctx);
      const finalize = ctx.app.get(BookDockFinalizeService) as unknown as { applyFiledMetadata: () => Promise<void> };
      vi.spyOn(finalize, 'applyFiledMetadata').mockRejectedValueOnce(new Error('disk full'));
      expect(await filed(library, 'Taken back')).toMatchObject({ succeeded: 0, failed: 1 });
      expect(await booksOf(library)).toEqual([]);
      expect(await heard()).toEqual([]);

      await epub(library, 'Kept/Kept.epub', 'Kept');
      await createM4bFixture(library.folderPath, 'Merged/Merged.m4b', { title: 'Merged' });
      await scanned(library);
      const [kept, merged] = await booksOf(library);
      const request = { targetBookId: kept.id, sourceBookIds: [merged.id] };
      const preview = await call('POST', '/books/merge/preview', request);
      expect(preview.json(), preview.body).toMatchObject({ blockers: [] });
      const started = await call('POST', '/books/merge', { ...request, previewToken: preview.json<{ previewToken: string }>().previewToken });
      expect(started.statusCode, started.body).toBe(202);
      await waitForCondition(async () => {
        const job = (await call('GET', `/books/merge/jobs/${started.json<{ jobId: number }>().jobId}`)).json() as BookMergeJob;
        expect(job, JSON.stringify(job)).toMatchObject({ status: 'done' });
      }, 60_000);
      expect((await heard()).map(({ data }) => data.count)).toEqual([1]);
    });

    it('of a library they did not choose, or one that is gone before the message', async () => {
      const [chosen, other, gone] = [await createLibraryWithFolder(ctx), await createLibraryWithFolder(ctx), await createLibraryWithFolder(ctx)];
      const { id } = await shared({ ...NEW_BOOKS, newBooks: [chosen.libraryId, gone.libraryId] }, 'some');
      for (const library of [chosen, other, gone]) {
        await epub(library, 'Book/Book.epub', 'Book');
        await scanned(library);
      }
      await ctx.db.delete(schema.libraries).where(eq(schema.libraries.id, gone.libraryId));
      expect((await heard('some')).map(({ data }) => data.library?.id)).toEqual([chosen.libraryId]);

      const chosenNow = async () =>
        ((await call('GET', '/notification-channels/shared')).json() as SharedChannelList).channels.find((channel) => channel.id === id)?.events
          .newBooks;
      expect(await chosenNow()).toEqual([chosen.libraryId]);
      await ctx.db.delete(schema.libraries).where(eq(schema.libraries.id, chosen.libraryId));
      expect(await chosenNow()).toBe('off');
    });
  });

  it('are told by two servers of one database only once', async () => {
    const other = await createBookDockE2EContext();
    try {
      const library = await createLibraryWithFolder(ctx);
      for (let index = 1; index <= 12; index += 1) await epub(library, `Book ${index}/Book.epub`, `Book ${index}`);
      const told: number[] = [];
      // It has a data folder of its own here, and so another key than the one that sealed the address.
      await other.app.get(ChannelWorker).onApplicationShutdown();
      for (const { app } of [ctx, other]) {
        const announcer = app.get(NewBooksAnnouncer);
        const record = announcer.record.bind(announcer);
        vi.spyOn(announcer, 'record').mockImplementation((libraryId, ids) => {
          told.push(...ids);
          record(libraryId, ids);
        });
      }
      await Promise.all([ctx, other].map((context) => scan(context as unknown as E2EContext, library.libraryId)));
      const ids = (await booksOf(library)).map(({ id }) => id);
      expect(ids).toHaveLength(12);
      expect(told.sort((a, b) => a - b)).toEqual(ids);

      await other.app.get(NewBooksAnnouncer).flush();
      await other.app.get(ChannelDispatcher).idle();
      expect((await heard()).reduce((sum, { data }) => sum + (data.count ?? 0), 0)).toBe(12);
    } finally {
      await closeBookDockE2EContext(other);
    }
  });

  it('are told of what waits when the server stops in the ordinary way', async () => {
    const other = await createBookDockE2EContext();
    const library = await createLibraryWithFolder(other);
    await epub(library, 'Last/Last.epub', 'Last');
    await scan(other as unknown as E2EContext, library.libraryId);
    await closeBookDockE2EContext(other);
    const rows = await ctx.db.select().from(schema.notificationDeliveries).where(eq(schema.notificationDeliveries.event, 'books_added'));
    expect(rows.flatMap(({ facts }) => facts.map(({ books }) => books?.[0]?.title))).toEqual(['Last']);
  });

  /** A request is approved at once, and its book comes in. */
  async function requested(library: CreatedLibrary, title: string, token: string, onceApproved?: (requestId: number) => Promise<void>) {
    const submitted = await call(
      'POST',
      '/book-requests',
      { title, mediaKind: 'ebook', targetLibraryId: library.libraryId, targetFolderId: library.libraryFolderId },
      token,
    );
    expect(submitted.statusCode, submitted.body).toBe(201);
    const requestId = submitted.json<{ request: { id: number } }>().request.id;
    await onceApproved?.(requestId);

    const contentPath = await createEpubFixture(directDownloadRoot(ctx.fixture.booksPath), `${requestId}/${title}.epub`, { title });
    const [download] = await ctx.db
      .insert(schema.bookRequestDownloads)
      .values({ requestId, source: 'direct_url', status: 'importing', releaseTitle: title, contentPath })
      .returning();
    expect(await ctx.app.get(RequestImportService).importDownload(download)).toBe(true);
    await waitForCondition(async () => expect((await call('GET', `/book-requests/${requestId}`)).json()).toMatchObject({ status: 'available' }));
  }

  /** What went into the queues of readers. */
  async function queuedForReaders(): Promise<string[]> {
    const rows = await ctx.db
      .select({ name: schema.notificationChannels.name, event: schema.notificationDeliveries.event, userId: schema.notificationChannels.userId })
      .from(schema.notificationDeliveries)
      .innerJoin(schema.notificationChannels, eq(schema.notificationChannels.id, schema.notificationDeliveries.channelId));
    return rows
      .filter(({ userId }) => userId !== null)
      .map(({ name, event }) => `${name}: ${event}`)
      .sort();
  }

  describe('and readers', () => {
    async function reader(name: string, library: CreatedLibrary | null, permissions: Permission[] = [], settings?: object) {
      const session = await createUserAndLogin(ctx, {
        permissions: [Permission.NotificationAccess, Permission.BookRequestAccess, ...permissions],
      });
      if (library) await grantLibraryAccess(ctx, session.userId, library.libraryId, 'editor');
      if (settings) await ctx.db.update(schema.users).set({ settings }).where(eq(schema.users.id, session.userId));
      // Not through the form: a reader's webhook may not call this machine.
      const base = await shared(NEW_BOOKS, name);
      const [{ config, secretsEnc }] = await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, base.id));
      await ctx.db.insert(schema.notificationChannels).values({
        service: 'webhook',
        name,
        userId: session.userId,
        config,
        secretsEnc,
        events: { ...NEW_BOOKS, requestEvents: [NotificationType.BookRequestAvailable, 'book_request_auto_approved'] },
      });
      await call('PATCH', `/notification-channels/shared/${base.id}`, { status: 'off' });
      return session;
    }

    it('hear of the libraries they see, without a number or a title when books are hidden from them', async () => {
      const library = await createLibraryWithFolder(ctx);
      await reader('sees', library);
      await reader('hides', library, [], { libraryVisibility: { hidden: { shelves: [library.libraryId] } } });
      await reader('stranger', null);
      const limited = await reader('limited', library);
      const [tag] = await ctx.db
        .insert(schema.tags)
        .values({ name: `hidden-${randomUUID()}` })
        .returning();
      await ctx.db.insert(schema.userContentFilterTags).values({ userId: limited.userId, filterType: 'exclude', tagId: tag.id });

      const rowsFor = async () => {
        const rows = await ctx.db
          .select({ name: schema.notificationChannels.name, facts: schema.notificationDeliveries.facts, userId: schema.notificationChannels.userId })
          .from(schema.notificationDeliveries)
          .innerJoin(schema.notificationChannels, eq(schema.notificationChannels.id, schema.notificationDeliveries.channelId));
        return Object.fromEntries(rows.flatMap(({ name, facts, userId }) => (userId === null ? [] : [[name, facts[0]]])));
      };
      await epub(library, 'Seen/Seen.epub', 'Seen');
      await scanned(library);
      await settled();

      const facts = await rowsFor();
      expect(Object.keys(facts).sort()).toEqual(['limited', 'sees']);
      expect(facts.sees).toMatchObject({ count: 1, books: [{ title: 'Seen' }] });
      expect(facts.limited).toEqual({ library: { id: library.libraryId, name: expect.any(String) }, path: `/library/${library.libraryId}` });
    });

    it('hear of their own request once, and everybody else of a new book', async () => {
      const library = await createLibraryWithFolder(ctx, { allowedFormats: ['epub'] });
      const maya = await reader('maya', library, [Permission.BookRequestAutoApprove]);
      await reader('tom', library);
      await shared({ ...NEW_BOOKS, newBooks: 'off', requestEvents: ['book_request_auto_approved'] }, 'approved');
      const bell = vi.spyOn(ctx.app.get(NotificationService), 'notify');

      await requested(library, 'Wanted', maya.accessToken, async (requestId) => {
        // Nobody waits for it, the answer to the request least of all.
        await waitForCondition(async () => {
          await settled();
          expect(receiver.requests.map(({ path }) => path)).toContain('/approved');
        });
        const approved = receiver.requests.filter(({ path }) => path === '/approved').map(({ body }) => JSON.parse(body.toString()) as Sent);
        expect(approved).toEqual([
          expect.objectContaining({
            type: 'book_request.auto_approved',
            data: expect.objectContaining({
              request: { id: requestId, status: 'approved', formats: ['ebook'] },
              book: { title: 'Wanted', author: null },
            }),
          }),
        ]);
        // Not under the bell: neither a row nor a number, and not in the reader's own channel, who did it.
        expect(bell.mock.calls.map(([{ type }]) => type)).not.toContain('book_request_auto_approved');
        expect(await ctx.db.select().from(schema.notifications).where(eq(schema.notifications.type, 'book_request_auto_approved'))).toEqual([]);
      });

      expect(titles(await heard())).toEqual(saying('Wanted'));
      expect(await queuedForReaders()).toEqual(['maya: book_request_available', 'tom: books_added']);
    });

    it('hear of their own request as a new book when they hide the request pages, and so get no other word of it', async () => {
      const library = await createLibraryWithFolder(ctx, { allowedFormats: ['epub'] });
      const ana = await reader('ana', library, [Permission.BookRequestAutoApprove], { showBookRequests: false });
      await requested(library, 'Unannounced', ana.accessToken);
      await settled();

      expect(await queuedForReaders()).toEqual(['ana: books_added']);
    });

    it('hear of a book that was moved on within the minute where it is then, and only who sees it there', async () => {
      const [from, to] = [await createLibraryWithFolder(ctx), await createLibraryWithFolder(ctx)];
      await reader('sees-from', from);
      await reader('sees-to', to);
      await shared({ ...NEW_BOOKS, newBooks: [from.libraryId] }, 'from');
      await shared({ ...NEW_BOOKS, newBooks: [to.libraryId] }, 'to');
      for (const title of ['Stays', 'Moves']) await epub(from, `${title}/${title}.epub`, title);
      await scanned(from);
      const named = await ctx.db
        .select({ id: schema.bookMetadata.bookId, title: schema.bookMetadata.title })
        .from(schema.bookMetadata)
        .where(eq(schema.bookMetadata.title, 'Moves'));
      const moved = await call('POST', '/books/move', {
        selection: { bookIds: [named[0].id] },
        targetLibraryId: to.libraryId,
        targetFolderId: to.libraryFolderId,
        collisionPolicy: 'suggested',
      });
      expect(moved.body).toContain('"succeeded":1');

      await settled();
      const sent = (path: string) =>
        receiver.requests
          .filter((request) => request.path === `/${path}`)
          .map(({ body }) => JSON.parse(body.toString()) as Sent)
          .map(({ data }) => [data.library?.id, data.books?.map(({ title }) => title)]);
      expect(sent('from')).toEqual([[from.libraryId, ['Stays']]]);
      expect(sent('to')).toEqual([[to.libraryId, ['Moves']]]);
      expect(await queuedForReaders()).toEqual(['sees-from: books_added', 'sees-to: books_added']);
    });
  });

  it('do not name a requested book again in a shared channel that says that it is ready', async () => {
    const library = await createLibraryWithFolder(ctx, { allowedFormats: ['epub'] });
    const ready = await shared({ ...NEW_BOOKS, requestEvents: [NotificationType.BookRequestAvailable] }, 'ready');
    await requested(library, 'Wanted', ctx.adminToken);
    await epub(library, 'Other/Other.epub', 'Not asked for');
    await scanned(library);
    await settled();
    const of = (path: string) =>
      titles(receiver.requests.filter((request) => request.path === `/${path}`).map(({ body }) => JSON.parse(body.toString()) as Sent));
    expect(of('ready')).toEqual(expect.arrayContaining([['book_request.available', undefined, undefined], ...saying('Not asked for')]));
    expect(of('ready')).toHaveLength(2);
    expect(of('shared')).toEqual([['books.added', 2, expect.arrayContaining(['Wanted', 'Not asked for'])]]);

    receiver.requests.splice(0);
    await call('PATCH', `/notification-channels/shared/${ready.id}`, { events: NEW_BOOKS });
    await requested(library, 'Second', ctx.adminToken);
    expect(titles(await heard('ready'))).toEqual(saying('Second'));
  });

  describe('and somebody who sets channels up and sees one library', () => {
    const TITLE = 'Under the floorboards';
    let open!: CreatedLibrary;
    let cellar!: CreatedLibrary;
    let userId!: number;
    let token!: string;
    let answers!: string[];

    beforeEach(async () => {
      open = await createLibraryWithFolder(ctx, { name: `Open ${randomUUID()}` });
      cellar = await createLibraryWithFolder(ctx, { name: `Cellar ${randomUUID()}` });
      ({ userId, accessToken: token } = await createUserAndLogin(ctx, {
        permissions: [Permission.NotificationAccess, Permission.ManageAppSettings],
      }));
      await grantLibraryAccess(ctx, userId, open.libraryId);
      answers = [];
    });
    // Whatever they tried, no answer told them more than that there is a library they cannot see.
    afterEach(() => {
      expect(answers.length).toBeGreaterThan(0);
      expect(answers.join('\n')).not.toMatch(/floorboards|Cellar/i);
      expect(answers.join('\n')).not.toContain(`/library/${cellar.libraryId}`);
    });

    async function ask(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
      const response = await call(method, `/notification-channels/shared${url}`, payload, token);
      answers.push(response.body);
      return response;
    }
    const codeOf = async (asked: ReturnType<typeof ask>) => {
      const response = await asked;
      return response.statusCode < 300 ? 'accepted' : (response.json() as { errorCode: string }).errorCode;
    };
    const some = (...newBooks: number[]): ChannelEvents => ({ ...NEW_BOOKS, newBooks });
    const webhookTo = (path: string) => ({ url: `${receiver.url}/${path}`, signingSecret: SECRET, headers: [] });
    async function hide(): Promise<void> {
      await epub(cellar, 'Hidden/Hidden.epub', TITLE);
      await scanned(cellar);
    }
    const deliveries = async () => ((await ask('GET', '/deliveries')).json() as ChannelDeliveryPage).items;

    it('gives a new channel only that one', async () => {
      const make = (events: object) => ask('POST', '', { service: 'webhook', name: 'Theirs', events, webhook: webhookTo('theirs') });
      const preset = { preset: 'everything', requestEvents: [], levels: {}, newBooks: 'all' };
      const made = (await make(preset)).json() as SharedChannel;
      expect(made.events).toMatchObject({ preset: 'custom', newBooks: [open.libraryId], levels: { scanning: 'all' } });
      expect(await codeOf(make(NEW_BOOKS))).toBe('LIBRARY_NOT_VISIBLE');
      expect(await codeOf(make(some(open.libraryId, cellar.libraryId)))).toBe('LIBRARY_NOT_VISIBLE');

      await hide();
      await epub(open, 'Seen/Seen.epub', 'Seen');
      await scanned(open);
      expect(titles((await heard('theirs')).filter(({ type }) => type === 'books.added'))).toEqual(saying('Seen'));

      await ctx.db.delete(schema.userLibraryAccess).where(eq(schema.userLibraryAccess.userId, userId));
      expect(((await make(preset)).json() as SharedChannel).events).toMatchObject({ preset: 'custom', newBooks: 'off' });
    });

    it('keeps or narrows a choice that goes further, and cannot send it anywhere else', async () => {
      const wide = await shared({ preset: 'everything', requestEvents: [], levels: {}, newBooks: 'all' }, 'wide');
      const change = (payload: object) => codeOf(ask('PATCH', `/${wide.id}`, payload));

      for (const kept of [{ name: 'Renamed' }, { status: 'off' }, { status: 'active' }, { events: NEW_BOOKS }, {}]) {
        expect(await change(kept)).toBe('accepted');
      }
      for (const webhook of [
        { url: `${receiver.url}/theirs`, signingSecret: SECRET },
        { signingSecret: `whsec_${Buffer.alloc(32, 8).toString('base64')}` },
        { headers: [{ name: 'X-Copy', value: 'yes' }] },
        { bodyTemplate: '{"text": "{{title}}"}' },
      ]) {
        const refusal = await ask('PATCH', `/${wide.id}`, { webhook });
        expect(refusal.statusCode).toBe(409);
        expect(refusal.json()).toMatchObject({ errorCode: 'DESTINATION_LOCKED', errorMeta: { field: Object.keys(webhook)[0] } });
      }
      await hide();
      expect(titles(await heard('wide'))).toEqual(saying(TITLE));

      expect(await change({ events: some(open.libraryId) })).toBe('accepted');
      expect(await change({ events: NEW_BOOKS })).toBe('LIBRARY_NOT_VISIBLE');
      expect(await change({ events: some(cellar.libraryId) })).toBe('LIBRARY_NOT_VISIBLE');
      expect(await change({ events: { ...NEW_BOOKS, newBooks: 'off' } })).toBe('accepted');
      expect(await change({ events: NEW_BOOKS })).toBe('LIBRARY_NOT_VISIBLE');
      expect(await change({ webhook: webhookTo('theirs') })).toBe('accepted');
    });

    it('reads in the log and in the list only that there was something, and cannot have it sent again', async () => {
      const wide = await shared(NEW_BOOKS, 'wide');
      await hide();
      await epub(open, 'Seen/Seen.epub', 'Seen');
      await scanned(open);
      await settled();

      const items = (await deliveries()).filter(({ channelId }) => channelId === wide.id);
      expect(items.map(({ outOfSight, facts }) => [outOfSight, facts[0]?.books?.[0].title]).sort()).toEqual([
        [false, 'Seen'],
        [true, undefined],
      ]);
      const { id } = items.find(({ outOfSight }) => outOfSight)!;
      await ask('GET', '');
      expect(await codeOf(ask('POST', `/deliveries/${id}/resend`))).toBe('LIBRARY_NOT_VISIBLE');

      // Nor through a channel that is only theirs by now, at an address of their own.
      await ask('PATCH', `/${wide.id}`, { events: some(open.libraryId), webhook: webhookTo('theirs') });
      receiver.requests.splice(0);
      expect(await codeOf(ask('POST', `/deliveries/${id}/resend`))).toBe('LIBRARY_NOT_VISIBLE');
      expect(await heard('theirs')).toEqual([]);

      const whole = (await call('GET', '/notification-channels/shared/deliveries')).json() as ChannelDeliveryPage;
      expect(whole.items.find((item) => item.id === id)).toMatchObject({ outOfSight: false, facts: [{ books: [{ title: TITLE }] }] });
      expect((await call('POST', `/notification-channels/shared/deliveries/${id}/resend`)).statusCode).toBe(200);
    });

    it('does not get a message that was on its way or waiting when they took the channel over', async () => {
      await ctx.db.delete(schema.notificationChannels);
      const wide = await shared(NEW_BOOKS, 'wide');
      let refuse!: () => void;
      const held = new Promise<void>((resolve) => (refuse = resolve));
      receiver.answers.splice(0, 1, (response) => void held.then(() => response.writeHead(500).end()), respond(204));
      await hide();
      await ctx.app.get(NewBooksAnnouncer).flush();
      await waitForCondition(() => expect(receiver.requests.map(({ path }) => path)).toEqual(['/wide']));

      expect(await codeOf(ask('PATCH', `/${wide.id}`, { events: some(open.libraryId), webhook: webhookTo('theirs') }))).toBe('accepted');
      refuse();
      expect(await heard('theirs')).toEqual([]);
      expect(await deliveries()).toEqual([expect.objectContaining({ outOfSight: true, status: 'dropped', nextAttemptAt: null })]);
    });
  });

  it('give a webhook with a text of its own just that text, also in a test, and say where a wrong one is wrong', async () => {
    const library = await createLibraryWithFolder(ctx);
    const bodyTemplate = '{"text": "{{title}}", "what": "{{type}}", "about": "{{book.title}}"}';
    const own = { url: `${receiver.url}/own`, signingSecret: SECRET, headers: [], bodyTemplate };
    const channel = await shared(NEW_BOOKS, 'own', { webhook: own });
    expect(channel).toMatchObject({ webhook: { bodyTemplate } });
    const [row] = await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, channel.id));
    expect(row).toMatchObject({ bodyTemplate, config: { host: expect.any(String) } });
    expect(row.config).not.toHaveProperty('bodyTemplate');

    await epub(library, 'A "quoted" one/Book.epub', 'A "quoted" one');
    await scanned(library);
    expect(await heard('own')).toEqual([{ text: expect.stringContaining('A "quoted" one'), what: 'books.added', about: 'A "quoted" one' }]);

    await call('PATCH', `/notification-channels/shared/${channel.id}`, { hideDetails: true });
    await epub(library, 'Secret/Secret.epub', 'Secret');
    await scanned(library);
    const [hidden] = await heard('own');
    expect(JSON.stringify(hidden)).not.toContain('Secret');

    const test = await call('POST', '/notification-channels/shared/test', { service: 'webhook', channelId: channel.id, webhook: {} });
    expect(test.json(), test.body).toMatchObject({ ok: true });
    expect(await heard('own')).toEqual([{ text: expect.any(String), what: 'test', about: '' }]);

    const wrong = await call('PATCH', `/notification-channels/shared/${channel.id}`, { webhook: { bodyTemplate: '{\n  "a": "{{book.titel}}"\n}' } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({
      errorCode: 'CHANNEL_INVALID',
      errorMeta: { field: 'bodyTemplate', reason: 'unknown_variable', line: 2, column: 9, variable: 'book.titel' },
    });
    expect((await call('PATCH', `/notification-channels/shared/${channel.id}`, { webhook: { bodyTemplate: 'a'.repeat(8193) } })).statusCode).toBe(
      400,
    );

    const standard = await call('PATCH', `/notification-channels/shared/${channel.id}`, { webhook: { bodyTemplate: null } });
    expect(standard.json()).toMatchObject({ webhook: { bodyTemplate: null } });
    const [after] = await ctx.db.select().from(schema.notificationChannels).where(eq(schema.notificationChannels.id, channel.id));
    expect(after.bodyTemplate).toBeNull();
  });

  it('take a reader’s own text the same way', async () => {
    const session = await createUserAndLogin(ctx, { permissions: [Permission.NotificationAccess, Permission.BookRequestAccess] });
    const webhook = { url: 'https://hooks.example.com/a', signingSecret: SECRET, headers: [], bodyTemplate: '["{{title}}"]' };
    const payload = { service: 'webhook', name: 'Mine', events: NEW_BOOKS, webhook };
    const made = await call('POST', '/notification-channels/mine', payload, session.accessToken);
    expect(made.statusCode, made.body).toBe(201);
    expect((made.json() as PersonalChannel).webhook).toMatchObject({ bodyTemplate: '["{{title}}"]' });
    const wrong = await call(
      'POST',
      '/notification-channels/mine',
      { ...payload, webhook: { ...webhook, bodyTemplate: '[{{title}}]' } },
      session.accessToken,
    );
    expect(wrong.json()).toMatchObject({ errorMeta: { field: 'bodyTemplate', reason: 'not_quoted', line: 1, column: 2, variable: 'title' } });
  });
});
