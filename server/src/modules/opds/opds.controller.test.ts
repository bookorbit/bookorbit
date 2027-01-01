vi.mock('fs', () => ({
  createReadStream: vi.fn(),
}));

vi.mock('fs/promises', () => ({
  stat: vi.fn(),
}));

import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { MockedFunction } from 'vitest';

import { OpdsController } from './opds.controller';
import { OpdsService } from './opds.service';
import { OpdsBookService } from './opds-book.service';
import { OpdsAuthGuard } from './opds-auth.guard';
import { OpdsEnabledGuard } from './opds-enabled.guard';
import { BookService } from '../book/book.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { ScannerService } from '../scanner/scanner.service';

const mockCreateReadStream = createReadStream as MockedFunction<typeof createReadStream>;
const mockStat = stat as MockedFunction<typeof stat>;

async function makeController() {
  const opdsService = {
    generateRootNavigation: vi.fn().mockReturnValue('<root />'),
    generateLibrariesNavigation: vi.fn().mockReturnValue('<libraries />'),
    generateCollectionsNavigation: vi.fn().mockReturnValue('<collections />'),
    generateSmartScopesNavigation: vi.fn().mockReturnValue('<smartScopes />'),
    generateAuthorsNavigation: vi.fn().mockReturnValue('<authors />'),
    generateAuthorSeriesNavigation: vi.fn().mockReturnValue('<author-series />'),
    generateSeriesNavigation: vi.fn().mockReturnValue('<series />'),
    generateAcquisitionFeed: vi.fn().mockReturnValue('<feed />'),
    generateOpenSearchDescription: vi.fn().mockReturnValue('<search />'),
  };
  const opdsBookService = {
    getAccessibleLibraries: vi.fn().mockResolvedValue([{ id: 1, name: 'Main', bookCount: 10 }]),
    getUserCollections: vi.fn().mockResolvedValue([{ id: 4, name: 'Favorites', bookCount: 2 }]),
    getUserSmartScopes: vi.fn().mockResolvedValue([{ id: 7, name: 'Unread', icon: 'sparkles' }]),
    getDistinctAuthorsPage: vi.fn().mockResolvedValue({ items: [{ id: 12, name: 'Frank Herbert', bookCount: 3 }], hasNext: false, total: 1 }),
    getAuthorSeriesNavigation: vi.fn().mockResolvedValue({
      author: { id: 12, name: 'Frank Herbert' },
      series: [{ id: 5, name: 'Dune', bookCount: 3 }],
      totalBooks: 5,
    }),
    getDistinctSeries: vi.fn().mockResolvedValue([
      { name: null, bookCount: 1 },
      { name: 'Dune', bookCount: 2 },
    ]),
    getBooksPage: vi.fn().mockResolvedValue({ entries: [{ id: 1 }], total: 1 }),
    getRecentBooksPage: vi.fn().mockResolvedValue({ entries: [{ id: 2 }], total: 1 }),
    getRandomBooks: vi.fn().mockResolvedValue([{ id: 3 }]),
    validateBookAccess: vi.fn().mockResolvedValue(undefined),
    getBookFiles: vi.fn().mockResolvedValue({
      absolutePath: '/books/library/book.epub',
      format: 'epub',
      title: 'Book Title',
      authorName: 'Author Name',
    }),
  };
  const bookService = {
    resolveDownloadFilename: vi.fn().mockResolvedValue('BadTitle - Author.epub'),
  };
  const coverStore = {
    resolve: vi.fn().mockResolvedValue(null),
  };

  const module = await Test.createTestingModule({
    controllers: [OpdsController],
    providers: [
      { provide: OpdsService, useValue: opdsService },
      { provide: OpdsBookService, useValue: opdsBookService },
      { provide: BookService, useValue: bookService },
      { provide: BookCoverStore, useValue: coverStore },
      { provide: ScannerService, useValue: { rescanRegisteredFile: vi.fn() } },
    ],
  })
    .overrideGuard(OpdsEnabledGuard)
    .useValue({})
    .overrideGuard(OpdsAuthGuard)
    .useValue({})
    .compile();

  return {
    controller: module.get(OpdsController),
    opdsService,
    opdsBookService,
    bookService,
    coverStore,
  };
}

