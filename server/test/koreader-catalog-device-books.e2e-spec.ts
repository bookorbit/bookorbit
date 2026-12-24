import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import { KOREADER_CATALOG_MAX_DEVICE_BOOK_IDS } from '../src/modules/koreader/dto/koreader-catalog-query.dto';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  type CreatedLibrary,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';
import {
  Permission,
  type KoreaderCatalogBookDetail,
  type KoreaderCatalogBookListItem,
  type KoreaderCatalogDeviceBook,
  type KoreaderCatalogDeviceBooksResponse,
  type KoreaderCatalogPage,
  type KoreaderCatalogSectionResponse,
  type KoreaderPluginVersionInfo,
} from '@bookorbit/types';

const TOKEN = `devicebooks${randomUUID().slice(0, 8)}`;
const KOREADER_USERNAME = `device-books-${randomUUID().slice(0, 8)}`;
const KOREADER_PASSWORD = 'DeviceBooksPass123';
const ADDED_AT = new Date('2026-01-05T08:00:00.000Z');
const COVER_CHANGED_AT = new Date('2026-03-09T08:00:00.000Z');
const FINISHED_AT = new Date('2026-02-10T00:00:00.000Z');
const FINISH_NOTED_AT = new Date('2026-02-11T19:30:00.000Z');

