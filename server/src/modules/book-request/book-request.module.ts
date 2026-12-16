import { PathModule } from '../path/path.module';
import { Module, forwardRef } from '@nestjs/common';
import { SetupOverviewModule } from '../setup-overview/setup-overview.module';

import { AppSettingsModule } from '../app-settings/app-settings.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { BookDockModule } from '../book-dock/book-dock.module';
import { JobsModule } from '../jobs/jobs.module';
import { LibraryModule } from '../library/library.module';
import { NotificationModule } from '../notification/notification.module';
import { UploadModule } from '../upload/upload.module';
import { UserModule } from '../user/user.module';
import { BookRequestAdminController } from './book-request-admin.controller';
import { BookRequestAutomationController } from './book-request-automation.controller';
import { BookRequestAttributionService } from './book-request-attribution.service';
import { BookRequestController } from './book-request.controller';
import { BookRequestSelfFulfilController } from './book-request-self-fulfil.controller';
import { BookRequestDedupeService } from './book-request-dedupe.service';
import { BookRequestEventsService } from './book-request-events.service';
import { BookRequestGateway } from './book-request.gateway';
import { BookRequestNotifier } from './book-request-notifier.service';
import { BookRequestRepository } from './book-request.repository';
import { BookRequesterBackfillService } from './book-requester-backfill.service';
import { RequesterFilterController } from './requester-filter.controller';
import { RequesterFilterService } from './requester-filter.service';
import { BookRequestService } from './book-request.service';
import { BookRequestSetupFlow } from './book-request.setup-flow';
import { RequestCredentialService } from './request-credential.service';
import { RequestDownloadJobRepository } from './request-download-job.repository';
import { RequestDownloadJobSource } from './request-download-job-source';
import { DOWNLOAD_CLIENT_ADAPTERS } from './download-clients/download-client-adapter';
import { DownloadClientConfigService } from './download-clients/download-client-config.service';
import { DownloadClientReconciliationService } from './download-clients/download-client-reconciliation.service';
import { DownloadClientController } from './download-clients/download-client.controller';
import { DownloadClientRegistry } from './download-clients/download-client-registry';
import { DownloadClientRepository } from './download-clients/download-client.repository';
import { PathMappingService } from './download-clients/path-mapping.service';
import { QbittorrentAdapter } from './download-clients/adapters/qbittorrent.adapter';
import { TransmissionAdapter } from './download-clients/adapters/transmission.adapter';
import { DelugeAdapter } from './download-clients/adapters/deluge.adapter';
import { RtorrentAdapter } from './download-clients/adapters/rtorrent.adapter';
import { DownloadContentRemovalService } from './download-clients/download-content-removal.service';
import { NzbgetAdapter } from './download-clients/adapters/nzbget.adapter';
import { SabnzbdAdapter } from './download-clients/adapters/sabnzbd.adapter';
import { TorboxAdapter } from './download-clients/adapters/torbox.adapter';
import { TorboxApiClient } from './download-clients/adapters/torbox.api';
import { INDEXER_ADAPTERS } from './indexers/indexer-adapter';
import { IndexerConfigService } from './indexers/indexer-config.service';
import { IndexerController } from './indexers/indexer.controller';
import { IndexerManagerController } from './indexers/indexer-manager.controller';
import { IndexerManagerRepository } from './indexers/indexer-manager.repository';
import { IndexerManagerService } from './indexers/indexer-manager.service';
import { ProwlarrClient } from './indexers/prowlarr.client';
import { IndexerCredentialStore } from './indexers/indexer-credential-store';
import { IndexerKeepaliveService } from './indexers/indexer-keepalive.service';
import { IndexerOperationLock } from './indexers/indexer-operation-lock';
import { IndexerRegistry } from './indexers/indexer-registry';
import { PluginLoaderService } from './indexers/plugins/plugin-loader.service';
import { PluginInstallService } from './indexers/plugins/plugin-install.service';
import { PluginUpdateService } from './indexers/plugins/plugin-update.service';
import { IndexerRepository } from './indexers/indexer.repository';
import { IndexerSearchService } from './indexers/indexer-search.service';
import { ReleaseCoverService } from './indexers/release-cover.service';
import { TorznabAdapter } from './indexers/adapters/torznab.adapter';
import { NewznabAdapter } from './indexers/adapters/newznab.adapter';
import { BookRequestDownloadRepository } from './fulfillment/book-request-download.repository';
import { DirectDownloadService } from './fulfillment/direct-download.service';
import { DownloadMonitorService } from './fulfillment/download-monitor.service';
import { DownloadRemovalService } from './fulfillment/download-removal.service';
import { RequestAutomationService } from './fulfillment/request-automation.service';
import { RequestAutomationSearchDelay } from './fulfillment/request-automation-search-delay.service';
import { RequestAutomationSettingsService } from './fulfillment/request-automation-settings.service';
import { RequestFulfillmentService } from './fulfillment/request-fulfillment.service';
import { RequestImportService } from './fulfillment/request-import.service';
import { RequestUploadFileRepository } from './fulfillment/request-upload-file.repository';
import { RequestUploadService } from './fulfillment/request-upload.service';
import { RequestUploadStorageService } from './fulfillment/request-upload-storage.service';
import { RequestUploadReceiver } from '../upload/request-upload-receiver';
import { RequestSeedService } from './fulfillment/request-seed.service';
import { RequestUserCleanupService } from './fulfillment/request-user-cleanup.service';
import { RequestCompanionService } from './fulfillment/request-companion.service';
import { RequestVerificationService } from './fulfillment/request-verification.service';
import { RequestWatchdogService } from './fulfillment/request-watchdog.service';

