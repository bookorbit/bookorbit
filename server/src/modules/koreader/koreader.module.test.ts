import { describe, expect, it } from 'vitest';

import { KoreaderAnnotationExchangeService } from './koreader-annotation-exchange.service';
import { KoreaderBookmarkExchangeService } from './koreader-bookmark-exchange.service';
import { KoreaderBookmarkRepository } from './koreader-bookmark.repository';
import { KoreaderAuthFailureLimiter } from './koreader-auth-failure-limiter';
import { KoreaderAuthGuard } from './koreader-auth.guard';
import { KoreaderCatalogController } from './koreader-catalog.controller';
import { KoreaderCatalogService } from './koreader-catalog.service';
import { KoreaderChapterExtractorService } from './koreader-chapter-extractor.service';
import { KoreaderChapterService } from './koreader-chapter.service';
import { KoreaderController } from './koreader.controller';
import { KoreaderCopiedStatsRepairService } from './koreader-copied-stats-repair.service';
import { KoreaderHashLinkService } from './koreader-hash-link.service';
import { KoreaderDeliveryController } from './koreader-delivery.controller';
import { KoreaderDeliveryService } from './koreader-delivery.service';
import { KoreaderModule } from './koreader.module';
import { KoreaderPackageService } from './koreader-package.service';
import { KoreaderPluginAnnotationService } from './koreader-plugin-annotation.service';
import { KoreaderPluginController } from './koreader-plugin.controller';
import { KoreaderPluginRepository } from './koreader-plugin.repository';
import { KoreaderPluginService } from './koreader-plugin.service';
import { KoreaderRepository } from './koreader.repository';
import { KoreaderService } from './koreader.service';
import { KoreaderStatsService } from './koreader-stats.service';
import { KoreaderSyncEstimateCleanupService } from './koreader-sync-estimate-cleanup.service';

describe('KoreaderModule', () => {
  it('registers expected controllers, providers, and exports', () => {
    expect(Reflect.getMetadata('controllers', KoreaderModule)).toEqual([
      KoreaderDeliveryController,
      KoreaderController,
      KoreaderPluginController,
      KoreaderCatalogController,
    ]);
    expect(Reflect.getMetadata('providers', KoreaderModule)).toEqual([
      KoreaderDeliveryService,
      KoreaderService,
      KoreaderHashLinkService,
      KoreaderRepository,
      KoreaderAuthFailureLimiter,
      KoreaderAuthGuard,
      KoreaderCatalogService,
      KoreaderPackageService,
      KoreaderChapterService,
      KoreaderChapterExtractorService,
      KoreaderPluginService,
      KoreaderPluginRepository,
      KoreaderPluginAnnotationService,
      KoreaderAnnotationExchangeService,
      KoreaderBookmarkExchangeService,
      KoreaderBookmarkRepository,
      KoreaderStatsService,
      KoreaderSyncEstimateCleanupService,
      KoreaderCopiedStatsRepairService,
    ]);
    expect(Reflect.getMetadata('exports', KoreaderModule)).toEqual([KoreaderService, KoreaderRepository]);
  });
});
