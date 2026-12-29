import { Module, type OnModuleInit } from '@nestjs/common';

import { BookListingRegistry } from '../book/book-listing.registry';
import { BookModule } from '../book/book.module';
import { LibraryModule } from '../library/library.module';
import { AchievementModule } from '../achievement/achievement.module';
import { CollectionController } from './collection.controller';
import { CollectionRepository } from './collection.repository';
import { CollectionService } from './collection.service';

@Module({
  imports: [BookModule, LibraryModule, AchievementModule],
  controllers: [CollectionController],
  providers: [CollectionService, CollectionRepository],
  exports: [CollectionService],
})
export class CollectionModule implements OnModuleInit {
  constructor(
    private readonly listings: BookListingRegistry,
    private readonly collections: CollectionService,
  ) {}

  onModuleInit(): void {
    this.listings.register('collection', ({ id }, user, query) => this.collections.resolveListing(id, user, query));
  }
}
