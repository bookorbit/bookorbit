import { Module, type OnModuleInit } from '@nestjs/common';

import { BookListingRegistry } from '../book/book-listing.registry';
import { BookModule } from '../book/book.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { SeriesModule } from '../series/series.module';
import { LibraryStatsRepository } from './library-stats.repository';
import { LibraryStatsService } from './library-stats.service';
import { StatisticsBooksService } from './statistics-books.service';
import { StatisticsController } from './statistics.controller';
import { StatisticsRepository } from './statistics.repository';
import { StatisticsService } from './statistics.service';

@Module({
  imports: [BookModule, BookCoverStoreModule, SeriesModule],
  controllers: [StatisticsController],
  providers: [StatisticsService, StatisticsRepository, LibraryStatsService, LibraryStatsRepository, StatisticsBooksService],
})
export class StatisticsModule implements OnModuleInit {
  constructor(
    private readonly listings: BookListingRegistry,
    private readonly statisticsBooks: StatisticsBooksService,
  ) {}

  onModuleInit(): void {
    this.listings.register('statistics', (scope, user, query) => this.statisticsBooks.resolveListing(user, scope, query));
  }
}
