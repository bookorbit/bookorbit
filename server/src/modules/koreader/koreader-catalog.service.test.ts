vi.mock('fs', () => ({
  createReadStream: vi.fn(() => 'stream'),
}));

vi.mock('fs/promises', () => ({
  stat: vi.fn(),
}));

import { createReadStream } from 'fs';
import { join } from 'path';
import { stat } from 'fs/promises';
import { BadRequestException, ForbiddenException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { DEFAULT_KOREADER_DEVICE_PATTERN } from '@bookorbit/types';
import type { MockedFunction } from 'vitest';

import { formatSeriesIndex } from '../../common/utils/series-index-format.utils';
import { makeUser } from '../../common/test-utils/make-user';
import { KoreaderCatalogBooksQueryDto, KoreaderCatalogBooksSearchDto, KoreaderCatalogManifestQueryDto } from './dto/koreader-catalog-query.dto';
import { KoreaderCatalogService } from './koreader-catalog.service';

const mockCreateReadStream = createReadStream as MockedFunction<typeof createReadStream>;
const mockStat = stat as MockedFunction<typeof stat>;

function makeReply() {
  const reply = {
    header: vi.fn(),
    status: vi.fn(),
    type: vi.fn(),
    send: vi.fn(),
  };
  reply.header.mockReturnValue(reply);
  reply.status.mockReturnValue(reply);
  reply.type.mockReturnValue(reply);
  return reply;
}

function makeDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 10,
    libraryId: 1,
    libraryName: 'Main',
    status: 'present',
    folderPath: '/books/dune',
    addedAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-02-01T00:00:00.000Z'),
    coverVersion: new Date('2026-01-01T00:00:00.000Z'),
    title: 'Dune',
    subtitle: null,
    description: 'Desert planet',
    isbn10: null,
    isbn13: '9780441172719',
    publisher: 'Ace',
    publishedYear: 1965,
    language: 'en',
    pageCount: 412,
    seriesId: null,
    seriesName: 'Dune',
    seriesIndex: '1',
    seriesMemberships: [],
    rating: 5,
    coverSource: 'extracted',
    providerIds: {},
    authors: [{ id: 1, name: 'Frank Herbert', sortName: 'Herbert, Frank' }],
    genres: ['Science Fiction'],
    tags: ['classic'],
    files: [
      {
        id: 100,
        format: 'epub',
        role: 'primary',
        sizeBytes: 1234,
        absolutePath: '/books/dune.epub',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        filename: 'dune.epub',
        durationSeconds: null,
        mediaOverlay: null,
      },
    ],
    lastWrittenAt: null,
    metadataScore: 90,
    readStatus: { status: 'reading' },
    audioMetadata: null,
    formatPriority: [],
    comicMetadata: null,
    lockedFields: [],
    collections: [{ id: 5, name: 'Favorites' }],
    fileWriteStatus: { enabled: false, reason: 'library_disabled', writableFormats: [], writableFields: [] },
    ...overrides,
  };
}

function makeManifestRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 10,
    libraryName: 'Main',
    title: 'Dune',
    subtitle: null,
    authors: ['Frank Herbert'],
    seriesName: 'Dune',
    seriesIndex: '1',
    language: 'en',
    publisher: 'Ace',
    publishedYear: 1965,
    isbn10: null,
    isbn13: '9780441172719',
    files: [
      {
        id: 100,
        format: 'EPUB',
        mediaOverlayAvailable: false,
        sizeBytes: 1234,
        fileHash: 'abcdef0123456789',
        filename: 'dune.epub',
        contentVersion: new Date('2026-02-01T00:00:00.000Z'),
      },
    ],
    ...overrides,
  };
}

function makePreviewRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 10,
    title: 'Dune',
    hasCover: true,
    seriesIndex: '1',
    addedAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-02-01T00:00:00.000Z'),
    coverVersion: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeAuthorRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: 'Frank Herbert',
    bookCount: 2,
    hasPhoto: false,
    letter: 'H',
    readingCount: 0,
    finishedCount: 0,
    seriesName: null,
    previews: [],
    ...overrides,
  };
}

function makeSeriesRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 42,
    name: 'Dune',
    bookCount: 6,
    expectedCount: null,
    letter: 'D',
    readingCount: 0,
    finishedCount: 0,
    authorNames: [],
    memberStates: [],
    previews: [],
    ...overrides,
  };
}

function makeQuery(overrides: Record<string, unknown> = {}) {
  return Object.assign(new KoreaderCatalogManifestQueryDto(), overrides);
}

function makeService(
  deviceOrganization: {
    fileNamingPattern: string;
    seriesFileNamingPattern: string;
    standaloneFileNamingPattern: string;
  } | null = null,
  achievementService?: { getCatalogue: MockedFunction<(...args: unknown[]) => Promise<unknown>> },
  hidesAudioOnlyBooks = false,
) {
  const opdsBookService = {
    getAccessibleLibraries: vi.fn().mockResolvedValue([{ id: 1, name: 'Main', bookCount: 99 }]),
    getUserCollections: vi.fn().mockResolvedValue([{ id: 2, name: 'Favorites', bookCount: 99 }]),
    getUserSmartScopes: vi.fn().mockResolvedValue([{ id: 3, name: 'Unread', icon: 'book-open' }]),
    getDistinctAuthorsPage: vi.fn().mockResolvedValue({
      items: [makeAuthorRow()],
      hasNext: false,
      total: 1,
      buckets: [{ key: 'H', index: 0 }],
    }),
    getDistinctSeriesPage: vi.fn().mockResolvedValue({
      items: [makeSeriesRow()],
      hasNext: false,
      total: 1,
      buckets: [{ key: 'D', index: 0 }],
    }),
    summarizeBooks: vi.fn().mockResolvedValue({ total: 99, reading: 0, finished: 0, previews: [] }),
    getBookJumpBuckets: vi.fn().mockResolvedValue([]),
    findVisibleAuthor: vi.fn().mockResolvedValue(null),
    getBooksPage: vi.fn().mockResolvedValue({ entries: [], total: 0 }),
    countBooks: vi.fn().mockResolvedValue(99),
    countUserCollections: vi.fn().mockResolvedValue(1),
    countUserSmartScopes: vi.fn().mockResolvedValue(1),
    getAccessibleLibraryIds: vi.fn().mockResolvedValue([1]),
    getBookManifestPage: vi.fn().mockResolvedValue({ rows: [], hasNext: false }),
    getRandomBooks: vi.fn().mockResolvedValue([]),
    countVisibleAuthors: vi.fn().mockResolvedValue(0),
    countVisibleSeries: vi.fn().mockResolvedValue(0),
    findAudioOnlyLibraryIds: vi.fn().mockResolvedValue([]),
    findAudioOnlyBookIds: vi.fn().mockResolvedValue(new Set<number>()),
    getCoverVersions: vi.fn((ids: number[]) => Promise.resolve(new Map(ids.map((id) => [id, new Date('2026-01-01T00:00:00.000Z')])))),
    getDeviceBookFacts: vi.fn().mockResolvedValue([]),
    getShelfNames: vi.fn().mockResolvedValue({ libraries: [], collections: [], smartScopes: [] }),
  };
  const bookService = {
    getDetail: vi.fn().mockResolvedValue(makeDetail()),
    verifyBookAccess: vi.fn().mockResolvedValue(undefined),
    getThumbnailPath: vi.fn().mockResolvedValue(join('/data', 'covers', '10', 'thumbnail.jpg')),
    bulkSetRating: vi.fn().mockResolvedValue(undefined),
    verifyFileAccess: vi.fn().mockResolvedValue({
      id: 100,
      role: 'content',
      bookId: 10,
      libraryId: 1,
      absolutePath: '/path/to/library/dune.epub',
      format: 'epub',
    }),
    resolveDownloadFilename: vi.fn().mockResolvedValue('Dune - Frank Herbert.epub'),
    createAudiolessEpubDownload: vi.fn(),
  };
  const bookReadService = {
    findProgressByBook: vi.fn().mockResolvedValue([
      {
        fileId: 100,
        percentage: 47.4,
        koreaderProgress: '/body/DocFragment[2]/body/p[1]',
        updatedAt: new Date('2026-03-01T00:00:00.000Z'),
      },
    ]),
    findProgressByBooks: vi.fn().mockResolvedValue([
      {
        bookId: 10,
        fileId: 100,
        percentage: 47.4,
        koreaderProgress: '/body/DocFragment[2]/body/p[1]',
        updatedAt: new Date('2026-03-01T00:00:00.000Z'),
      },
    ]),
  };
  const userBookStatusService = {
    findOne: vi.fn().mockResolvedValue({ status: 'reading' }),
    findByBookIds: vi.fn().mockResolvedValue(new Map([[10, { status: 'reading' }]])),
    setManual: vi.fn().mockResolvedValue(undefined),
  };
  const dashboardService = {
    getScrollerBookIds: vi.fn().mockResolvedValue([11, 10]),
    getSmartScopeBookIds: vi.fn().mockResolvedValue([10]),
  };
  const dashboardWidgetService = {
    getReadingGoal: vi.fn().mockResolvedValue({ goalBooks: 24, completedBooks: 6, year: 2026 }),
    getReadingStreak: vi.fn().mockResolvedValue({ currentStreak: 4, longestStreak: 9, lastSevenDays: [true, false, true, true, true, false, true] }),
    getHighlightOfTheDay: vi.fn().mockResolvedValue({
      text: 'Fear is the mind-killer.',
      note: null,
      bookTitle: 'Dune',
      bookId: 10,
      hasCover: true,
      chapterTitle: 'Chapter 1',
      createdAt: '2026-03-01T00:00:00.000Z',
    }),
    getReadingDays: vi.fn().mockResolvedValue({ startDate: '2025-10-08', minutes: [0, 12, 30] }),
    getYearAgoCandidates: vi.fn().mockResolvedValue([]),
    getFinishedThisYear: vi.fn().mockResolvedValue([]),
  };
  const recommendationService = {
    getSeriesBooks: vi.fn().mockResolvedValue([
      {
        id: 10,
        title: 'Dune',
        updatedAt: '2026-02-01T00:00:00.000Z',
        seriesIndex: '1',
        hasCover: true,
        authors: ['Frank Herbert'],
      },
      {
        id: 11,
        title: 'Dune Messiah',
        updatedAt: '2026-02-02T00:00:00.000Z',
        seriesIndex: '2',
        hasCover: true,
        readStatus: { status: 'read', source: 'manual', startedAt: null, finishedAt: null, updatedAt: '2026-02-03T00:00:00.000Z' },
        authors: ['Frank Herbert'],
      },
    ]),
    getAuthorBooks: vi.fn().mockResolvedValue([
      {
        id: 10,
        title: 'Dune',
        updatedAt: '2026-02-01T00:00:00.000Z',
        hasCover: true,
        authors: ['Frank Herbert'],
      },
      {
        id: 12,
        title: 'The Dosadi Experiment',
        updatedAt: '2026-02-03T00:00:00.000Z',
        hasCover: false,
        authors: ['Frank Herbert'],
      },
    ]),
    getRecommendations: vi.fn().mockResolvedValue([
      {
        id: 11,
        title: 'Dune Messiah',
        updatedAt: '2026-02-02T00:00:00.000Z',
        hasCover: true,
        authors: ['Frank Herbert'],
      },
      {
        id: 13,
        title: 'Hyperion',
        updatedAt: '2026-02-04T00:00:00.000Z',
        hasCover: true,
        authors: ['Dan Simmons'],
      },
    ]),
  };

  const pluginService = {
    getLibraryVersion: vi.fn().mockResolvedValue('lib-v1'),
  };

  const koreaderService = {
    getKoreaderUserDefaultPattern: vi.fn().mockResolvedValue(DEFAULT_KOREADER_DEVICE_PATTERN),
    getDeviceFileNamingPattern: vi.fn().mockResolvedValue(deviceOrganization),
    hidesAudioOnlyBooks: vi.fn().mockResolvedValue(hidesAudioOnlyBooks),
  };

  const browseCountsService = {
    getCounts: vi.fn().mockResolvedValue({ authors: 812, series: 96, annotations: 40 }),
  };

  const authorImageStorage = {
    getThumbnailPath: vi.fn().mockResolvedValue(join('/data', 'authors', '134', 'thumbnail.jpg')),
  };

  const service = new KoreaderCatalogService(
    opdsBookService as never,
    bookService as never,
    bookReadService as never,
    userBookStatusService as never,
    dashboardService as never,
    dashboardWidgetService as never,
    browseCountsService as never,
    recommendationService as never,
    { isCrossPlatformPathSanitizationEnabled: vi.fn().mockResolvedValue(true) } as never,
    koreaderService as never,
    pluginService as never,
    authorImageStorage as never,
    undefined,
    achievementService as never,
  );

  return {
    service,
    authorImageStorage,
    opdsBookService,
    bookService,
    bookReadService,
    userBookStatusService,
    dashboardService,
    dashboardWidgetService,
    browseCountsService,
    recommendationService,
    pluginService,
    koreaderService,
  };
}

