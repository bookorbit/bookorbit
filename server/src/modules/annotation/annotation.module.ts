import { Module } from '@nestjs/common';

import { KoreaderDeviceDirectoryModule } from '../../common/koreader-devices/koreader-device-directory.module';
import { BookModule } from '../book/book.module';
import { AchievementModule } from '../achievement/achievement.module';
import { LibraryModule } from '../library/library.module';
import { PositionConverterModule } from '../position-converter/position-converter.module';
import { AnnotationController } from './annotation.controller';
import { AnnotationExportService } from './annotation-export.service';
import { AnnotationHubController } from './annotation-hub.controller';
import { AnnotationHubService } from './annotation-hub.service';
import { AnnotationConversionService } from './annotation-conversion.service';
import { AnnotationImportController } from './annotation-import.controller';
import { AnnotationImportRepository } from './annotation-import.repository';
import { AnnotationImportService } from './annotation-import.service';
import { AnnotationPositionRepository } from './annotation-position.repository';
import { AnnotationRepository } from './annotation.repository';
import { AnnotationService } from './annotation.service';
import { AnnotationSyncRepository } from './annotation-sync.repository';
import { AnnotationSyncService } from './annotation-sync.service';
import { DevicePositionRebuilderRegistry } from './device-position-rebuilder';

@Module({
  imports: [BookModule, AchievementModule, PositionConverterModule, LibraryModule, KoreaderDeviceDirectoryModule],
  controllers: [AnnotationController, AnnotationImportController, AnnotationHubController],
  providers: [
    AnnotationService,
    AnnotationRepository,
    AnnotationPositionRepository,
    AnnotationSyncRepository,
    AnnotationSyncService,
    AnnotationConversionService,
    AnnotationExportService,
    AnnotationHubService,
    AnnotationImportService,
    AnnotationImportRepository,
    DevicePositionRebuilderRegistry,
  ],
  exports: [AnnotationSyncService, AnnotationHubService, AnnotationConversionService, DevicePositionRebuilderRegistry],
})
export class AnnotationModule {}
