import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { authors, bookSeries, bookSeriesMemberships } from '../../../db/schema';
import { OpdsBookService, readStatusBucket } from '../opds-book.service';
import { OpdsCollectionRepository } from '../opds-collection.repository';
import { LibraryScopeService } from '../../../common/library-scope/library-scope.service';

type BookPageResult = { entries: unknown[]; total: number };

type TestableOpdsBookService = {
  buildCatalogSearchClause(q: string): unknown;
  buildReadStatusClause(userId: number, status: 'unread' | 'reading' | 'finished'): unknown;
  fetchBookEntries(bookIds: number[], options?: unknown): Promise<unknown[]>;
  buildSmartScopeWhere(userId: number, smartScopeId: number, accessibleIds: number[], contentFilters?: unknown, q?: string): Promise<unknown>;
  fetchManifestRows(bookIds: number[]): Promise<unknown[]>;
  paginatedBookQuery(where: unknown, sortOrder: string, page: number, size: number, userId?: number, options?: unknown): Promise<BookPageResult>;
};

function testable(service: OpdsBookService): TestableOpdsBookService {
  return service as unknown as TestableOpdsBookService;
}

function makeChain(result: unknown, fields?: Record<string, unknown>) {
  const chain: Record<string, unknown> = {};
  for (const key of Object.keys(fields ?? {})) {
    chain[key] = { key };
  }

  const methods = ['from', 'leftJoin', 'innerJoin', 'where', 'groupBy', 'having', 'orderBy', 'limit', 'offset', '$dynamic', 'as'] as const;
  for (const method of methods) {
    chain[method] = vi.fn().mockReturnValue(chain);
  }

  chain.then = (onFulfilled: (value: unknown) => unknown, onRejected?: (error: unknown) => unknown) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return chain;
}

function makeDb(selectQueue: unknown[] = [], distinctOnQueue: unknown[] = []) {
  const queue = [...selectQueue];
  const distinctQueue = [...distinctOnQueue];

  return {
    select: vi.fn((fields?: Record<string, unknown>) => makeChain(queue.shift() ?? [], fields)),
    selectDistinctOn: vi.fn((_on: unknown, fields?: Record<string, unknown>) => makeChain(distinctQueue.shift() ?? [], fields)),
  };
}

const dialect = new PgDialect();

function renderSql(fragment: unknown): { sql: string; params: unknown[] } {
  const value = fragment && typeof fragment === 'object' && 'getSQL' in fragment ? (fragment as { getSQL(): SQL }).getSQL() : (fragment as SQL);
  return dialect.sqlToQuery(value);
}

type ChainMock = Record<string, ReturnType<typeof vi.fn>>;

function selectChains(db: ReturnType<typeof makeDb>): ChainMock[] {
  return db.select.mock.results.map((result) => result.value as ChainMock);
}

function selectFields(db: ReturnType<typeof makeDb>, index: number): Record<string, unknown> {
  return db.select.mock.calls[index]![0] as Record<string, unknown>;
}

function orderText(chain: ChainMock): string {
  return (chain.orderBy.mock.calls[0] as unknown[]).map((clause) => renderSql(clause).sql).join(', ');
}

/** Every library is 1 to 4; a regular user is granted 2 and 3. */
function makeScope(): LibraryScopeService {
  return new LibraryScopeService({
    findAllIds: () => Promise.resolve([1, 2, 3, 4]),
    findGrantedLevels: () =>
      Promise.resolve([
        { id: 2, accessLevel: 'viewer' },
        { id: 3, accessLevel: 'editor' },
      ]),
  } as never);
}

function makeService(selectQueue: unknown[] = [], queryBuilderOverrides: Record<string, unknown> = {}, distinctOnQueue: unknown[] = []) {
  const db = makeDb(selectQueue, distinctOnQueue);
  const queryBuilder = {
    buildWhere: vi.fn().mockReturnValue(undefined),
    ...queryBuilderOverrides,
  };
  const collectionRepository = new OpdsCollectionRepository(db as never);
  const userPreferences = { getTitleOrderMode: vi.fn().mockResolvedValue('library') };
  const service = new OpdsBookService(db as never, queryBuilder as never, collectionRepository, makeScope(), userPreferences as never);
  return { service, db, queryBuilder, collectionRepository, userPreferences };
}

function collectValues(value: unknown, seen = new WeakSet<object>()): unknown[] {
  if (value === null || typeof value !== 'object') return [value];
  if (seen.has(value)) return [];
  seen.add(value);

  const values: unknown[] = [];
  if ('value' in value) values.push((value as { value: unknown }).value);
  for (const key of Object.getOwnPropertyNames(value)) {
    values.push(...collectValues((value as Record<string, unknown>)[key], seen));
  }
  return values;
}