describe('KoreaderCatalogService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ size: 1234, mtimeMs: 5000 } as never);
  });

  it('returns root catalog sections', () => {
    const { service } = makeService();

    expect(service.getRoot().sections.map((section) => section.id)).toEqual([
      'continue-reading',
      'recent',
      'libraries',
      'collections',
      'smart-scopes',
      'authors',
      'series',
      'all-books',
    ]);
  });

  it('exposes the continue-reading shortcut as a recently_read reading scope', () => {
    const { service } = makeService();

    const entry = service.getRoot().sections.find((section) => section.id === 'continue-reading');

    expect(entry).toEqual(
      expect.objectContaining({
        section: 'continue-reading',
        booksHref: '/api/v1/koreader/plugin/catalog/books?sort=recently_read&readStatus=reading',
      }),
    );
  });

  it('builds a capped dashboard payload from catalog and widget data', async () => {
    const { service, opdsBookService, dashboardWidgetService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getBooksPage.mockResolvedValueOnce({
      total: 1,
      entries: [
        {
          id: 10,
          title: 'Dune',
          folderPath: '/books/dune',
          addedAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-02-01T00:00:00.000Z'),
          coverVersion: new Date('2026-01-01T00:00:00.000Z'),
          description: null,
          seriesId: 42,
          seriesName: 'Dune',
          seriesIndex: '1',
          language: 'en',
          publisher: 'Ace',
          isbn13: null,
          hasCover: true,
          authors: ['Frank Herbert'],
          files: [{ id: 100, format: 'epub' }],
        },
      ],
    });
    opdsBookService.getBooksPage.mockResolvedValueOnce({ total: 99, entries: [] });

    opdsBookService.getRandomBooks.mockResolvedValueOnce([
      {
        id: 22,
        title: 'Neuromancer',
        folderPath: '/books/neuromancer',
        addedAt: new Date('2026-01-05T00:00:00.000Z'),
        updatedAt: new Date('2026-02-05T00:00:00.000Z'),
        coverVersion: new Date('2026-01-05T00:00:00.000Z'),
        description: null,
        seriesId: null,
        seriesName: null,
        seriesIndex: null,
        language: 'en',
        publisher: 'Ace',
        isbn13: null,
        hasCover: true,
        authors: ['William Gibson'],
        files: [{ id: 200, format: 'epub' }],
      },
    ]);

    const dashboard = await service.getDashboard(user);

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'last_read', 1, 5, { readStatus: 'reading' }, false, user.contentFilters);
    expect(opdsBookService.countBooks).toHaveBeenCalledWith(7, {}, false, user.contentFilters);
    expect(opdsBookService.getRandomBooks).toHaveBeenCalledWith(7, 12, false, user.contentFilters, {});
    expect(dashboard.sections.map((section) => section.id)).toContain('all-books');
    expect(dashboard.username).toBe('testuser');
    expect(dashboard.displayName).toBe('Test User');
    expect(dashboard.totalBooks).toBe(99);
    expect(dashboard.continueReading[0]).toEqual(expect.objectContaining({ id: 10, progressPercentage: 47.4, readStatus: 'reading' }));
    expect(dashboard.discover[0]).toEqual(expect.objectContaining({ id: 22, title: 'Neuromancer' }));
    expect(dashboard.readingGoal).toEqual({ goalBooks: 24, completedBooks: 6, year: 2026 });
    expect(dashboard.readingStreak.currentStreak).toBe(4);
    expect(dashboard.highlightOfTheDay?.bookId).toBe(10);
    expect(dashboard.generatedAt).toEqual(expect.any(String));
    expect(dashboardWidgetService.getReadingGoal).toHaveBeenCalledWith(user);
    expect(dashboardWidgetService.getReadingStreak).toHaveBeenCalledWith(user);
    expect(dashboardWidgetService.getHighlightOfTheDay).toHaveBeenCalledWith(user);
  });

  it('carries browse counts for every dashboard tile the server can count', async () => {
    const { service, opdsBookService, browseCountsService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.countBooks.mockResolvedValue(12);
    opdsBookService.getAccessibleLibraryIds.mockResolvedValue([1, 2]);
    opdsBookService.countUserCollections.mockResolvedValue(1);
    opdsBookService.countUserSmartScopes.mockResolvedValue(3);

    const dashboard = await service.getDashboard(user);

    expect(dashboard.browseCounts).toEqual({
      inProgress: 12,
      libraries: 2,
      authors: 812,
      series: 96,
      collections: 1,
      smartScopes: 3,
    });
    // Authors and series come from the cached sidebar totals rather than being
    // recomputed per dashboard load.
    expect(browseCountsService.getCounts).toHaveBeenCalledWith(user);
    expect(opdsBookService.countBooks).toHaveBeenCalledWith(7, { readStatus: 'reading' }, false, user.contentFilters);
  });

  it('counts entities the requesting user can reach, not every row in the table', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.countBooks.mockResolvedValue(0);
    opdsBookService.getAccessibleLibraryIds.mockResolvedValue([]);
    opdsBookService.countUserCollections.mockResolvedValue(0);
    opdsBookService.countUserSmartScopes.mockResolvedValue(0);

    const dashboard = await service.getDashboard(user);

    expect(opdsBookService.getAccessibleLibraryIds).toHaveBeenCalledWith(7, false);
    expect(opdsBookService.countUserCollections).toHaveBeenCalledWith(7);
    expect(opdsBookService.countUserSmartScopes).toHaveBeenCalledWith(7);
    // The badge never reads a per-entity book count, so the list methods that
    // aggregate them must stay out of the dashboard path entirely.
    expect(opdsBookService.getAccessibleLibraries).not.toHaveBeenCalled();
    expect(opdsBookService.getUserCollections).not.toHaveBeenCalled();
    // Zero has to survive to the wire: the plugin renders it, and an absent
    // field is how it detects a server that cannot count at all.
    expect(dashboard.browseCounts).toEqual({
      inProgress: 0,
      libraries: 0,
      authors: 812,
      series: 96,
      collections: 0,
      smartScopes: 0,
    });
  });

  function makeEntry(id: number, title: string) {
    return {
      id,
      title,
      folderPath: `/books/${id}`,
      addedAt: new Date('2026-01-05T00:00:00.000Z'),
      updatedAt: new Date('2026-02-05T00:00:00.000Z'),
      coverVersion: new Date('2026-01-05T00:00:00.000Z'),
      description: null,
      seriesId: null,
      seriesName: null,
      seriesIndex: null,
      language: 'en',
      publisher: 'Ace',
      isbn13: null,
      hasCover: true,
      authors: ['Someone'],
      files: [{ id: id * 10, format: 'epub' }],
    };
  }

  it('serves a configured section instead of the legacy discover row', async () => {
    const { service, opdsBookService, dashboardService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getBooksPage.mockResolvedValue({ total: 0, entries: [] });

    const dashboard = await service.getDashboard(user, { type: 'want-to-read' });

    expect(dashboardService.getScrollerBookIds).toHaveBeenCalledWith('want-to-read', user, 12, {});
    expect(opdsBookService.getRandomBooks).not.toHaveBeenCalled();
    expect(dashboard.discover).toEqual([]);
    expect(dashboard.section).toEqual({ type: 'want-to-read', smartScopeId: null, books: [] });
  });

  it('omits the section field entirely when no section is named', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getBooksPage.mockResolvedValue({ total: 0, entries: [] });
    opdsBookService.getRandomBooks.mockResolvedValueOnce([]);

    const dashboard = await service.getDashboard(user);

    expect(dashboard.section).toBeUndefined();
  });

  it('sends the reading year and a year ago for the device board', async () => {
    const { service, opdsBookService, dashboardWidgetService } = makeService();
    const user = makeUser({ id: 7 });
    dashboardWidgetService.getYearAgoCandidates.mockResolvedValueOnce([
      { bookId: 30, seconds: 9000, days: 4, endProgress: 80, firstDay: '2025-10-01', lastDay: '2025-10-09' },
      { bookId: 11, seconds: 5430, days: 6, endProgress: 63.4, firstDay: '2025-10-02', lastDay: '2025-10-20' },
    ]);
    // Book 30 is no longer reachable, so the year-ago lookup only finds book 11.
    opdsBookService.getBooksPage.mockImplementation((_userId: number, _sort: unknown, _page: number, _size: number, filters: { ids?: number[] }) =>
      Promise.resolve(filters.ids ? { total: 1, entries: [makeEntry(11, 'Dune Messiah')] } : { total: 0, entries: [] }),
    );
    opdsBookService.getRandomBooks.mockResolvedValueOnce([]);

    const dashboard = await service.getDashboard(user);

    expect(dashboardWidgetService.getReadingDays).toHaveBeenCalledWith(user, 371);
    expect(dashboard.readingYear).toEqual({ startDate: '2025-10-08', minutes: [0, 12, 30] });
    expect(dashboard.yearAgo).toEqual({
      book: expect.objectContaining({ id: 11, title: 'Dune Messiah' }),
      minutes: 91,
      days: 6,
      endProgress: 63.4,
      firstDay: '2025-10-02',
      lastDay: '2025-10-20',
    });
  });

  it('sends the books finished this year, most recent first, that the reader can still open', async () => {
    const { service, opdsBookService, dashboardWidgetService } = makeService();
    const user = makeUser({ id: 7 });
    dashboardWidgetService.getFinishedThisYear.mockResolvedValueOnce([
      { bookId: 11, finishedOn: '2026-10-12' },
      { bookId: 30, finishedOn: '2026-09-01' },
      { bookId: 10, finishedOn: '2026-03-04' },
    ]);
    // Book 30 is no longer reachable.
    opdsBookService.getBooksPage.mockImplementation((_userId: number, _sort: unknown, _page: number, _size: number, filters: { ids?: number[] }) =>
      Promise.resolve(filters.ids ? { total: 2, entries: [makeEntry(10, 'Dune'), makeEntry(11, 'Dune Messiah')] } : { total: 0, entries: [] }),
    );
    opdsBookService.getRandomBooks.mockResolvedValueOnce([]);

    const dashboard = await service.getDashboard(user);

    expect(dashboardWidgetService.getFinishedThisYear).toHaveBeenCalledWith(user, 12);
    expect(dashboard.finishedThisYear?.map((book) => [book.id, book.finishedOn])).toEqual([
      [11, '2026-10-12'],
      [10, '2026-03-04'],
    ]);
  });

  describe('achievement summary', () => {
    function badge(overrides: Record<string, unknown>) {
      return {
        key: 'k',
        groupKey: null,
        tier: null,
        category: 'reading',
        name: 'Badge',
        description: 'Do a thing',
        iconName: 'star',
        rarity: 'common',
        threshold: null,
        hidden: false,
        sortOrder: 0,
        earned: false,
        awardedAt: null,
        context: null,
        currentProgress: null,
        ...overrides,
      };
    }

    function catalogue(achievements: Record<string, unknown>[]) {
      return {
        categories: [{ key: 'reading', label: 'Reading', earnedCount: 0, totalCount: achievements.length, achievements }],
        totalEarned: achievements.filter((a) => a.earned).length,
        totalAvailable: achievements.length,
      };
    }

    async function dashboardWith(getCatalogue: MockedFunction<(...args: unknown[]) => Promise<unknown>>, settings?: Record<string, unknown>) {
      const { service, opdsBookService } = makeService(null, { getCatalogue });
      opdsBookService.getBooksPage.mockResolvedValue({ total: 0, entries: [] });
      opdsBookService.getRandomBooks.mockResolvedValueOnce([]);
      return service.getDashboard(makeUser({ id: 7, ...(settings ? { settings } : {}) }));
    }

    it('sends the unearned badge closest to done and the one earned last', async () => {
      const getCatalogue = vi.fn().mockResolvedValue(
        catalogue([
          badge({
            key: 'hours_read_3',
            groupKey: 'hours_read',
            name: 'Chronicle Veteran',
            rarity: 'epic',
            iconName: 'clock',
            threshold: 500,
            currentProgress: 472,
          }),
          badge({ key: 'critic_2', groupKey: 'critic', name: 'Seasoned Critic', threshold: 50, currentProgress: 20 }),
          badge({ key: 'all_nighter', hidden: true, threshold: 1, currentProgress: 0 }),
          badge({ key: 'old', earned: true, awardedAt: '2026-09-01T00:00:00.000Z' }),
          badge({ key: 'library_builder_3', name: 'Stack Sovereign', earned: true, awardedAt: '2026-10-10T16:38:32.167Z' }),
        ]),
      );

      const dashboard = await dashboardWith(getCatalogue);

      expect(dashboard.achievements).toEqual({
        earned: 2,
        total: 5,
        next: {
          key: 'hours_read_3',
          groupKey: 'hours_read',
          name: 'Chronicle Veteran',
          description: 'Do a thing',
          rarity: 'epic',
          iconName: 'clock',
          threshold: 500,
          currentProgress: 472,
          awardedAt: null,
        },
        latest: expect.objectContaining({ key: 'library_builder_3', name: 'Stack Sovereign', awardedAt: '2026-10-10T16:38:32.167Z' }),
      });
    });

    it('never offers a secret badge or one without measurable progress', async () => {
      const getCatalogue = vi
        .fn()
        .mockResolvedValue(
          catalogue([
            badge({ key: 'secret', hidden: true, threshold: 2, currentProgress: 1 }),
            badge({ key: 'once', threshold: null, currentProgress: null }),
          ]),
        );

      const dashboard = await dashboardWith(getCatalogue);

      expect(dashboard.achievements).toEqual({ earned: 0, total: 2, next: null, latest: null });
    });

    it('sends nothing when the reader turned achievements off', async () => {
      const getCatalogue = vi.fn();

      const dashboard = await dashboardWith(getCatalogue, { achievementPreferences: { enabled: false } });

      expect(dashboard.achievements).toBeNull();
      expect(getCatalogue).not.toHaveBeenCalled();
    });

    it('still sends the dashboard when the achievements cannot be read', async () => {
      const getCatalogue = vi.fn().mockRejectedValue(new Error('db down'));

      const dashboard = await dashboardWith(getCatalogue);

      expect(dashboard.achievements).toBeNull();
      expect(dashboard.continueReading).toEqual([]);
    });
  });

  it('sends no year ago when nothing was read then', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getBooksPage.mockResolvedValue({ total: 0, entries: [] });
    opdsBookService.getRandomBooks.mockResolvedValueOnce([]);

    const dashboard = await service.getDashboard(user);

    expect(dashboard.yearAgo).toBeNull();
  });

  it('preserves the order the section selected its books in', async () => {
    const { service, opdsBookService, dashboardService } = makeService();
    const user = makeUser({ id: 7 });
    dashboardService.getScrollerBookIds.mockResolvedValueOnce([11, 10]);
    opdsBookService.getBooksPage.mockResolvedValueOnce({ total: 2, entries: [makeEntry(10, 'Dune'), makeEntry(11, 'Dune Messiah')] });

    const { section } = await service.getDashboardSection(user, { type: 'up-next-in-series' });

    expect(section.books.map((book) => book.id)).toEqual([11, 10]);
  });

  it('routes a smart-scope section through the smart scope selection', async () => {
    const { service, opdsBookService, dashboardService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getBooksPage.mockResolvedValue({ total: 0, entries: [] });

    const { section } = await service.getDashboardSection(user, { type: 'smart-scope', smartScopeId: 3 });

    expect(dashboardService.getSmartScopeBookIds).toHaveBeenCalledWith(3, user, 12, {});
    expect(dashboardService.getScrollerBookIds).not.toHaveBeenCalled();
    expect(section.smartScopeId).toBe(3);
  });

  it('keeps the random section on the original discover implementation', async () => {
    const { service, opdsBookService, dashboardService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getRandomBooks.mockResolvedValueOnce([makeEntry(22, 'Neuromancer')]);

    const { section } = await service.getDashboardSection(user, { type: 'random' });

    expect(opdsBookService.getRandomBooks).toHaveBeenCalledWith(7, 12, false, user.contentFilters, {});
    expect(dashboardService.getScrollerBookIds).not.toHaveBeenCalled();
    expect(section.books.map((book) => book.id)).toEqual([22]);
  });

  it('makes no books query when the section selects nothing', async () => {
    const { service, opdsBookService, dashboardService } = makeService();
    const user = makeUser({ id: 7 });
    dashboardService.getScrollerBookIds.mockResolvedValueOnce([]);

    const { section } = await service.getDashboardSection(user, { type: 'recently-added' });

    expect(section.books).toEqual([]);
    expect(opdsBookService.getBooksPage).not.toHaveBeenCalled();
  });

  describe('books on a device', () => {
    const facts = {
      id: 10,
      libraryId: 1,
      rating: 8,
      publishedDate: '1965-08-01',
      publishedYear: 1965,
      isbn13: '9780441172719',
      isbn10: null,
      titleKey: 'dune',
      authorKey: 'herbert, frank',
      authors: [{ id: 1, name: 'Frank Herbert', sortKey: 'herbert, frank', hasPhoto: true }],
      series: [{ id: 42, name: 'Dune', sortKey: 'dune', seriesIndex: '1', position: 1, bookCount: 6 }],
      collectionIds: [2],
      smartScopeIds: [3],
    };

    it('joins each list row with the facts the plugin orders and shelves it by', async () => {
      const { service, opdsBookService, bookReadService, userBookStatusService } = makeService();
      const user = makeUser({ id: 7 });
      const shelves = { libraries: [{ id: 1, name: 'Main' }], collections: [{ id: 2, name: 'Favorites' }], smartScopes: [{ id: 3, name: 'Unread' }] };
      opdsBookService.getBooksPage.mockResolvedValueOnce({ total: 1, entries: [makeEntry(10, 'Dune')] });
      opdsBookService.getDeviceBookFacts.mockResolvedValueOnce([facts]);
      opdsBookService.getShelfNames.mockResolvedValueOnce(shelves);

      const result = await service.getDeviceBooks(user, [10, 11, 10]);

      expect(result.shelves).toEqual(shelves);
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          id: 10,
          title: 'Dune',
          progressPercentage: 47.4,
          readStatus: 'reading',
          coverVersion: '2026-01-05T00:00:00.000Z',
          libraryId: 1,
          rating: 8,
          publishedDate: '1965-08-01',
          publishedYear: 1965,
          titleKey: 'dune',
          authorKey: 'herbert, frank',
          authorEntries: facts.authors,
          seriesEntries: facts.series,
          collectionIds: [2],
          smartScopeIds: [3],
        }),
      );
      expect(result.items[0]).not.toHaveProperty('series');
      // A repeated id is one book, looked up once.
      expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(
        7,
        'recent',
        1,
        2,
        expect.objectContaining({ ids: [10, 11] }),
        false,
        user.contentFilters,
      );
      expect(opdsBookService.getDeviceBookFacts).toHaveBeenCalledWith(7, [10, 11], false, user.contentFilters, {});
      expect(opdsBookService.getShelfNames).toHaveBeenCalledWith(7, false, {});
      expect(bookReadService.findProgressByBooks).toHaveBeenCalledWith(7, [10, 11]);
      expect(userBookStatusService.findByBookIds).toHaveBeenCalledWith(7, [10, 11]);
    });

    it('hides the audiobooks its lists hide, on shelves too', async () => {
      const { service, opdsBookService } = makeService(null, undefined, true);
      const user = makeUser({ id: 7 });

      await service.getDeviceBooks(user, [10]);

      const narrowed = { excludeAudioOnly: true };
      expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, 'recent', 1, 1, { ids: [10], ...narrowed }, false, user.contentFilters);
      expect(opdsBookService.getDeviceBookFacts).toHaveBeenCalledWith(7, [10], false, user.contentFilters, narrowed);
      expect(opdsBookService.getShelfNames).toHaveBeenCalledWith(7, false, narrowed);
    });

    it('says when the status changed and when the book was finished, and nothing without a status', async () => {
      const { service, opdsBookService, userBookStatusService } = makeService();
      opdsBookService.getBooksPage.mockResolvedValueOnce({
        total: 3,
        entries: [makeEntry(10, 'Dune'), makeEntry(11, 'Emma'), makeEntry(12, 'Ulysses')],
      });
      opdsBookService.getDeviceBookFacts.mockResolvedValueOnce([facts, { ...facts, id: 11 }, { ...facts, id: 12 }]);
      userBookStatusService.findByBookIds.mockResolvedValueOnce(
        new Map([
          [10, { status: 'read', finishedAt: '2026-03-02T00:00:00.000Z', updatedAt: '2026-03-04T09:30:00.000Z' }],
          [11, { status: 'reading', finishedAt: null, updatedAt: '2026-03-05T09:30:00.000Z' }],
        ]),
      );

      const { items } = await service.getDeviceBooks(makeUser({ id: 7 }), [10, 11, 12]);

      expect(items.map(({ id, readStatus, statusUpdatedAt, finishedAt }) => ({ id, readStatus, statusUpdatedAt, finishedAt }))).toEqual([
        { id: 10, readStatus: 'read', statusUpdatedAt: '2026-03-04T09:30:00.000Z', finishedAt: '2026-03-02T00:00:00.000Z' },
        { id: 11, readStatus: 'reading', statusUpdatedAt: '2026-03-05T09:30:00.000Z', finishedAt: null },
        { id: 12, readStatus: null, statusUpdatedAt: null, finishedAt: null },
      ]);
    });

    it('leaves out a book that went away between the two queries', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getDeviceBookFacts.mockResolvedValueOnce([facts]);

      await expect(service.getDeviceBooks(makeUser({ id: 7 }), [10])).resolves.toEqual(expect.objectContaining({ items: [] }));
    });
  });

  it('gives a book page and its related books the version of each cover', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.getCoverVersions.mockResolvedValueOnce(new Map([[10, new Date('2026-04-04T00:00:00.000Z')]]));

    const detail = await service.getBookDetail(makeUser({ id: 7 }), 10);

    expect(detail.coverVersion).toBe('2026-04-04T00:00:00.000Z');
  });

  it('rerolls discover books via getDiscover', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getRandomBooks.mockResolvedValueOnce([
      {
        id: 33,
        title: 'Frankenstein',
        folderPath: '/books/frankenstein',
        addedAt: new Date('2026-01-09T00:00:00.000Z'),
        updatedAt: new Date('2026-02-09T00:00:00.000Z'),
        coverVersion: new Date('2026-01-09T00:00:00.000Z'),
        description: null,
        seriesName: null,
        seriesIndex: null,
        language: 'en',
        publisher: 'Lackington',
        isbn13: null,
        hasCover: true,
        authors: ['Mary Shelley'],
        files: [{ id: 300, format: 'epub' }],
      },
    ]);

    const result = await service.getDiscover(user);

    expect(opdsBookService.getRandomBooks).toHaveBeenCalledWith(7, 12, false, user.contentFilters, {});
    expect(result.discover).toHaveLength(1);
    expect(result.discover[0]).toEqual(expect.objectContaining({ id: 33, title: 'Frankenstein' }));
  });

  it('forwards read-status, format, and id filters to the books query', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 4 });

    const query = Object.assign(new KoreaderCatalogBooksQueryDto(), {
      page: 1,
      size: 20,
      sort: 'recently_read',
      readStatus: 'reading',
      format: 'EPUB',
      ids: [3, 1, 2],
    });
    await service.getBooksPage(user, query);

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(
      4,
      'last_read',
      1,
      20,
      { readStatus: 'reading', format: 'epub', ids: [3, 1, 2] },
      false,
      user.contentFilters,
    );
  });

  it('starts a book page at an offset, so a new page size keeps the same first book', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.getBooksPage.mockResolvedValueOnce({ total: 100, entries: [] });
    const user = makeUser({ id: 4 });

    const res = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { offset: 44, size: 12, sort: 'title' }));

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(4, 'title_asc', 4, 12, {}, false, user.contentFilters, 44);
    expect(res).toEqual(expect.objectContaining({ page: 4, offset: 44, size: 12, hasNext: true, hasPrevious: true }));
    expect(res.nextUrl).toBe('/api/v1/koreader/plugin/catalog/books?offset=56&size=12&sort=title');
    expect(res.previousUrl).toBe('/api/v1/koreader/plugin/catalog/books?offset=32&size=12&sort=title');
  });

  it('keeps page-based links when no offset is sent', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.getBooksPage.mockResolvedValueOnce({ total: 50, entries: [] });

    const res = await service.getBooksPage(
      makeUser({ id: 4 }),
      Object.assign(new KoreaderCatalogBooksQueryDto(), { page: 2, size: 12, sort: 'title' }),
    );

    expect(res.offset).toBeUndefined();
    expect(res.nextUrl).toBe('/api/v1/koreader/plugin/catalog/books?page=3&size=12&sort=title');
  });

  it('leaves out the excluded books and offers no GET links, which could not carry the exclusion', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.getBooksPage.mockResolvedValue({ total: 50, entries: [] });
    const user = makeUser({ id: 4 });

    const paged = await service.getBooksPage(
      user,
      Object.assign(new KoreaderCatalogBooksSearchDto(), { page: 2, size: 12, sort: 'title', libraryId: 3, excludeIds: [8, 9] }),
    );
    const offset = await service.getBooksPage(
      user,
      Object.assign(new KoreaderCatalogBooksSearchDto(), { offset: 12, size: 12, sort: 'title', excludeIds: [8, 9] }),
    );

    expect(opdsBookService.getBooksPage).toHaveBeenNthCalledWith(
      1,
      4,
      'title_asc',
      2,
      12,
      { libraryId: 3, excludeIds: [8, 9] },
      false,
      user.contentFilters,
    );
    expect(paged).toEqual(expect.objectContaining({ hasNext: true, hasPrevious: true, nextUrl: null, previousUrl: null }));
    expect(offset).toEqual(expect.objectContaining({ offset: 12, hasNext: true, hasPrevious: true, nextUrl: null, previousUrl: null }));
  });

  it('treats an empty exclusion as no filter at all', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.getBooksPage.mockResolvedValueOnce({ total: 50, entries: [] });
    const user = makeUser({ id: 4 });

    const res = await service.getBooksPage(
      user,
      Object.assign(new KoreaderCatalogBooksSearchDto(), { page: 2, size: 12, sort: 'title', excludeIds: [] }),
    );

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(4, 'title_asc', 2, 12, {}, false, user.contentFilters);
    expect(res.nextUrl).toBe('/api/v1/koreader/plugin/catalog/books?page=3&size=12&sort=title');
  });

  it('maps explicit sort order to ascending/descending variants', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 11 });

    await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'title', order: 'desc' }));
    expect(opdsBookService.getBooksPage).toHaveBeenLastCalledWith(11, 'title_desc', 1, 20, {}, false, user.contentFilters);

    await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'recently_added', order: 'asc' }));
    expect(opdsBookService.getBooksPage).toHaveBeenLastCalledWith(11, 'recent_asc', 1, 20, {}, false, user.contentFilters);

    await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'recently_read', order: 'asc' }));
    expect(opdsBookService.getBooksPage).toHaveBeenLastCalledWith(11, 'last_read_asc', 1, 20, {}, false, user.contentFilters);

    await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'published' }));
    expect(opdsBookService.getBooksPage).toHaveBeenLastCalledWith(11, 'published_asc', 1, 20, {}, false, user.contentFilters);

    await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'published', order: 'desc' }));
    expect(opdsBookService.getBooksPage).toHaveBeenLastCalledWith(11, 'published_desc', 1, 20, {}, false, user.contentFilters);
  });

  it('reports when a book was last opened, the newest across its files', async () => {
    const { service, bookReadService, opdsBookService } = makeService();
    opdsBookService.getBooksPage.mockResolvedValueOnce({
      total: 1,
      entries: [
        {
          id: 10,
          title: 'Dune',
          folderPath: '/books/dune',
          addedAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-02-01T00:00:00.000Z'),
          coverVersion: new Date('2026-01-01T00:00:00.000Z'),
          hasCover: true,
          authors: ['Frank Herbert'],
          files: [{ id: 100, format: 'epub' }],
        },
      ],
    });
    bookReadService.findProgressByBooks.mockResolvedValueOnce([
      {
        bookId: 10,
        fileId: 100,
        percentage: 47.4,
        koreaderProgress: null,
        updatedAt: new Date('2026-03-01T00:00:00.000Z'),
        lastReadAt: new Date('2026-03-05T00:00:00.000Z'),
      },
      {
        bookId: 10,
        fileId: 101,
        percentage: 12,
        koreaderProgress: null,
        updatedAt: new Date('2026-02-01T00:00:00.000Z'),
        lastReadAt: new Date('2026-03-09T00:00:00.000Z'),
      },
    ]);

    const result = await service.getBooksPage(makeUser({ id: 4 }), Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'recently_read' }));

    // The position comes from the file moved most recently; the time from the file opened last.
    expect(result.items[0]).toEqual(expect.objectContaining({ progressPercentage: 47.4, lastReadAt: '2026-03-09T00:00:00.000Z' }));
  });

  it('keeps the detail progress to its published fields', async () => {
    const { service, bookReadService } = makeService();
    bookReadService.findProgressByBook.mockResolvedValueOnce([
      {
        fileId: 100,
        percentage: 47.4,
        koreaderProgress: null,
        updatedAt: new Date('2026-03-01T00:00:00.000Z'),
        lastReadAt: new Date('2026-03-05T00:00:00.000Z'),
      },
    ]);

    const detail = await service.getBookDetail(makeUser({ id: 7 }), 10);

    expect(detail.lastReadAt).toBe('2026-03-05T00:00:00.000Z');
    expect(detail.progress).toEqual({ fileId: 100, percentage: 47.4, koreaderProgress: null, updatedAt: '2026-03-01T00:00:00.000Z' });
  });

  it('falls back to the natural direction when no order is given', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 12 });

    await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'title' }));
    expect(opdsBookService.getBooksPage).toHaveBeenLastCalledWith(12, 'title_asc', 1, 20, {}, false, user.contentFilters);

    await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'recently_updated' }));
    expect(opdsBookService.getBooksPage).toHaveBeenLastCalledWith(12, 'updated', 1, 20, {}, false, user.contentFilters);
  });

  it('maps section entries to scoped book links and content-filtered counts', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.summarizeBooks.mockResolvedValue({ total: 3, reading: 1, finished: 0, previews: [] });
    const user = makeUser({ id: 7 });

    const libraries = await service.getSectionEntries(user, 'libraries');
    const authors = await service.getSectionEntries(user, 'authors');
    const series = await service.getSectionEntries(user, 'series');

    expect(libraries.items[0]).toEqual(
      expect.objectContaining({
        id: '1',
        title: 'Main',
        section: 'libraries',
        count: 3,
        readingCount: 1,
        previewBooks: [],
        booksHref: '/api/v1/koreader/plugin/catalog/books?sort=title&libraryId=1',
      }),
    );
    // The shelf count and its cover strip come from one scope, the same one the books page uses.
    expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, { libraryId: 1 }, 3, false, user.contentFilters);
    expect(opdsBookService.countBooks).not.toHaveBeenCalled();
    expect(authors.items[0]!.booksHref).toContain('author=Frank+Herbert');
    expect(series.items[0]).toEqual(
      expect.objectContaining({
        id: 'series:42',
        title: 'Dune',
        section: 'series',
        seriesId: 42,
        count: 6,
        booksHref: '/api/v1/koreader/plugin/catalog/books?sort=series&seriesId=42',
      }),
    );
  });

  it('uses viewer-scoped aggregate collection counts without recounting each collection', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 7 });
    opdsBookService.getUserCollections.mockResolvedValue([
      { id: 2, name: 'Favorites', bookCount: 3 },
      { id: 9, name: 'Public empty', bookCount: 0 },
    ]);

    const section = await service.getSectionEntries(user, 'collections');

    expect(opdsBookService.getUserCollections).toHaveBeenCalledWith(7, false, user.contentFilters, {});
    expect(opdsBookService.countBooks).not.toHaveBeenCalled();
    expect(section.items).toEqual([
      {
        id: '2',
        title: 'Favorites',
        section: 'collections',
        count: 3,
        booksHref: '/api/v1/koreader/plugin/catalog/books?sort=title&collectionId=2',
        readingCount: 0,
        previewBooks: [],
      },
      {
        id: '9',
        title: 'Public empty',
        section: 'collections',
        count: 0,
        booksHref: '/api/v1/koreader/plugin/catalog/books?sort=title&collectionId=9',
        readingCount: 0,
        previewBooks: [],
      },
    ]);
  });

  it('rejects unknown section names', async () => {
    const { service } = makeService();
    await expect(service.getSectionEntries(makeUser(), 'bogus')).rejects.toThrow(BadRequestException);
  });

  it('returns paged book lists with sort mapping, scoped filters, progress, and status', async () => {
    const { service, opdsBookService } = makeService();
    const user = makeUser({ id: 9, isSuperuser: true });
    opdsBookService.getBooksPage.mockResolvedValueOnce({
      total: 50,
      entries: [
        {
          id: 10,
          title: 'Dune',
          folderPath: '/books/dune',
          addedAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-02-01T00:00:00.000Z'),
          coverVersion: new Date('2026-01-01T00:00:00.000Z'),
          description: null,
          seriesId: 42,
          seriesName: 'Dune',
          seriesIndex: '1',
          language: 'en',
          publisher: 'Ace',
          isbn13: null,
          hasCover: true,
          authors: ['Frank Herbert'],
          files: [
            { id: 100, format: 'epub' },
            { id: 101, format: 'pdf' },
          ],
        },
      ],
    });

    const query = Object.assign(new KoreaderCatalogBooksQueryDto(), {
      page: 2,
      size: 20,
      sort: 'recently_updated',
      q: ' dune ',
      libraryId: 1,
    });
    const result = await service.getBooksPage(user, query);

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(9, 'updated', 2, 20, { libraryId: 1, q: 'dune' }, true, user.contentFilters);
    expect(result.items[0]).toEqual(
      expect.objectContaining({
        id: 10,
        title: 'Dune',
        progressPercentage: 47.4,
        lastReadAt: '2026-03-01T00:00:00.000Z',
        readStatus: 'reading',
        formats: ['epub', 'pdf'],
        thumbnailUrl: '/api/v1/koreader/plugin/catalog/books/10/thumbnail',
      }),
    );
    expect(result.previousUrl).toContain('page=1');
    expect(result.nextUrl).toContain('page=3');
  });

  it('maps book detail with related rows without exposing absolute paths', async () => {
    const { service, recommendationService } = makeService();

    const detail = await service.getBookDetail(makeUser({ id: 7 }), 10);

    expect(detail).toEqual(
      expect.objectContaining({
        id: 10,
        title: 'Dune',
        authors: ['Frank Herbert'],
        libraryName: 'Main',
        progress: expect.objectContaining({ fileId: 100, percentage: 47.4 }),
        files: [
          expect.objectContaining({
            id: 100,
            format: 'epub',
            role: 'primary',
            downloadVariant: 'original',
            sizeBytes: 1234,
            durationSeconds: null,
            downloadUrl: '/api/v1/koreader/plugin/catalog/files/100/download',
            devicePath: 'Series/Dune/01.00 - Dune.epub',
          }),
        ],
        relatedSections: [
          {
            id: 'series',
            title: 'More in series',
            books: [
              expect.objectContaining({
                id: 11,
                title: 'Dune Messiah',
                seriesIndex: '2',
                thumbnailUrl: '/api/v1/koreader/plugin/catalog/books/11/thumbnail',
              }),
            ],
          },
          {
            id: 'author',
            title: 'Also by this author',
            books: [
              expect.objectContaining({
                id: 12,
                title: 'The Dosadi Experiment',
                thumbnailUrl: null,
              }),
            ],
          },
          {
            id: 'similar',
            title: 'Similar books',
            books: [
              expect.objectContaining({
                id: 13,
                title: 'Hyperion',
                thumbnailUrl: '/api/v1/koreader/plugin/catalog/books/13/thumbnail',
              }),
            ],
          },
        ],
      }),
    );
    expect(detail.seriesMembers).toEqual([
      { id: 10, title: 'Dune', seriesIndex: '1', readStatus: null },
      { id: 11, title: 'Dune Messiah', seriesIndex: '2', readStatus: 'read' },
    ]);
    expect(detail.files[0]).toEqual(expect.objectContaining({ sourceSizeBytes: 1234 }));
    expect(recommendationService.getSeriesBooks).toHaveBeenCalledWith(10, expect.objectContaining({ id: 7 }));
    expect(recommendationService.getAuthorBooks).toHaveBeenCalledWith(10, expect.objectContaining({ id: 7 }));
    expect(recommendationService.getRecommendations).toHaveBeenCalledWith(10, expect.objectContaining({ id: 7 }));
    expect(JSON.stringify(detail)).not.toContain('/books/dune.epub');
  });

  it('normalizes catalog extensions once for format, placeholders, basename stripping, and fallback names', async () => {
    const { service, bookService } = makeService({
      fileNamingPattern: '{originalFilename}.{extension}',
      seriesFileNamingPattern: '',
      standaloneFileNamingPattern: '',
    });
    bookService.getDetail.mockResolvedValueOnce(
      makeDetail({
        seriesId: null,
        seriesName: null,
        seriesIndex: null,
        files: [
          {
            id: 100,
            format: 'EPUB',
            role: 'primary',
            sizeBytes: 1234,
            absolutePath: '/books/dune.epub',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            filename: 'dune.epub',
            durationSeconds: null,
          },
          {
            id: 101,
            format: null,
            role: 'content',
            sizeBytes: 2345,
            absolutePath: '/books/notes.bin',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            filename: null,
            durationSeconds: null,
          },
        ],
      }),
    );

    const detail = await service.getBookDetail(makeUser(), 10, 'device-1');

    expect(detail.files).toEqual([
      expect.objectContaining({ format: 'epub', devicePath: 'dune.epub' }),
      expect.objectContaining({ format: 'bin', devicePath: 'Dune.bin' }),
    ]);
  });

  it('uses the device series pattern for books in a series', async () => {
    const { service } = makeService({
      fileNamingPattern: 'Default/{title}.{extension}',
      seriesFileNamingPattern: 'SeriesOverride/{series}/{title}.{extension}',
      standaloneFileNamingPattern: 'StandaloneOverride/{title}.{extension}',
    });

    const detail = await service.getBookDetail(makeUser(), 10, 'device-1');

    expect(detail.files[0]?.devicePath).toBe('SeriesOverride/Dune/Dune.epub');
  });

  it('uses the standalone pattern and falls back to the device default when a specialized override is blank', async () => {
    const organization = {
      fileNamingPattern: 'Default/{title}.{extension}',
      seriesFileNamingPattern: '',
      standaloneFileNamingPattern: 'StandaloneOverride/{title}.{extension}',
    };
    const { service, bookService } = makeService(organization);
    bookService.getDetail.mockResolvedValue(makeDetail({ seriesId: null, seriesName: null, seriesIndex: null }));

    const standalone = await service.getBookDetail(makeUser(), 10, 'device-1');
    expect(standalone.files[0]?.devicePath).toBe('StandaloneOverride/Dune.epub');

    organization.standaloneFileNamingPattern = '   ';
    const fallback = await service.getBookDetail(makeUser(), 10, 'device-1');
    expect(fallback.files[0]?.devicePath).toBe('Default/Dune.epub');
  });

  it('files a standalone book without an author under the default pattern by title alone', async () => {
    const { service, bookService } = makeService();
    bookService.getDetail.mockResolvedValue(makeDetail({ seriesId: null, seriesName: null, seriesIndex: null, authors: [] }));

    const detail = await service.getBookDetail(makeUser(), 10);

    expect(detail.files[0]?.devicePath).toBe('Standalone/Dune.epub');
  });

  it('streams thumbnails with access checks and etags', async () => {
    const { service, bookService } = makeService();
    const reply = makeReply();

    await service.streamThumbnail(makeUser(), 10, reply as never);

    expect(bookService.getThumbnailPath).toHaveBeenCalledWith(10, expect.objectContaining({ id: 1 }), { medium: 'ebook' });
    expect(reply.header).toHaveBeenCalledWith('ETag', '"5000"');
    expect(reply.type).toHaveBeenCalledWith('image/jpeg');
    expect(mockCreateReadStream).toHaveBeenCalledWith(join('/data', 'covers', '10', 'thumbnail.jpg'));

    const cachedReply = makeReply();
    await service.streamThumbnail(makeUser(), 10, cachedReply as never, '"5000"');
    expect(cachedReply.status).toHaveBeenCalledWith(304);
  });

  it('streams content files without LibraryDownload permission', async () => {
    const { service, bookService } = makeService();
    const reply = makeReply();

    await service.streamFile(makeUser({ permissions: [] }), 100, reply as never);

    expect(bookService.verifyFileAccess).toHaveBeenCalledWith(100, expect.objectContaining({ permissions: [] }));
    expect(reply.header).toHaveBeenCalledWith(
      'Content-Disposition',
      `attachment; filename="Dune - Frank Herbert.epub"; filename*=UTF-8''Dune%20-%20Frank%20Herbert.epub`,
    );
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 1234);
    expect(reply.type).toHaveBeenCalledWith('application/epub+zip');
    expect(mockCreateReadStream).toHaveBeenCalledWith('/path/to/library/dune.epub');
  });

  it('encodes non-ASCII content file download filenames for Content-Disposition', async () => {
    const { service, bookService } = makeService();
    const reply = makeReply();
    bookService.resolveDownloadFilename.mockResolvedValueOnce('Dune’s Café - Frank Herbert.epub');

    await service.streamFile(makeUser({ permissions: [] }), 100, reply as never);

    expect(reply.header).toHaveBeenCalledWith(
      'Content-Disposition',
      `attachment; filename="Dune_s Caf_ - Frank Herbert.epub"; filename*=UTF-8''Dune%E2%80%99s%20Caf%C3%A9%20-%20Frank%20Herbert.epub`,
    );
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 1234);
    expect(reply.type).toHaveBeenCalledWith('application/epub+zip');
    expect(mockCreateReadStream).toHaveBeenCalledWith('/path/to/library/dune.epub');
  });

  it('rejects non-content file downloads and missing thumbnails', async () => {
    const { service, bookService } = makeService();
    bookService.verifyFileAccess.mockResolvedValueOnce({
      id: 200,
      role: 'cover',
      bookId: 10,
      libraryId: 1,
      absolutePath: '/cover.jpg',
      format: 'jpg',
    });

    await expect(service.streamFile(makeUser(), 200, makeReply() as never)).rejects.toThrow(NotFoundException);

    mockStat.mockRejectedValueOnce(new Error('missing'));
    await expect(service.streamThumbnail(makeUser(), 10, makeReply() as never)).rejects.toThrow(NotFoundException);

    bookService.getThumbnailPath.mockResolvedValueOnce(null);
    await expect(service.streamThumbnail(makeUser(), 10, makeReply() as never)).rejects.toThrow(NotFoundException);
  });

  it('paginates author sections with a filter and navigation links', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.getDistinctAuthorsPage.mockResolvedValueOnce({ items: [makeAuthorRow()], hasNext: true, total: 61, buckets: [] });
    const user = makeUser({ id: 7 });

    const res = await service.getSectionEntries(user, 'authors', { page: 2, q: 'her' });

    expect(opdsBookService.getDistinctAuthorsPage).toHaveBeenCalledWith(
      7,
      { q: 'her', limit: 60, offset: 60, sort: 'name', filter: undefined },
      false,
      user.contentFilters,
    );
    expect(res.page).toBe(2);
    expect(res.hasNext).toBe(true);
    expect(res.nextUrl).toContain('sections/authors?page=3&q=her');
    expect(res.previousUrl).toContain('sections/authors?q=her');
    expect(res.query).toBe('her');
  });

  it('includes a series read-through summary on series-scoped pages', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.getBooksPage.mockResolvedValueOnce({ entries: [], total: 6 });
    opdsBookService.summarizeBooks.mockResolvedValueOnce({ total: 6, reading: 1, finished: 2, previews: [] });
    const user = makeUser({ id: 7 });

    const result = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { seriesId: 42, sort: 'series' }));

    expect(result.seriesSummary).toEqual({ total: 6, finished: 2, reading: 1 });
    expect(opdsBookService.getBooksPage).toHaveBeenNthCalledWith(1, 7, 'series_asc', 1, 20, { seriesId: 42 }, false, user.contentFilters);
    // The summary is counted, not paged, and asks for no preview rows.
    expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, { seriesId: 42 }, 0, false, user.contentFilters);
    expect(opdsBookService.getBooksPage).toHaveBeenCalledTimes(1);
  });

  it('keeps the series summary total on the page read-status filter while finished and reading span the series', async () => {
    const { service, opdsBookService } = makeService();
    opdsBookService.summarizeBooks.mockResolvedValue({ total: 10, reading: 3, finished: 4, previews: [] });
    const user = makeUser({ id: 7 });
    const page = (readStatus: string) =>
      service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { seriesId: 42, sort: 'series', readStatus }));

    await expect(page('reading')).resolves.toEqual(expect.objectContaining({ seriesSummary: { total: 3, finished: 4, reading: 3 } }));
    await expect(page('finished')).resolves.toEqual(expect.objectContaining({ seriesSummary: { total: 4, finished: 4, reading: 3 } }));
    await expect(page('unread')).resolves.toEqual(expect.objectContaining({ seriesSummary: { total: 3, finished: 4, reading: 3 } }));
    expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, { seriesId: 42 }, 0, false, user.contentFilters);
  });

  it('omits the series summary for non-series listings', async () => {
    const { service } = makeService();
    const result = await service.getBooksPage(makeUser({ id: 7 }), Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'title' }));
    expect(result.seriesSummary).toBeNull();
  });

  describe('list pages', () => {
    it('maps author rows with photo, counts, series, letter and preview covers merged with reading state', async () => {
      const { service, opdsBookService, bookReadService, userBookStatusService } = makeService();
      opdsBookService.getDistinctAuthorsPage.mockResolvedValueOnce({
        items: [
          makeAuthorRow({
            id: 134,
            name: 'J.K. Rowling',
            hasPhoto: true,
            letter: 'R',
            readingCount: 2,
            finishedCount: 1,
            seriesName: 'Harry Potter',
            previews: [makePreviewRow({ id: 10 }), makePreviewRow({ id: 11, hasCover: false, seriesIndex: null })],
          }),
        ],
        hasNext: false,
        total: 1,
        buckets: [{ key: 'R', index: 0 }],
      });
      const user = makeUser({ id: 7 });

      const res = await service.getSectionEntries(user, 'authors', { size: 12 });

      expect(res.items[0]).toEqual({
        id: 'J.K. Rowling',
        title: 'J.K. Rowling',
        section: 'authors',
        count: 2,
        booksHref: '/api/v1/koreader/plugin/catalog/books?sort=title&author=J.K.+Rowling',
        authorId: 134,
        hasPhoto: true,
        photoUrl: '/api/v1/koreader/plugin/catalog/authors/134/photo',
        readingCount: 2,
        finishedCount: 1,
        seriesName: 'Harry Potter',
        letter: 'R',
        previewBooks: [
          {
            id: 10,
            title: 'Dune',
            hasCover: true,
            thumbnailUrl: '/api/v1/koreader/plugin/catalog/books/10/thumbnail',
            seriesIndex: '1',
            progressPercentage: 47.4,
            readStatus: 'reading',
            lastReadAt: '2026-03-01T00:00:00.000Z',
            addedAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-02-01T00:00:00.000Z',
            coverVersion: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 11,
            title: 'Dune',
            hasCover: false,
            thumbnailUrl: null,
            seriesIndex: null,
            progressPercentage: null,
            readStatus: null,
            lastReadAt: null,
            addedAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-02-01T00:00:00.000Z',
            coverVersion: null,
          },
        ],
      });
      expect(res).toEqual(expect.objectContaining({ total: 1, size: 12, sort: 'name', filter: null, buckets: [{ key: 'R', index: 0 }] }));
      // Reading state for every preview on the page is fetched in one batch, not per author.
      expect(bookReadService.findProgressByBooks).toHaveBeenCalledTimes(1);
      expect(bookReadService.findProgressByBooks).toHaveBeenCalledWith(7, [10, 11]);
      expect(userBookStatusService.findByBookIds).toHaveBeenCalledWith(7, [10, 11]);
    });

    it('forwards size, sort and filter and keeps them on the paging links', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getDistinctAuthorsPage.mockResolvedValueOnce({ items: [makeAuthorRow()], hasNext: true, total: 30, buckets: [] });
      const user = makeUser({ id: 7 });

      const res = await service.getSectionEntries(user, 'authors', { page: 2, size: 12, sort: 'name_desc', filter: 'reading' });

      expect(opdsBookService.getDistinctAuthorsPage).toHaveBeenCalledWith(
        7,
        { q: undefined, limit: 12, offset: 12, sort: 'name_desc', filter: 'reading' },
        false,
        user.contentFilters,
      );
      expect(res.nextUrl).toBe('/api/v1/koreader/plugin/catalog/sections/authors?page=3&size=12&sort=name_desc&filter=reading');
      expect(res.previousUrl).toBe('/api/v1/koreader/plugin/catalog/sections/authors?size=12&sort=name_desc&filter=reading');
      expect(res).toEqual(expect.objectContaining({ size: 12, sort: 'name_desc', filter: 'reading', total: 30 }));
    });

    it('starts a section page at an offset and steps its links by offset', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getDistinctAuthorsPage.mockResolvedValueOnce({ items: [makeAuthorRow()], hasNext: true, total: 30, buckets: [] });
      const user = makeUser({ id: 7 });

      const res = await service.getSectionEntries(user, 'authors', { offset: 5, size: 12 });

      expect(opdsBookService.getDistinctAuthorsPage).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ limit: 12, offset: 5 }),
        false,
        user.contentFilters,
      );
      expect(res).toEqual(expect.objectContaining({ page: 1, offset: 5, hasPrevious: true, hasNext: true }));
      expect(res.nextUrl).toBe('/api/v1/koreader/plugin/catalog/sections/authors?offset=17&size=12');
      expect(res.previousUrl).toBe('/api/v1/koreader/plugin/catalog/sections/authors?offset=0&size=12');
    });

    it('keeps the legacy page size and links when no list parameter is sent', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getDistinctSeriesPage.mockResolvedValueOnce({ items: [makeSeriesRow()], hasNext: true, total: 61, buckets: [] });

      const res = await service.getSectionEntries(makeUser({ id: 7 }), 'series', { page: 1 });

      expect(opdsBookService.getDistinctSeriesPage).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ limit: 60, offset: 0, sort: 'name' }),
        false,
        expect.anything(),
      );
      expect(res.nextUrl).toBe('/api/v1/koreader/plugin/catalog/sections/series?page=2');
      expect(res.size).toBe(60);
    });

    it('sends no jump buckets for the book-count sort', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getDistinctAuthorsPage.mockResolvedValueOnce({ items: [], hasNext: false, total: 0, buckets: [{ key: 'A', index: 0 }] });

      const res = await service.getSectionEntries(makeUser({ id: 7 }), 'authors', { sort: 'books' });

      expect(res).not.toHaveProperty('buckets');
      expect(res.sort).toBe('books');
    });

    it('maps series rows with authors, member states, expected count and the first books as previews', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getDistinctSeriesPage.mockResolvedValueOnce({
        items: [
          makeSeriesRow({
            id: 31,
            name: 'Harry Potter',
            bookCount: 3,
            expectedCount: 7,
            letter: 'H',
            readingCount: 1,
            finishedCount: 1,
            authorNames: ['J.K. Rowling'],
            memberStates: ['finished', 'reading', 'unread'],
            previews: [makePreviewRow({ id: 10, seriesIndex: '1' })],
          }),
        ],
        hasNext: false,
        total: 1,
        buckets: [{ key: 'H', index: 0 }],
      });

      const res = await service.getSectionEntries(makeUser({ id: 7 }), 'series', { size: 12 });

      expect(res.items[0]).toEqual(
        expect.objectContaining({
          id: 'series:31',
          seriesId: 31,
          count: 3,
          authorNames: ['J.K. Rowling'],
          memberStates: ['finished', 'reading', 'unread'],
          readingCount: 1,
          finishedCount: 1,
          expectedCount: 7,
          letter: 'H',
          previewBooks: [expect.objectContaining({ id: 10, seriesIndex: '1', readStatus: 'reading' })],
        }),
      );
      expect(res.buckets).toEqual([{ key: 'H', index: 0 }]);
    });

    it('gives smart scopes a count, a reading count and a cover strip from their own scope', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.summarizeBooks.mockResolvedValueOnce({ total: 174, reading: 42, finished: 3, previews: [makePreviewRow({ id: 10 })] });
      const user = makeUser({ id: 7 });

      const res = await service.getSectionEntries(user, 'smart-scopes');

      expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, { smartScopeId: 3 }, 3, false, user.contentFilters);
      expect(res.items[0]).toEqual(
        expect.objectContaining({
          id: '3',
          count: 174,
          readingCount: 42,
          previewBooks: [expect.objectContaining({ id: 10, thumbnailUrl: '/api/v1/koreader/plugin/catalog/books/10/thumbnail' })],
        }),
      );
    });

    it('renders a shelf whose scope refuses the reader as a plain row instead of failing the list', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.summarizeBooks.mockRejectedValueOnce(new ForbiddenException('No access to this collection'));

      const res = await service.getSectionEntries(makeUser({ id: 7 }), 'collections');

      expect(res.items).toEqual([
        {
          id: '2',
          title: 'Favorites',
          section: 'collections',
          count: 99,
          booksHref: '/api/v1/koreader/plugin/catalog/books?sort=title&collectionId=2',
        },
      ]);
    });

    it('bounds shelf extras and falls back to a plain count past the cap', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getAccessibleLibraries.mockResolvedValueOnce(
        Array.from({ length: 52 }, (_, index) => ({ id: index + 1, name: `L${index + 1}`, bookCount: 0 })),
      );
      opdsBookService.countBooks.mockResolvedValue(5);

      const res = await service.getSectionEntries(makeUser({ id: 7 }), 'libraries');

      expect(opdsBookService.summarizeBooks).toHaveBeenCalledTimes(50);
      expect(opdsBookService.countBooks).toHaveBeenCalledTimes(2);
      expect(res.items[49]).toHaveProperty('previewBooks');
      expect(res.items[50]).toEqual({
        id: '51',
        title: 'L51',
        section: 'libraries',
        count: 5,
        booksHref: '/api/v1/koreader/plugin/catalog/books?sort=title&libraryId=51',
      });
    });
  });

  describe('books page extras', () => {
    it.each([
      ['title', undefined, 'title_asc'],
      ['title', 'desc', 'title_desc'],
      ['author', undefined, 'author_asc'],
      ['author', 'desc', 'author_desc'],
    ])('sends buckets for sort=%s order=%s when asked, numbered in the page order', async (sort, order, opdsSort) => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getBookJumpBuckets.mockResolvedValueOnce([
        { key: 'A', index: 0 },
        { key: 'B', index: 4 },
      ]);
      const user = makeUser({ id: 7 });

      const res = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort, order, buckets: true, libraryId: 1 }));

      expect(opdsBookService.getBookJumpBuckets).toHaveBeenCalledWith(7, opdsSort, { libraryId: 1 }, false, user.contentFilters);
      expect(res.buckets).toEqual([
        { key: 'A', index: 0 },
        { key: 'B', index: 4 },
      ]);
      expect(res.nextUrl ?? '').not.toContain('buckets');
    });

    it('computes no buckets without the flag or for a sort with no letter order', async () => {
      const { service, opdsBookService } = makeService();
      const user = makeUser({ id: 7 });

      const plain = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'title' }));
      const dated = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { sort: 'recently_added', buckets: true }));

      expect(opdsBookService.getBookJumpBuckets).not.toHaveBeenCalled();
      expect(plain).not.toHaveProperty('buckets');
      expect(dated).not.toHaveProperty('buckets');
    });

    it('adds the author summary on an author-filtered page, null when no visible author has the name', async () => {
      const { service, opdsBookService } = makeService();
      const user = makeUser({ id: 7 });
      opdsBookService.findVisibleAuthor.mockResolvedValueOnce({
        id: 134,
        name: 'J.K. Rowling',
        description: 'British author',
        birthYear: 1965,
        deathYear: null,
        hasPhoto: true,
      });

      const found = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { author: 'J.K. Rowling' }));
      const missing = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), { author: 'Nobody' }));
      const unfiltered = await service.getBooksPage(user, Object.assign(new KoreaderCatalogBooksQueryDto(), {}));

      expect(opdsBookService.findVisibleAuthor).toHaveBeenCalledWith(7, { name: 'J.K. Rowling' }, false, user.contentFilters);
      expect(found.authorSummary).toEqual({
        id: 134,
        name: 'J.K. Rowling',
        description: 'British author',
        birthYear: 1965,
        deathYear: null,
        hasPhoto: true,
        photoUrl: '/api/v1/koreader/plugin/catalog/authors/134/photo',
      });
      expect(missing.authorSummary).toBeNull();
      expect(unfiltered).not.toHaveProperty('authorSummary');
    });
  });

  describe('author photo', () => {
    it('streams the stored thumbnail of a visible author with an etag', async () => {
      const { service, opdsBookService, authorImageStorage } = makeService();
      opdsBookService.findVisibleAuthor.mockResolvedValueOnce({
        id: 134,
        name: 'J.K. Rowling',
        description: null,
        birthYear: null,
        deathYear: null,
        hasPhoto: true,
      });
      const reply = makeReply();
      const user = makeUser({ id: 7 });

      await service.streamAuthorPhoto(user, 134, reply as never);

      expect(opdsBookService.findVisibleAuthor).toHaveBeenCalledWith(7, { id: 134 }, false, user.contentFilters);
      expect(authorImageStorage.getThumbnailPath).toHaveBeenCalledWith(134);
      expect(reply.header).toHaveBeenCalledWith('ETag', '"5000"');
      expect(reply.type).toHaveBeenCalledWith('image/jpeg');
      expect(mockCreateReadStream).toHaveBeenCalledWith(join('/data', 'authors', '134', 'thumbnail.jpg'));
    });

    it('answers 304 when the etag still matches', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.findVisibleAuthor.mockResolvedValueOnce({
        id: 134,
        name: 'J.K. Rowling',
        description: null,
        birthYear: null,
        deathYear: null,
        hasPhoto: true,
      });
      const reply = makeReply();

      await service.streamAuthorPhoto(makeUser({ id: 7 }), 134, reply as never, '"5000"');

      expect(reply.status).toHaveBeenCalledWith(304);
      expect(mockCreateReadStream).not.toHaveBeenCalled();
    });

    it('is not found for an author the reader cannot reach, one without a photo, or a missing file', async () => {
      const { service, opdsBookService, authorImageStorage } = makeService();
      const user = makeUser({ id: 7 });

      opdsBookService.findVisibleAuthor.mockResolvedValueOnce(null);
      await expect(service.streamAuthorPhoto(user, 162, makeReply() as never)).rejects.toThrow(NotFoundException);
      expect(authorImageStorage.getThumbnailPath).not.toHaveBeenCalled();

      opdsBookService.findVisibleAuthor.mockResolvedValueOnce({
        id: 16,
        name: 'Ben Aaronovitch',
        description: null,
        birthYear: null,
        deathYear: null,
        hasPhoto: false,
      });
      await expect(service.streamAuthorPhoto(user, 16, makeReply() as never)).rejects.toThrow(NotFoundException);
      expect(authorImageStorage.getThumbnailPath).not.toHaveBeenCalled();

      opdsBookService.findVisibleAuthor.mockResolvedValueOnce({
        id: 134,
        name: 'J.K. Rowling',
        description: null,
        birthYear: null,
        deathYear: null,
        hasPhoto: true,
      });
      authorImageStorage.getThumbnailPath.mockResolvedValueOnce(null);
      await expect(service.streamAuthorPhoto(user, 134, makeReply() as never)).rejects.toThrow(NotFoundException);
    });
  });

  it('sets read status through ownership-checked services', async () => {
    const { service, bookService, userBookStatusService } = makeService();
    const user = makeUser({ id: 7 });

    const res = await service.setReadStatus(user, 10, 'reading');

    expect(bookService.verifyBookAccess).toHaveBeenCalledWith(10, user);
    expect(userBookStatusService.setManual).toHaveBeenCalledWith(7, 10, 'reading');
    expect(res).toEqual({ readStatus: 'reading' });
  });

  it('resets read status to unread over the same manual path', async () => {
    const { service, bookService, userBookStatusService } = makeService();
    const user = makeUser({ id: 7 });

    const res = await service.setReadStatus(user, 10, 'unread');

    expect(bookService.verifyBookAccess).toHaveBeenCalledWith(10, user);
    expect(userBookStatusService.setManual).toHaveBeenCalledWith(7, 10, 'unread');
    expect(res).toEqual({ readStatus: 'unread' });
  });

  it('sets and clears rating through the book service', async () => {
    const { service, bookService } = makeService();
    const user = makeUser({ id: 7 });

    const res = await service.setRating(user, 10, 4);
    expect(bookService.bulkSetRating).toHaveBeenCalledWith([10], 4, user);
    expect(res).toEqual({ rating: 4 });

    const cleared = await service.setRating(user, 10, null);
    expect(bookService.bulkSetRating).toHaveBeenLastCalledWith([10], null, user);
    expect(cleared).toEqual({ rating: null });
  });

  describe('bulk download manifest', () => {
    it('returns everything a bulk transfer needs and no internal path', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow()], hasNext: false });

      const result = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ deviceId: 'device-1' }));

      expect(result.manifestVersion).toBe('lib-v1');
      expect(result.restartRequired).toBe(false);
      expect(result.nextCursor).toBeNull();
      expect(result.items).toHaveLength(1);
      const [book] = result.items;
      expect(book.formats).toEqual(['epub']);
      const [file] = book.files;
      expect(file).toMatchObject({
        id: 100,
        format: 'epub',
        downloadVariant: 'original',
        sizeBytes: 1234,
        fileHash: 'abcdef0123456789',
        contentVersion: '2026-02-01T00:00:00.000Z',
        downloadUrl: '/api/v1/koreader/plugin/catalog/files/100/download',
      });
      expect(file.devicePath).not.toContain('/books/');
      expect(JSON.stringify(result)).not.toContain('absolutePath');
    });

    it('marks read-along EPUBs as derived and does not publish metadata for the original bytes', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({
        rows: [
          makeManifestRow({
            files: [
              {
                id: 100,
                format: 'epub',
                mediaOverlayAvailable: false,
                sizeBytes: 1234,
                fileHash: 'standard-hash',
                filename: 'dune.epub',
                contentVersion: new Date('2026-02-01T00:00:00.000Z'),
              },
              {
                id: 101,
                format: 'epub',
                mediaOverlayAvailable: true,
                sizeBytes: 9_999_999,
                fileHash: 'audio-archive-hash',
                filename: 'dune-read-along.epub',
                contentVersion: new Date('2026-02-02T00:00:00.000Z'),
              },
            ],
          }),
        ],
        hasNext: false,
      });

      const result = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery());

      expect(result.items[0]!.files).toEqual([
        expect.objectContaining({ id: 100, downloadVariant: 'original', sizeBytes: 1234, sourceSizeBytes: 1234, fileHash: 'standard-hash' }),
        expect.objectContaining({
          id: 101,
          downloadVariant: 'audioless_epub',
          sizeBytes: null,
          sourceSizeBytes: 9_999_999,
          fileHash: null,
          devicePath: 'Series/Dune/01.00 - Dune - Read Along.epub',
        }),
      ]);
    });

    it('keeps detail and manifest variants and collision-safe paths identical', async () => {
      const files = [
        {
          id: 100,
          format: 'epub',
          role: 'primary',
          sizeBytes: 1234,
          absolutePath: '/books/dune.epub',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          filename: 'dune.epub',
          durationSeconds: null,
          mediaOverlay: null,
        },
        {
          id: 101,
          format: 'epub',
          role: 'content',
          sizeBytes: 9_999_999,
          absolutePath: '/books/dune-read-along.epub',
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
          filename: 'dune-read-along.epub',
          durationSeconds: null,
          mediaOverlay: { available: true, durationSeconds: 100 },
        },
      ];
      const manifestFiles = files.map((file) => ({
        id: file.id,
        format: file.format,
        mediaOverlayAvailable: file.mediaOverlay?.available === true,
        sizeBytes: file.sizeBytes,
        fileHash: `${file.id}-hash`,
        filename: file.filename,
        contentVersion: file.createdAt,
      }));
      const { service, opdsBookService, bookService } = makeService();
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ files: manifestFiles })], hasNext: false });
      bookService.getDetail.mockResolvedValueOnce(makeDetail({ files }));

      const [manifest, detail] = await Promise.all([
        service.getBulkManifest(makeUser({ id: 7 }), makeQuery()),
        service.getBookDetail(makeUser({ id: 7 }), 10),
      ]);

      expect(detail.files.map(({ id, downloadVariant, sizeBytes, devicePath }) => ({ id, downloadVariant, sizeBytes, devicePath }))).toEqual(
        manifest.items[0]!.files.map(({ id, downloadVariant, sizeBytes, devicePath }) => ({ id, downloadVariant, sizeBytes, devicePath })),
      );
    });

    it('scopes the query to the requesting user and forwards the filter', async () => {
      const { service, opdsBookService } = makeService();
      const user = makeUser({ id: 7 });

      await service.getBulkManifest(user, makeQuery({ q: 'dune', readStatus: 'reading', size: 25 }));

      expect(opdsBookService.getBookManifestPage).toHaveBeenCalledWith(
        7,
        { filters: { q: 'dune', readStatus: 'reading' }, afterId: undefined, limit: 25 },
        false,
        user.contentFilters,
      );
    });

    it('pages through a cursor bound to the user, the filter and the snapshot', async () => {
      const { service, opdsBookService } = makeService();
      const user = makeUser({ id: 7 });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ id: 42 })], hasNext: true });

      const first = await service.getBulkManifest(user, makeQuery());
      expect(first.hasNext).toBe(true);
      expect(first.nextCursor).toEqual(expect.any(String));

      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [], hasNext: false });
      await service.getBulkManifest(user, makeQuery({ cursor: first.nextCursor! }));

      expect(opdsBookService.getBookManifestPage).toHaveBeenLastCalledWith(7, { filters: {}, afterId: 42, limit: 100 }, false, user.contentFilters);
    });

    it('refuses a cursor minted for another user or another filter', async () => {
      const { service, opdsBookService } = makeService();
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ id: 42 })], hasNext: true });

      const { nextCursor } = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ q: 'dune' }));

      await expect(service.getBulkManifest(makeUser({ id: 8 }), makeQuery({ q: 'dune', cursor: nextCursor! }))).rejects.toThrow(BadRequestException);
      await expect(service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ q: 'other', cursor: nextCursor! }))).rejects.toThrow(BadRequestException);
      await expect(service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ cursor: 'not-a-cursor' }))).rejects.toThrow(BadRequestException);
    });

    it('continues the cursor and surfaces the new version when the snapshot moves mid-run', async () => {
      const { service, opdsBookService, pluginService } = makeService();
      const user = makeUser({ id: 7 });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ id: 42 })], hasNext: true });
      const { nextCursor } = await service.getBulkManifest(user, makeQuery());

      pluginService.getLibraryVersion.mockResolvedValueOnce('lib-v2');
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ id: 43 })], hasNext: true });
      const second = await service.getBulkManifest(user, makeQuery({ cursor: nextCursor! }));

      expect(opdsBookService.getBookManifestPage).toHaveBeenLastCalledWith(7, { filters: {}, afterId: 42, limit: 100 }, false, user.contentFilters);
      expect(second.restartRequired).toBe(false);
      expect(second.manifestVersion).toBe('lib-v2');
      expect(second.items.map((item) => item.id)).toEqual([43]);

      // The run stays bound to the snapshot it started against, so the churn does not
      // reset enumeration on every following page either.
      pluginService.getLibraryVersion.mockResolvedValueOnce('lib-v3');
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [], hasNext: false });
      const third = await service.getBulkManifest(user, makeQuery({ cursor: second.nextCursor! }));

      expect(opdsBookService.getBookManifestPage).toHaveBeenLastCalledWith(7, { filters: {}, afterId: 43, limit: 100 }, false, user.contentFilters);
      expect(third.restartRequired).toBe(false);
      expect(third.manifestVersion).toBe('lib-v3');
    });

    it('signals a restart for a cursor minted under another cursor contract', async () => {
      const { service, opdsBookService } = makeService();
      const foreignCursor = Buffer.from(JSON.stringify({ v: 99, u: 7, k: 'whatever', m: 'lib-v1', a: 42 }), 'utf8').toString('base64url');

      const result = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ cursor: foreignCursor }));

      expect(result).toEqual({ items: [], hasNext: false, nextCursor: null, manifestVersion: 'lib-v1', restartRequired: true });
      expect(opdsBookService.getBookManifestPage).not.toHaveBeenCalled();
    });

    it('accepts an explicit bounded book-id list under the same contract', async () => {
      const { service, opdsBookService } = makeService();
      const user = makeUser({ id: 7 });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow()], hasNext: false });

      const result = await service.getBulkManifest(user, makeQuery({ ids: [10, 11] }));

      expect(opdsBookService.getBookManifestPage).toHaveBeenCalledWith(
        7,
        { filters: { ids: [10, 11] }, afterId: undefined, limit: 100 },
        false,
        user.contentFilters,
      );
      expect(result.items).toHaveLength(1);
    });

    it('resolves device paths from the requesting device pattern', async () => {
      const { service, opdsBookService } = makeService({
        fileNamingPattern: '{authors}/{title}',
        seriesFileNamingPattern: '{series}/{seriesIndex} - {title}',
        standaloneFileNamingPattern: '',
      });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow()], hasNext: false });

      const result = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ deviceId: 'device-1' }));

      expect(result.items[0]!.files[0]!.devicePath).toBe('Dune/01 - Dune.epub');
    });

    it('resolves the library token so each library keeps its own subtree on the device', async () => {
      const { service, opdsBookService } = makeService({
        fileNamingPattern: '{library:upper}/<{series}/>{title}',
        seriesFileNamingPattern: '',
        standaloneFileNamingPattern: '',
      });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({
        rows: [makeManifestRow(), makeManifestRow({ id: 11, libraryName: 'Comics', title: 'Sandman', seriesName: 'Sandman' })],
        hasNext: false,
      });

      const result = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ deviceId: 'device-1' }));

      expect(result.items[0]!.files[0]!.devicePath).toBe('MAIN/Dune/Dune.epub');
      expect(result.items[1]!.files[0]!.devicePath).toBe('COMICS/Sandman/Sandman.epub');
    });

    it('drops the library segment when the pattern makes it optional and the name is missing', async () => {
      const { service, opdsBookService } = makeService({
        fileNamingPattern: '<{library}/>{title}',
        seriesFileNamingPattern: '',
        standaloneFileNamingPattern: '',
      });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ libraryName: '' })], hasNext: false });

      const result = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ deviceId: 'device-1' }));

      expect(result.items[0]!.files[0]!.devicePath).toBe('Dune.epub');
    });
  });

  describe('series index device paths', () => {
    const seriesPattern = {
      fileNamingPattern: '',
      seriesFileNamingPattern: '{series}/<{seriesIndex} - >{title}',
      standaloneFileNamingPattern: '',
    };

    async function manifestDevicePath(seriesIndex: string | null, organization = seriesPattern) {
      const { service, opdsBookService } = makeService(organization);
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ seriesIndex })], hasNext: false });

      const result = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ deviceId: 'device-1' }));
      return result.items[0]!.files[0]!.devicePath;
    }

    async function detailDevicePath(seriesIndex: string | null, organization = seriesPattern) {
      const { service, bookService } = makeService(organization);
      bookService.getDetail.mockResolvedValue(makeDetail({ seriesIndex }));

      const detail = await service.getBookDetail(makeUser({ id: 7 }), 10, 'device-1');
      return detail.files[0]?.devicePath;
    }

    it.each<[string, string]>([
      ['1', 'Dune/01 - Dune.epub'],
      ['9', 'Dune/09 - Dune.epub'],
      ['10', 'Dune/10 - Dune.epub'],
      ['100', 'Dune/100 - Dune.epub'],
    ])('zero-pads a manifest series index of %s to two digits', async (seriesIndex, expected) => {
      await expect(manifestDevicePath(seriesIndex)).resolves.toBe(expected);
    });

    it.each<[string, string]>([
      ['1', 'Dune/01 - Dune.epub'],
      ['9', 'Dune/09 - Dune.epub'],
      ['10', 'Dune/10 - Dune.epub'],
      ['100', 'Dune/100 - Dune.epub'],
    ])('zero-pads a book detail series index of %s to two digits', async (seriesIndex, expected) => {
      await expect(detailDevicePath(seriesIndex)).resolves.toBe(expected);
    });

    it('uses the same indexed membership and work year for both manifest and detail paths', async () => {
      const metadata = {
        title: 'Men at Arms',
        seriesName: 'Discworld',
        seriesIndex: '15',
        seriesMemberships: [
          { seriesName: 'Discworld', seriesIndex: '15' },
          { seriesName: 'City Watch', seriesIndex: '2' },
        ],
        originalPublishedYear: 1993,
        publishedYear: 2013,
      };
      const { service, opdsBookService, bookService } = makeService({
        ...seriesPattern,
        seriesFileNamingPattern: '{series}/<{series[1]}/><{seriesIndex[1]} - >{title}< ({firstPublishedYear})>',
      });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow(metadata)], hasNext: false });
      bookService.getDetail.mockResolvedValue(makeDetail(metadata));

      const user = makeUser({ id: 7 });
      const manifest = await service.getBulkManifest(user, makeQuery({ deviceId: 'device-1' }));
      const detail = await service.getBookDetail(user, 10, 'device-1');
      const expected = 'Discworld/City Watch/02 - Men at Arms (1993).epub';
      expect(manifest.items[0]!.files[0]!.devicePath).toBe(expected);
      expect(detail.files[0]?.devicePath).toBe(expected);
    });

    it('uses the volume of an issue for both manifest and detail paths', async () => {
      const metadata = {
        title: 'Knightfall',
        seriesName: 'Batman',
        seriesIndex: '17',
        seriesMemberships: [{ seriesName: 'Batman', seriesIndex: '17', unit: 'issue' as const, volumeIndex: '2' }],
      };
      const { service, opdsBookService, bookService } = makeService({
        ...seriesPattern,
        seriesFileNamingPattern: '{series}/<Volume {volume}/>{seriesIndex} - {title}',
      });
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow(metadata)], hasNext: false });
      bookService.getDetail.mockResolvedValue(makeDetail(metadata));

      const user = makeUser({ id: 7 });
      const manifest = await service.getBulkManifest(user, makeQuery({ deviceId: 'device-1' }));
      const detail = await service.getBookDetail(user, 10, 'device-1');
      const expected = 'Batman/Volume 02/17 - Knightfall.epub';
      expect(manifest.items[0]!.files[0]!.devicePath).toBe(expected);
      expect(detail.files[0]?.devicePath).toBe(expected);
    });

    it('pads only the whole part of a fractional index', async () => {
      await expect(manifestDevicePath('5.10')).resolves.toBe('Dune/05.10 - Dune.epub');
      await expect(detailDevicePath('5.10')).resolves.toBe('Dune/05.10 - Dune.epub');
    });

    it('drops the optional index block instead of padding nothing when the book has no index', async () => {
      await expect(manifestDevicePath(null)).resolves.toBe('Dune/Dune.epub');
      await expect(detailDevicePath(null)).resolves.toBe('Dune/Dune.epub');
    });

    it.each<[string]>([['1'], ['7'], ['10'], ['5.10']])('resolves index %s to the same token the library rename path uses', async (seriesIndex) => {
      await expect(manifestDevicePath(seriesIndex)).resolves.toBe(`Dune/${formatSeriesIndex(seriesIndex)} - Dune.epub`);
    });

    it('keeps the manifest and the book detail agreeing on one path per file', async () => {
      const { service, opdsBookService, bookService } = makeService(seriesPattern);
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ seriesIndex: '3' })], hasNext: false });
      bookService.getDetail.mockResolvedValue(makeDetail({ seriesIndex: '3' }));

      const manifest = await service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ deviceId: 'device-1' }));
      const detail = await service.getBookDetail(makeUser({ id: 7 }), 10, 'device-1');

      expect(manifest.items[0]!.files[0]!.devicePath).toBe('Dune/03 - Dune.epub');
      expect(detail.files[0]?.devicePath).toBe(manifest.items[0]!.files[0]!.devicePath);
    });

    it.each<[string, string]>([
      ['1', 'Series/Dune/01.00 - Dune.epub'],
      ['10', 'Series/Dune/10.00 - Dune.epub'],
      ['1.5', 'Series/Dune/01.50 - Dune.epub'],
      ['5.10', 'Series/Dune/05.10 - Dune.epub'],
    ])('leaves the shipped fixed2 default unchanged for index %s', async (seriesIndex, expected) => {
      const defaultOrganization = {
        fileNamingPattern: DEFAULT_KOREADER_DEVICE_PATTERN,
        seriesFileNamingPattern: '',
        standaloneFileNamingPattern: '',
      };

      await expect(manifestDevicePath(seriesIndex, defaultOrganization)).resolves.toBe(expected);
      await expect(detailDevicePath(seriesIndex, defaultOrganization)).resolves.toBe(expected);
    });
  });

  describe('device paths for variant requests', () => {
    const organization = { fileNamingPattern: '{authors}/{title}', seriesFileNamingPattern: '', standaloneFileNamingPattern: '' };

    function detailFile(id: number, narrated: boolean, role = 'content') {
      return {
        id,
        format: 'epub',
        role,
        sizeBytes: 1234,
        absolutePath: `/books/dune-${id}.epub`,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        filename: `dune-${id}.epub`,
        durationSeconds: null,
        mediaOverlay: narrated ? { available: true, durationSeconds: 100 } : null,
      };
    }

    function manifestFile(id: number, narrated: boolean) {
      return {
        id,
        format: 'epub',
        mediaOverlayAvailable: narrated,
        sizeBytes: 1234,
        fileHash: `${id}-hash`,
        filename: `dune-${id}.epub`,
        contentVersion: new Date('2026-02-01T00:00:00.000Z'),
      };
    }

    async function devicePaths(
      variant: 'original' | 'audioless_epub' | undefined,
      files: { id: number; narrated: boolean; role?: string }[],
      overrides: Record<string, unknown> = {},
      deviceOrganization: typeof organization | null = organization,
    ) {
      const { service, opdsBookService, bookService } = makeService(deviceOrganization);
      const contentFiles = files.filter((file) => file.role !== 'supplement');
      opdsBookService.getBookManifestPage.mockResolvedValueOnce({
        rows: [makeManifestRow({ ...overrides, files: contentFiles.map((file) => manifestFile(file.id, file.narrated)) })],
        hasNext: false,
      });
      bookService.getDetail.mockResolvedValueOnce(
        makeDetail({ ...overrides, files: files.map((file) => detailFile(file.id, file.narrated, file.role)) }),
      );

      const [manifest, detail] = await Promise.all([
        service.getBulkManifest(makeUser({ id: 7 }), makeQuery({ deviceId: 'device-1', variant })),
        service.getBookDetail(makeUser({ id: 7 }), 10, 'device-1', variant),
      ]);
      const byId = (list: { id: number; devicePath: string }[]) => Object.fromEntries(list.map((file) => [file.id, file.devicePath]));
      const detailPaths = byId(detail.files);
      expect(byId(manifest.items[0]!.files)).toEqual(detailPaths);
      return detailPaths;
    }

    it.each(['original', 'audioless_epub'] as const)('keeps the configured name for a plain EPUB requested as %s', async (variant) => {
      await expect(devicePaths(variant, [{ id: 100, narrated: false }])).resolves.toEqual({ 100: 'Frank Herbert/Dune.epub' });
    });

    it('names a single-file book exactly as a request without a variant does', async () => {
      const legacy = await devicePaths(undefined, [{ id: 100, narrated: false }], {}, null);

      expect(legacy).toEqual({ 100: 'Series/Dune/01.00 - Dune.epub' });
      await expect(devicePaths('original', [{ id: 100, narrated: false }], {}, null)).resolves.toEqual(legacy);
      await expect(devicePaths('audioless_epub', [{ id: 100, narrated: false }], {}, null)).resolves.toEqual(legacy);
    });

    it('keeps the configured name for a narrated original and marks only its text-only copy', async () => {
      await expect(devicePaths('original', [{ id: 100, narrated: true }])).resolves.toEqual({ 100: 'Frank Herbert/Dune.epub' });
      await expect(devicePaths('audioless_epub', [{ id: 100, narrated: true }])).resolves.toEqual({
        100: 'Frank Herbert/Dune - Text Only.epub',
      });
    });

    it('keeps the configured name for the first same-format file and marks later ones by file id', async () => {
      const files = [
        { id: 101, narrated: true },
        { id: 100, narrated: false },
      ];

      await expect(devicePaths('original', files)).resolves.toEqual({
        100: 'Frank Herbert/Dune.epub',
        101: 'Frank Herbert/Dune [101].epub',
      });
      await expect(devicePaths('audioless_epub', files)).resolves.toEqual({
        100: 'Frank Herbert/Dune.epub',
        101: 'Frank Herbert/Dune - Text Only [101].epub',
      });
    });

    it('does not count a supplement of the same format as a sibling', async () => {
      await expect(
        devicePaths('original', [
          { id: 99, narrated: false, role: 'supplement' },
          { id: 100, narrated: false, role: 'primary' },
        ]),
      ).resolves.toEqual({ 100: 'Frank Herbert/Dune.epub' });
    });

    it('keeps a marked long name within the segment limit and distinct from the original', async () => {
      const overrides = { title: 'Long Title '.repeat(30).trim() };
      const original = (await devicePaths('original', [{ id: 100, narrated: true }], overrides))[100]!;
      const textOnly = (await devicePaths('audioless_epub', [{ id: 100, narrated: true }], overrides))[100]!;

      expect(textOnly).not.toBe(original);
      expect(textOnly.endsWith('.epub')).toBe(true);
      expect(Buffer.byteLength(textOnly.split('/').pop()!, 'utf8')).toBeLessThanOrEqual(255);
    });
  });

  describe('streamFile', () => {
    const readAlongFile = {
      id: 100,
      role: 'content',
      bookId: 10,
      libraryId: 1,
      absolutePath: '/books/dune.epub',
      format: 'epub',
      mediaOverlayAvailable: true,
    };

    function audiolessResult() {
      return {
        path: '/path/to/temp/download.epub',
        size: 4096,
        filename: 'Dune - KOReader.epub',
        bookId: 10,
        removedEntries: 4,
        sanitizedEntries: 0,
        koreaderHash: 'deadbeef',
        cleanup: vi.fn().mockResolvedValue(undefined),
      };
    }

    it('serves the audioless rebuild for a read-along EPUB', async () => {
      const { service, bookService } = makeService();
      bookService.verifyFileAccess.mockResolvedValueOnce(readAlongFile);
      bookService.createAudiolessEpubDownload.mockResolvedValueOnce(audiolessResult());
      mockCreateReadStream.mockReturnValueOnce({ once: vi.fn() } as never);
      const reply = makeReply();

      await service.streamFile(makeUser({ id: 7 }), 100, reply as never);

      expect(bookService.createAudiolessEpubDownload).toHaveBeenCalledWith(100, expect.objectContaining({ id: 7 }), { linkKoreaderHash: true });
      expect(mockCreateReadStream).toHaveBeenCalledWith('/path/to/temp/download.epub');
      expect(reply.header).toHaveBeenCalledWith('Content-Length', 4096);
      expect(reply.type).toHaveBeenCalledWith('application/epub+zip');
    });

    it('does not expose the original audio archive when the audioless rebuild fails', async () => {
      const { service, bookService } = makeService();
      bookService.verifyFileAccess.mockResolvedValueOnce(readAlongFile);
      bookService.createAudiolessEpubDownload.mockRejectedValueOnce(new Error('corrupt central directory'));
      const reply = makeReply();

      await expect(service.streamFile(makeUser({ id: 7 }), 100, reply as never)).rejects.toBeInstanceOf(InternalServerErrorException);

      expect(mockCreateReadStream).not.toHaveBeenCalledWith('/books/dune.epub');
      expect(reply.send).not.toHaveBeenCalled();
    });

    it('serves the stored file untouched when there is no media overlay', async () => {
      const { service, bookService } = makeService();
      const reply = makeReply();

      await service.streamFile(makeUser({ id: 7 }), 100, reply as never);

      expect(bookService.createAudiolessEpubDownload).not.toHaveBeenCalled();
      expect(mockCreateReadStream).toHaveBeenCalledWith('/path/to/library/dune.epub');
    });

    it('rejects a file that is not library content', async () => {
      const { service, bookService } = makeService();
      bookService.verifyFileAccess.mockResolvedValueOnce({ ...readAlongFile, role: 'sidecar' });

      await expect(service.streamFile(makeUser({ id: 7 }), 100, makeReply() as never)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

describe('KoreaderCatalogService for a reader hiding audiobook-only books', () => {
  const NARROWED = { excludeAudioOnly: true };

  function hiding() {
    return makeService(null, undefined, true);
  }

  function booksQuery(overrides: Record<string, unknown> = {}) {
    return Object.assign(new KoreaderCatalogBooksQueryDto(), overrides);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ size: 1234, mtimeMs: 5000 } as never);
  });

  it('reads the setting for the requesting reader and leaves a reader who sees them unnarrowed', async () => {
    const { service, opdsBookService, koreaderService } = makeService();
    const user = makeUser({ id: 7 });

    await service.getBooksPage(user, booksQuery({ q: 'dune' }));

    expect(koreaderService.hidesAudioOnlyBooks).toHaveBeenCalledWith(7);
    expect(opdsBookService.getBooksPage.mock.calls[0]![4]).toEqual({ q: 'dune' });
  });

  it('narrows book lists, search, jump buckets and the series summary', async () => {
    const { service, opdsBookService } = hiding();
    const user = makeUser({ id: 7 });

    await service.getBooksPage(user, booksQuery({ q: 'dune', seriesId: 42, sort: 'title', buckets: true }));

    const filters = { ...NARROWED, q: 'dune', seriesId: 42 };
    expect(opdsBookService.getBooksPage.mock.calls[0]![4]).toEqual(filters);
    expect(opdsBookService.getBookJumpBuckets).toHaveBeenCalledWith(7, 'title_asc', filters, false, user.contentFilters);
    expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, filters, 0, false, user.contentFilters);
  });

  it('narrows an explicit id list too, so a shelf of selected books never lists a hidden one', async () => {
    const { service, opdsBookService } = hiding();

    await service.getBooksPage(makeUser({ id: 7 }), booksQuery({ ids: [10, 11] }));

    expect(opdsBookService.getBooksPage.mock.calls[0]![4]).toEqual({ ...NARROWED, ids: [10, 11] });
  });

  it('narrows the bulk manifest without binding its cursor to the setting', async () => {
    const seeing = makeService();
    const narrowed = hiding();
    const user = makeUser({ id: 7 });
    seeing.opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [makeManifestRow({ id: 42 })], hasNext: true });

    const first = await seeing.service.getBulkManifest(user, makeQuery());
    narrowed.opdsBookService.getBookManifestPage.mockResolvedValueOnce({ rows: [], hasNext: false });
    const next = await narrowed.service.getBulkManifest(user, makeQuery({ cursor: first.nextCursor! }));

    expect(next.restartRequired).toBe(false);
    expect(narrowed.opdsBookService.getBookManifestPage).toHaveBeenLastCalledWith(
      7,
      { filters: NARROWED, afterId: 42, limit: 100 },
      false,
      user.contentFilters,
    );
  });

  it('narrows every dashboard book row but the reading history', async () => {
    const { service, opdsBookService, dashboardWidgetService } = hiding();
    const user = makeUser({ id: 7 });
    dashboardWidgetService.getFinishedThisYear.mockResolvedValue([{ bookId: 30, finishedOn: '2026-03-01' }]);
    dashboardWidgetService.getYearAgoCandidates.mockResolvedValue([
      { bookId: 31, seconds: 600, days: 2, endProgress: 40, firstDay: '2025-10-10', lastDay: '2025-10-12' },
    ]);

    await service.getDashboard(user);

    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(
      7,
      'last_read',
      1,
      5,
      { ...NARROWED, readStatus: 'reading' },
      false,
      user.contentFilters,
    );
    expect(opdsBookService.countBooks).toHaveBeenCalledWith(7, NARROWED, false, user.contentFilters);
    expect(opdsBookService.getRandomBooks).toHaveBeenCalledWith(7, 12, false, user.contentFilters, NARROWED);
    // The finished shelf and the year-ago card sit beside a reading goal that counts every book.
    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, expect.any(String), 1, 1, { ids: [30] }, false, user.contentFilters);
    expect(opdsBookService.getBooksPage).toHaveBeenCalledWith(7, expect.any(String), 1, 1, { ids: [31] }, false, user.contentFilters);
  });

  it('counts the browse badges over the books the lists show', async () => {
    const { service, opdsBookService, browseCountsService } = hiding();
    const user = makeUser({ id: 7 });
    opdsBookService.getAccessibleLibraryIds.mockResolvedValue([1, 2, 3]);
    opdsBookService.findAudioOnlyLibraryIds.mockResolvedValue([2]);
    opdsBookService.countVisibleAuthors.mockResolvedValue(40);
    opdsBookService.countVisibleSeries.mockResolvedValue(9);

    const dashboard = await service.getDashboard(user);

    expect(dashboard.browseCounts).toEqual(expect.objectContaining({ libraries: 2, authors: 40, series: 9 }));
    expect(browseCountsService.getCounts).not.toHaveBeenCalled();
    expect(opdsBookService.findAudioOnlyLibraryIds).toHaveBeenCalledWith([1, 2, 3]);
    expect(opdsBookService.countVisibleAuthors).toHaveBeenCalledWith(7, false, user.contentFilters, NARROWED);
    expect(opdsBookService.countVisibleSeries).toHaveBeenCalledWith(7, false, user.contentFilters, NARROWED);
    expect(opdsBookService.countBooks).toHaveBeenCalledWith(7, { ...NARROWED, readStatus: 'reading' }, false, user.contentFilters);
  });

  it('keeps the sidebar totals and every library for a reader who sees them', async () => {
    const { service, opdsBookService, browseCountsService } = makeService();
    const user = makeUser({ id: 7 });

    await service.getDashboard(user);
    await service.getSectionEntries(user, 'libraries');

    expect(browseCountsService.getCounts).toHaveBeenCalledWith(user);
    expect(opdsBookService.findAudioOnlyLibraryIds).not.toHaveBeenCalled();
    expect(opdsBookService.countVisibleAuthors).not.toHaveBeenCalled();
  });

  it('selects dashboard sections with the narrowing, so hidden books cannot crowd a row', async () => {
    const { service, opdsBookService, dashboardService } = hiding();
    const user = makeUser({ id: 7 });

    await service.getDashboardSection(user, { type: 'recently-added' });
    await service.getDashboardSection(user, { type: 'smart-scope', smartScopeId: 3 });
    await service.getDashboardSection(user, { type: 'random' });
    await service.getDiscover(user);

    expect(dashboardService.getScrollerBookIds).toHaveBeenCalledWith('recently-added', user, 12, NARROWED);
    expect(dashboardService.getSmartScopeBookIds).toHaveBeenCalledWith(3, user, 12, NARROWED);
    expect(opdsBookService.getRandomBooks).toHaveBeenCalledTimes(2);
    expect(opdsBookService.getRandomBooks).toHaveBeenNthCalledWith(2, 7, 12, false, user.contentFilters, NARROWED);
  });

  it('drops a library holding only audiobook-only books and narrows every shelf count', async () => {
    const { service, opdsBookService } = hiding();
    const user = makeUser({ id: 7 });
    opdsBookService.getAccessibleLibraries.mockResolvedValue([
      { id: 1, name: 'Main', bookCount: 99 },
      { id: 2, name: 'Audiobooks', bookCount: 4 },
    ]);
    opdsBookService.findAudioOnlyLibraryIds.mockResolvedValue([2]);

    const libraries = await service.getSectionEntries(user, 'libraries');
    await service.getSectionEntries(user, 'collections');
    await service.getSectionEntries(user, 'smart-scopes');

    expect(libraries.items.map((item) => item.title)).toEqual(['Main']);
    expect(opdsBookService.findAudioOnlyLibraryIds).toHaveBeenCalledWith([1, 2]);
    expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, { libraryId: 1, ...NARROWED }, 3, false, user.contentFilters);
    expect(opdsBookService.summarizeBooks).not.toHaveBeenCalledWith(7, expect.objectContaining({ libraryId: 2 }), 3, false, user.contentFilters);
    expect(opdsBookService.getUserCollections).toHaveBeenCalledWith(7, false, user.contentFilters, NARROWED);
    expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, { collectionId: 2, ...NARROWED }, 3, false, user.contentFilters);
    expect(opdsBookService.summarizeBooks).toHaveBeenCalledWith(7, { smartScopeId: 3, ...NARROWED }, 3, false, user.contentFilters);
  });

  it('narrows the author and series lists', async () => {
    const { service, opdsBookService } = hiding();
    const user = makeUser({ id: 7 });

    await service.getSectionEntries(user, 'authors', { q: 'her' });
    await service.getSectionEntries(user, 'series');

    expect(opdsBookService.getDistinctAuthorsPage).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ q: 'her', ...NARROWED }),
      false,
      user.contentFilters,
    );
    expect(opdsBookService.getDistinctSeriesPage).toHaveBeenCalledWith(7, expect.objectContaining(NARROWED), false, user.contentFilters);
  });

  it('leaves audiobook-only books out of related rows but keeps the open book in its series strip', async () => {
    const { service, opdsBookService } = hiding();
    opdsBookService.findAudioOnlyBookIds.mockResolvedValue(new Set([10, 11, 13]));

    const detail = await service.getBookDetail(makeUser({ id: 7 }), 10);

    expect(opdsBookService.findAudioOnlyBookIds).toHaveBeenCalledWith([10, 11, 10, 12, 11, 13]);
    expect(detail.seriesMembers.map((member) => member.id)).toEqual([10]);
    expect(detail.relatedSections).toEqual([expect.objectContaining({ id: 'author', books: [expect.objectContaining({ id: 12 })] })]);
  });

  it('looks up no related books for a reader who sees them', async () => {
    const { service, opdsBookService } = makeService();

    const detail = await service.getBookDetail(makeUser({ id: 7 }), 10);

    expect(opdsBookService.findAudioOnlyBookIds).not.toHaveBeenCalled();
    expect(detail.seriesMembers.map((member) => member.id)).toEqual([10, 11]);
  });
});
