import { Module } from '@nestjs/common';

import { AppSettingsModule } from '../app-settings/app-settings.module';
import { MetadataPreferencesModule } from '../metadata-preferences/metadata-preferences.module';
import { NameRulesRepository } from './name-rules.repository';
import { NameRulesService } from './name-rules.service';

/** Remembered merges and splits, and blocked genres: what happens to names that arrive by themselves. */
@Module({
  imports: [AppSettingsModule, MetadataPreferencesModule],
  providers: [NameRulesRepository, NameRulesService],
  exports: [NameRulesService],
})
export class NameRulesModule {}
