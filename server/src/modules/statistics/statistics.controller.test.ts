import { STATISTICS_BOOKS_JUMP_BUCKETS_ROUTE, STATISTICS_BOOKS_QUERY_ROUTE, LIBRARY_STATS_ROUTES } from '@bookorbit/types';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';

import { StatisticsController } from './statistics.controller';

describe('StatisticsController', () => {
  const statisticsService = { getGenreDistribution: vi.fn(), getMetadataScoreDistribution: vi.fn() };
  const libraryStats = {
    getOverview: vi.fn(),
    getHealth: vi.fn(),
    getFormats: vi.fn(),
    getStorage: vi.fn(),
    getGenres: vi.fn(),
    getSeries: vi.fn(),
    getPublished: vi.fn(),
    getLength: vi.fn(),
    getLanguages: vi.fn(),
    getNarrators: vi.fn(),
    getRead: vi.fn(),
    getAuthors: vi.fn(),
    getPublishers: vi.fn(),
    getGrowth: vi.fn(),
  };
  const statisticsBooks = { queryBooks: vi.fn(), queryJumpBuckets: vi.fn() };

  const controller = new StatisticsController(statisticsService as never, libraryStats as never, statisticsBooks as never);
  const user = { id: 10 } as never;
  const query = { libraryIds: [1, 2] } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    for (const fn of [...Object.values(statisticsService), ...Object.values(libraryStats), ...Object.values(statisticsBooks)]) {
      fn.mockResolvedValue({ ok: true });
    }
  });

  it('keeps the two routes outside the Library Stats cards', async () => {
    await controller.getGenreDistribution(user, query);
    await controller.getMetadataScoreDistribution(user, query);

    expect(statisticsService.getGenreDistribution).toHaveBeenCalledWith(user, query);
    expect(statisticsService.getMetadataScoreDistribution).toHaveBeenCalledWith(user, query);
    expect(Reflect.getMetadata(PATH_METADATA, StatisticsController.prototype.getGenreDistribution)).toBe('genre-distribution');
  });

  it('serves every card at the route the contract names, forwarding user and libraries', async () => {
    const cards: Array<[keyof typeof LIBRARY_STATS_ROUTES, keyof StatisticsController, keyof typeof libraryStats]> = [
      ['overview', 'getLibraryOverview', 'getOverview'],
      ['health', 'getLibraryHealth', 'getHealth'],
      ['formats', 'getLibraryFormats', 'getFormats'],
      ['storage', 'getLibraryStorage', 'getStorage'],
      ['genres', 'getLibraryGenres', 'getGenres'],
      ['series', 'getLibrarySeries', 'getSeries'],
      ['published', 'getLibraryPublished', 'getPublished'],
      ['length', 'getLibraryLength', 'getLength'],
      ['languages', 'getLibraryLanguages', 'getLanguages'],
      ['narrators', 'getLibraryNarrators', 'getNarrators'],
      ['read', 'getLibraryRead', 'getRead'],
      ['authors', 'getLibraryAuthors', 'getAuthors'],
      ['publishers', 'getLibraryPublishers', 'getPublishers'],
      ['growth', 'getLibraryGrowth', 'getGrowth'],
    ];
    expect(cards.map(([card]) => card).sort()).toEqual(Object.keys(LIBRARY_STATS_ROUTES).sort());

    for (const [card, method, serviceMethod] of cards) {
      const handler = StatisticsController.prototype[method] as (u: unknown, q: unknown) => Promise<unknown>;
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(LIBRARY_STATS_ROUTES[card]);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
      await handler.call(controller, user, query);
      expect(libraryStats[serviceMethod]).toHaveBeenCalledWith(user, query);
    }
  });

  it('serves the lens lists as POSTs at the contract routes', async () => {
    const scope = { lens: 'missing:isbn', libraryIds: [1] } as never;
    const body = { sort: [], pagination: { page: 0, size: 50 } } as never;

    await controller.queryLensBooks(user, scope, body);
    await controller.queryLensJumpBuckets(user, scope, body);

    expect(statisticsBooks.queryBooks).toHaveBeenCalledWith(user, scope, body);
    expect(statisticsBooks.queryJumpBuckets).toHaveBeenCalledWith(user, scope, body);
    expect(Reflect.getMetadata(PATH_METADATA, StatisticsController.prototype.queryLensBooks)).toBe(STATISTICS_BOOKS_QUERY_ROUTE);
    expect(Reflect.getMetadata(METHOD_METADATA, StatisticsController.prototype.queryLensBooks)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, StatisticsController.prototype.queryLensJumpBuckets)).toBe(STATISTICS_BOOKS_JUMP_BUCKETS_ROUTE);
  });
});
