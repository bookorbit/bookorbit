import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../../app-settings/app-settings.service';
import { MigrationImportRepository } from './migration-import.repository';

const SETTING_KEY = 'audiobookshelf_session_type_repair_v1';
const EVENT = 'migration.audiobookshelf_session_type_repair';

@Injectable()
export class AudiobookshelfSessionTypeRepairService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AudiobookshelfSessionTypeRepairService.name);

  constructor(
    private readonly importRepo: MigrationImportRepository,
    private readonly appSettings: AppSettingsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const startedAt = Date.now();
    let updated = 0;

    try {
      if (await this.appSettings.getValue(SETTING_KEY)) return;

      this.logger.log(`[${EVENT}] [start] version=1 - correcting imported Audiobookshelf session types`);
      let afterId = 0;
      for (;;) {
        const batch = await this.importRepo.repairAudiobookshelfSessionTypesBatch(afterId);
        updated += batch.updated;
        if (batch.nextCursor === null) break;
        afterId = batch.nextCursor;
      }

      await this.appSettings.setValue(SETTING_KEY, new Date().toISOString());
      this.logger.log(`[${EVENT}] [end] durationMs=${Date.now() - startedAt} updated=${updated} - imported Audiobookshelf session types corrected`);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : typeof error;
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${EVENT}] [fail] durationMs=${Date.now() - startedAt} updated=${updated} errorClass=${errorClass} error="${message}" - session type repair will retry on the next start`,
      );
    }
  }
}
