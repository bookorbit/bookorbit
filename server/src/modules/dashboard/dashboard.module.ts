import { ReadingAttemptEventsModule } from '../user-book-status/reading-attempt-events.module';
import { Module } from '@nestjs/common';

import { AppAttestModule } from '../app-attest/app-attest.module';
import { AuthorsModule } from '../authors/authors.module';
import { BookModule } from '../book/book.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { BookRequestModule } from '../book-request/book-request.module';
import { CollectionModule } from '../collection/collection.module';
import { PositionConverterModule } from '../position-converter/position-converter.module';
import { EpubModule } from '../reader/epub/epub.module';
import { ReadingHelpModule } from '../reading-help/reading-help.module';
import { SeriesModule } from '../series/series.module';
import { SmartScopeModule } from '../smart-scope/smart-scope.module';
import { LibraryModule } from '../library/library.module';
import { UserStatisticsModule } from '../user-statistics/user-statistics.module';
import { DashboardBookWidgetRepository } from './dashboard-book-widget.repository';
import { DashboardBookWidgetService } from './dashboard-book-widget.service';
import { DashboardIncomingService } from './dashboard-incoming.service';
import { DashboardRecapService } from './dashboard-recap.service';
import { DashboardStartService } from './dashboard-start.service';
import { DashboardWidgetBatchService } from './dashboard-widget-batch.service';
import { DashboardController } from './dashboard.controller';
import { DashboardRepository } from './dashboard.repository';
import { DashboardService } from './dashboard.service';
import { DashboardWidgetRepository } from './dashboard-widget.repository';
import { DashboardWidgetService } from './dashboard-widget.service';

@Module({
  imports: [
    AppAttestModule,
    AuthorsModule,
    BookModule,
    BookCoverStoreModule,
    BookRequestModule,
    CollectionModule,
    EpubModule,
    LibraryModule,
    PositionConverterModule,
    ReadingAttemptEventsModule,
    ReadingHelpModule,
    SeriesModule,
    SmartScopeModule,
    UserStatisticsModule,
  ],
  controllers: [DashboardController],
  providers: [
    DashboardService,
    DashboardRepository,
    DashboardWidgetService,
    DashboardWidgetRepository,
    DashboardBookWidgetService,
    DashboardBookWidgetRepository,
    DashboardRecapService,
    DashboardIncomingService,
    DashboardStartService,
    DashboardWidgetBatchService,
  ],
  exports: [DashboardService, DashboardWidgetService],
})
export class DashboardModule {}
