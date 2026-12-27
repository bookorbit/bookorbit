import { randomUUID } from 'node:crypto';
import { and, eq, like, or } from 'drizzle-orm';
import {
  DEFAULT_DISCOVERY_CONFIG,
  Permission,
  type DiscoverResponse,
  type DiscoverSuggestion,
  type DiscoveryHiddenPage,
  type DiscoveryMute,
  type DiscoverySavedCount,
  type DiscoverySavedPage,
} from '@bookorbit/types';
import * as schema from '../src/db/schema';
import { CoverService } from '../src/modules/cover/cover.service';
import { ProviderThrottleTracker } from '../src/modules/metadata-fetch/provider-throttle.tracker';
import { APP_SETTING_KEYS } from '../src/common/constants/app-settings.constants';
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

const product = {
  asin: 'B000000001',
  title: 'The Valley',
  authors: [{ name: 'Robin Lake' }],
  narrators: [{ name: 'Alex Green' }],
  publisher_summary: '<p>A trip</p>',
  runtime_length_min: 30,
  product_images: { 500: 'https://m.media-amazon.com/images/I/51HB4Bbk6tL._SL500_.jpg' },
  rating: { overall_distribution: { average_rating: 4.6, num_ratings: 23 } },
};
const catalog = vi.fn<(url: string) => Promise<Response>>(() => Promise.resolve(Response.json({ similar_products: [product] })));
const goodreadsSite = vi.fn<(url: string) => Promise<Response>>(() => Promise.resolve(new Response(null, { status: 404 })));

function goodreadsBook(bookId: number, workId: number, title: string, author: string) {
  return {
    book: {
      bookId: String(bookId),
      workId: String(workId),
      title,
      bookTitleBare: title,
      author: { name: author },
      imageUrl: `https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1601959039i/${bookId}._SY180_.jpg`,
      avgRating: 3.9,
      ratingsCount: 410,
    },
  };
}
function goodreadsPage(...lists: unknown[][]) {
  return lists
    .map((books) => {
      const props = JSON.stringify({ similarBooks: books }).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      return `<div data-react-class="ReactComponents.SimilarBooksList" data-react-props="${props}"></div>`;
    })
    .join('');
}

