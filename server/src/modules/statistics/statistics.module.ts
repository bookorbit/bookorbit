import { Module } from '@nestjs/common';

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
export class StatisticsModule {}
