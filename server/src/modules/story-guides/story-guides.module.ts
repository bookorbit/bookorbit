import { Module, type OnModuleInit } from '@nestjs/common';
import { STORY_GUIDE_FEATURE } from '@bookorbit/types';

import { AiModule } from '../ai/ai.module';
import { AiJobsBridge } from '../ai/ai-jobs-bridge.service';
import { AiFeatureRegistry } from '../ai-jobs/ai-feature.registry';
import { AiJobsModule } from '../ai-jobs/ai-jobs.module';
import { AiJobsService } from '../ai-jobs/ai-jobs.service';
import { AppAttestModule } from '../app-attest/app-attest.module';
import { AuditModule } from '../audit/audit.module';
import { BookModule } from '../book/book.module';
import { JobsModule } from '../jobs/jobs.module';
import { LibraryModule } from '../library/library.module';
import { NotificationModule } from '../notification/notification.module';
import { UserModule } from '../user/user.module';
import { AI_JOBS_PORTS_PROVIDER, AiJobsConnection } from './ai-jobs-connection';
import { StoryGuideCopiesRepository } from './copies/story-guide-copies.repository';
import { StoryGuideCopiesService } from './copies/story-guide-copies.service';
import { StoryGuideFixCopies } from './copies/story-guide-fix-copies.service';
import { StoryGuideFixesController } from './fixes/story-guide-fixes.controller';
import { StoryGuideFixesRepository } from './fixes/story-guide-fixes.repository';
import { StoryGuideFixesService } from './fixes/story-guide-fixes.service';
import { createStoryGuidePipeline } from './pipeline/create-pipeline';
import { STORY_GUIDE_PIPELINE } from './pipeline/story-guide-pipeline';
import { StoryGuideContentController } from './story-guide-content.controller';
import { StoryGuideEstimator } from './story-guide-estimator.service';
import { StoryGuideFeature } from './story-guide.feature';
import { GuideBookFinder } from './sharing/guide-book-finder.service';
import { StoryGuideBulkExportService } from './sharing/story-guide-bulk-export.service';
import { StoryGuideExportService } from './sharing/story-guide-export.service';
import { StoryGuideExportsController } from './sharing/story-guide-exports.controller';
import { StoryGuideFilesController } from './sharing/story-guide-files.controller';
import { StoryGuideImportBatches } from './sharing/story-guide-import-batches.service';
import { StoryGuideImportChecks } from './sharing/story-guide-import-checks.service';
import { StoryGuideImportJobSource } from './sharing/story-guide-import-job-source';
import { StoryGuideImportsController } from './sharing/story-guide-imports.controller';
import { StoryGuideImportsService } from './sharing/story-guide-imports.service';
import { StoryGuideRestoreService } from './sharing/story-guide-restore.service';
import { StoryGuideSharingRepository } from './sharing/story-guide-sharing.repository';
import { StoryGuideSwaps } from './sharing/story-guide-swaps.service';
import { StoryGuideWaiting } from './sharing/story-guide-waiting.service';
import { StoryGuidesAdminController } from './story-guides-admin.controller';
import { StoryGuidesController } from './story-guides.controller';
import { StoryGuidesGateway } from './story-guides.gateway';
import { StoryGuidesRepository } from './story-guides.repository';
import { StoryGuidesService } from './story-guides.service';
import { StoryTextRepository } from './story-text.repository';
import { StoryTextService } from './story-text.service';
import { STORY_TEXT_KEY_MOVES, type StoryTextKeyMoves } from './story-text.types';

/**
 * Story guides, and the AI jobs engine bound to the AI connection. The engine is registered here,
 * once, since story guides are its only feature.
 */
@Module({
  imports: [
    AiModule,
    AppAttestModule,
    AuditModule,
    BookModule,
    JobsModule,
    LibraryModule,
    NotificationModule,
    UserModule,
    AiJobsModule.register({ imports: [AiModule], ports: AI_JOBS_PORTS_PROVIDER }),
  ],
  controllers: [
    StoryGuidesController,
    StoryGuideFilesController,
    StoryGuideExportsController,
    StoryGuideImportsController,
    StoryGuidesAdminController,
    StoryGuideContentController,
    StoryGuideFixesController,
  ],
  providers: [
    AiJobsConnection,
    StoryTextRepository,
    StoryTextService,
    StoryGuidesRepository,
    StoryGuideFixesRepository,
    StoryGuideFixesService,
    StoryGuideCopiesRepository,
    StoryGuideFixCopies,
    StoryGuideCopiesService,
    StoryGuideSharingRepository,
    StoryGuideSwaps,
    StoryGuideExportService,
    StoryGuideBulkExportService,
    StoryGuideRestoreService,
    GuideBookFinder,
    StoryGuideImportBatches,
    StoryGuideImportChecks,
    StoryGuideImportsService,
    StoryGuideImportJobSource,
    StoryGuideWaiting,
    StoryGuideEstimator,
    StoryGuideFeature,
    StoryGuidesService,
    StoryGuidesGateway,
    { provide: STORY_GUIDE_PIPELINE, useFactory: (texts: StoryTextService) => createStoryGuidePipeline(texts), inject: [StoryTextService] },
    {
      provide: STORY_TEXT_KEY_MOVES,
      useFactory: (
        jobs: AiJobsService,
        fixes: StoryGuideFixesRepository,
        copies: StoryGuideCopiesRepository,
        sharing: StoryGuideSharingRepository,
      ): StoryTextKeyMoves => ({
        move: async (from, to) => {
          const moved = await jobs.moveArtifact(STORY_GUIDE_FEATURE, from, to);
          await fixes.move(from, to);
          await copies.moveText(from, to);
          await sharing.moveText(from, to);
          return moved;
        },
      }),
      inject: [AiJobsService, StoryGuideFixesRepository, StoryGuideCopiesRepository, StoryGuideSharingRepository],
    },
  ],
  exports: [StoryGuidesService],
})
export class StoryGuidesModule implements OnModuleInit {
  constructor(
    private readonly registry: AiFeatureRegistry,
    private readonly feature: StoryGuideFeature,
    private readonly bridge: AiJobsBridge,
    private readonly service: StoryGuidesService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.feature);
    this.bridge.register({ jobLabels: (jobIds) => this.service.jobLabels(jobIds) });
  }
}
