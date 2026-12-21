import { Module } from '@nestjs/common';
import { BookModule } from '../book/book.module';
import { CollectionModule } from '../collection/collection.module';
import { CoverModule } from '../cover/cover.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { LibraryModule } from '../library/library.module';
import { MetadataFetchModule } from '../metadata-fetch/metadata-fetch.module';
import { AppSettingsModule } from '../app-settings/app-settings.module';
import { SmartScopeModule } from '../smart-scope/smart-scope.module';
import { DiscoveryConfigController } from './discovery-config.controller';
import { DiscoverController } from './discover.controller';
import { DiscoverRepository } from './discover.repository';
import { DiscoverService } from './discover.service';

@Module({
  imports: [BookModule, CollectionModule, CoverModule, DashboardModule, LibraryModule, MetadataFetchModule, AppSettingsModule, SmartScopeModule],
  controllers: [DiscoverController, DiscoveryConfigController],
  providers: [DiscoverRepository, DiscoverService],
})
export class DiscoverModule {}
