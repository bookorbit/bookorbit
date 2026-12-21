import { Module } from '@nestjs/common';

import { BookModule } from '../book/book.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { LibraryModule } from '../library/library.module';
import { MetadataModule } from '../metadata/metadata.module';
import { UserPreferencesModule } from '../user-preferences/user-preferences.module';
import { MagazineRepository } from './magazine.repository';
import { MagazineService } from './magazine.service';
import { SeriesController } from './series.controller';
import { SeriesRepository } from './series.repository';
import { SeriesService } from './series.service';

@Module({
  imports: [BookModule, BookCoverStoreModule, LibraryModule, MetadataModule, UserPreferencesModule],
  controllers: [SeriesController],
  providers: [SeriesService, SeriesRepository, MagazineService, MagazineRepository],
  exports: [SeriesService],
})
export class SeriesModule {}
