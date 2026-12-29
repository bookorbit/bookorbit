import { Module } from '@nestjs/common';

import { CommonModule } from '../../common/common.module';
import { BookCoverEventsService } from './book-cover-events.service';
import { BookCoverStoreRepository } from './book-cover-store.repository';
import { BookCoverStore } from './book-cover-store.service';

@Module({
  imports: [CommonModule],
  providers: [BookCoverStoreRepository, BookCoverEventsService, BookCoverStore],
  exports: [BookCoverStoreRepository, BookCoverEventsService, BookCoverStore],
})
export class BookCoverStoreModule {}