// What the plugin keeps to list a device's books with no connection. It must order and group them
// exactly as the server would, so the expectations are read off the server's own lists.
describe('KOReader device books (e2e)', { timeout: 300_000 }, () => {
  let ctx!: ReaderStateIsolationE2EContext;
  let library!: CreatedLibrary;
  let hiddenLibrary!: CreatedLibrary;
  let audioLibrary!: CreatedLibrary;
  let reader!: TestUserSession;
  let ids: number[] = [];
  let hiddenId!: number;
  let restrictedId!: number;
  let audiobookId!: number;
  let seriesId!: number;
  let ownCollectionId!: number;
  let foreignCollectionId!: number;
  let emptyCollectionId!: number;
  let firstBookScopeId!: number;

  const koreaderHeaders = { 'x-auth-user': KOREADER_USERNAME, 'x-auth-key': KOREADER_PASSWORD };

  // Titles and authors whose order depends on the title mode, accents, numbers, spaces and punctuation.
  const BOOKS = [
    { title: `The Zebra ${TOKEN}`, author: 'Émile Zola', sortName: 'Zola, Émile', seriesIndex: '2', published: 1885 },
    { title: `Árbol ${TOKEN}`, author: 'Ursula K. Le Guin', sortName: 'Le Guin, Ursula K.', seriesIndex: '10', published: 1969 },
    { title: `Volume 9 ${TOKEN}`, author: 'Iain Banks', sortName: 'Banks, Iain', seriesIndex: '1', published: null },
    { title: `Volume 10 ${TOKEN}`, author: 'Iain Banks', sortName: 'Banks, Iain', seriesIndex: null, published: 2001 },
    { title: `Ancillary ${TOKEN}`, author: 'Ann Leckie', sortName: 'Leckie, Ann', seriesIndex: null, published: 2013 },
    { title: `Safehold ${TOKEN}`, author: 'A.J. Wills', sortName: 'A.J. Wills', seriesIndex: null, published: null },
    { title: `Rivers ${TOKEN}`, author: 'Ben Aaronovitch', sortName: 'Aaronovitch, Ben', seriesIndex: null, published: 2011 },
  ];

  async function seedBook(target: CreatedLibrary, title: string, publishedYear: number | null = null, format = 'epub'): Promise<number> {
    const [book] = await ctx.db
      .insert(schema.books)
      .values({
        libraryId: target.libraryId,
        libraryFolderId: target.libraryFolderId,
        folderPath: `${target.folderPath}/${randomUUID()}`,
        status: 'present',
        addedAt: ADDED_AT,
      })
      .returning({ id: schema.books.id });
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book!.id, title, publishedYear, coverSource: 'extracted' });
    await ctx.db.insert(schema.bookFiles).values({
      bookId: book!.id,
      libraryFolderId: target.libraryFolderId,
      absolutePath: `${target.folderPath}/${book!.id}/book.${format}`,
      relPath: `${book!.id}/book.${format}`,
      ino: BigInt(book!.id),
      format,
      sizeBytes: 1024,
      fileHash: String(book!.id).padStart(32, '0'),
    });
    return book!.id;
  }

  async function deviceBooks(payload: Record<string, unknown>) {
    return ctx.app.inject({ method: 'POST', url: '/api/v1/koreader/plugin/catalog/books/device', headers: koreaderHeaders, payload });
  }

  async function listDeviceBooks(bookIds: number[]): Promise<KoreaderCatalogDeviceBooksResponse> {
    const response = await deviceBooks({ ids: bookIds });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as KoreaderCatalogDeviceBooksResponse;
  }

  async function catalog<T>(path: string): Promise<T> {
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1/koreader/plugin/catalog/${path}`, headers: koreaderHeaders });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as T;
  }

  // Orders as the plugin does: by each key in turn, byte by byte, a missing one last, then by id.
  function byKey(items: KoreaderCatalogDeviceBook[], ...keys: ((book: KoreaderCatalogDeviceBook) => string | null)[]): number[] {
    const compare = (left: string | null, right: string | null): number => {
      if (left === null || right === null) return Number(left === null) - Number(right === null);
      return Buffer.compare(Buffer.from(left), Buffer.from(right));
    };
    return [...items].sort((a, b) => keys.reduce((order, key) => order || compare(key(a), key(b)), 0) || a.id - b.id).map((book) => book.id);
  }

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
    library = await createLibraryWithFolder(ctx, { name: `device-books-${randomUUID()}` });
    hiddenLibrary = await createLibraryWithFolder(ctx, { name: `device-books-hidden-${randomUUID()}` });
    for (const book of BOOKS) ids.push(await seedBook(library, book.title, book.published));
    hiddenId = await seedBook(hiddenLibrary, `Hidden ${TOKEN}`);
    restrictedId = await seedBook(library, `Restricted ${TOKEN}`);
    audioLibrary = await createLibraryWithFolder(ctx, { name: `device-books-audio-${randomUUID()}` });
    audiobookId = await seedBook(audioLibrary, `Audiobook ${TOKEN}`, null, 'm4b');

    const [series] = await ctx.db
      .insert(schema.bookSeries)
      .values({ name: `The Saga ${TOKEN}`, normalizedName: `the saga ${TOKEN}` })
      .returning({ id: schema.bookSeries.id });
    seriesId = series!.id;
    await ctx.db
      .insert(schema.bookSeriesMemberships)
      .values([
        ...BOOKS.flatMap((book, index) =>
          book.seriesIndex ? [{ bookId: ids[index]!, seriesId, seriesIndex: book.seriesIndex, displayOrder: 0 }] : [],
        ),
        { bookId: hiddenId, seriesId, seriesIndex: '3', displayOrder: 0 },
        { bookId: restrictedId, seriesId, seriesIndex: '4', displayOrder: 0 },
      ]);

    const authorIds = new Map<string, number>();
    for (const [index, book] of BOOKS.entries()) {
      let authorId = authorIds.get(book.author);
      if (authorId === undefined) {
        const name = `${book.author} ${TOKEN}`;
        const [author] = await ctx.db
          .insert(schema.authors)
          .values({ name, sortName: `${book.sortName} ${TOKEN}` })
          .returning({ id: schema.authors.id });
        authorId = author!.id;
        authorIds.set(book.author, authorId);
      }
      await ctx.db.insert(schema.bookAuthors).values({ bookId: ids[index]!, authorId, displayOrder: 0 });
      await ctx.db.update(schema.books).set({ primaryAuthorSortName: book.sortName }).where(eq(schema.books.id, ids[index]!));
    }
    await ctx.db.update(schema.bookMetadata).set({ coverUpdatedAt: COVER_CHANGED_AT }).where(eq(schema.bookMetadata.bookId, ids[0]!));

    reader = await createUserAndLogin(ctx, { permissions: [Permission.KoreaderSync] });
    const other = await createUserAndLogin(ctx, { permissions: [Permission.KoreaderSync] });
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);
    await grantLibraryAccess(ctx, reader.userId, audioLibrary.libraryId);

    const [tag] = await ctx.db
      .insert(schema.tags)
      .values({ name: `${TOKEN} restricted` })
      .returning({ id: schema.tags.id });
    await ctx.db.insert(schema.bookTags).values({ bookId: restrictedId, tagId: tag!.id });
    await ctx.db.insert(schema.userContentFilterTags).values({ userId: reader.userId, filterType: 'exclude', tagId: tag!.id });

    // Marked as being read and never opened, in an order that is not the order of their ids.
    await ctx.db.insert(schema.userBookStatus).values(
      [1, 3, 0].map((index, place) => ({
        userId: reader.userId,
        bookId: ids[index]!,
        status: 'reading' as const,
        source: 'manual' as const,
        updatedAt: new Date(Date.UTC(2026, 1, 20 - place)),
      })),
    );
    await ctx.db.insert(schema.userBookStatus).values([
      { userId: reader.userId, bookId: ids[4]!, status: 'read', source: 'manual', finishedAt: FINISHED_AT, updatedAt: FINISH_NOTED_AT },
      { userId: other.userId, bookId: ids[5]!, status: 'read', source: 'manual', finishedAt: FINISHED_AT, updatedAt: FINISH_NOTED_AT },
    ]);

    const [own, foreign, empty] = await ctx.db
      .insert(schema.collections)
      .values([
        { userId: reader.userId, name: `${TOKEN} Mine` },
        { userId: other.userId, name: `${TOKEN} Someone else's` },
        { userId: reader.userId, name: `${TOKEN} Without device books` },
      ])
      .returning({ id: schema.collections.id });
    [ownCollectionId, foreignCollectionId, emptyCollectionId] = [own!.id, foreign!.id, empty!.id];
    await ctx.db.insert(schema.collectionBooks).values([
      { collectionId: ownCollectionId, bookId: ids[1]! },
      { collectionId: foreignCollectionId, bookId: ids[1]! },
    ]);
    const [scope] = await ctx.db
      .insert(schema.smartScopes)
      .values({
        userId: reader.userId,
        name: `${TOKEN} Zebras`,
        filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'Zebra' }] },
      })
      .returning({ id: schema.smartScopes.id });
    firstBookScopeId = scope!.id;
    await ctx.db.insert(schema.userBookRatings).values({ userId: reader.userId, bookId: ids[0]!, rating: 4 });

    const credentials = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/koreader/credentials',
      headers: authHeader(reader.accessToken),
      payload: { username: KOREADER_USERNAME, password: KOREADER_PASSWORD },
    });
    expect([200, 201]).toContain(credentials.statusCode);
  }, 300_000);

  afterAll(async () => {
    if (ctx) await closeReaderStateIsolationE2EContext(ctx);
    ids = [];
  });

  it('is advertised, so a plugin only sends it to a server that has it', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/koreader/plugin/version', headers: koreaderHeaders });
    expect((response.json() as KoreaderPluginVersionInfo).capabilities).toContain('catalogDeviceBooks');
  });

  it('answers for the books this reader can see and leaves the rest out', async () => {
    const { items } = await listDeviceBooks([...ids, hiddenId, restrictedId, audiobookId, 1_000_000_000]);

    expect(items.map((item) => item.id).sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
    const first = items.find((item) => item.id === ids[0])!;
    expect(first).toEqual(expect.objectContaining({ libraryId: library.libraryId, rating: 4, publishedDate: null, publishedYear: 1885 }));
    expect(first.authorEntries).toEqual([expect.objectContaining({ name: `Émile Zola ${TOKEN}`, hasPhoto: false })]);
    expect(items.find((item) => item.id === ids[2])!.publishedYear).toBeNull();
  });

  it('carries keys that order the books as the server lists do', async () => {
    const { items } = await listDeviceBooks(ids);
    const listed = async (sort: string) =>
      (await catalog<KoreaderCatalogPage<KoreaderCatalogBookListItem>>(`books?libraryId=${library.libraryId}&sort=${sort}`)).items.map(
        (item) => item.id,
      );

    const title = (book: KoreaderCatalogDeviceBook) => book.titleKey;
    const published = (book: KoreaderCatalogDeviceBook) => book.publishedDate ?? (book.publishedYear === null ? null : `${book.publishedYear}-01-01`);
    expect(byKey(items, title)).toEqual(await listed('title'));
    expect(byKey(items, (book) => book.authorKey, title)).toEqual(await listed('author'));
    expect(byKey(items, published, title)).toEqual(await listed('published'));

    const reading = byKey(
      items.filter((book) => book.readStatus === 'reading'),
      (book) => book.statusUpdatedAt,
    );
    expect(reading).toEqual([ids[0], ids[3], ids[1]]);
    expect(reading.reverse()).toEqual(await listed('recently_read&readStatus=reading'));
  });

  it('gives this reader status of each book with its dates, and none for a book without one', async () => {
    const { items } = await listDeviceBooks([ids[0]!, ids[4]!, ids[5]!]);
    const status = (id: number) => {
      const { readStatus, statusUpdatedAt, finishedAt } = items.find((item) => item.id === id)!;
      return { readStatus, statusUpdatedAt, finishedAt };
    };

    expect(status(ids[0]!)).toEqual({ readStatus: 'reading', statusUpdatedAt: '2026-02-18T00:00:00.000Z', finishedAt: null });
    expect(status(ids[4]!)).toEqual({
      readStatus: 'read',
      statusUpdatedAt: FINISH_NOTED_AT.toISOString(),
      finishedAt: FINISHED_AT.toISOString(),
    });
    expect(status(ids[5]!)).toEqual({ readStatus: null, statusUpdatedAt: null, finishedAt: null });
  });

  it('carries a key for each author that orders them as the author list does', async () => {
    const { items } = await listDeviceBooks(ids);
    const authors = new Map(items.flatMap((item) => item.authorEntries.map((author) => [author.name, author.sortKey] as const)));
    const listed = await catalog<KoreaderCatalogSectionResponse>(`sections/authors?q=${TOKEN}&size=60`);

    const ordered = [...authors].sort(([, left], [, right]) => Buffer.compare(Buffer.from(left), Buffer.from(right))).map(([name]) => name);
    expect(ordered).toEqual(listed.items.map((author) => author.title));
  });

  it('places each book in the whole series, counting only books the reader can see', async () => {
    const { items } = await listDeviceBooks([ids[1]!, ids[3]!]);

    expect(items.find((item) => item.id === ids[1])!.seriesEntries).toEqual([
      expect.objectContaining({ id: seriesId, name: `The Saga ${TOKEN}`, position: 3, bookCount: 3 }),
    ]);
    expect(items.find((item) => item.id === ids[3])!.seriesEntries).toEqual([]);
  });

  it('shelves each book and names every shelf, never another reader private one', async () => {
    const { items, shelves } = await listDeviceBooks([ids[0]!, ids[1]!]);

    expect(items.find((item) => item.id === ids[0])).toEqual(expect.objectContaining({ collectionIds: [], smartScopeIds: [firstBookScopeId] }));
    expect(items.find((item) => item.id === ids[1])).toEqual(expect.objectContaining({ collectionIds: [ownCollectionId], smartScopeIds: [] }));
    expect(shelves.libraries.map((shelf) => shelf.id)).toEqual([library.libraryId]);
    expect(shelves.collections.map((shelf) => shelf.id).sort((a, b) => a - b)).toEqual([ownCollectionId, emptyCollectionId].sort((a, b) => a - b));
    expect(shelves.smartScopes.map((shelf) => shelf.id)).toEqual([firstBookScopeId]);
  });

  it('versions a cover by when it changed, on lists and book pages alike', async () => {
    const { items } = await listDeviceBooks([ids[0]!, ids[1]!]);
    const detail = await catalog<KoreaderCatalogBookDetail>(`books/${ids[0]}`);

    expect(items.find((item) => item.id === ids[0])!.coverVersion).toBe(COVER_CHANGED_AT.toISOString());
    expect(items.find((item) => item.id === ids[1])!.coverVersion).toBe(ADDED_AT.toISOString());
    expect(detail.coverVersion).toBe(COVER_CHANGED_AT.toISOString());
  });

  it('takes a bounded batch from a signed-in device', async () => {
    const batch = (count: number) => Array.from({ length: count }, (_, index) => 1_000_000_000 + index);

    expect((await deviceBooks({ ids: batch(KOREADER_CATALOG_MAX_DEVICE_BOOK_IDS) })).statusCode).toBe(200);
    expect((await deviceBooks({ ids: batch(KOREADER_CATALOG_MAX_DEVICE_BOOK_IDS + 1) })).statusCode).toBe(400);
    expect((await deviceBooks({ ids: [] })).statusCode).toBe(400);
    expect((await deviceBooks({ ids: ['x'] })).statusCode).toBe(400);
    expect((await deviceBooks({ ids: [2_147_483_648] })).statusCode).toBe(400);
    const unauthorised = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/koreader/plugin/catalog/books/device',
      headers: { 'x-auth-user': KOREADER_USERNAME, 'x-auth-key': 'wrong' },
      payload: { ids: [ids[0]] },
    });
    expect(unauthorised.statusCode).toBe(401);
  });
});