function makeReply() {
  const reply = {
    header: vi.fn(),
    type: vi.fn(),
    status: vi.fn(),
    send: vi.fn(),
  };

  reply.header.mockReturnValue(reply);
  reply.type.mockReturnValue(reply);
  reply.status.mockReturnValue(reply);

  return reply as never;
}

describe('OpdsController', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('renders root navigation feed', async () => {
    const { controller, opdsService } = await makeController();
    const reply = makeReply();

    controller.root({} as never, reply);

    expect(opdsService.generateRootNavigation).toHaveBeenCalledOnce();
    expect(reply.type).toHaveBeenCalledWith('application/atom+xml;profile=opds-catalog;kind=navigation; charset=utf-8');
    expect(reply.send).toHaveBeenCalledWith('<root />');
  });

  it('renders navigation endpoints with OPDS navigation mime type', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 8, isSuperuser: false } as never;

    await controller.libraries(user, makeReply());
    await controller.collections(user, makeReply());
    await controller.smartScopes(user, makeReply());
    await controller.authors(user, 1, 50, makeReply());
    await controller.series(user, makeReply());

    expect(opdsBookService.getAccessibleLibraries).toHaveBeenCalledWith(8, false);
    expect(opdsBookService.getUserCollections).toHaveBeenCalledWith(8, false, undefined);
    expect(opdsBookService.getUserSmartScopes).toHaveBeenCalledWith(8);
    expect(opdsBookService.getDistinctAuthorsPage).toHaveBeenCalledWith(8, { limit: 50, offset: 0, details: false }, false, undefined);
    expect(opdsBookService.getDistinctSeries).toHaveBeenCalledWith(8, false, undefined);
    expect(opdsService.generateSeriesNavigation).toHaveBeenCalledWith([{ name: 'Dune', bookCount: 2 }]);
  });

  it('authors nav paginates: clamps window, threads page/size, and enforces the deep-pagination guard', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 8, isSuperuser: false } as never;

    opdsBookService.getDistinctAuthorsPage.mockResolvedValue({
      items: [{ id: 12, name: 'Frank Herbert', bookCount: 3 }],
      hasNext: false,
      total: 11,
    });

    await controller.authors(user, 2, 10, makeReply());

    expect(opdsBookService.getDistinctAuthorsPage).toHaveBeenCalledWith(8, { limit: 10, offset: 10, details: false }, false, undefined);
    expect(opdsService.generateAuthorsNavigation).toHaveBeenCalledWith([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 2, 10, false, 11, false);

    await controller.authors(user, 0, 200, makeReply());
    expect(opdsBookService.getDistinctAuthorsPage).toHaveBeenLastCalledWith(8, { limit: 100, offset: 0, details: false }, false, undefined);

    await expect(controller.authors(user, 1_000_000, 100, makeReply())).rejects.toThrow(BadRequestException);

    const items = [{ id: 12, name: 'Frank Herbert', bookCount: 3 }];
    opdsBookService.getDistinctAuthorsPage.mockResolvedValueOnce({ items, hasNext: false, total: 50_002 });
    await controller.authors(user, 50_002, 1, makeReply());
    expect(opdsService.generateAuthorsNavigation).toHaveBeenLastCalledWith(items, 50_002, 1, false, 50_002, false);

    const collapsedUser = { userId: 8, isSuperuser: false, collapseAuthorSeries: true } as never;
    opdsBookService.getDistinctAuthorsPage.mockResolvedValueOnce({ items, hasNext: false, total: 1 });
    await controller.authors(collapsedUser, 1, 50, makeReply());
    expect(opdsService.generateAuthorsNavigation).toHaveBeenLastCalledWith(items, 1, 50, false, 1, true);
  });

  it('authorSeries returns navigation XML for a visible author and rejects invalid or hidden ids', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 8, isSuperuser: false } as never;
    const reply = makeReply();

    await controller.authorSeries(user, '12', reply);

    expect(opdsBookService.getAuthorSeriesNavigation).toHaveBeenCalledWith(8, 12, false, undefined);
    expect(opdsService.generateAuthorSeriesNavigation).toHaveBeenCalledWith(
      { id: 12, name: 'Frank Herbert' },
      [{ id: 5, name: 'Dune', bookCount: 3 }],
      5,
    );
    expect(reply.type).toHaveBeenCalledWith('application/atom+xml;profile=opds-catalog;kind=navigation; charset=utf-8');
    expect(reply.send).toHaveBeenCalledWith('<author-series />');

    opdsBookService.getAuthorSeriesNavigation.mockResolvedValueOnce(null);
    await expect(controller.authorSeries(user, '999', makeReply())).rejects.toThrow(NotFoundException);

    await expect(controller.authorSeries(user, 'abc', makeReply())).rejects.toThrow(BadRequestException);
    await expect(controller.authorSeries(user, '0', makeReply())).rejects.toThrow(BadRequestException);
    await expect(controller.authorSeries(user, '2147483648', makeReply())).rejects.toThrow(BadRequestException);
  });

  it('per-author catalog carries the sort facet group and an up link back to /authors', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;

    await controller.catalog(
      user,
      1,
      50,
      undefined,
      undefined,
      undefined,
      'Frank Herbert',
      undefined,
      undefined,
      makeReply(),
      undefined,
      'author_asc',
    );

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'author_asc', 1, 50, { author: 'Frank Herbert' }, false, undefined);
    expect(opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      expect.anything(),
      'urn:bookorbit:catalog:author:Frank%20Herbert',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.stringContaining('author=Frank+Herbert'),
      'token',
      user,
      'author_asc',
      '/api/v1/opds/authors',
    );
  });

  it('all-books catalog links up to the root navigation feed', async () => {
    const { controller, opdsService } = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;

    await controller.catalog(user, 1, 50, undefined, undefined, undefined, undefined, undefined, undefined, makeReply());

    const upArg = opdsService.generateAcquisitionFeed.mock.calls[0][10];
    expect(upArg).toBe('/api/v1/opds');
  });

  it('each filtered catalog links up to its parent navigation feed', async () => {
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;
    const upArgFor = async (args: Parameters<OpdsController['catalog']>): Promise<unknown> => {
      const { controller, opdsService } = await makeController();
      await controller.catalog(...args);
      return opdsService.generateAcquisitionFeed.mock.calls[0][10];
    };

    // [user, page, size, libraryId, collectionId, smartScopeId, author, series, q, reply, seriesId]
    expect(await upArgFor([user, 1, 50, undefined, undefined, undefined, 'Frank Herbert', undefined, undefined, makeReply()])).toBe(
      '/api/v1/opds/authors',
    );
    expect(await upArgFor([user, 1, 50, undefined, '8', undefined, undefined, undefined, undefined, makeReply()])).toBe('/api/v1/opds/collections');
    expect(await upArgFor([user, 1, 50, '3', undefined, undefined, undefined, undefined, undefined, makeReply()])).toBe('/api/v1/opds/libraries');
    expect(await upArgFor([user, 1, 50, undefined, undefined, undefined, undefined, 'Dune', undefined, makeReply()])).toBe('/api/v1/opds/series');
    expect(await upArgFor([user, 1, 50, undefined, undefined, undefined, undefined, undefined, undefined, makeReply(), '5'])).toBe(
      '/api/v1/opds/series',
    );
    expect(await upArgFor([user, 1, 50, undefined, undefined, '9', undefined, undefined, undefined, makeReply()])).toBe('/api/v1/opds/smart-scopes');
  });

  it('catalog clamps pagination and passes parsed filters to the book service', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const reply = makeReply();
    const user = { userId: 7, isSuperuser: true, sortOrder: 'author_desc', coverToken: 'token' } as never;

    await controller.catalog(user, -4, 500, '2', '11', '15', 'Frank Herbert', 'Dune', 'arrakis', reply);

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(
      7,
      'author_desc',
      1,
      100,
      {
        libraryId: 2,
        collectionId: 11,
        smartScopeId: 15,
        author: 'Frank Herbert',
        series: 'Dune',
        q: 'arrakis',
      },
      true,
      undefined,
    );
    expect(opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      'Search: arrakis',
      'urn:bookorbit:catalog:author:Frank%20Herbert:collectionId:11:libraryId:2:q:arrakis:series:Dune:smartScopeId:15',
      [{ id: 1 }],
      1,
      1,
      100,
      expect.not.stringContaining('sort='),
      'token',
      user,
      'author_desc',
      '/api/v1/opds/authors',
    );
  });

  it('catalog applies ?sort= override and falls back to stored sort when absent or unknown', async () => {
    const override = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;

    await override.controller.catalog(
      user,
      1,
      50,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeReply(),
      undefined,
      'published_desc',
    );
    expect(override.opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'published_desc', 1, 50, {}, false, undefined);
    expect(override.opdsService.generateAcquisitionFeed).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.stringContaining('sort=published_desc'),
      expect.anything(),
      user,
      'published_desc',
      '/api/v1/opds',
    );

    const unknown = await makeController();
    await unknown.controller.catalog(
      user,
      1,
      50,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeReply(),
      undefined,
      'nonsense',
    );
    expect(unknown.opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'recent', 1, 50, {}, false, undefined);
    expect(unknown.opdsService.generateAcquisitionFeed.mock.calls[0][6]).toBe('/api/v1/opds/catalog?page=1&size=50');
    expect(unknown.opdsService.generateAcquisitionFeed.mock.calls[0][9]).toBe('recent');

    // A repeated ?sort=a&sort=b arrives from Fastify as an array and must not pick either value.
    const repeated = await makeController();
    await repeated.controller.catalog(user, 1, 50, undefined, undefined, undefined, undefined, undefined, undefined, makeReply(), undefined, [
      'title_asc',
      'title_desc',
    ] as never);
    expect(repeated.opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'recent', 1, 50, {}, false, undefined);
    expect(repeated.opdsService.generateAcquisitionFeed.mock.calls[0][6]).toBe('/api/v1/opds/catalog?page=1&size=50');
    expect(repeated.opdsService.generateAcquisitionFeed.mock.calls[0][9]).toBe('recent');
  });

  it('catalog keeps the pre-facet self URL when no ?sort= is passed', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'title_desc', coverToken: 'token' } as never;

    await controller.catalog(user, 2, 25, '3', undefined, undefined, undefined, undefined, undefined, makeReply());

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'title_desc', 2, 25, { libraryId: 3 }, false, undefined);
    expect(opdsService.generateAcquisitionFeed.mock.calls[0][6]).toBe('/api/v1/opds/catalog?libraryId=3&page=2&size=25');
  });

  it('per-collection catalog threads collectionId and sort into the self path', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;

    await controller.catalog(user, 1, 50, undefined, '8', undefined, undefined, undefined, undefined, makeReply(), undefined, 'published_desc');

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'published_desc', 1, 50, { collectionId: 8 }, false, undefined);
    const selfPath = opdsService.generateAcquisitionFeed.mock.calls[0][6] as string;
    expect(selfPath).toContain('collectionId=8');
    expect(selfPath).toContain('sort=published_desc');
    expect(opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      expect.anything(),
      'urn:bookorbit:catalog:collectionId:8',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.stringContaining('collectionId=8'),
      'token',
      user,
      'published_desc',
      '/api/v1/opds/collections',
    );
  });

  it('catalog generates unique feed ids per filter context', async () => {
    const user = { userId: 5, isSuperuser: false, sortOrder: 'recent', coverToken: 'tok' } as never;

    const noFilters = await makeController();
    await noFilters.controller.catalog(user, 1, 50, undefined, undefined, undefined, undefined, undefined, undefined, makeReply());
    expect(noFilters.opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      expect.anything(),
      'urn:bookorbit:catalog',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      user,
      expect.anything(),
      '/api/v1/opds',
    );

    const libraryOnly = await makeController();
    await libraryOnly.controller.catalog(user, 1, 50, '1', undefined, undefined, undefined, undefined, undefined, makeReply());
    expect(libraryOnly.opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      expect.anything(),
      'urn:bookorbit:catalog:libraryId:1',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      user,
      expect.anything(),
      '/api/v1/opds/libraries',
    );

    const searchOnly = await makeController();
    await searchOnly.controller.catalog(user, 1, 50, undefined, undefined, undefined, undefined, undefined, 'dune', makeReply());
    expect(searchOnly.opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      expect.anything(),
      'urn:bookorbit:catalog:q:dune',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      user,
      expect.anything(),
      '/api/v1/opds',
    );

    const multiFilter = await makeController();
    await multiFilter.controller.catalog(user, 1, 50, '2', undefined, undefined, 'Frank Herbert', undefined, undefined, makeReply());
    expect(multiFilter.opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      expect.anything(),
      'urn:bookorbit:catalog:author:Frank%20Herbert:libraryId:2',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      user,
      expect.anything(),
      '/api/v1/opds/authors',
    );
  });

  it('per-author catalog keyed by id filters, titles, and links up to /authors', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;

    await controller.catalog(
      user,
      1,
      50,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeReply(),
      undefined,
      'title_asc',
      '12',
    );

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'title_asc', 1, 50, { authorId: 12 }, false, undefined);
    const call = opdsService.generateAcquisitionFeed.mock.calls[0];
    expect(call[1]).toBe('urn:bookorbit:catalog:authorId:12');
    expect(call[6]).toBe('/api/v1/opds/catalog?authorId=12&page=1&size=50&sort=title_asc');
    expect(call[10]).toBe('/api/v1/opds/authors');

    const collapsedUser = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token', collapseAuthorSeries: true } as never;
    await controller.catalog(
      collapsedUser,
      1,
      50,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeReply(),
      '5',
      'series_asc',
      '12',
    );
    expect(opdsService.generateAcquisitionFeed.mock.calls[1][10]).toBe('/api/v1/opds/authors/12');
  });

  it.each(['abc', '0', '-3', '1.5', '2147483648', '9007199254740991'])('rejects an invalid authorId (%s)', async (authorId) => {
    const { controller, opdsBookService } = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;

    await expect(
      controller.catalog(user, 1, 50, undefined, undefined, undefined, undefined, undefined, undefined, makeReply(), undefined, undefined, authorId),
    ).rejects.toThrow(BadRequestException);
    expect(opdsBookService.getBooksPage).not.toHaveBeenCalled();
  });

  it('rejects invalid catalog filter ids and deep pagination windows', async () => {
    const { controller } = await makeController();
    const user = { userId: 7, isSuperuser: false, sortOrder: 'recent', coverToken: 'token' } as never;
    const reply = makeReply();

    await expect(controller.catalog(user, 1, 50, 'abc', undefined, undefined, undefined, undefined, undefined, reply)).rejects.toThrow(
      BadRequestException,
    );
    await expect(controller.catalog(user, 1_000_000, 100, undefined, undefined, undefined, undefined, undefined, undefined, reply)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('renders recent and surprise acquisition feeds', async () => {
    const { controller, opdsBookService, opdsService } = await makeController();
    const user = { userId: 12, isSuperuser: false, coverToken: 'cover-token' } as never;

    await controller.recent(user, 0, 1000, makeReply());
    await controller.surprise(user, makeReply());

    expect(opdsBookService.getRecentBooksPage).toHaveBeenCalledWith(12, 1, 100, false, undefined);
    expect(opdsBookService.getRandomBooks).toHaveBeenCalledWith(12, 25, false, undefined);
    expect(opdsService.generateAcquisitionFeed).toHaveBeenCalledWith(
      'Random Books',
      'urn:bookorbit:surprise',
      [{ id: 3 }],
      1,
      1,
      25,
      '/api/v1/opds/surprise',
      'cover-token',
      user,
    );
  });

  it('returns OpenSearch description with OPDS search mime type', async () => {
    const { controller } = await makeController();
    const reply = makeReply();

    controller.searchDescription({} as never, reply);

    expect(reply.type).toHaveBeenCalledWith('application/opensearchdescription+xml; charset=utf-8');
    expect(reply.send).toHaveBeenCalledWith('<search />');
  });

  it('serves the ebook cover the slot store resolves for OPDS clients', async () => {
    const { controller, opdsBookService, coverStore } = await makeController();
    const reply = makeReply();
    const stream = { kind: 'stream' };

    coverStore.resolve.mockResolvedValue('/books/covers/42/ebook/cover_custom.png');
    mockStat.mockResolvedValue({ mtimeMs: 1234 } as never);
    mockCreateReadStream.mockReturnValue(stream as never);

    await controller.cover(42, { userId: 7, isSuperuser: false } as never, reply);

    expect(opdsBookService.validateBookAccess).toHaveBeenCalledWith(42, 7, false, undefined);
    expect(coverStore.resolve).toHaveBeenCalledWith(42, { medium: 'ebook', variant: 'cover' });
    expect(reply.header).toHaveBeenCalledWith('Cross-Origin-Resource-Policy', 'cross-origin');
    expect(mockCreateReadStream).toHaveBeenCalledWith('/books/covers/42/ebook/cover_custom.png');
    expect(reply.header).toHaveBeenCalledWith('ETag', '"1234"');
    expect(reply.type).toHaveBeenCalledWith('image/png');
    expect(reply.send).toHaveBeenCalledWith(stream);
  });

  it('returns 304 when cover ETag matches If-None-Match', async () => {
    const { controller, coverStore } = await makeController();
    const reply = makeReply();

    coverStore.resolve.mockResolvedValue('/books/covers/42/ebook/cover_custom.jpg');
    mockStat.mockResolvedValue({ mtimeMs: 5000 } as never);

    await controller.cover(42, { userId: 7, isSuperuser: false } as never, reply, '"5000"');

    expect(reply.header).toHaveBeenCalledWith('Cross-Origin-Resource-Policy', 'cross-origin');
    expect(reply.status).toHaveBeenCalledWith(304);
    expect(reply.send).toHaveBeenCalledWith();
    expect(mockCreateReadStream).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when no cover exists', async () => {
    const { controller } = await makeController();

    await expect(controller.cover(42, { userId: 7, isSuperuser: false } as never, makeReply())).rejects.toThrow(NotFoundException);
    expect(mockStat).not.toHaveBeenCalled();
  });

  it('serves thumbnail image when available', async () => {
    const { controller, coverStore } = await makeController();
    const reply = makeReply();
    const stream = { kind: 'thumbnail-stream' };

    coverStore.resolve.mockResolvedValue('/books/covers/12/ebook/thumbnail.jpg');
    mockStat.mockResolvedValue({ mtimeMs: 2222 } as never);
    mockCreateReadStream.mockReturnValue(stream as never);

    await controller.thumbnail(12, { userId: 1, isSuperuser: false } as never, reply);

    expect(coverStore.resolve).toHaveBeenCalledWith(12, { medium: 'ebook', variant: 'thumbnail' });
    expect(reply.header).toHaveBeenCalledWith('Cross-Origin-Resource-Policy', 'cross-origin');
    expect(reply.type).toHaveBeenCalledWith('image/jpeg');
    expect(reply.header).toHaveBeenCalledWith('ETag', '"2222"');
    expect(mockCreateReadStream).toHaveBeenCalledWith('/books/covers/12/ebook/thumbnail.jpg');
    expect(reply.send).toHaveBeenCalledWith(stream);
  });

  it('returns 304 for thumbnail when ETag matches', async () => {
    const { controller, coverStore } = await makeController();
    const reply = makeReply();

    coverStore.resolve.mockResolvedValue('/books/covers/12/ebook/thumbnail.jpg');
    mockStat.mockResolvedValue({ mtimeMs: 3333 } as never);

    await controller.thumbnail(12, { userId: 1, isSuperuser: false } as never, reply, '"3333"');

    expect(reply.header).toHaveBeenCalledWith('Cross-Origin-Resource-Policy', 'cross-origin');
    expect(reply.status).toHaveBeenCalledWith(304);
    expect(reply.send).toHaveBeenCalledWith();
    expect(mockCreateReadStream).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when the book has no thumbnail to serve', async () => {
    const { controller } = await makeController();

    await expect(controller.thumbnail(12, { userId: 1, isSuperuser: false } as never, makeReply())).rejects.toThrow(NotFoundException);
    expect(mockStat).not.toHaveBeenCalled();
  });

  it('serves a thumbnail rebuilt on demand when the file is missing beside an intact cover', async () => {
    const { controller, coverStore } = await makeController();
    const reply = makeReply();
    const stream = { kind: 'repaired-thumbnail-stream' };
    coverStore.resolve.mockResolvedValue('/books/covers/12/ebook/thumbnail.jpg');
    mockStat.mockRejectedValueOnce(Object.assign(new Error('missing thumbnail'), { code: 'ENOENT' })).mockResolvedValueOnce({ mtimeMs: 7777 });
    mockCreateReadStream.mockReturnValue(stream);

    await controller.thumbnail(12, { userId: 1, isSuperuser: false } as never, reply);

    expect(coverStore.resolve).toHaveBeenCalledTimes(2);
    expect(reply.header).toHaveBeenCalledWith('ETag', '"7777"');
    expect(reply.send).toHaveBeenCalledWith(stream);
  });

  it('does not attempt a repair when the thumbnail stat fails for a reason other than a missing file', async () => {
    const { controller, coverStore } = await makeController();
    coverStore.resolve.mockResolvedValue('/books/covers/42/ebook/thumbnail.jpg');
    mockStat.mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }));

    await expect(controller.thumbnail(42, { userId: 7, isSuperuser: false } as never, makeReply())).rejects.toThrow(NotFoundException);
    expect(coverStore.resolve).toHaveBeenCalledTimes(1);
  });

  it('throws NotFoundException when thumbnail file is missing and no cover can rebuild it', async () => {
    const { controller, coverStore } = await makeController();
    coverStore.resolve.mockResolvedValueOnce('/books/covers/42/ebook/thumbnail.jpg').mockResolvedValueOnce(null);
    mockStat.mockRejectedValue(Object.assign(new Error('missing thumbnail'), { code: 'ENOENT' }));

    await expect(controller.thumbnail(42, { userId: 7, isSuperuser: false } as never, makeReply())).rejects.toThrow(NotFoundException);
    expect(coverStore.resolve).toHaveBeenCalledTimes(2);
    expect(mockCreateReadStream).not.toHaveBeenCalled();
  });

  it('downloads file with sanitized attachment name', async () => {
    const { controller, opdsBookService } = await makeController();
    const reply = makeReply();
    const stream = { kind: 'download-stream' };

    opdsBookService.getBookFiles.mockResolvedValue({
      absolutePath: '/books/library/book.epub',
      format: 'epub',
      title: 'Bad:/Title*',
      authorName: 'Au<th>or',
    });
    mockStat.mockResolvedValue({ size: 12345 } as never);
    mockCreateReadStream.mockReturnValue(stream as never);

    await controller.download(99, 0, { userId: 2, isSuperuser: false } as never, reply);

    expect(reply.header).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="BadTitle - Author.epub"; filename*=UTF-8\'\'BadTitle%20-%20Author.epub',
    );
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 12345);
    expect(reply.type).toHaveBeenCalledWith('application/epub+zip');
    expect(reply.send).toHaveBeenCalledWith(stream);
  });

  it('throws NotFoundException when requested download file is unavailable', async () => {
    const { controller, opdsBookService } = await makeController();
    opdsBookService.getBookFiles.mockResolvedValue(null);

    await expect(controller.download(88, 77, { userId: 2, isSuperuser: false } as never, makeReply())).rejects.toThrow(NotFoundException);
  });
});
