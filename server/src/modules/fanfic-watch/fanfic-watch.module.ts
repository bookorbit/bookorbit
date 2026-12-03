import { Module } from '@nestjs/common';

import { AppSettingsModule } from '../app-settings/app-settings.module';
import { CustomMetadataModule } from '../custom-metadata/custom-metadata.module';
import { LibraryModule } from '../library/library.module';
import { NotificationModule } from '../notification/notification.module';
import { UploadModule } from '../upload/upload.module';
import { FanficWatchController } from './fanfic-watch.controller';
import { FanficWatchRepository } from './fanfic-watch.repository';
import { FanficWatchService } from './fanfic-watch.service';

@Module({
  imports: [LibraryModule, CustomMetadataModule, NotificationModule, UploadModule, AppSettingsModule],
  controllers: [FanficWatchController],
  providers: [FanficWatchService, FanficWatchRepository],
  exports: [FanficWatchService],
})
export class FanficWatchModule {}