/**
 * The dependency on `BookDockModule` is one way and must stay that way. The dock must not learn
 * what a request is; a cycle here does not fail loudly, it hangs the TypeScript compile.
 */
@Module({
  imports: [
    PathModule,
    SetupOverviewModule,
    LibraryModule,
    AppSettingsModule,
    AuditModule,
    BookDockModule,
    UploadModule,
    AuthModule,
    UserModule,
    JobsModule,
    forwardRef(() => NotificationModule),
  ],
  controllers: [
    RequesterFilterController,
    BookRequestController,
    BookRequestSelfFulfilController,
    BookRequestAdminController,
    BookRequestAutomationController,
    DownloadClientController,
    IndexerController,
    IndexerManagerController,
  ],
  providers: [
    BookRequestSetupFlow,
    BookRequestService,
    BookRequestRepository,
    BookRequesterBackfillService,
    RequesterFilterService,
    BookRequestAttributionService,
    BookRequestDedupeService,
    BookRequestNotifier,
    BookRequestGateway,
    BookRequestEventsService,
    RequestCredentialService,
    RequestDownloadJobRepository,
    RequestDownloadJobSource,

    DownloadClientRepository,
    DownloadClientConfigService,
    DownloadClientReconciliationService,
    DownloadClientRegistry,
    PathMappingService,
    DownloadContentRemovalService,
    QbittorrentAdapter,
    TransmissionAdapter,
    DelugeAdapter,
    RtorrentAdapter,
    NzbgetAdapter,
    SabnzbdAdapter,
    TorboxApiClient,
    TorboxAdapter,
    {
      provide: DOWNLOAD_CLIENT_ADAPTERS,
      useFactory: (
        qbittorrent: QbittorrentAdapter,
        transmission: TransmissionAdapter,
        deluge: DelugeAdapter,
        rtorrent: RtorrentAdapter,
        nzbget: NzbgetAdapter,
        sabnzbd: SabnzbdAdapter,
        torbox: TorboxAdapter,
      ) => [qbittorrent, transmission, deluge, rtorrent, nzbget, sabnzbd, torbox],
      inject: [QbittorrentAdapter, TransmissionAdapter, DelugeAdapter, RtorrentAdapter, NzbgetAdapter, SabnzbdAdapter, TorboxAdapter],
    },

    IndexerRepository,
    IndexerManagerRepository,
    IndexerManagerService,
    ProwlarrClient,
    IndexerConfigService,
    IndexerRegistry,
    PluginInstallService,
    PluginUpdateService,
    PluginLoaderService,
    IndexerCredentialStore,
    IndexerSearchService,
    ReleaseCoverService,
    IndexerKeepaliveService,
    IndexerOperationLock,
    TorznabAdapter,
    NewznabAdapter,
    {
      provide: INDEXER_ADAPTERS,
      useFactory: (torznab: TorznabAdapter, newznab: NewznabAdapter) => [torznab, newznab],
      inject: [TorznabAdapter, NewznabAdapter],
    },

    BookRequestDownloadRepository,
    DirectDownloadService,
    DownloadRemovalService,
    RequestFulfillmentService,
    RequestImportService,
    RequestUploadFileRepository,
    RequestUploadStorageService,
    RequestUploadService,
    // How a `book_request` upload session reaches this module without the upload module importing it.
    { provide: RequestUploadReceiver, useExisting: RequestUploadService },
    RequestCompanionService,
    RequestVerificationService,
    RequestSeedService,
    RequestUserCleanupService,
    RequestAutomationSettingsService,
    RequestAutomationSearchDelay,
    RequestAutomationService,
    DownloadMonitorService,
    RequestWatchdogService,
  ],
  exports: [BookRequestService],
})
export class BookRequestModule {}
