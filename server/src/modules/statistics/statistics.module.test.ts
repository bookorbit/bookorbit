import 'reflect-metadata';

import { MODULE_METADATA } from '@nestjs/common/constants';

import { BookModule } from '../book/book.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { SeriesModule } from '../series/series.module';
import { LibraryStatsRepository } from './library-stats.repository';
import { LibraryStatsService } from './library-stats.service';
import { StatisticsBooksService } from './statistics-books.service';
import { StatisticsController } from './statistics.controller';
import { StatisticsModule } from './statistics.module';
import { StatisticsRepository } from './statistics.repository';
import { StatisticsService } from './statistics.service';

describe('StatisticsModule', () => {
  it('registers controller, providers and the modules it reads books and series through', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, StatisticsModule)).toEqual([StatisticsController]);
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, StatisticsModule)).toEqual([
      StatisticsService,
      StatisticsRepository,
      LibraryStatsService,
      LibraryStatsRepository,
      StatisticsBooksService,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, StatisticsModule)).toEqual([BookModule, BookCoverStoreModule, SeriesModule]);
  });
});
