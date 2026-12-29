import { Module, type OnModuleInit } from '@nestjs/common';

import { AppAttestModule } from '../app-attest/app-attest.module';
import { BookListingRegistry } from '../book/book-listing.registry';
import { BookModule } from '../book/book.module';
import { LibraryModule } from '../library/library.module';
import { SmartScopeController } from './smart-scope.controller';
import { SmartScopeRepository } from './smart-scope.repository';
import { SmartScopeService } from './smart-scope.service';

@Module({
  imports: [AppAttestModule, BookModule, LibraryModule],
  controllers: [SmartScopeController],
  providers: [SmartScopeService, SmartScopeRepository],
  exports: [SmartScopeService],
})
export class SmartScopeModule implements OnModuleInit {
  constructor(
    private readonly listings: BookListingRegistry,
    private readonly smartScopes: SmartScopeService,
  ) {}

  onModuleInit(): void {
    this.listings.register('smartScope', ({ id }, user, query) => this.smartScopes.resolveListing(id, user, query));
  }
}
