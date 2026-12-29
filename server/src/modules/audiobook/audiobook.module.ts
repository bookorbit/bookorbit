import { Module } from '@nestjs/common';

import { AchievementModule } from '../achievement/achievement.module';
import { AudiobookChaptersModule } from '../audiobook-chapters/audiobook-chapters.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { BookModule } from '../book/book.module';
import { AudiobookUpNextController } from './audiobook-up-next.controller';
import { AudiobookUpNextRepository } from './audiobook-up-next.repository';
import { AudiobookUpNextService } from './audiobook-up-next.service';
import { AudiobookController } from './audiobook.controller';
import { AudiobookRepository } from './audiobook.repository';
import { AudiobookService } from './audiobook.service';

@Module({
  imports: [AchievementModule, AudiobookChaptersModule, BookCoverStoreModule, BookModule],
  controllers: [AudiobookUpNextController, AudiobookController],
  providers: [AudiobookRepository, AudiobookService, AudiobookUpNextRepository, AudiobookUpNextService],
})
export class AudiobookModule {}
