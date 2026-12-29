import { Module, type OnModuleInit } from '@nestjs/common';

import { BookListingRegistry } from '../book/book-listing.registry';
import { BookModule } from '../book/book.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { LibraryModule } from '../library/library.module';
import { GenresController, TagsController } from './taxonomy.controller';
import { TaxonomyRepository } from './taxonomy.repository';
import { TaxonomyService } from './taxonomy.service';

@Module({
  imports: [BookModule, BookCoverStoreModule, LibraryModule],
  controllers: [GenresController, TagsController],
  providers: [TaxonomyService, TaxonomyRepository],
  exports: [TaxonomyService],
})
export class TaxonomyModule implements OnModuleInit {
  constructor(
    private readonly listings: BookListingRegistry,
    private readonly taxonomy: TaxonomyService,
  ) {}

  onModuleInit(): void {
    this.listings.register('genre', ({ id, libraryId }, user, query) => this.taxonomy.resolveListing('genre', id, user, query, libraryId));
    this.listings.register('tag', ({ id, libraryId }, user, query) => this.taxonomy.resolveListing('tag', id, user, query, libraryId));
  }
}
