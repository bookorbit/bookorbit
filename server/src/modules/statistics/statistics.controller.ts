import { Body, Controller, Get, Post, Query, UseInterceptors } from '@nestjs/common';

import {
  LIBRARY_STATS_ROUTES,
  STATISTICS_BOOKS_JUMP_BUCKETS_ROUTE,
  STATISTICS_BOOKS_QUERY_ROUTE,
  type BookQuery,
  type JumpBucketsQuery,
} from '@bookorbit/types';

import { KeyReadSafe } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequestAbortInterceptor } from '../../common/interceptors/request-abort.interceptor';
import type { RequestUser } from '../../common/types/request-user';
import { BookQueryPipe, JumpBucketsQueryPipe } from '../book/pipes/book-query.pipe';
import { StatisticsBooksScopeDto } from './dto/statistics-books-scope.dto';
import { StatisticsFilterQueryDto } from './dto/statistics-filter-query.dto';
import { LibraryStatsService } from './library-stats.service';
import { StatisticsBooksService } from './statistics-books.service';
import { StatisticsService } from './statistics.service';

@Controller('statistics')
export class StatisticsController {
  constructor(
    private readonly statisticsService: StatisticsService,
    private readonly libraryStats: LibraryStatsService,
    private readonly statisticsBooks: StatisticsBooksService,
  ) {}

  @Get('metadata-score-distribution')
  getMetadataScoreDistribution(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.statisticsService.getMetadataScoreDistribution(user, query);
  }

  @Get('genre-distribution')
  getGenreDistribution(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.statisticsService.getGenreDistribution(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.overview)
  getLibraryOverview(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getOverview(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.health)
  getLibraryHealth(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getHealth(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.formats)
  getLibraryFormats(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getFormats(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.storage)
  getLibraryStorage(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getStorage(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.genres)
  getLibraryGenres(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getGenres(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.series)
  getLibrarySeries(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getSeries(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.published)
  getLibraryPublished(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getPublished(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.length)
  getLibraryLength(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getLength(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.languages)
  getLibraryLanguages(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getLanguages(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.narrators)
  getLibraryNarrators(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getNarrators(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.read)
  getLibraryRead(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getRead(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.authors)
  getLibraryAuthors(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getAuthors(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.publishers)
  getLibraryPublishers(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getPublishers(user, query);
  }

  @Get(LIBRARY_STATS_ROUTES.growth)
  getLibraryGrowth(@CurrentUser() user: RequestUser, @Query() query: StatisticsFilterQueryDto) {
    return this.libraryStats.getGrowth(user, query);
  }

  @Post(STATISTICS_BOOKS_QUERY_ROUTE)
  @UseInterceptors(RequestAbortInterceptor)
  @KeyReadSafe()
  queryLensBooks(@CurrentUser() user: RequestUser, @Query() scope: StatisticsBooksScopeDto, @Body(BookQueryPipe) query: BookQuery) {
    return this.statisticsBooks.queryBooks(user, scope, query);
  }

  @Post(STATISTICS_BOOKS_JUMP_BUCKETS_ROUTE)
  @KeyReadSafe()
  queryLensJumpBuckets(
    @CurrentUser() user: RequestUser,
    @Query() scope: StatisticsBooksScopeDto,
    @Body(JumpBucketsQueryPipe) query: JumpBucketsQuery,
  ) {
    return this.statisticsBooks.queryJumpBuckets(user, scope, query);
  }
}
