import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';
import { AUDIOBOOK_UP_NEXT_MAX, type AudiobookManifest, type AudiobookPlaybackState, type AudiobookUpNext } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const SCENARIO_TIMEOUT_MS = 60_000;
const BROWSER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const APP_AGENT = 'BookOrbit/412 CFNetwork/1568.100.1 Darwin/24.0.0';

interface FileSpec {
  name: string;
  format: string;
  durationSeconds?: number | null;
  sortOrder?: number;
}

describe('Audiobook Up Next and playback client kind (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let reader!: TestUserSession;
  let otherReader!: TestUserSession;
  let shelf!: CreatedLibrary;
  let hiddenShelf!: CreatedLibrary;
  let nextIno = 1;
  const book: Record<'single' | 'tracks' | 'third' | 'ebook' | 'hidden', number> = { single: 0, tracks: 0, third: 0, ebook: 0, hidden: 0 };

  async function createBook(library: CreatedLibrary, title: string | null, files: FileSpec[], durationSeconds: number | null = null) {
    const slug = `up-next-${randomUUID()}`;
    const [row] = await ctx.db
      .insert(schema.books)
      .values({
        libraryId: library.libraryId,
        libraryFolderId: library.libraryFolderId,
        folderPath: `${library.folderPath}/${slug}`,
        status: 'present',
      })
      .returning({ id: schema.books.id });
    const bookId = row!.id;
    await ctx.db.insert(schema.bookMetadata).values({ bookId, title, durationSeconds });
    await ctx.db.insert(schema.bookFiles).values(
      files.map((file) => ({
        bookId,
        libraryFolderId: library.libraryFolderId,
        absolutePath: `${library.folderPath}/${slug}/${file.name}`,
        relPath: `${slug}/${file.name}`,
        ino: BigInt(nextIno++),
        sizeBytes: 4096,
        format: file.format,
        role: 'content' as const,
        durationSeconds: file.durationSeconds ?? null,
        sortOrder: file.sortOrder ?? null,
      })),
    );
    return bookId;
  }

  async function addAuthors(bookId: number, names: string[]) {
    const rows = await ctx.db
      .insert(schema.authors)
      .values(names.map((name) => ({ name: `${name} ${randomUUID().slice(0, 8)}` })))
      .returning({ id: schema.authors.id, name: schema.authors.name });
    await ctx.db
      .insert(schema.bookAuthors)
      .values(rows.map((author, index) => ({ bookId, authorId: author.id, displayOrder: names.length - index })));
    return [...rows].reverse().map((author) => author.name);
  }

  function upNext(user: TestUserSession, request: { method: 'GET' | 'PUT' | 'POST' | 'DELETE'; path?: string; payload?: unknown }) {
    return ctx.app.inject({
      method: request.method,
      url: `/api/v1/audiobooks/up-next${request.path ?? ''}`,
      headers: authHeader(user.accessToken),
      ...(request.payload === undefined ? {} : { payload: request.payload as Record<string, unknown> }),
    });
  }

  const ids = (response: { json: <T>() => T }) => response.json<AudiobookUpNext>().items.map((item) => item.bookId);

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    shelf = await createLibraryWithFolder(ctx, { name: `up-next-${randomUUID()}` });
    hiddenShelf = await createLibraryWithFolder(ctx, { name: `up-next-hidden-${randomUUID()}` });
    reader = await createUserAndLogin(ctx);
    otherReader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, shelf.libraryId);
    await grantLibraryAccess(ctx, otherReader.userId, shelf.libraryId);

    book.single = await createBook(shelf, 'One Long Listen', [{ name: 'One Long Listen.m4b', format: 'm4b', durationSeconds: 3_600 }]);
    book.tracks = await createBook(
      shelf,
      null,
      [
        { name: '01.mp3', format: 'mp3', durationSeconds: 600, sortOrder: 0 },
        { name: '02.mp3', format: 'mp3', durationSeconds: null, sortOrder: 1 },
      ],
      1_500,
    );
    book.third = await createBook(shelf, 'Third Listen', [
      { name: 'Third Listen.m4b', format: 'm4b', durationSeconds: 120 },
      { name: 'Third Listen.mp3', format: 'mp3', durationSeconds: 120 },
    ]);
    book.ebook = await createBook(shelf, 'Only Words', [{ name: 'Only Words.epub', format: 'epub' }]);
    book.hidden = await createBook(hiddenShelf, 'Elsewhere', [{ name: 'Elsewhere.m4b', format: 'm4b', durationSeconds: 60 }]);
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('starts empty and keeps a lenient replace in the order given', async () => {
    const empty = await upNext(reader, { method: 'GET' });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ items: [] });

    const replaced = await upNext(reader, {
      method: 'PUT',
      payload: { bookIds: [book.third, book.single, book.ebook, book.hidden, 2_000_000_000, book.third, book.tracks] },
    });

    expect(replaced.statusCode).toBe(200);
    expect(ids(replaced)).toEqual([book.third, book.single, book.tracks]);
  });

  it('answers each row with its title, authors in display order, cover version and the manifest length', async () => {
    const authorNames = await addAuthors(book.single, ['Second Author', 'First Author']);
    const response = await upNext(reader, { method: 'GET' });
    const items = response.json<AudiobookUpNext>().items;
    const single = items.find((item) => item.bookId === book.single)!;
    const tracks = items.find((item) => item.bookId === book.tracks)!;
    const third = items.find((item) => item.bookId === book.third)!;

    expect(single).toEqual({
      bookId: book.single,
      title: 'One Long Listen',
      author: authorNames.join(', '),
      hasCover: false,
      coverVersion: expect.any(String),
      durationMs: 3_600_000,
      addedAt: expect.any(String),
    });
    expect(tracks).toMatchObject({ title: expect.stringMatching(/^up-next-/), author: '', durationMs: 1_500_000 });
    expect(third.durationMs).toBe(120_000);

    const detail = await ctx.app.inject({ method: 'GET', url: `/api/v1/books/${book.single}`, headers: authHeader(reader.accessToken) });
    expect(detail.statusCode).toBe(200);
    expect(single.coverVersion).toBe(detail.json<{ coverVersion: string }>().coverVersion);

    const manifest = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/audiobooks/${book.tracks}/manifest`,
      headers: authHeader(reader.accessToken),
    });
    expect(tracks.durationMs).toBe(manifest.json<AudiobookManifest>().totalDurationMs);
  });

  it('adds next or last, moves a queued book, and refuses what it cannot queue', async () => {
    const next = await upNext(reader, { method: 'POST', path: '/items', payload: { bookId: book.tracks, placement: 'next' } });
    expect(next.statusCode).toBe(200);
    expect(ids(next)).toEqual([book.tracks, book.third, book.single]);

    const last = await upNext(reader, { method: 'POST', path: '/items', payload: { bookId: book.tracks } });
    expect(ids(last)).toEqual([book.third, book.single, book.tracks]);

    const noAudio = await upNext(reader, { method: 'POST', path: '/items', payload: { bookId: book.ebook } });
    expect(noAudio.statusCode).toBe(400);
    expect(noAudio.json()).toMatchObject({ errorCode: 'AUDIOBOOK_NO_AUDIO' });

    for (const bookId of [book.hidden, 2_000_000_000]) {
      expect((await upNext(reader, { method: 'POST', path: '/items', payload: { bookId } })).statusCode).toBe(404);
    }
    expect((await upNext(reader, { method: 'POST', path: '/items', payload: { bookId: book.single, placement: 'first' } })).statusCode).toBe(400);
    expect(ids(await upNext(reader, { method: 'GET' }))).toEqual([book.third, book.single, book.tracks]);
  });

  it('removes a book, and treats removing one that is not queued as nothing to do', async () => {
    const absent = await upNext(reader, { method: 'DELETE', path: `/items/${book.ebook}` });
    expect(absent.statusCode).toBe(200);
    expect(ids(absent)).toEqual([book.third, book.single, book.tracks]);

    const removed = await upNext(reader, { method: 'DELETE', path: `/items/${book.single}` });
    expect(removed.statusCode).toBe(200);
    expect(ids(removed)).toEqual([book.third, book.tracks]);

    const rows = await ctx.db
      .select({ bookId: schema.audiobookUpNextItems.bookId, position: schema.audiobookUpNextItems.position })
      .from(schema.audiobookUpNextItems)
      .where(eq(schema.audiobookUpNextItems.userId, reader.userId));
    expect(rows.sort((a, b) => a.position - b.position)).toEqual([
      { bookId: book.third, position: 0 },
      { bookId: book.tracks, position: 1 },
    ]);
  });

  it('keeps each account to its own queue and applies concurrent adds one after another', async () => {
    expect(ids(await upNext(otherReader, { method: 'GET' }))).toEqual([]);
    await upNext(otherReader, { method: 'PUT', payload: { bookIds: [book.single] } });
    expect(ids(await upNext(reader, { method: 'GET' }))).toEqual([book.third, book.tracks]);

    const added = await Promise.all(
      [book.single, book.third, book.tracks].map((bookId) => upNext(otherReader, { method: 'POST', path: '/items', payload: { bookId } })),
    );
    expect(added.map((response) => response.statusCode)).toEqual([200, 200, 200]);
    expect(ids(await upNext(otherReader, { method: 'GET' })).sort()).toEqual([book.single, book.third, book.tracks].sort());
  });

  it('refuses a replace longer than the cap and leaves out a book that loses its audio', async () => {
    const tooLong = Array.from({ length: AUDIOBOOK_UP_NEXT_MAX + 1 }, (_, index) => index + 1);
    expect((await upNext(reader, { method: 'PUT', payload: { bookIds: tooLong } })).statusCode).toBe(400);

    await ctx.db.delete(schema.bookFiles).where(eq(schema.bookFiles.bookId, book.third));
    expect(ids(await upNext(reader, { method: 'GET' }))).toEqual([book.tracks]);

    const cleared = await upNext(reader, { method: 'PUT', payload: { bookIds: [] } });
    expect(cleared.json()).toEqual({ items: [] });
  });

  it('records which kind of client saved a position and keeps it through a replayed write', async () => {
    const manifestResponse = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/audiobooks/${book.single}/manifest`,
      headers: authHeader(reader.accessToken),
    });
    const manifest = manifestResponse.json<AudiobookManifest>();
    const save = (agent: string | undefined, operationId: string, baseRevision: number, positionMs: number) =>
      ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/audiobooks/${book.single}/playback-state`,
        headers: { ...authHeader(reader.accessToken), ...(agent ? { 'user-agent': agent } : {}) },
        payload: {
          assetId: manifest.assets[0]!.assetId,
          positionMs,
          capturedAt: new Date().toISOString(),
          operationId,
          baseRevision,
          manifestRevision: manifest.revision,
        },
      });

    const fromBrowser = await save(BROWSER_AGENT, randomUUID(), 0, 10_000);
    expect(fromBrowser.statusCode).toBe(200);
    expect(fromBrowser.json<AudiobookPlaybackState>().clientKind).toBe('browser');

    const appOperation = randomUUID();
    const fromApp = await save(APP_AGENT, appOperation, fromBrowser.json<AudiobookPlaybackState>().revision, 20_000);
    expect(fromApp.json<AudiobookPlaybackState>().clientKind).toBe('app');

    const replayed = await save(BROWSER_AGENT, appOperation, fromBrowser.json<AudiobookPlaybackState>().revision, 20_000);
    expect(replayed.statusCode).toBe(200);
    expect(replayed.json<AudiobookPlaybackState>()).toMatchObject({ clientKind: 'app', revision: fromApp.json<AudiobookPlaybackState>().revision });

    const read = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/audiobooks/${book.single}/playback-state`,
      headers: authHeader(reader.accessToken),
    });
    expect(read.json<AudiobookPlaybackState>().clientKind).toBe('app');

    const [row] = await ctx.db
      .select({ clientKind: schema.audiobookProgress.clientKind })
      .from(schema.audiobookProgress)
      .where(eq(schema.audiobookProgress.bookId, book.single));
    expect(row).toEqual({ clientKind: 'app' });
  });
});