describe('Beyond your library', { timeout: 60_000 }, () => {
  let ctx: AuthorizationMatrixE2EContext;

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();

    vi.stubGlobal('fetch', (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (/^https:\/\/api\.audible\.(com|co\.uk)\//.test(url)) return catalog(url);
      if (url.startsWith('https://www.goodreads.com/')) return goodreadsSite(url);
      return Promise.resolve(new Response(null, { status: 404 }));
    });
  });
  beforeEach(async () => {
    catalog.mockClear();
    goodreadsSite.mockClear();
    await ctx.db.delete(schema.appSettings).where(eq(schema.appSettings.key, APP_SETTING_KEYS.DISCOVERY_CONFIG));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (ctx) await closeAuthorizationMatrixE2EContext(ctx);
  });

  async function add(library: CreatedLibrary, title: string, audibleId: string | null, name = title + ' Writer', goodreadsId: string | null = null) {
    const { libraryId, libraryFolderId, folderPath } = library;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ libraryId, libraryFolderId, folderPath: folderPath + '/' + randomUUID(), status: 'present' })
      .returning();
    const bookId = book.id;
    await ctx.db.insert(schema.bookMetadata).values({ bookId, title, audibleId, goodreadsId });
    const [author] = await ctx.db
      .insert(schema.authors)
      .values({ name })
      .onConflictDoUpdate({ target: schema.authors.name, set: { name } })
      .returning();
    await ctx.db.insert(schema.bookAuthors).values({ bookId, authorId: author.id });
    await ctx.db
      .insert(schema.bookFiles)
      .values({ bookId, libraryFolderId, absolutePath: book.folderPath + '/text.epub', ino: BigInt(bookId), format: 'epub' });
    return bookId;
  }
  async function settings(user: TestUserSession, values: Record<string, unknown>) {
    const res = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/users/me/settings',
      headers: authHeader(user.accessToken),
      payload: { settings: values },
    });
    expect(res.statusCode).toBeLessThan(300);
  }
  async function reader(library: CreatedLibrary, acknowledged = true) {
    const user = await createUserAndLogin(ctx, { permissions: [Permission.DiscoverExternal] });
    await grantLibraryAccess(ctx, user.userId, library.libraryId);
    if (acknowledged) await settings(user, { discoveryAcknowledged: true });
    return user;
  }
  function get(user: TestUserSession, path: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/v1/discover/' + path, headers: authHeader(user.accessToken) });
  }
  async function suggestions(user: TestUserSession, path: string) {
    const res = await get(user, path);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<DiscoverResponse>();
  }
  function send(user: TestUserSession, method: 'PUT' | 'DELETE', path: string, payload?: object) {
    return ctx.app.inject({ method, url: '/api/v1/discover/' + path, headers: authHeader(user.accessToken), payload });
  }
  /** What a client keeps of a suggestion when it hides or saves one. */
  function work({ workKey, title, authors, coverUrl, coverShape, links, seriesName, seriesIndex }: DiscoverSuggestion) {
    return { workKey, title, authors, coverUrl, coverShape, links, seriesName, seriesIndex };
  }
  async function titles(user: TestUserSession, path: string) {
    return (await suggestions(user, path)).suggestions.map((item) => item.title);
  }

  it('hides a work across shelves only for its reader and restores it without more provider calls', async () => {
    const library = await createLibraryWithFolder(ctx);
    const path = 'books/' + (await add(library, 'Hidden source', 'B000000091'));
    const user = await reader(library);
    const neighbor = await reader(library);
    const blocked = await reader(library, false);
    const denied = await createUserAndLogin(ctx, { permissions: [] });
    const { workKey } = (await suggestions(user, path)).suggestions[0];
    const change = (reader: TestUserSession, dismissed: boolean, key = workKey) =>
      ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/discover/dismissal',
        headers: authHeader(reader.accessToken),
        payload: { workKey: key, dismissed },
      });
    expect((await change(denied, true)).statusCode).toBe(403);
    expect((await change(blocked, true)).statusCode).toBe(403);
    expect((await change(user, true, '')).statusCode).toBe(400);
    expect((await change(user, true)).statusCode).toBe(204);
    expect((await change(user, true)).statusCode).toBe(204);
    expect((await change(neighbor, false)).statusCode).toBe(204);
    expect(await suggestions(user, path)).toMatchObject({ outcome: 'allHidden', suggestions: [] });
    expect((await suggestions(user, 'library')).suggestions).toEqual([]);
    expect((await suggestions(neighbor, path)).suggestions).toHaveLength(1);
    expect((await change(user, false)).statusCode).toBe(204);
    expect((await suggestions(user, path)).suggestions).toHaveLength(1);
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  it('checks the switch, disclosure, permissions, source visibility and restrictions before any egress', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library, false);
    const path = 'books/' + (await add(library, 'Origin', 'B000000002'));
    expect((await get(user, 'status')).json()).toEqual({ enabled: true, book: true, dashboard: true, sources: ['audible'] });
    expect((await get(user, path)).statusCode).toBe(403);
    expect((await get(user, 'covers/audible/cover')).statusCode).toBe(403);
    const requests = await createUserAndLogin(ctx, { permissions: [Permission.BookRequestAccess] });
    expect((await get(requests, 'status')).statusCode).toBe(403);
    expect((await get(user, 'library')).statusCode).toBe(403);
    await settings(user, { discoveryAcknowledged: true });
    expect((await get(user, 'books/' + (await add(await createLibraryWithFolder(ctx), 'Hidden', 'B000000009')))).statusCode).toBe(404);
    const [tag] = await ctx.db.insert(schema.tags).values({ name: randomUUID() }).returning();
    await ctx.db.insert(schema.userContentFilterTags).values({ userId: user.userId, filterType: 'exclude', tagId: tag.id });
    expect((await get(user, path)).statusCode).toBe(403);
    const disable = (token: string) =>
      ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/discover/config',
        headers: authHeader(token),
        payload: { ...DEFAULT_DISCOVERY_CONFIG, enabled: false },
      });
    expect((await disable(user.accessToken)).statusCode).toBe(403);
    expect((await disable(ctx.adminToken)).statusCode).toBe(200);
    expect((await get(await reader(library), path)).statusCode).toBe(403);
    expect(catalog).not.toHaveBeenCalled();
  });

  it('defaults to on, enforces each location and keeps both searches independent of metadata providers', async () => {
    const manager = await createUserAndLogin(ctx, { permissions: [Permission.ManageMetadataConfig] });
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const path = 'books/' + (await add(library, 'On the River', null, 'River Writer'));
    const read = () => get(manager, 'config');
    const update = (patch: Record<string, unknown>) =>
      ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/discover/config',
        headers: authHeader(manager.accessToken),
        payload: { ...DEFAULT_DISCOVERY_CONFIG, ...patch },
      });
    expect((await read()).json()).toEqual({
      enabled: true,
      book: true,
      dashboard: true,
      audible: { enabled: true, domain: 'audible.com' },
      goodreads: { enabled: false },
    });
    expect((await get(user, 'config')).statusCode).toBe(403);
    expect((await update({ audible: { enabled: true, domain: 'example.org' } })).statusCode).toBe(400);
    expect((await update({ goodreads: { enabled: 'yes' } })).statusCode).toBe(400);
    expect((await update({ goodreads: undefined })).statusCode).toBe(400);
    expect((await update({ provider: 'audible' })).statusCode).toBe(400);
    expect((await update({ book: false })).statusCode).toBe(200);
    expect((await get(user, path)).statusCode).toBe(403);
    expect((await update({ audible: { enabled: true, domain: 'audible.co.uk' }, dashboard: false })).statusCode).toBe(200);
    expect((await get(user, 'status')).json()).toEqual({ enabled: true, book: true, dashboard: false, sources: ['audible'] });
    // The Discover page starts from this list too, so hiding the dashboard shelf must not take it away.
    expect((await get(user, 'library?cached=true')).statusCode).toBe(200);
    expect(catalog).not.toHaveBeenCalled();
    const metadata = await ctx.app.inject({ method: 'GET', url: '/api/v1/metadata-preferences/providers', headers: authHeader(manager.accessToken) });
    expect(metadata.json().config.audible.enabled).toBe(false);
    const source = { asin: 'B600000001', title: 'On the River', authors: [{ name: 'River Writer' }] };
    catalog.mockResolvedValueOnce(Response.json({ products: [source] }));
    expect((await suggestions(user, path)).suggestions[0].links[0].url).toBe('https://www.audible.co.uk/pd/B000000001');
    expect(catalog.mock.calls.map(([url]) => new URL(url).host)).toEqual(['api.audible.co.uk', 'api.audible.co.uk']);
    expect((await update({})).statusCode).toBe(200);
    catalog.mockResolvedValueOnce(Response.json({ products: [source] }));
    expect((await suggestions(user, path)).outcome).toBe('ok');
    expect(catalog.mock.calls.slice(2).map(([url]) => new URL(url).host)).toEqual(['api.audible.com', 'api.audible.com']);
  });

  it('proxies covers only from the image host and checks access for each read', async () => {
    const user = await reader(await createLibraryWithFolder(ctx));
    const proxy = vi.spyOn(ctx.app.get(CoverService), 'proxyImage').mockResolvedValue({ contentType: 'image/jpeg', buffer: Buffer.from('test') });
    try {
      expect((await get(user, 'covers/audible/bad.jpg')).statusCode).toBe(400);
      expect((await get(user, 'covers/amazon/51MPd%2BvtujL')).statusCode).toBe(400);
      expect((await get(user, 'covers/goodreads/1565909496i-35959740')).statusCode).toBe(404);
      expect((await get(user, 'covers/audible/51MPd%2BvtujL')).statusCode).toBe(200);
      expect(proxy).toHaveBeenCalledWith('https://m.media-amazon.com/images/I/51MPd+vtujL._SL500_.jpg');
      await enableGoodreads();
      expect((await get(user, 'covers/goodreads/51MPd%2BvtujL')).statusCode).toBe(400);
      expect((await get(user, 'covers/goodreads/1565909496i-35959740')).statusCode).toBe(200);
      expect(proxy).toHaveBeenLastCalledWith(
        'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1565909496i/35959740._SY475_.jpg',
      );
      await settings(user, { discoveryAcknowledged: false });
      expect((await get(user, 'covers/audible/51MPd%2BvtujL')).statusCode).toBe(403);
      expect(proxy).toHaveBeenCalledTimes(2);
    } finally {
      proxy.mockRestore();
      await ctx.app.inject({ method: 'PUT', url: '/api/v1/discover/config', headers: authHeader(ctx.adminToken), payload: DEFAULT_DISCOVERY_CONFIG });
    }
  });

  it('rechecks ownership after an EPUB import and shares only the provider answer', async () => {
    const library = await createLibraryWithFolder(ctx);
    const second = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const neighbor = await reader(library);
    await grantLibraryAccess(ctx, user.userId, second.libraryId);
    const path = 'books/' + (await add(library, 'First', 'B000000003'));
    const first = await suggestions(user, path);
    expect(first.suggestions).toMatchObject([
      {
        links: [{ source: 'audible', id: product.asin, url: 'https://www.audible.com/pd/B000000001' }],
        coverUrl: '/api/v1/discover/covers/audible/51HB4Bbk6tL',
        coverShape: 'square',
        durationSeconds: 1800,
        rating: 4.6,
        ratingCount: 23,
        narrators: ['Alex Green'],
      },
    ]);
    await add(second, 'The Válley: A Novel', null, 'Robin Lake');
    expect((await suggestions(user, path)).outcome).toBe('allOwned');
    expect((await suggestions(neighbor, path)).outcome).toBe('ok');
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  it('resolves an ebook by title and author, taking one edition of several and reporting outages', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const source = { asin: 'B000000004', title: 'Clouds', authors: [{ name: 'Sam Morgan' }] };
    catalog.mockResolvedValueOnce(Response.json({ products: [source] }));
    expect((await suggestions(user, 'books/' + (await add(library, source.title, null, 'Sam Morgan')))).outcome).toBe('ok');
    expect(catalog.mock.calls[1][0]).toContain('/B000000004/sims');
    // Two recordings of one book: the first Audible lists, unless another is in the book's language.
    catalog.mockResolvedValueOnce(
      Response.json({
        products: [
          { ...source, title: 'Fog', asin: 'B000000009', language: 'english' },
          { ...source, title: 'Fog', asin: 'B000000005', language: 'english' },
          { ...source, title: 'Fog', asin: 'B000000006', authors: [{ name: 'Other Writer' }] },
        ],
      }),
    );
    expect((await suggestions(user, 'books/' + (await add(library, 'Fog', null, 'Sam Morgan')))).outcome).toBe('ok');
    expect(catalog.mock.calls[3][0]).toContain('/B000000009/sims');
    const mist = await add(library, 'Mist', null, 'Sam Morgan');
    await ctx.db.update(schema.bookMetadata).set({ language: 'de' }).where(eq(schema.bookMetadata.bookId, mist));
    catalog.mockResolvedValueOnce(
      Response.json({
        products: [
          { ...source, title: 'Mist', asin: 'B000000007', language: 'english' },
          { ...source, title: 'Mist', asin: 'B000000008', language: 'german' },
        ],
      }),
    );
    expect((await suggestions(user, 'books/' + mist)).outcome).toBe('ok');
    expect(catalog.mock.calls[5][0]).toContain('/B000000008/sims');
    catalog.mockResolvedValueOnce(Response.json({ products: [{ ...source, title: 'Haze', authors: [{ name: 'Other Writer' }] }] }));
    expect((await suggestions(user, 'books/' + (await add(library, 'Haze', null, 'Sam Morgan')))).outcome).toBe('noMatch');
    catalog.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await suggestions(user, 'books/' + (await add(library, 'Broken', null)))).outcome).toBe('unavailable');
    expect(catalog).toHaveBeenCalledTimes(8);
  });

  it('batches dashboard sources without a shelf preference and rechecks disclosure on continuation', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    for (let i = 0; i < 5; i++) await add(library, 'Source ' + i, 'B10000000' + i);
    const first = await suggestions(user, 'library');
    expect(first.suggestions[0].reasons).toHaveLength(3);
    expect(first.nextCursor).toBeTruthy();
    expect(catalog).toHaveBeenCalledTimes(3);
    const next = 'library?cursor=' + first.nextCursor;
    await settings(user, { discoveryAcknowledged: false });
    expect((await get(user, next)).statusCode).toBe(403);
    await settings(user, { discoveryAcknowledged: true });
    expect((await suggestions(user, 'library')).nextCursor).toBe(first.nextCursor);
    expect(catalog).toHaveBeenCalledTimes(3);
    expect((await suggestions(user, next)).suggestions[0].reasons).toHaveLength(2);
    expect(catalog).toHaveBeenCalledTimes(5);
  });

  it('answers a cached request from saved answers only and never reaches a site', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    for (let i = 0; i < 2; i++) await add(library, 'Saved ' + i, 'B90000000' + i);
    const cold = await suggestions(user, 'library?cached=true');
    expect(cold.suggestions).toEqual([]);
    expect(catalog).not.toHaveBeenCalled();
    const live = await suggestions(user, 'library');
    expect(live.suggestions.length).toBeGreaterThan(0);
    const calls = catalog.mock.calls.length;
    const saved = await suggestions(user, 'library?cached=true');
    expect(saved.suggestions.map((item: { workKey: string }) => item.workKey)).toEqual(
      live.suggestions.map((item: { workKey: string }) => item.workKey),
    );
    expect(catalog).toHaveBeenCalledTimes(calls);
    expect((await get(user, 'library?cached=maybe')).statusCode).toBe(400);
    await settings(user, { discoveryAcknowledged: false });
    expect((await get(user, 'library?cached=true')).statusCode).toBe(403);
    expect(catalog).toHaveBeenCalledTimes(calls);
  });

  it('retries only missing sources after a partial failure and rejects an obsolete cursor', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const path = 'library';
    for (let i = 0; i < 3; i++) await add(library, 'Retry ' + i, 'B50000000' + i);
    catalog.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const first = await suggestions(user, path);
    expect(first.partial).toBe(true);
    expect(first.suggestions[0].reasons).toHaveLength(2);
    const next = path + '?cursor=' + first.nextCursor;
    const second = await suggestions(user, next);
    expect(second.partial).toBe(false);
    expect(second.suggestions[0].reasons).toHaveLength(1);
    expect(second.nextCursor).toBeUndefined();
    expect(catalog).toHaveBeenCalledTimes(4);
    await add(library, 'New source', 'B500000009');
    expect((await get(user, next)).statusCode).toBe(409);
    expect(catalog).toHaveBeenCalledTimes(4);
  });

  it('uses personal ratings, finishes and fallback, excluding hidden libraries and abandoned books', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const { userId } = user;
    const hidden = await createLibraryWithFolder(ctx);
    await grantLibraryAccess(ctx, userId, hidden.libraryId);
    const favorite = await add(library, 'Favorite', 'B200000001');
    const finished = await add(library, 'Finished', 'B200000002');
    const recent = await add(library, 'Recent', 'B200000003');
    const abandoned = await add(library, 'Abandoned', 'B200000004');
    const low = await add(library, 'Low', 'B200000005');
    await add(hidden, 'Private', 'B200000006');
    await ctx.db.insert(schema.userBookRatings).values([
      { userId, bookId: favorite, rating: 5 },
      { userId, bookId: recent, rating: 4, ratingExact: 3.5 },
      { userId, bookId: low, rating: 2 },
    ]);
    await ctx.db.insert(schema.userBookStatus).values([
      { userId, bookId: finished, status: 'read', finishedAt: new Date() },
      { userId, bookId: abandoned, status: 'abandoned' },
    ]);
    await settings(user, { libraryVisibility: { hidden: { shelves: [hidden.libraryId] } } });
    const result = await suggestions(user, 'library');
    expect(result.suggestions[0].reasons).toMatchObject([
      { bookId: favorite, kind: 'favorite', libraryId: library.libraryId },
      { bookId: finished, kind: 'finished', libraryId: library.libraryId },
      { bookId: recent, kind: 'library', libraryId: library.libraryId },
    ]);
    expect(result.nextCursor).toBeUndefined();
    expect(catalog).toHaveBeenCalledTimes(3);
  });

  it('checks exact identifiers before titles and preserves a different author with the same title', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const source = await add(library, 'Audio source', 'B300000001');
    await add(library, 'Other name', 'B300000002');
    const text = await add(library, 'Text name', null);
    await ctx.db.update(schema.bookMetadata).set({ isbn10: '0441013597' }).where(eq(schema.bookMetadata.bookId, text));
    await add(library, product.title, null, 'Another Writer');
    catalog.mockResolvedValueOnce(
      Response.json({
        similar_products: [
          { ...product, asin: 'B300000002', title: 'New title' },
          { ...product, asin: 'B300000003', title: 'Translation', isbn: '9780441013593' },
          { ...product, product_images: { 500: 'https://example.org/cover.jpg' } },
        ],
      }),
    );
    const response = await suggestions(user, 'books/' + source);
    expect(response.suggestions).toMatchObject([{ title: product.title, coverUrl: null }]);
  });

  async function enableGoodreads(audible = true) {
    const res = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/discover/config',
      headers: authHeader(ctx.adminToken),
      payload: { ...DEFAULT_DISCOVERY_CONFIG, audible: { enabled: audible, domain: 'audible.com' }, goodreads: { enabled: true } },
    });
    expect(res.statusCode).toBe(200);
  }

  it('treats an ASIN the marketplace does not list as having no related books, not an outage', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    catalog.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const response = await suggestions(user, 'books/' + (await add(library, 'Elsewhere', 'B800000009')));
    expect(response).toMatchObject({ suggestions: [], outcome: 'empty', partial: false });
    expect(response.retryAfterSeconds).toBeUndefined();
  });

  it('lists hidden books newest first with their reason, rebuilds their links and restores them', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const other = await reader(library);
    catalog.mockResolvedValueOnce(
      Response.json({
        similar_products: [
          { ...product, asin: 'B810000001', title: 'First Hidden', series: [{ title: 'The Saga', sequence: '2' }] },
          { ...product, asin: 'B810000002', title: 'Second Hidden' },
        ],
      }),
    );
    const [first, second] = (await suggestions(user, 'books/' + (await add(library, 'List source', 'B810000000')))).suggestions;
    expect(first).toMatchObject({ title: 'First Hidden', seriesName: 'The Saga', seriesIndex: '2' });

    expect((await send(user, 'PUT', 'dismissal', { workKey: second.workKey, dismissed: true, work: work(first) })).statusCode).toBe(400);
    expect((await send(user, 'PUT', 'dismissal', { workKey: first.workKey, dismissed: true, work: work(first) })).statusCode).toBe(204);
    const tracked = { ...work(second), coverUrl: 'https://tracker.example/pixel.gif' };
    expect((await send(user, 'PUT', 'dismissal', { workKey: second.workKey, dismissed: true, reason: 'read', work: tracked })).statusCode).toBe(204);

    const page = (await get(user, 'hidden')).json<DiscoveryHiddenPage>();
    expect(page.works.map((item) => [item.title, item.reason, item.coverUrl])).toEqual([
      ['Second Hidden', 'read', null],
      ['First Hidden', 'hidden', first.coverUrl],
    ]);
    expect(page.works[1]).toMatchObject({ seriesName: 'The Saga', links: [{ source: 'audible', id: 'B810000001', url: first.links[0].url }] });
    expect(page.nextOffset).toBeUndefined();
    expect((await get(other, 'hidden')).json<DiscoveryHiddenPage>().works).toEqual([]);

    await send(user, 'PUT', 'dismissal', { workKey: first.workKey, dismissed: false });
    expect((await get(user, 'hidden')).json<DiscoveryHiddenPage>().works.map((item) => item.title)).toEqual(['Second Hidden']);
    expect((await send(user, 'DELETE', 'hidden')).statusCode).toBe(204);
    expect((await get(user, 'hidden')).json<DiscoveryHiddenPage>().works).toEqual([]);
  });

  it('keeps a muted author or series off the shelf for that reader only', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const other = await reader(library);
    catalog.mockResolvedValueOnce(
      Response.json({
        similar_products: [
          {
            ...product,
            asin: 'B820000001',
            title: 'Saga Two',
            authors: [{ name: 'Mira Vale' }],
            series: [{ title: 'The Long Road', sequence: '2' }],
          },
          { ...product, asin: 'B820000002', title: 'Other Vale', authors: [{ name: 'Mira Vale' }] },
          {
            ...product,
            asin: 'B820000003',
            title: 'Road Companion',
            authors: [{ name: 'Sam Reed' }],
            series: [{ title: 'The Long Road', sequence: '3' }],
          },
          { ...product, asin: 'B820000004', title: 'Keeps Showing', authors: [{ name: 'Lee Park' }] },
        ],
      }),
    );
    const path = 'books/' + (await add(library, 'Mute source', 'B820000000'));
    const everything = ['Saga Two', 'Other Vale', 'Road Companion', 'Keeps Showing'];
    expect(await titles(user, path)).toEqual(everything);

    const mute = (kind: string, name: string, muted = true) => send(user, 'PUT', 'mute', { kind, name, muted });
    expect((await mute('series', 'the long road.')).statusCode).toBe(204);
    expect(await titles(user, path)).toEqual(['Other Vale', 'Keeps Showing']);
    expect((await mute('author', 'MIRA VALE')).statusCode).toBe(204);
    expect(await titles(user, path)).toEqual(['Keeps Showing']);
    expect((await get(user, 'mutes')).json<DiscoveryMute[]>()).toEqual([
      { kind: 'author', name: 'MIRA VALE' },
      { kind: 'series', name: 'the long road.' },
    ]);
    expect(await titles(other, path)).toEqual(everything);

    await mute('series', 'The Long Road', false);
    expect(await titles(user, path)).toEqual(['Road Companion', 'Keeps Showing']);
    expect((await mute('author', '...')).statusCode).toBe(400);
    expect((await mute('genre', 'Fantasy')).statusCode).toBe(400);
  });

  it('starts from a collection in its order, a smart scope or picked books, and never from a book set aside', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const stranger = await reader(library);
    const first = await add(library, 'Seed First', 'B830000001');
    const second = await add(library, 'Seed Second', 'B830000002');
    const [collection] = await ctx.db
      .insert(schema.collections)
      .values({ userId: user.userId, name: 'Seeds ' + randomUUID() })
      .returning();
    await ctx.db.insert(schema.collectionBooks).values([
      { collectionId: collection.id, bookId: second },
      { collectionId: collection.id, bookId: first },
    ]);
    const [{ name: libraryName }] = await ctx.db
      .select({ name: schema.libraries.name })
      .from(schema.libraries)
      .where(eq(schema.libraries.id, library.libraryId));
    const scope = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/smart-scopes',
      headers: authHeader(user.accessToken),
      payload: {
        name: 'Seeds ' + randomUUID(),
        icon: 'star',
        filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'library', operator: 'includesAny', value: [libraryName] }] },
      },
    });
    expect(scope.statusCode, scope.body).toBe(201);
    const scopeId = scope.json<{ id: number }>().id;
    const usual = catalog.getMockImplementation()!;
    catalog.mockImplementation((url) =>
      Promise.resolve(
        Response.json({
          similar_products: [
            url.includes('B830000001')
              ? { ...product, asin: 'B830000011', title: 'From First' }
              : { ...product, asin: 'B830000012', title: 'From Second' },
          ],
        }),
      ),
    );
    try {
      const fromCollection = await suggestions(user, 'collections/' + collection.id);
      expect(fromCollection.suggestions.map((item) => [item.title, item.reasons.map((reason) => reason.title)])).toEqual([
        ['From Second', ['Seed Second']],
        ['From First', ['Seed First']],
      ]);
      expect([403, 404]).toContain((await get(stranger, 'collections/' + collection.id)).statusCode);
      expect((await titles(user, 'scopes/' + scopeId)).sort()).toEqual(['From First', 'From Second']);
      expect([403, 404]).toContain((await get(stranger, 'scopes/' + scopeId)).statusCode);
      expect(await titles(user, 'picked/' + first)).toEqual(['From First']);
      expect((await get(user, 'picked/' + Array(13).fill(first).join(','))).statusCode).toBe(400);

      expect((await send(user, 'PUT', 'seed-exclusion', { bookId: second, excluded: true })).statusCode).toBe(204);
      expect(await titles(user, 'collections/' + collection.id)).toEqual(['From First']);
      expect(await titles(user, 'scopes/' + scopeId)).toEqual(['From First']);
      expect(await titles(user, 'picked/' + second)).toEqual(['From Second']);
      expect(await titles(stranger, 'picked/' + second)).toEqual(['From Second']);
      expect((await get(user, 'seed-exclusions')).json()).toEqual([{ bookId: second, title: 'Seed Second', author: 'Seed Second Writer' }]);
      expect((await send(user, 'PUT', 'seed-exclusion', { bookId: 2_000_000_000, excluded: true })).statusCode).toBe(404);

      expect((await send(user, 'PUT', 'seed-exclusion', { bookId: second, excluded: false })).statusCode).toBe(204);
      expect(await titles(user, 'collections/' + collection.id)).toEqual(['From Second', 'From First']);
    } finally {
      catalog.mockImplementation(usual);
    }
  });

  it('saves a suggestion for later, takes it off Hidden, and drops it once it is in a library', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const other = await reader(library);
    catalog.mockResolvedValueOnce(
      Response.json({
        similar_products: [
          { ...product, asin: 'B840000001', title: 'Keep Me' },
          { ...product, asin: 'B840000002', title: 'Also Keep' },
        ],
      }),
    );
    const path = 'books/' + (await add(library, 'Save source', 'B840000000'));
    const [keep, also] = (await suggestions(user, path)).suggestions;
    const savedTitles = async (reader: TestUserSession) => {
      const titles = (await get(reader, 'saved')).json<DiscoverySavedPage>().works.map((item) => item.title);
      expect((await get(reader, 'saved/count')).json<DiscoverySavedCount>()).toEqual({ total: titles.length });
      return titles;
    };

    expect((await send(user, 'PUT', 'saved', { workKey: keep.workKey, saved: true })).statusCode).toBe(400);
    expect((await send(user, 'PUT', 'saved', { workKey: keep.workKey, saved: true, work: work(keep) })).statusCode).toBe(204);
    await send(user, 'PUT', 'dismissal', { workKey: also.workKey, dismissed: true, work: work(also) });
    expect((await send(user, 'PUT', 'saved', { workKey: also.workKey, saved: true, work: work(also) })).statusCode).toBe(204);
    expect((await get(user, 'hidden')).json<DiscoveryHiddenPage>().works).toEqual([]);
    expect(await savedTitles(user)).toEqual(['Also Keep', 'Keep Me']);
    expect((await suggestions(user, path)).suggestions.map((item) => [item.title, item.saved])).toEqual([
      ['Keep Me', true],
      ['Also Keep', true],
    ]);
    expect(await savedTitles(other)).toEqual([]);

    await add(library, 'Keep Me', 'B840000001');
    expect(await savedTitles(user)).toEqual(['Also Keep']);
    await send(user, 'PUT', 'dismissal', { workKey: also.workKey, dismissed: true, work: work(also) });
    expect(await savedTitles(user)).toEqual([]);
  });

  it('finds more like a suggestion from its site id, and only from an id that looks like one', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const unacknowledged = await reader(library, false);
    catalog.mockResolvedValueOnce(
      Response.json({
        similar_products: [
          { ...product, asin: 'B850000002', title: 'Next Door' },
          { ...product, asin: 'B850000003', title: 'Pivot Point', authors: [{ name: 'Robin Lake' }] },
        ],
      }),
    );
    const like = 'like/audible/B850000001?title=Pivot%20Point&author=Robin%20Lake';
    const result = await suggestions(user, like);
    expect(result.suggestions.map((item) => [item.title, item.reasons])).toEqual([['Next Door', []]]);
    expect(catalog.mock.calls.at(-1)![0]).toContain('/1.0/catalog/products/B850000001/sims');

    expect((await get(user, 'like/audible/not-an-asin?title=Pivot')).statusCode).toBe(400);
    expect((await get(user, 'like/audible/B850000001')).statusCode).toBe(400);
    expect((await get(user, 'like/goodreads/123?title=Pivot')).statusCode).toBe(404);
    expect((await get(unacknowledged, like)).statusCode).toBe(403);
  });

  it('lists new and upcoming books by loved authors in their language, soonest first, and never a podcast', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const loved = await add(library, 'Loved One', null, 'Ada Stone');
    await ctx.db.update(schema.bookMetadata).set({ language: 'en' }).where(eq(schema.bookMetadata.bookId, loved));
    await ctx.db.insert(schema.userBookRatings).values({ userId: user.userId, bookId: loved, rating: 5 });
    await add(library, 'Owned Soon', 'B860000007', 'Ada Stone');
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const release = (asin: string, title: string, offset: number, extra: object = {}) => ({
      ...product,
      asin,
      title,
      authors: [{ name: 'Ada Stone' }],
      release_date: day(offset),
      language: 'english',
      ...extra,
    });
    const usual = catalog.getMockImplementation()!;
    catalog.mockImplementation((url) =>
      Promise.resolve(
        url.includes('/1.0/catalog/products?')
          ? Response.json({
              products: [
                release('B860000001', 'Soon One', 30),
                release('B860000002', 'Sooner', 10),
                release('B860000003', 'Just Out', -10),
                release('B860000004', 'Old One', -400),
                release('B860000005', 'Pronto', 5, { language: 'spanish' }),
                release('B860000006', 'Not Hers', 5, { authors: [{ name: 'Bo Narrator' }] }),
                release('B860000007', 'Owned Soon', 3),
                release('B860000008', 'Her Show', 2, { content_type: 'Podcast', content_delivery_type: 'PodcastParent' }),
                release('B860000009', 'Her Episode', 1, { content_type: 'Episode', content_delivery_type: 'PodcastEpisode' }),
              ],
            })
          : new Response(null, { status: 404 }),
      ),
    );
    try {
      const result = await suggestions(user, 'releases');
      expect(result.suggestions.map((item) => [item.title, item.releaseDate])).toEqual([
        ['Sooner', day(10)],
        ['Soon One', day(30)],
        ['Just Out', day(-10)],
      ]);
      expect(result.suggestions[0].reasons).toEqual([{ bookId: loved, title: 'Loved One', kind: 'favorite', libraryId: library.libraryId }]);
      expect(catalog.mock.calls.at(-1)![0]).toContain('author=Ada+Stone');

      await enableGoodreads(false);
      expect(await suggestions(user, 'releases')).toMatchObject({ suggestions: [], outcome: 'noMatch' });
    } finally {
      catalog.mockImplementation(usual);
    }
  });

  async function ageReleaseCatalogs(asins: string[]) {
    const cache = schema.providerMetadataCache;
    const aged = await ctx.db
      .update(cache)
      .set({ fetchedAt: new Date(Date.now() - 4 * 86_400_000) })
      .where(and(eq(cache.namespace, 'discover'), eq(cache.provider, 'audible'), or(...asins.map((asin) => like(cache.payload, '%' + asin + '%')))))
      .returning({ id: cache.id });
    expect(aged).toHaveLength(asins.length);
  }

  it('keeps stale releases visible and retries their author on demand until Audible supplies the new answer', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const author = 'Rae Alder';
    const bookId = await add(library, 'Earlier Work', null, author);
    await ctx.db.insert(schema.userBookRatings).values({ userId: user.userId, bookId, rating: 5 });
    const release = {
      ...product,
      asin: 'B860000010',
      authors: [{ name: author }],
      release_date: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    };
    catalog.mockResolvedValueOnce(Response.json({ products: [{ ...release, product_images: undefined }] }));
    const first = await suggestions(user, 'releases');
    expect(first.suggestions[0].coverUrl).toBeNull();
    expect((await suggestions(user, 'releases?cached=true')).nextCursor).toBeUndefined();

    await ageReleaseCatalogs([release.asin]);
    const cached = await suggestions(user, 'releases?cached=true');
    expect(cached.suggestions).toEqual(first.suggestions);
    expect(cached.partial).toBe(false);
    expect(cached.nextCursor).toBeTruthy();
    expect(catalog).toHaveBeenCalledTimes(1);

    catalog.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const failed = await suggestions(user, 'releases?cursor=' + cached.nextCursor);
    expect(failed).toMatchObject({ partial: true, nextCursor: cached.nextCursor, suggestions: first.suggestions });
    catalog.mockResolvedValueOnce(Response.json({ products: [release] }));
    const refreshed = await suggestions(user, 'releases?cursor=' + failed.nextCursor);
    expect(refreshed.suggestions).toMatchObject([{ workKey: first.suggestions[0].workKey, coverUrl: '/api/v1/discover/covers/audible/51HB4Bbk6tL' }]);
    expect(refreshed.partial).toBe(false);
    expect(refreshed.nextCursor).toBeUndefined();
    expect(await suggestions(user, 'releases?cached=true')).toEqual(refreshed);
    expect(catalog).toHaveBeenCalledTimes(3);
  });

  it('refreshes stale release catalogs in batches of three and skips fresh authors', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const authors = ['Erin Maple', 'Ali Moss', 'Ivy Ash', 'Jules Spruce', 'Sam Birch'];
    for (const author of authors) {
      const bookId = await add(library, 'Earlier by ' + author, null, author);
      await ctx.db.insert(schema.userBookRatings).values({ userId: user.userId, bookId, rating: 5 });
    }
    const usual = catalog.getMockImplementation()!;
    const releaseDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const asins = authors.map((_, index) => 'B87000000' + index);
    catalog.mockImplementation((url) => {
      const name = new URL(url).searchParams.get('author')!;
      const asin = asins[authors.indexOf(name)];
      return Promise.resolve(Response.json({ products: [{ ...product, asin, authors: [{ name }], release_date: releaseDate }] }));
    });
    try {
      const first = await suggestions(user, 'releases');
      await suggestions(user, 'releases?cursor=' + first.nextCursor);
      expect(catalog).toHaveBeenCalledTimes(5);
      catalog.mockClear();
      await ageReleaseCatalogs(asins.slice(0, 4));

      const refreshed = await suggestions(user, 'releases');
      expect(refreshed.suggestions).toHaveLength(5);
      expect(catalog).toHaveBeenCalledTimes(3);
      expect(refreshed.nextCursor).toBeTruthy();
      const last = await suggestions(user, 'releases?cursor=' + refreshed.nextCursor);
      expect(last.suggestions).toHaveLength(1);
      expect(last.nextCursor).toBeUndefined();
      expect(catalog.mock.calls.map(([url]) => new URL(url).searchParams.get('author')).sort()).toEqual(authors.slice(0, 4).sort());
    } finally {
      catalog.mockImplementation(usual);
    }
  });

  it('reads & as and and a stored subtitle when it decides a suggested title is owned', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const source = await add(library, 'Matching source', 'B800000001');
    await add(library, 'Pride & Prejudice', null, 'Jane Austen');
    const split = await add(library, 'Leviathan Wakes', null, 'James Corey');
    await ctx.db.update(schema.bookMetadata).set({ subtitle: 'The Expanse, Book 1' }).where(eq(schema.bookMetadata.bookId, split));
    catalog.mockResolvedValueOnce(
      Response.json({
        similar_products: [
          { ...product, asin: 'B800000002', title: 'Pride and Prejudice', authors: [{ name: 'Jane Austen' }] },
          { ...product, asin: 'B800000003', title: 'Leviathan Wakes: The Expanse, Book 1', authors: [{ name: 'James Corey' }] },
          { ...product, asin: 'B800000004', title: 'Leviathan Wakes: The Expanse, Book 2', authors: [{ name: 'James Corey' }] },
          product,
        ],
      }),
    );
    const response = await suggestions(user, 'books/' + source);
    expect(response.suggestions.map((item: { title: string }) => item.title)).toEqual(['Leviathan Wakes: The Expanse, Book 2', product.title]);
  });

  it('asks Goodreads only once an admin turns it on, blending shared works and matching Goodreads ids', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const path = 'books/' + (await add(library, 'Lantern Road', 'B700000001', 'Robin Lake'));
    await add(library, 'Shelf copy', null, 'Someone Else', '9003');
    goodreadsSite.mockImplementation((url) => {
      if (url.includes('/book/auto_complete'))
        return Promise.resolve(
          Response.json([
            { bookId: '8001', workId: '800', title: 'Lantern Road: A Study Guide', author: { name: 'Summary Press' } },
            { bookId: '8002', workId: '801', title: 'Lantern Road', bookTitleBare: 'Lantern Road', author: { name: 'Robin Lake' } },
          ]),
        );
      if (url.endsWith('/book/similar/801'))
        return Promise.resolve(
          new Response(
            goodreadsPage(
              [goodreadsBook(8002, 801, 'Lantern Road', 'Robin Lake')],
              [
                goodreadsBook(9001, 901, 'The Valley', 'Robin Lake'),
                goodreadsBook(9002, 902, 'Second Hill', 'Kim Ray'),
                goodreadsBook(9003, 903, 'Owned Under Another Name', 'Kim Ray'),
              ],
            ),
          ),
        );
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    expect((await suggestions(user, path)).suggestions.map((item) => item.title)).toEqual(['The Valley']);
    expect(goodreadsSite).not.toHaveBeenCalled();

    await enableGoodreads();
    expect((await get(user, 'status')).json()).toMatchObject({ sources: ['audible', 'goodreads'] });
    const blended = await suggestions(user, path);
    expect(blended.suggestions.map((item) => item.title)).toEqual(['The Valley', 'Second Hill']);
    expect(blended.suggestions[0]).toMatchObject({
      coverShape: 'square',
      links: [
        { source: 'audible', id: product.asin },
        { source: 'goodreads', id: '9001', url: 'https://www.goodreads.com/book/show/9001' },
      ],
    });
    expect(blended.suggestions[1]).toMatchObject({
      coverUrl: '/api/v1/discover/covers/goodreads/1601959039i-9002',
      coverShape: 'portrait',
      rating: 3.9,
      ratingCount: 410,
      links: [{ source: 'goodreads', id: '9002' }],
    });
    expect(blended.suggestions[0].score).toBeGreaterThan(blended.suggestions[1].score);
    expect(goodreadsSite.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/book/auto_complete', '/book/similar/801']);
    expect(new URL(goodreadsSite.mock.calls[0][0]).searchParams.get('q')).toBe('Lantern Road Robin Lake');

    expect((await suggestions(user, path)).suggestions).toHaveLength(2);
    expect(goodreadsSite).toHaveBeenCalledTimes(2);
  });

  it('finds a Goodreads book by its title alone when study guides fill the title and author search', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    await enableGoodreads();
    goodreadsSite.mockImplementation((url) => {
      const query = new URL(url).searchParams.get('q');
      if (query === 'Paper Doors Ada Stone')
        return Promise.resolve(
          Response.json([{ bookId: '41', workId: '42', title: 'Study Guide: Paper Doors by Ada Stone', author: { name: 'SuperSummary' } }]),
        );
      if (query === 'Paper Doors')
        return Promise.resolve(
          Response.json([{ bookId: '43', workId: '44', title: 'Paper Doors', bookTitleBare: 'Paper Doors', author: { name: 'Ada Stone' } }]),
        );
      if (url.endsWith('/book/similar/44'))
        return Promise.resolve(
          new Response(goodreadsPage([goodreadsBook(43, 44, 'Paper Doors', 'Ada Stone')], [goodreadsBook(9101, 911, 'Glass Keys', 'Kim Ray')])),
        );
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const response = await suggestions(user, 'books/' + (await add(library, 'Paper Doors', 'B700000004', 'Ada Stone')));
    expect(response.suggestions.map((item: { title: string }) => item.title)).toContain('Glass Keys');
    expect(goodreadsSite.mock.calls.map(([url]) => new URL(url).searchParams.get('q') ?? new URL(url).pathname)).toEqual([
      'Paper Doors Ada Stone',
      'Paper Doors',
      '/book/similar/44',
    ]);
  });

  it('keeps the other site when Goodreads finds no match or meets a bot check', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    await enableGoodreads(false);
    goodreadsSite.mockImplementation(() =>
      Promise.resolve(Response.json([{ bookId: '1', workId: '2', title: 'Unrelated', author: { name: 'Nobody' } }])),
    );
    expect((await suggestions(user, 'books/' + (await add(library, 'Quiet Harbour', null, 'Ada Stone')))).outcome).toBe('noMatch');
    expect(catalog).not.toHaveBeenCalled();

    await enableGoodreads();
    goodreadsSite.mockImplementation((url) =>
      Promise.resolve(
        url.includes('/book/auto_complete')
          ? Response.json([{ bookId: '31', workId: '32', title: 'Bright Water', author: { name: 'Ada Stone' } }])
          : new Response('<script>window.awsWafCookieDomainList = [];</script>', { status: 202 }),
      ),
    );
    const blocked = await suggestions(user, 'books/' + (await add(library, 'Bright Water', 'B700000002', 'Ada Stone')));
    expect(blocked).toMatchObject({ outcome: 'ok', partial: true });
    expect(blocked.suggestions.map((item) => item.links.map((link) => link.source))).toEqual([['audible']]);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // The search guards itself with the same wall and must start the same cooldown.
    const tracker = ctx.app.get(ProviderThrottleTracker);
    tracker.clearOnSuccess('goodreads');
    goodreadsSite.mockImplementation(() => Promise.resolve(new Response('<script>window.awsWafCookieDomainList = [];</script>', { status: 202 })));
    const searchBlocked = await suggestions(user, 'books/' + (await add(library, 'Still Water', 'B700000003', 'Ada Stone')));
    expect(searchBlocked).toMatchObject({ partial: true });
    expect(searchBlocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(tracker.isThrottled('goodreads')).toBe(true);
  });

  it('serves live suggestions with caching disabled and observes the provider cooldown', async () => {
    const library = await createLibraryWithFolder(ctx);
    const user = await reader(library);
    const path = 'books/' + (await add(library, 'Live', 'B400000001'));
    const update = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/metadata-cache/config',
      headers: authHeader(ctx.adminToken),
      payload: { enabled: false },
    });
    expect(update.statusCode).toBe(200);
    expect((await suggestions(user, path)).outcome).toBe('ok');
    catalog.mockResolvedValueOnce(Response.json({ similar_products: [] }));
    expect((await suggestions(user, path)).outcome).toBe('empty');
    catalog.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }));
    const failed = await suggestions(user, path);
    expect(failed.outcome).toBe('unavailable');
    expect(failed.retryAfterSeconds).toBeGreaterThan(0);
    expect((await suggestions(user, path)).outcome).toBe('unavailable');
    expect(catalog).toHaveBeenCalledTimes(3);
  });
});