describe('OpdsBookService', () => {
  it('returns accessible library ids for superusers and regular users', async () => {
    const { service } = makeService();
    await expect(service.getAccessibleLibraryIds(7, true)).resolves.toEqual([1, 2, 3, 4]);
    await expect(service.getAccessibleLibraryIds(7, false)).resolves.toEqual([2, 3]);
  });

  it('handles getBooksPage access checks and smartScope delegation', async () => {
    const { service } = makeService([[{ userId: 999, isPublic: false }], [{ userId: 7, isPublic: false }]]);
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');
    const privateService = testable(service);
    const smartScopeSpy = vi.spyOn(privateService, 'buildSmartScopeWhere');
    const paginatedSpy = vi.spyOn(privateService, 'paginatedBookQuery');

    accessSpy.mockResolvedValueOnce([]);
    await expect(service.getBooksPage(7, 'recent', 1, 50)).resolves.toEqual({ entries: [], total: 0 });

    accessSpy.mockResolvedValueOnce([1]);
    await expect(service.getBooksPage(7, 'recent', 1, 50, { libraryId: 2 })).rejects.toThrow(ForbiddenException);

    accessSpy.mockResolvedValueOnce([1]);
    await expect(service.getBooksPage(7, 'recent', 1, 50, { collectionId: 11 })).rejects.toThrow(ForbiddenException);

    accessSpy.mockResolvedValueOnce([1, 2]);
    smartScopeSpy.mockResolvedValueOnce({ kind: 'scope-where' });
    paginatedSpy.mockResolvedValueOnce({ entries: [{ id: 5 }], total: 1 });
    await expect(service.getBooksPage(7, 'recent', 3, 25, { smartScopeId: 4 })).resolves.toEqual({ entries: [{ id: 5 }], total: 1 });
    expect(smartScopeSpy).toHaveBeenCalledWith(7, 4, [1, 2], undefined, undefined);

    accessSpy.mockResolvedValueOnce([1, 2]);
    smartScopeSpy.mockResolvedValueOnce({ kind: 'scope-where' });
    paginatedSpy.mockResolvedValueOnce({ entries: [{ id: 6 }], total: 1 });
    await expect(service.getBooksPage(7, 'recent', 1, 20, { smartScopeId: 4, q: 'dune' })).resolves.toEqual({ entries: [{ id: 6 }], total: 1 });
    expect(smartScopeSpy).toHaveBeenCalledWith(7, 4, [1, 2], undefined, 'dune');

    accessSpy.mockResolvedValueOnce([1, 2]);
    smartScopeSpy.mockResolvedValueOnce(null);
    await expect(service.getBooksPage(7, 'recent', 1, 20, { smartScopeId: 4 })).resolves.toEqual({ entries: [], total: 0 });

    accessSpy.mockResolvedValueOnce([1, 2]);
    paginatedSpy.mockResolvedValueOnce({ entries: [{ id: 9 }], total: 1 });
    const searchSpy = vi.spyOn(privateService, 'buildCatalogSearchClause');
    await expect(
      service.getBooksPage(7, 'title_asc', 2, 20, {
        libraryId: 1,
        collectionId: 10,
        author: 'Frank Herbert',
        series: 'Dune',
        q: 'arrakis',
      }),
    ).resolves.toEqual({ entries: [{ id: 9 }], total: 1 });
    expect(paginatedSpy).toHaveBeenCalledTimes(3);
    expect(searchSpy).toHaveBeenCalledWith('arrakis');
  });

  it('filters the catalog by author id through the book_authors join, without matching on names', async () => {
    const { service } = makeService();
    vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValue([1]);
    const paginatedSpy = vi.spyOn(testable(service), 'paginatedBookQuery').mockResolvedValue({ entries: [], total: 0 });

    await service.getBooksPage(7, 'recent', 1, 20, { authorId: 12 });
    const byId = renderSql(paginatedSpy.mock.calls[0]![0]);
    expect(byId.sql).toContain('"book_authors"."author_id" = $');
    expect(byId.sql).not.toContain('"authors"."name"');
    expect(byId.params).toContain(12);

    // The name filter stays available for links issued before author ids.
    await service.getBooksPage(7, 'recent', 1, 20, { author: 'Frank Herbert' });
    const byName = renderSql(paginatedSpy.mock.calls[1]![0]);
    expect(byName.sql).toContain('"authors"."name" = $');
    expect(byName.params).toContain('Frank Herbert');
  });

  it('pages the bulk manifest by book id and reports whether more rows follow', async () => {
    const { service } = makeService();
    vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValue([1]);
    const privateService = testable(service);
    const fetchSpy = vi.spyOn(privateService, 'fetchManifestRows').mockResolvedValue([{ id: 3 }, { id: 7 }]);

    const chain = makeChain([{ id: 3 }, { id: 7 }, { id: 9 }]);
    const selectSpy = vi.spyOn(service as unknown as { db: { select: unknown } }, 'db', 'get');
    selectSpy.mockReturnValue({ select: vi.fn().mockReturnValue(chain) });

    await expect(service.getBookManifestPage(7, { afterId: 2, limit: 2 })).resolves.toEqual({
      rows: [{ id: 3 }, { id: 7 }],
      hasNext: true,
    });
    // One extra row is fetched purely to answer hasNext without a count query.
    expect(chain.limit).toHaveBeenCalledWith(3);
    expect(fetchSpy).toHaveBeenCalledWith([3, 7]);
  });

  it('returns an empty manifest page when the user can reach no library', async () => {
    const { service } = makeService();
    vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValue([]);

    await expect(service.getBookManifestPage(7, { limit: 50 })).resolves.toEqual({ rows: [], hasNext: false });
  });

  it('builds catalog search across title, author, series, and normalized ISBN', () => {
    const { service, db } = makeService();

    const clause = testable(service).buildCatalogSearchClause('978-0 141187761');
    const values = collectValues(clause);

    expect(db.select).toHaveBeenCalledWith({ one: expect.anything() });
    expect(values).toContain('%978-0 141187761%');
    expect(values).toContain('9780141187761');
  });

  it('escapes catalog search LIKE patterns', () => {
    const { service } = makeService();

    const clause = testable(service).buildCatalogSearchClause('100%_\\');
    const values = collectValues(clause);

    expect(values).toContain('%100\\%\\_\\\\%');
  });

  it('handles getRecentBooksPage empty-access and delegated paths', async () => {
    const { service } = makeService();
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');
    const paginatedSpy = vi.spyOn(testable(service), 'paginatedBookQuery');

    accessSpy.mockResolvedValueOnce([]);
    await expect(service.getRecentBooksPage(5, 1, 30)).resolves.toEqual({ entries: [], total: 0 });

    accessSpy.mockResolvedValueOnce([2, 3]);
    paginatedSpy.mockResolvedValueOnce({ entries: [{ id: 1 }], total: 1 });
    await expect(service.getRecentBooksPage(5, 2, 15)).resolves.toEqual({ entries: [{ id: 1 }], total: 1 });
  });

  it('handles getRandomBooks guard branches and randomized id selection', async () => {
    const { service, db } = makeService([[], [{ id: 11 }, { id: 10 }]]);
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');
    const fetchSpy = vi.spyOn(testable(service), 'fetchBookEntries');

    await expect(service.getRandomBooks(7, 0)).resolves.toEqual([]);

    accessSpy.mockResolvedValueOnce([]);
    await expect(service.getRandomBooks(7, 2)).resolves.toEqual([]);

    accessSpy.mockResolvedValueOnce([1]);
    await expect(service.getRandomBooks(7, 2)).resolves.toEqual([]);

    accessSpy.mockResolvedValueOnce([1]);
    fetchSpy.mockResolvedValueOnce([{ id: 11 }, { id: 10 }]);
    await expect(service.getRandomBooks(7, 2)).resolves.toEqual([{ id: 11 }, { id: 10 }]);
    expect(fetchSpy).toHaveBeenCalledWith([11, 10]);

    const chains = (db.select as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value as Record<string, unknown>);
    const orderBy = chains.at(-1)!['orderBy'] as ReturnType<typeof vi.fn>;
    const values = orderBy.mock.calls.flat().flatMap((arg: unknown) => collectValues(arg));
    expect(values).toContain('random()');
  });

  it('returns membership-backed series with and without access', async () => {
    const { service, db } = makeService([[{ id: 42, name: 'Dune', bookCount: 2 }]]);
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');

    accessSpy.mockResolvedValueOnce([]);
    await expect(service.getDistinctSeries(1)).resolves.toEqual([]);

    accessSpy.mockResolvedValueOnce([1]);
    await expect(service.getDistinctSeries(1)).resolves.toEqual([{ id: 42, name: 'Dune', bookCount: 2 }]);

    const chains = (db.select as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value as Record<string, unknown>);
    const seriesChain = chains.at(-1)!;
    expect(seriesChain.from).toHaveBeenCalledWith(bookSeries);
    expect(seriesChain.innerJoin).toHaveBeenCalledWith(bookSeriesMemberships, expect.anything());
  });

  it('returns per-author series navigation scoped to accessible libraries and title order', async () => {
    const { service, userPreferences } = makeService([
      [],
      [{ id: 12, name: 'Frank Herbert', totalBooks: 6 }],
      [{ id: 42, name: 'Dune', bookCount: 4 }],
    ]);
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');

    accessSpy.mockResolvedValueOnce([]);
    await expect(service.getAuthorSeriesNavigation(1, 12)).resolves.toBeNull();

    accessSpy.mockResolvedValueOnce([1]);
    await expect(service.getAuthorSeriesNavigation(1, 999)).resolves.toBeNull();

    accessSpy.mockResolvedValueOnce([1]);
    await expect(service.getAuthorSeriesNavigation(1, 12)).resolves.toEqual({
      author: { id: 12, name: 'Frank Herbert' },
      series: [{ id: 42, name: 'Dune', bookCount: 4 }],
      totalBooks: 6,
    });
    expect(userPreferences.getTitleOrderMode).toHaveBeenCalledWith(1);
  });

  it.each([
    { userId: 7, isPublic: false, allowed: true },
    { userId: 999, isPublic: true, allowed: true },
    { userId: 999, isPublic: false, allowed: false },
    undefined,
  ])('checks collection access for both catalog pages and counts: %j', async (collection) => {
    const { service, collectionRepository } = makeService();
    vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValue([1]);
    vi.spyOn(collectionRepository, 'findById').mockResolvedValue(collection ? [collection] : []);
    const pageSpy = vi.spyOn(testable(service), 'paginatedBookQuery').mockResolvedValue({ entries: [], total: 0 });

    if (collection?.allowed) {
      await expect(service.getBooksPage(7, 'recent', 1, 20, { collectionId: 11 })).resolves.toEqual({ entries: [], total: 0 });
      await expect(service.countBooks(7, { collectionId: 11 })).resolves.toBe(0);
      expect(pageSpy).toHaveBeenCalledOnce();
    } else {
      await expect(service.getBooksPage(7, 'recent', 1, 20, { collectionId: 11 })).rejects.toThrow(ForbiddenException);
      await expect(service.countBooks(7, { collectionId: 11 })).rejects.toThrow(ForbiddenException);
      expect(pageSpy).not.toHaveBeenCalled();
    }
  });

  it('passes viewer permissions to collection counts', async () => {
    const { service, collectionRepository } = makeService();
    const filters = { ...EMPTY_CONTENT_FILTER_RULES, excludeTagIds: [12] };
    const listSpy = vi.spyOn(collectionRepository, 'findVisibleForUser').mockResolvedValue([{ id: 4, name: 'Favorites', bookCount: 1 }]);
    const countSpy = vi.spyOn(collectionRepository, 'countVisibleForUser').mockResolvedValue(3);
    await expect(service.getUserCollections(8, false, filters)).resolves.toEqual([{ id: 4, name: 'Favorites', bookCount: 1 }]);
    expect(listSpy).toHaveBeenCalledWith(8, [2, 3], false, filters, []);
    await expect(service.countUserCollections(8)).resolves.toBe(3);
    expect(countSpy).toHaveBeenCalledWith(8);
  });

  it('returns user smartScopes', async () => {
    const { service, db } = makeService([[{ id: 7, name: 'Unread', icon: 'sparkles' }]]);

    await expect(service.getUserSmartScopes(8)).resolves.toEqual([{ id: 7, name: 'Unread', icon: 'sparkles' }]);

    const chains = (db.select as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value as Record<string, unknown>);
    const smartScopeChain = chains[0]!;
    const whereClause = (smartScopeChain.where as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(collectValues(whereClause)).toContain(8);
    expect(collectValues(whereClause)).toContain(true);
  });

  it('enforces validateBookAccess ownership checks', async () => {
    const { service } = makeService([[{ libraryId: 3 }], [{ libraryId: 4 }]]);
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');

    accessSpy.mockResolvedValueOnce([1, 2]);
    await expect(service.validateBookAccess(5, 7)).rejects.toThrow(ForbiddenException);

    accessSpy.mockResolvedValueOnce([1, 4]);
    await expect(service.validateBookAccess(5, 7)).resolves.toBeUndefined();
  });

  it('resolves getBookFiles with fallback formatting and title values', async () => {
    const { service } = makeService([
      [],
      [{ id: 1, libraryId: 3, updatedAt: new Date('2026-01-01'), absolutePath: '/books/a.epub', format: null, title: null }],
      [],
    ]);

    await expect(service.getBookFiles(7, 42)).resolves.toBeNull();

    await expect(service.getBookFiles(7)).resolves.toEqual({
      id: 1,
      libraryId: 3,
      mtime: undefined,
      sizeBytes: undefined,
      ino: undefined,
      contentVersion: new Date('2026-01-01').toISOString(),
      absolutePath: '/books/a.epub',
      format: 'unknown',
      readAlong: false,
      title: 'book-7',
      authorName: '',
    });
  });

  it('serves a readable edition by default when the primary is an audiobook', async () => {
    const rows = [
      {
        id: 1,
        updatedAt: new Date('2026-01-01'),
        absolutePath: '/books/a.m4b',
        format: 'm4b',
        role: 'content',
        sizeBytes: 9,
        mediaOverlayAvailable: false,
        title: 'A',
        primaryFileId: 1,
        formatPriority: null,
      },
      {
        id: 2,
        updatedAt: new Date('2026-01-01'),
        absolutePath: '/books/a.epub',
        format: 'epub',
        role: 'content',
        sizeBytes: 9,
        mediaOverlayAvailable: true,
        title: 'A',
        primaryFileId: 1,
        formatPriority: null,
      },
    ];
    const { service } = makeService([rows, [{ name: 'Author' }], rows, [{ name: 'Author' }]]);

    await expect(service.getBookFiles(7)).resolves.toMatchObject({ absolutePath: '/books/a.epub', format: 'epub', readAlong: true });
    await expect(service.getBookFiles(7, 1)).resolves.toMatchObject({ absolutePath: '/books/a.m4b', readAlong: false });
  });

  it('applies text search inside smartScope when q is provided', async () => {
    const { service } = makeService([[{ id: 3, userId: 7, isPublic: false, filter: null }]]);
    const privateService = testable(service);
    const searchSpy = vi.spyOn(privateService, 'buildCatalogSearchClause');

    const where = await privateService.buildSmartScopeWhere(7, 3, [1], undefined, 'dune');

    expect(searchSpy).toHaveBeenCalledWith('dune');
    expect(collectValues(where)).toContain('%dune%');
  });

  it('omits text search clause inside smartScope when q is absent', async () => {
    const { service } = makeService([[{ id: 3, userId: 7, isPublic: false, filter: null }]]);
    const privateService = testable(service);
    const searchSpy = vi.spyOn(privateService, 'buildCatalogSearchClause');

    await expect(privateService.buildSmartScopeWhere(7, 3, [1])).resolves.not.toBeNull();

    expect(searchSpy).not.toHaveBeenCalled();
  });

  it('returns no smartScope books when smartScope is missing or private to another user', async () => {
    const { service } = makeService([[], [{ id: 5, userId: 99, isPublic: false, filter: null }]]);
    const privateService = testable(service);

    await expect(privateService.buildSmartScopeWhere(7, 5, [1])).resolves.toBeNull();
    await expect(privateService.buildSmartScopeWhere(7, 5, [1])).resolves.toBeNull();
  });

  it('builds smartScope filters and delegates smartScope pagination', async () => {
    const { service, queryBuilder } = makeService([[{ id: 9, userId: 7, isPublic: false, filter: { op: 'and' } }]], {
      buildWhere: vi.fn().mockReturnValue({ kind: 'where' }),
    });
    const privateService = testable(service);
    const paginatedSpy = vi.spyOn(privateService, 'paginatedBookQuery').mockResolvedValue({ entries: [{ id: 1 }], total: 1 });
    vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValue([1, 2]);

    await expect(service.getBooksPage(7, 'title_desc', 2, 10, { smartScopeId: 9 })).resolves.toEqual({ entries: [{ id: 1 }], total: 1 });
    expect(queryBuilder.buildWhere).toHaveBeenCalledWith({ op: 'and' }, { accessibleLibraryIds: [1, 2], userId: 7 });
    expect(paginatedSpy).toHaveBeenCalledTimes(1);
  });

  it('paginates ids and only fetches entries when rows are present', async () => {
    const empty = makeService([[], [{ total: 5 }]]);
    await expect(testable(empty.service).paginatedBookQuery({ kind: 'where' }, 'recent', 2, 10)).resolves.toEqual({ entries: [], total: 5 });

    const filled = makeService([[{ id: 3 }, { id: 1 }], [{ total: 2 }]]);
    const filledPrivateService = testable(filled.service);
    const fetchSpy = vi.spyOn(filledPrivateService, 'fetchBookEntries').mockResolvedValue([{ id: 3 }, { id: 1 }]);

    await expect(filledPrivateService.paginatedBookQuery({ kind: 'where' }, 'author_asc', 1, 25)).resolves.toEqual({
      entries: [{ id: 3 }, { id: 1 }],
      total: 2,
    });
    expect(fetchSpy).toHaveBeenCalledWith([3, 1], {});
  });

  it('builds read-status, format, and id filters and forwards the user id to pagination', async () => {
    const { service } = makeService();
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');
    const paginatedSpy = vi.spyOn(testable(service), 'paginatedBookQuery').mockResolvedValue({ entries: [{ id: 1 }], total: 1 });

    accessSpy.mockResolvedValueOnce([1, 2]);
    await expect(service.getBooksPage(7, 'recently_read', 1, 20, { readStatus: 'reading', format: 'EPUB', ids: [3, 1] })).resolves.toEqual({
      entries: [{ id: 1 }],
      total: 1,
    });

    expect(paginatedSpy).toHaveBeenCalledTimes(1);
    const [where, sortOrder, page, size, userId] = paginatedSpy.mock.calls[0] as unknown[];
    expect(sortOrder).toBe('recently_read');
    expect(page).toBe(1);
    expect(size).toBe(20);
    expect(userId).toBe(7);

    const values = collectValues(where);
    expect(values).toContain('reading');
    expect(values).toContain('epub');
    expect(values).toContain(3);
    expect(values).toContain(1);
  });

  it('builds membership-backed series filters from explicit and opaque legacy series ids', async () => {
    const explicit = makeService();
    const explicitAccessSpy = vi.spyOn(explicit.service, 'getAccessibleLibraryIds');
    const explicitPaginatedSpy = vi.spyOn(testable(explicit.service), 'paginatedBookQuery').mockResolvedValue({ entries: [{ id: 1 }], total: 1 });

    explicitAccessSpy.mockResolvedValueOnce([1]);
    await expect(explicit.service.getBooksPage(7, 'series_asc', 1, 20, { seriesId: 42 })).resolves.toEqual({
      entries: [{ id: 1 }],
      total: 1,
    });

    expect(explicitPaginatedSpy).toHaveBeenCalledTimes(1);
    expect((explicitPaginatedSpy.mock.calls[0] as unknown[])[5]).toEqual({ contextSeries: { seriesId: 42 }, titleOrder: 'library' });
    expect(collectValues((explicitPaginatedSpy.mock.calls[0] as unknown[])[0])).toContain(42);

    const legacy = makeService();
    const legacyAccessSpy = vi.spyOn(legacy.service, 'getAccessibleLibraryIds');
    const legacyPaginatedSpy = vi.spyOn(testable(legacy.service), 'paginatedBookQuery').mockResolvedValue({ entries: [], total: 0 });

    legacyAccessSpy.mockResolvedValueOnce([1]);
    await legacy.service.getBooksPage(7, 'series_asc', 1, 20, { series: 'series:99' });

    expect((legacyPaginatedSpy.mock.calls[0] as unknown[])[5]).toEqual({ contextSeries: { seriesId: 99 }, titleOrder: 'library' });
    expect(collectValues((legacyPaginatedSpy.mock.calls[0] as unknown[])[0])).toContain(99);
  });

  it('normalizes legacy series-name filters to membership identity', async () => {
    const { service } = makeService();
    const accessSpy = vi.spyOn(service, 'getAccessibleLibraryIds');
    const paginatedSpy = vi.spyOn(testable(service), 'paginatedBookQuery').mockResolvedValue({ entries: [], total: 0 });

    accessSpy.mockResolvedValueOnce([1]);
    await service.getBooksPage(7, 'series_asc', 1, 20, { series: ' Dune Saga ' });

    expect((paginatedSpy.mock.calls[0] as unknown[])[5]).toEqual({ contextSeries: { normalizedName: 'dune saga' }, titleOrder: 'library' });
    expect(collectValues((paginatedSpy.mock.calls[0] as unknown[])[0])).toContain('dune saga');
  });

  it('returns paged distinct series from membership rows with stable ids', async () => {
    const { service, db } = makeService([
      [],
      [
        { id: 1, name: 'Dune', expectedCount: null, letter: 'D', bookCount: 6, readingCount: 0, finishedCount: 0 },
        { id: 2, name: 'World of Warcraft', expectedCount: null, letter: 'W', bookCount: 9, readingCount: 0, finishedCount: 0 },
      ],
      [{ key: 'D', index: 0, count: 2 }],
    ]);
    vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

    await expect(service.getDistinctSeriesPage(7, { q: 'war', limit: 1, offset: 0 })).resolves.toEqual({
      items: [
        {
          id: 1,
          name: 'Dune',
          expectedCount: null,
          letter: 'D',
          bookCount: 6,
          readingCount: 0,
          finishedCount: 0,
          authorNames: [],
          memberStates: [],
          previews: [],
        },
      ],
      hasNext: true,
      total: 2,
      buckets: [{ key: 'D', index: 0 }],
    });

    const chain = selectChains(db)[1]!;
    expect(chain.from).toHaveBeenCalledWith(bookSeries);
    expect(chain.innerJoin).toHaveBeenCalledWith(bookSeriesMemberships, expect.anything());
    expect(collectValues(chain.where.mock.calls[0]?.[0])).toEqual(expect.arrayContaining([1, '%war%']));
    expect(orderText(chain)).toBe('"book_series"."sort_name_key" COLLATE "C" ASC NULLS LAST, "book_series"."id" ASC');
  });

  describe('title order', () => {
    it.each([
      ['library', 'name', '"book_series"."sort_name_key" COLLATE "C" ASC NULLS LAST, "book_series"."id" ASC'],
      ['library', 'name_desc', '"book_series"."sort_name_key" COLLATE "C" DESC NULLS LAST, "book_series"."id" ASC'],
      ['library', 'books', 'count(DISTINCT "books"."id") DESC, "book_series"."sort_name_key" COLLATE "C" ASC NULLS LAST, "book_series"."id" ASC'],
      ['original', 'name', '"book_series"."name_key" COLLATE "C" ASC NULLS LAST, "book_series"."id" ASC'],
      ['original', 'name_desc', '"book_series"."name_key" COLLATE "C" DESC NULLS LAST, "book_series"."id" ASC'],
      ['original', 'books', 'count(DISTINCT "books"."id") DESC, "book_series"."name_key" COLLATE "C" ASC NULLS LAST, "book_series"."id" ASC'],
    ] as const)('orders the %s series page %s on the key of the reader mode', async (mode, sort, expected) => {
      const { service, db, userPreferences } = makeService();
      userPreferences.getTitleOrderMode.mockResolvedValue(mode);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctSeriesPage(7, { limit: 12, offset: 0, sort });

      expect(userPreferences.getTitleOrderMode).toHaveBeenCalledWith(7);
      expect(orderText(selectChains(db)[1]!)).toBe(expected);
    });

    it.each([
      ['library', 'COALESCE("book_series"."sort_name", "book_series"."name")'],
      ['original', '"book_series"."name"'],
    ] as const)('files the series rail letters under the %s text, skipping leading punctuation like the key', async (mode, text) => {
      const { service, db, userPreferences } = makeService();
      userPreferences.getTitleOrderMode.mockResolvedValue(mode);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctSeriesPage(7, { limit: 12, offset: 0 });

      const letter = renderSql((selectFields(db, 0) as { letter: { getSQL(): SQL } }).letter).sql;
      expect(letter).toContain(`regexp_replace(btrim(public.bookorbit_unaccent(${text})), '^[^[:alnum:]]+', '')`);
      expect(orderText(selectChains(db)[1]!)).toContain(mode === 'library' ? 'sort_name_key' : 'name_key');
    });

    it.each([
      ['library', '"book_series"."sort_name_key"'],
      ['original', '"book_series"."name_key"'],
    ] as const)('orders the flat series list on the %s key', async (mode, key) => {
      const { service, db, userPreferences } = makeService([[{ id: 42, name: 'Dune', bookCount: 2 }]]);
      userPreferences.getTitleOrderMode.mockResolvedValue(mode);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctSeries(7);

      expect(userPreferences.getTitleOrderMode).toHaveBeenCalledWith(7);
      expect(orderText(selectChains(db)[0]!)).toBe(`${key} COLLATE "C" ASC NULLS LAST, "book_series"."id"`);
    });

    it.each(['library', 'original'] as const)('hands the %s mode to the catalog page only for the sorts that read it', async (mode) => {
      const { service, userPreferences } = makeService();
      userPreferences.getTitleOrderMode.mockResolvedValue(mode);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValue([1]);
      const pageSpy = vi.spyOn(testable(service), 'paginatedBookQuery').mockResolvedValue({ entries: [], total: 0 });

      for (const sortOrder of [
        'title_asc',
        'title_desc',
        'author_asc',
        'author_desc',
        'published_asc',
        'published_desc',
        'series_asc',
        'series_desc',
      ]) {
        await service.getBooksPage(7, sortOrder as never, 1, 20);
      }
      expect(pageSpy.mock.calls.map((call) => (call[5] as { titleOrder?: string }).titleOrder)).toEqual(Array(8).fill(mode));

      pageSpy.mockClear();
      userPreferences.getTitleOrderMode.mockClear();
      for (const sortOrder of [
        'recent',
        'recent_asc',
        'updated',
        'updated_asc',
        'recently_read',
        'recently_read_asc',
        'last_read',
        'last_read_asc',
      ]) {
        await service.getBooksPage(7, sortOrder as never, 1, 20);
      }
      expect(userPreferences.getTitleOrderMode).not.toHaveBeenCalled();
      expect(pageSpy.mock.calls.every((call) => (call[5] as { titleOrder?: string }).titleOrder === undefined)).toBe(true);
    });

    it.each([
      ['title_asc', 'library', '"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC'],
      ['title_desc', 'library', '"book_metadata"."sort_title_key" COLLATE "C" DESC NULLS LAST, "books"."id" ASC'],
      ['title_asc', 'original', '"book_metadata"."title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC'],
      ['title_desc', 'original', '"book_metadata"."title_key" COLLATE "C" DESC NULLS LAST, "books"."id" ASC'],
      [
        'author_asc',
        'original',
        '"books"."primary_author_sort_name" ASC NULLS LAST, "book_metadata"."title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC',
      ],
      [
        'published_desc',
        'original',
        'coalesce("book_metadata"."published_date", make_date("book_metadata"."published_year", 1, 1)) DESC NULLS LAST, "book_metadata"."title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC',
      ],
    ] as const)('orders %s on the %s title key', async (sortOrder, mode, expected) => {
      const { service, db } = makeService([[], [{ total: 0 }]]);

      await testable(service).paginatedBookQuery({ kind: 'where' }, sortOrder, 1, 25, 7, { titleOrder: mode });

      expect(orderText(selectChains(db)[0]!)).toBe(expected);
    });

    it.each([
      ['library', '(SELECT "book_series"."sort_name_key" FROM "book_series" WHERE "book_series"."id" = "book_metadata"."series_id")'],
      ['original', '(SELECT "book_series"."name_key" FROM "book_series" WHERE "book_series"."id" = "book_metadata"."series_id")'],
    ] as const)('orders series_asc and series_desc by the %s series key, keeping the series together', async (mode, key) => {
      const { service, db } = makeService([[], [{ total: 0 }], [], [{ total: 0 }]]);

      await testable(service).paginatedBookQuery({ kind: 'where' }, 'series_asc', 1, 25, 7, { titleOrder: mode });
      await testable(service).paginatedBookQuery({ kind: 'where' }, 'series_desc', 1, 25, 7, { titleOrder: mode });

      const [ascending, descending] = [orderText(selectChains(db)[0]!), orderText(selectChains(db)[2]!)];
      expect(ascending.startsWith(`${key} COLLATE "C" ASC NULLS LAST, "book_metadata"."series_id" ASC NULLS LAST, `)).toBe(true);
      expect(descending.startsWith(`${key} COLLATE "C" DESC NULLS LAST, "book_metadata"."series_id" DESC NULLS LAST, `)).toBe(true);
    });

    it.each([
      ['library', 'sort_title_key'],
      ['original', 'title_key'],
    ] as const)('breaks ties inside a series on the %s title key after its position order', async (mode, column) => {
      const { service, db } = makeService([[], [{ total: 0 }]]);

      await testable(service).paginatedBookQuery({ kind: 'where' }, 'series_asc', 1, 25, 7, { titleOrder: mode, contextSeries: { seriesId: 42 } });

      const order = orderText(selectChains(db)[0]!);
      expect(order).toMatch(new RegExp(`^\\(CASE WHEN "book_series_memberships"`));
      expect(order.endsWith(`"book_metadata"."${column}" COLLATE "C" ASC NULLS LAST, "books"."id" ASC`)).toBe(true);
    });

    it.each([
      ['library', 'COALESCE("book_metadata"."sort_title", "book_metadata"."title")', 'sort_title_key'],
      ['original', '"book_metadata"."title"', 'title_key'],
    ] as const)('numbers the title rail by the %s text and the order of the page', async (mode, text, column) => {
      const { service, db, userPreferences } = makeService([[], []]);
      userPreferences.getTitleOrderMode.mockResolvedValue(mode);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getBookJumpBuckets(7, 'title_asc', { libraryId: 1 });

      const ranked = selectFields(db, 0) as { letter: { getSQL(): SQL }; rn: { getSQL(): SQL } };
      expect(renderSql(ranked.letter).sql).toContain(`regexp_replace(btrim(public.bookorbit_unaccent(${text})), '^[^[:alnum:]]+', '')`);
      expect(renderSql(ranked.rn).sql).toBe(
        `(row_number() OVER (ORDER BY "book_metadata"."${column}" COLLATE "C" ASC NULLS LAST, "books"."id" ASC) - 1)::int`,
      );
    });
  });

  describe('catalog list pages', () => {
    const at = new Date('2026-04-15T00:00:00.000Z');

    function authorPage(rows: unknown[], summary: unknown[] = [], previews: unknown[] = [], seriesNames: unknown[] = []) {
      return makeService([[], rows, summary, [], previews], {}, [seriesNames]);
    }

    it('orders authors by the sort name, falling back to the display name, then name and id so offsets are stable', async () => {
      const { service, db } = authorPage([]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctAuthorsPage(7, { limit: 12, offset: 24 });

      const page = selectChains(db)[1]!;
      expect(orderText(page)).toBe(
        'lower(public.bookorbit_unaccent(btrim(COALESCE(NULLIF(BTRIM("authors"."sort_name"), \'\'), "authors"."name")))) ASC, "authors"."name" ASC, "authors"."id" ASC',
      );
      expect(page.groupBy).toHaveBeenCalledWith(authors.id);
      expect(page.limit).toHaveBeenCalledWith(13);
      expect(page.offset).toHaveBeenCalledWith(24);
    });

    it.each([
      [
        'name_desc',
        'lower(public.bookorbit_unaccent(btrim(COALESCE(NULLIF(BTRIM("authors"."sort_name"), \'\'), "authors"."name")))) DESC, "authors"."name" DESC, "authors"."id" ASC',
      ],
      [
        'books',
        'count(DISTINCT "books"."id") DESC, lower(public.bookorbit_unaccent(btrim(COALESCE(NULLIF(BTRIM("authors"."sort_name"), \'\'), "authors"."name")))) ASC, "authors"."name" ASC, "authors"."id" ASC',
      ],
    ] as const)('orders authors for sort=%s', async (sort, expected) => {
      const { service, db } = authorPage([]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctAuthorsPage(7, { limit: 12, offset: 0, sort });

      expect(orderText(selectChains(db)[1]!)).toBe(expected);
    });

    it('numbers the jump buckets with the same order the page uses and keys them by the same letter as each row', async () => {
      const { service, db } = authorPage([]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctAuthorsPage(7, { limit: 12, offset: 0, sort: 'name_desc' });

      const ranked = selectFields(db, 0) as { letter: { getSQL(): SQL }; rn: { getSQL(): SQL } };
      const pageFields = selectFields(db, 1) as { letter: SQL };
      const pageOrder = orderText(selectChains(db)[1]!);
      expect(renderSql(ranked.rn).sql).toContain(`row_number() OVER (ORDER BY ${pageOrder})`);
      expect(renderSql(ranked.letter).sql).toBe(renderSql(pageFields.letter).sql);
      expect(renderSql(pageFields.letter).sql).toContain("~ '^[A-Z]$'");
      expect(renderSql(pageFields.letter).sql).toContain('public.bookorbit_unaccent');
    });

    it('limits the reading and finished filters to authors with a book in that bucket', async () => {
      for (const [filter, statuses] of [
        ['reading', ['reading', 'rereading', 'on_hold']],
        ['finished', ['read', 'skimmed', 'abandoned']],
      ] as const) {
        const { service, db } = authorPage([]);
        vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

        await service.getDistinctAuthorsPage(7, { limit: 12, offset: 0, filter });

        const having = renderSql(selectChains(db)[1]!.having.mock.calls[0]![0]);
        expect(having.sql).toMatch(/^count\(DISTINCT "books"."id"\) FILTER \(WHERE "user_book_status"."status" IN \(\$\d+, \$\d+, \$\d+\)\) > 0$/);
        expect(having.params).toEqual([...statuses]);
        // The count query numbers the same filtered rows.
        expect(selectChains(db)[0]!.having.mock.calls[0]![0]).toBe(selectChains(db)[1]!.having.mock.calls[0]![0]);
      }
    });

    it('attaches the top series and preview books to each author and sums the bucket counts into the total', async () => {
      const coverChangedAt = new Date('2026-05-20T00:00:00.000Z');
      const { service } = authorPage(
        [
          { id: 1, name: 'Frank Herbert', hasPhoto: true, letter: 'H', bookCount: 3, readingCount: 1, finishedCount: 1 },
          { id: 2, name: 'Iain Banks', hasPhoto: false, letter: 'B', bookCount: 1, readingCount: 0, finishedCount: 0 },
          { id: 3, name: 'next page', hasPhoto: false, letter: 'N', bookCount: 1, readingCount: 0, finishedCount: 0 },
        ],
        [
          { key: 'B', index: 0, count: 4 },
          { key: 'H', index: 4, count: 2 },
        ],
        [
          {
            groupId: 1,
            id: 10,
            title: 'Dune',
            folderPath: '/lib/dune',
            coverSource: 'extracted',
            coverUpdatedAt: coverChangedAt,
            seriesIndex: '1',
            addedAt: at,
            updatedAt: at,
          },
          {
            groupId: 1,
            id: 11,
            title: null,
            folderPath: '/lib/Dune Messiah',
            coverSource: null,
            coverUpdatedAt: null,
            seriesIndex: null,
            addedAt: at,
            updatedAt: at,
          },
        ],
        [{ authorId: 1, name: 'Dune' }],
      );
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      const result = await service.getDistinctAuthorsPage(7, { limit: 2, offset: 0 });

      expect(result.hasNext).toBe(true);
      expect(result.total).toBe(6);
      expect(result.buckets).toEqual([
        { key: 'B', index: 0 },
        { key: 'H', index: 4 },
      ]);
      expect(result.items).toEqual([
        expect.objectContaining({
          id: 1,
          seriesName: 'Dune',
          previews: [
            { id: 10, title: 'Dune', hasCover: true, seriesIndex: '1', addedAt: at, updatedAt: at, coverVersion: coverChangedAt },
            { id: 11, title: 'Dune Messiah', hasCover: false, seriesIndex: null, addedAt: at, updatedAt: at, coverVersion: at },
          ],
        }),
        expect.objectContaining({ id: 2, seriesName: null, previews: [] }),
      ]);
    });

    it('skips the top-series and preview lookups when details is false, keeping rows and total', async () => {
      const rows = [{ id: 1, name: 'Frank Herbert', hasPhoto: true, letter: 'H', bookCount: 3, readingCount: 1, finishedCount: 1 }];
      const full = authorPage(rows, [{ key: 'H', index: 0, count: 1 }]);
      const lean = authorPage(rows, [{ key: 'H', index: 0, count: 1 }]);
      vi.spyOn(full.service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);
      vi.spyOn(lean.service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await full.service.getDistinctAuthorsPage(7, { limit: 10, offset: 0 });
      const result = await lean.service.getDistinctAuthorsPage(7, { limit: 10, offset: 0, details: false });

      expect(result.total).toBe(1);
      expect(result.items).toEqual([expect.objectContaining({ id: 1, name: 'Frank Herbert', bookCount: 3, seriesName: null, previews: [] })]);
      expect(lean.db.select.mock.calls.length).toBeLessThan(full.db.select.mock.calls.length);
      expect(lean.db.selectDistinctOn).not.toHaveBeenCalled();
      expect(full.db.selectDistinctOn).toHaveBeenCalled();
    });

    it('ranks author previews in progress first, then finished, then newest, three per author in one query', async () => {
      const { service, db } = authorPage([
        { id: 1, name: 'Frank Herbert', hasPhoto: false, letter: 'H', bookCount: 9, readingCount: 0, finishedCount: 0 },
      ]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctAuthorsPage(7, { limit: 12, offset: 0 });

      const ranked = selectFields(db, 3) as { rn: { getSQL(): SQL } };
      const rn = renderSql(ranked.rn).sql;
      expect(rn).toContain('PARTITION BY "book_authors"."author_id"');
      expect(rn).toMatch(
        /ORDER BY CASE WHEN .* THEN 0 WHEN .* THEN 1 ELSE 2 END, CASE[\s\S]*"reading_progress"[\s\S]*"books"."added_at"[\s\S]*END DESC NULLS LAST, "books"."id" DESC/,
      );
      const outer = renderSql(selectChains(db)[4]!.where.mock.calls[0]![0]);
      expect(outer.sql).toMatch(/ <= \$2$/);
      expect(outer.params[1]).toBe(3);
    });

    it('caps series member states at forty in series order and takes the first three as previews', async () => {
      const members = Array.from({ length: 5 }, (_, index) => ({
        seriesId: 31,
        id: 100 + index,
        seriesIndex: String(index + 1),
        status: ['read', 'reading', null, 'on_hold', 'want_to_read'][index],
        title: `Book ${index + 1}`,
        folderPath: `/lib/${index}`,
        coverSource: 'extracted',
        addedAt: at,
        updatedAt: at,
        firstAuthor: ['J.K. Rowling', 'J.K. Rowling', 'Jack Thorne', 'John Tiffany', null][index],
      }));
      const { service, db } = makeService([
        [],
        [{ id: 31, name: 'Harry Potter', expectedCount: 7, letter: 'H', bookCount: 5, readingCount: 2, finishedCount: 1 }],
        [{ key: 'H', index: 0, count: 1 }],
        [],
        members,
      ]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      const result = await service.getDistinctSeriesPage(7, { limit: 12, offset: 0 });

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          expectedCount: 7,
          authorNames: ['J.K. Rowling', 'Jack Thorne'],
          memberStates: ['finished', 'reading', 'unread', 'reading', 'unread'],
          previews: [
            expect.objectContaining({ id: 100, seriesIndex: '1' }),
            expect.objectContaining({ id: 101, seriesIndex: '2' }),
            expect.objectContaining({ id: 102, seriesIndex: '3' }),
          ],
        }),
      );
      const ranked = selectFields(db, 3) as { rn: { getSQL(): SQL } };
      expect(renderSql(ranked.rn).sql).toContain(
        `PARTITION BY "book_series_memberships"."series_id" ORDER BY (CASE WHEN "book_series_memberships"."series_unit" IN ('chapter', 'issue') THEN 1 WHEN "book_series_memberships"."series_unit" IS NULL AND "book_series_memberships"."series_index" IS NULL THEN 2 ELSE 0 END) ASC, "book_series_memberships"."series_order_date" ASC, ARRAY[`,
      );
      expect(renderSql(ranked.rn).sql).toContain(
        `"book_series_memberships"."series_volume_index" IS NULL THEN NULL WHEN strpos("book_series_memberships"."series_volume_index"::text, '.') = 0`,
      );
      expect(renderSql(ranked.rn).sql).toContain('"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC');
      const outer = renderSql(selectChains(db)[4]!.where.mock.calls[0]![0]);
      expect(outer.sql).toMatch(/ <= \$2$/);
      expect(outer.params[1]).toBe(40);
    });

    it.each([
      [
        'reading',
        /^\(count\(DISTINCT "books"."id"\) FILTER .* > 0 OR \(count\(DISTINCT "books"."id"\) FILTER .* > 0 AND count\(DISTINCT "books"."id"\) FILTER .* < count\(DISTINCT "books"."id"\)\)\)$/,
      ],
      ['finished', /^count\(DISTINCT "books"."id"\) FILTER .* = count\(DISTINCT "books"."id"\)$/],
    ] as const)('filters series to %s', async (filter, pattern) => {
      const { service, db } = makeService();
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await service.getDistinctSeriesPage(7, { limit: 12, offset: 0, filter });

      expect(renderSql(selectChains(db)[1]!.having.mock.calls[0]![0]).sql).toMatch(pattern);
    });

    it('returns an empty page when the reader can reach no library', async () => {
      const { service, db } = makeService();
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValue([]);

      await expect(service.getDistinctAuthorsPage(7, { limit: 12, offset: 0 })).resolves.toEqual({
        items: [],
        hasNext: false,
        total: 0,
        buckets: [],
      });
      await expect(service.getDistinctSeriesPage(7, { limit: 12, offset: 0 })).resolves.toEqual({ items: [], hasNext: false, total: 0, buckets: [] });
      expect(db.select).not.toHaveBeenCalled();
    });
  });

  describe('books on a device', () => {
    it('asks for nothing more when the reader can see none of the books', async () => {
      const { service, db } = makeService([[]]);

      await expect(service.getDeviceBookFacts(7, [10, 11])).resolves.toEqual([]);
      expect(db.select).toHaveBeenCalledTimes(1);
      expect(renderSql(selectChains(db)[0]!.where.mock.calls[0]![0]).params).toEqual(expect.arrayContaining(['present', 2, 3, 10, 11]));
    });

    it('answers nothing for a reader with no library', async () => {
      const { service, db } = makeService();
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([]);

      await expect(service.getDeviceBookFacts(7, [10])).resolves.toEqual([]);
      expect(db.select).not.toHaveBeenCalled();
    });

    it('gathers authors, series, collections and SmartScopes for the visible books only', async () => {
      const { service, collectionRepository } = makeService([[{ id: 10, libraryId: 2 }]]);
      const memberships = vi.spyOn(collectionRepository, 'findVisibleMemberships').mockResolvedValue([
        { bookId: 10, collectionId: 4 },
        { bookId: 10, collectionId: 9 },
      ]);
      const internals = service as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      const authorLinks = vi.spyOn(internals, 'findDeviceBookAuthors').mockResolvedValue(new Map([[10, [{ id: 1, name: 'Frank Herbert' }]]]));
      vi.spyOn(internals, 'findDeviceBookSeries').mockResolvedValue(new Map());
      vi.spyOn(internals, 'findDeviceBookSmartScopes').mockResolvedValue(new Map([[10, [3]]]));

      await expect(service.getDeviceBookFacts(7, [10, 11])).resolves.toEqual([
        { id: 10, libraryId: 2, authors: [{ id: 1, name: 'Frank Herbert' }], series: [], collectionIds: [4, 9], smartScopeIds: [3] },
      ]);
      expect(authorLinks).toHaveBeenCalledWith([10]);
      expect(memberships).toHaveBeenCalledWith(7, [10]);
    });

    it('checks each SmartScope against the asked-for books alone', async () => {
      const { service, db } = makeService([[{ id: 10 }]]);
      vi.spyOn(service, 'getUserSmartScopes').mockResolvedValue([
        { id: 3, name: 'Unread', icon: null },
        { id: 5, name: 'Deleted meanwhile', icon: null },
        { id: 6, name: 'Rules that no longer validate', icon: null },
      ] as never);
      vi.spyOn(testable(service), 'buildSmartScopeWhere').mockImplementation((_user, scopeId) => {
        if (scopeId === 6) return Promise.reject(new BadRequestException('Unknown filter field'));
        return Promise.resolve(scopeId === 5 ? null : sql`scope_rules`);
      });
      const internals = service as unknown as { findDeviceBookSmartScopes(...args: unknown[]): Promise<Map<number, number[]>> };

      await expect(internals.findDeviceBookSmartScopes(7, [10, 11], false, undefined)).resolves.toEqual(new Map([[10, [3]]]));
      expect(db.select).toHaveBeenCalledTimes(1);
      const where = renderSql(selectChains(db)[0]!.where.mock.calls[0]![0]);
      expect(where.sql).toBe('("books"."id" in ($1, $2) and scope_rules)');
      expect(where.params).toEqual([10, 11]);
    });

    it('stamps a cover with the day it changed, or the day its book was added', async () => {
      const added = new Date('2026-01-01T00:00:00.000Z');
      const changed = new Date('2026-03-03T00:00:00.000Z');
      const { service, db } = makeService([
        [
          { id: 10, addedAt: added, coverUpdatedAt: changed },
          { id: 11, addedAt: added, coverUpdatedAt: null },
        ],
      ]);

      await expect(service.getCoverVersions([10, 11])).resolves.toEqual(
        new Map([
          [10, changed],
          [11, added],
        ]),
      );
      await expect(service.getCoverVersions([])).resolves.toEqual(new Map());
      expect(db.select).toHaveBeenCalledTimes(1);
    });
  });

  describe('book summaries and buckets', () => {
    it('counts a scope with reading and finished buckets and takes the newest books as previews', async () => {
      const at = new Date('2026-04-15T00:00:00.000Z');
      const { service, db } = makeService([
        [{ total: 12, reading: 3, finished: 4 }],
        [{ id: 9, title: 'Dune', folderPath: '/lib/dune', coverSource: null, seriesIndex: null, addedAt: at, updatedAt: at }],
      ]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await expect(service.summarizeBooks(7, { libraryId: 1 }, 3)).resolves.toEqual({
        total: 12,
        reading: 3,
        finished: 4,
        previews: [{ id: 9, title: 'Dune', hasCover: false, seriesIndex: null, addedAt: at, updatedAt: at, coverVersion: at }],
      });
      const [counts, previews] = selectChains(db);
      expect(collectValues(counts!.where.mock.calls[0]![0])).toEqual(expect.arrayContaining([1, 'present']));
      expect(previews!.where.mock.calls[0]![0]).toBe(counts!.where.mock.calls[0]![0]);
      expect(orderText(previews!)).toBe('"books"."added_at" DESC, "books"."id" ASC');
      expect(previews!.limit).toHaveBeenCalledWith(3);
    });

    it('skips the preview query when no previews are wanted and returns zeros for an empty scope', async () => {
      const { service, db } = makeService([[{ total: 2, reading: 0, finished: 1 }]]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]).mockResolvedValueOnce([]);

      await expect(service.summarizeBooks(7, { seriesId: 4 }, 0)).resolves.toEqual({ total: 2, reading: 0, finished: 1, previews: [] });
      expect(db.select).toHaveBeenCalledTimes(1);
      await expect(service.summarizeBooks(7, { seriesId: 4 }, 3)).resolves.toEqual({ total: 0, reading: 0, finished: 0, previews: [] });
    });

    it.each([
      [
        'title_asc',
        'public.bookorbit_unaccent(COALESCE("book_metadata"."sort_title", "book_metadata"."title"))',
        '"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC',
      ],
      [
        'title_desc',
        'public.bookorbit_unaccent(COALESCE("book_metadata"."sort_title", "book_metadata"."title"))',
        '"book_metadata"."sort_title_key" COLLATE "C" DESC NULLS LAST, "books"."id" ASC',
      ],
      [
        'author_asc',
        'btrim("books"."primary_author_sort_name")',
        '"books"."primary_author_sort_name" ASC NULLS LAST, "book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC',
      ],
      [
        'author_desc',
        'btrim("books"."primary_author_sort_name")',
        '"books"."primary_author_sort_name" DESC NULLS LAST, "book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC',
      ],
    ] as const)('numbers %s book buckets with the page order', async (sortOrder, key, order) => {
      const { service, db } = makeService([
        [],
        [
          { key: 'A', index: 0, count: 2 },
          { key: 'B', index: 2, count: 1 },
        ],
      ]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);

      await expect(service.getBookJumpBuckets(7, sortOrder, { libraryId: 1 })).resolves.toEqual([
        { key: 'A', index: 0 },
        { key: 'B', index: 2 },
      ]);
      const ranked = selectFields(db, 0) as { letter: { getSQL(): SQL }; rn: { getSQL(): SQL } };
      expect(renderSql(ranked.letter).sql).toContain(key);
      expect(renderSql(ranked.rn).sql).toBe(`(row_number() OVER (ORDER BY ${order}) - 1)::int`);
      expect(orderText(selectChains(db)[1]!)).toMatch(/^min\(/);
    });

    it('sorts books by author on the primary author sort key the web uses', async () => {
      const { service, db } = makeService([[], [{ total: 0 }]]);

      await testable(service).paginatedBookQuery({ kind: 'where' }, 'author_asc', 1, 25, 7);

      const page = selectChains(db)[0]!;
      expect(orderText(page)).toBe(
        '"books"."primary_author_sort_name" ASC NULLS LAST, "book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC',
      );
      expect(page.groupBy).not.toHaveBeenCalled();
    });
  });

  describe('findVisibleAuthor', () => {
    it('finds an author only through a present book in a reachable library', async () => {
      const row = { id: 134, name: 'J.K. Rowling', description: null, birthYear: 1965, deathYear: null, hasPhoto: true };
      const { service, db } = makeService([[], [row]]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1, 2]);

      await expect(service.findVisibleAuthor(7, { id: 134 }, false, EMPTY_CONTENT_FILTER_RULES)).resolves.toEqual(row);

      const visibleBook = selectChains(db)[0]!;
      expect(collectValues(visibleBook.where.mock.calls[0]![0])).toEqual(expect.arrayContaining([1, 2, 'present']));
      const where = renderSql(selectChains(db)[1]!.where.mock.calls[0]![0]);
      expect(where.sql).toMatch(/^\("authors"."id" = \$1 and exists \(/);
      expect(where.params[0]).toBe(134);
    });

    it('looks an author up by exact name and returns null when nothing is visible', async () => {
      const { service, db } = makeService([[], []]);
      vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]).mockResolvedValueOnce([]);

      await expect(service.findVisibleAuthor(7, { name: 'Nobody' })).resolves.toBeNull();
      expect(renderSql(selectChains(db)[1]!.where.mock.calls[0]![0]).params[0]).toBe('Nobody');
      await expect(service.findVisibleAuthor(7, { id: 1 })).resolves.toBeNull();
      expect(db.select).toHaveBeenCalledTimes(2);
    });
  });

  it('maps read statuses onto the reading, finished and unread buckets the read-status filter uses', () => {
    expect(['reading', 'rereading', 'on_hold'].map(readStatusBucket)).toEqual(['reading', 'reading', 'reading']);
    expect(['read', 'skimmed', 'abandoned'].map(readStatusBucket)).toEqual(['finished', 'finished', 'finished']);
    expect(['unread', 'want_to_read', null, undefined].map(readStatusBucket)).toEqual(['unread', 'unread', 'unread', 'unread']);
  });

  it('short-circuits when an empty id filter is supplied', async () => {
    const { service } = makeService();
    vi.spyOn(service, 'getAccessibleLibraryIds').mockResolvedValueOnce([1]);
    await expect(service.getBooksPage(7, 'recent', 1, 20, { ids: [] })).resolves.toEqual({ entries: [], total: 0 });
  });

  it('builds unread read-status as a negated active-status subquery', () => {
    const { service } = makeService();

    const readingClause = testable(service).buildReadStatusClause(7, 'reading');
    const unreadClause = testable(service).buildReadStatusClause(7, 'unread');

    expect(collectValues(readingClause)).toEqual(expect.arrayContaining([7, 'reading', 'rereading', 'on_hold']));
    expect(collectValues(unreadClause)).toEqual(expect.arrayContaining([7, 'read', 'skimmed', 'abandoned']));
  });

  it('every sort order includes a books.id tiebreaker as its final ORDER BY clause', async () => {
    const sortOrders = [
      'recent',
      'recent_asc',
      'updated',
      'updated_asc',
      'recently_read',
      'recently_read_asc',
      'last_read',
      'last_read_asc',
      'title_asc',
      'title_desc',
      'author_asc',
      'author_desc',
      'published_asc',
      'published_desc',
      'series_asc',
      'series_desc',
    ] as const;

    for (const sortOrder of sortOrders) {
      // last_read builds its aggregate subquery first.
      const { service, db } = makeService(sortOrder.startsWith('last_read') ? [[], [], [{ total: 0 }]] : [[], [{ total: 0 }]]);
      await testable(service).paginatedBookQuery({ kind: 'where' }, sortOrder, 1, 25, 7);

      const chains = (db.select as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value as Record<string, unknown>);
      const orderByArgs = chains.flatMap((chain: Record<string, unknown>) => {
        const fn = chain['orderBy'] as ReturnType<typeof vi.fn>;
        return fn.mock.calls.flat() as unknown[];
      });

      const allValues = orderByArgs.flatMap((arg: unknown) => collectValues(arg));
      const hasIdTiebreaker = allValues.some((v) => v === 'id');

      expect(hasIdTiebreaker, `sort order "${sortOrder}" is missing books.id tiebreaker`).toBe(true);
    }
  });

  it('sorts last_read by when this reader last opened each book, joined as one aggregate', async () => {
    const { service, db } = makeService([[], [], [{ total: 0 }]]);
    await testable(service).paginatedBookQuery({ kind: 'where' }, 'last_read', 1, 25, 7);

    const [aggregate, ids] = selectChains(db);
    expect(Object.keys(selectFields(db, 0))).toEqual(['bookId', 'lastReadAt']);
    expect(aggregate.groupBy).toHaveBeenCalledTimes(1);
    expect(collectValues(aggregate.where.mock.calls[0])).toContain(7);
    // Metadata, the reader's status and the aggregate.
    expect(ids.leftJoin).toHaveBeenCalledTimes(3);
    expect(orderText(ids)).toMatch(/DESC NULLS LAST, "user_book_status"."updated_at" DESC NULLS LAST, "books"."id" ASC$/);
  });

  it.each([
    ['series_asc', 'ASC', 'ASC'],
    ['series_desc', 'DESC', 'DESC'],
  ] as const)('sorts %s by the date of an issue before its number', async (sortOrder, nameDirection, direction) => {
    const { service, db } = makeService([[], [{ total: 0 }]]);

    await testable(service).paginatedBookQuery({ kind: 'where' }, sortOrder, 1, 25, 7);

    const order = orderText(selectChains(db)[0]!);
    expect(order).toMatch(new RegExp(`^\\(SELECT "book_series"."sort_name_key" FROM "book_series" .*\\) COLLATE "C" ${nameDirection} NULLS LAST`));
    const [date, number] = [
      order.indexOf(`"book_metadata"."series_order_date" ${direction}`),
      order.indexOf('split_part("book_metadata"."series_volume_index"'),
    ];
    expect(date).toBeGreaterThan(0);
    expect(number).toBeGreaterThan(date);
  });

  it.each([
    ['published_asc', 'ASC'],
    ['published_desc', 'DESC'],
  ] as const)('sorts %s by full date, then year fallback, with undated books last and stable ties', async (sortOrder, direction) => {
    const { service, db } = makeService([[], [{ total: 0 }]]);

    await testable(service).paginatedBookQuery({ kind: 'where' }, sortOrder, 1, 25, 7);

    expect(orderText(selectChains(db)[0]!)).toBe(
      `coalesce("book_metadata"."published_date", make_date("book_metadata"."published_year", 1, 1)) ${direction} NULLS LAST, "book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST, "books"."id" ASC`,
    );
  });

  it('maps metadata, authors, and files into ordered OPDS entries', async () => {
    const now = new Date('2026-04-15T00:00:00.000Z');
    const { service } = makeService([
      [
        {
          id: 2,
          folderPath: '/library/second',
          addedAt: now,
          bookUpdatedAt: now,
          title: null,
          description: null,
          seriesId: null,
          seriesName: null,
          seriesIndex: null,
          language: null,
          publisher: null,
          isbn13: null,
          coverSource: null,
        },
        {
          id: 1,
          folderPath: '/library/first',
          addedAt: now,
          bookUpdatedAt: now,
          title: 'First',
          description: 'Desc',
          seriesId: 42,
          seriesName: 'Series',
          seriesIndex: '1',
          language: 'en',
          publisher: 'Pub',
          isbn13: '123',
          coverSource: 'extracted',
        },
      ],
      [
        { bookId: 1, name: 'Author One' },
        { bookId: 2, name: 'Author Two' },
      ],
      [
        { bookId: 1, id: 10, format: 'epub', role: 'content', contentVersion: new Date('2026-01-01') },
        { bookId: 1, id: 11, format: 'mobi', role: 'content', contentVersion: new Date('2026-01-01') },
        { bookId: 1, id: 12, format: 'jpg', role: 'cover', contentVersion: new Date('2026-01-01') },
        { bookId: 2, id: 20, format: null, role: 'content', contentVersion: new Date('2026-01-01') },
      ],
    ]);

    await expect(testable(service).fetchBookEntries([1, 2])).resolves.toEqual([
      expect.objectContaining({
        id: 1,
        title: 'First',
        seriesId: 42,
        hasCover: true,
        authors: ['Author One'],
        files: [expect.objectContaining({ id: 10, format: 'epub' }), expect.objectContaining({ id: 11, format: 'mobi' })],
      }),
      expect.objectContaining({
        id: 2,
        title: 'second',
        hasCover: false,
        authors: ['Author Two'],
        files: [expect.objectContaining({ id: 20, format: 'unknown' })],
      }),
    ]);

    await expect(testable(service).fetchBookEntries([])).resolves.toEqual([]);
  });

  it('overrides primary metadata with the contextual series membership for series-scoped pages', async () => {
    const now = new Date('2026-04-15T00:00:00.000Z');
    const { service } = makeService([
      [
        {
          id: 1,
          folderPath: '/library/first',
          addedAt: now,
          bookUpdatedAt: now,
          title: 'First',
          description: null,
          seriesId: 10,
          seriesName: 'Primary Saga',
          seriesIndex: '1',
          language: 'en',
          publisher: null,
          isbn13: null,
          coverSource: null,
        },
      ],
      [{ bookId: 1, name: 'Author One' }],
      [{ bookId: 1, id: 10, format: 'epub', role: 'content', contentVersion: new Date('2026-01-01') }],
      [{ bookId: 1, seriesId: 42, seriesName: 'Secondary Arc', seriesIndex: '3' }],
    ]);

    await expect(testable(service).fetchBookEntries([1], { contextSeries: { seriesId: 42 } })).resolves.toEqual([
      expect.objectContaining({
        id: 1,
        seriesId: 42,
        seriesName: 'Secondary Arc',
        seriesIndex: '3',
      }),
    ]);
  });
});
