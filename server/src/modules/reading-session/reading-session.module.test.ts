import 'reflect-metadata';

import { MODULE_METADATA } from '@nestjs/common/constants';

import { KoreaderDeviceDirectoryModule } from '../../common/koreader-devices/koreader-device-directory.module';
import { AchievementModule } from '../achievement/achievement.module';
import { BookModule } from '../book/book.module';
import { UserBookStatusModule } from '../user-book-status/user-book-status.module';
import { UserStatisticsModule } from '../user-statistics/user-statistics.module';
import { BookReadingSessionController } from './book-reading-session.controller';
import { ReadingSessionController } from './reading-session.controller';
import { ReadingSessionModule } from './reading-session.module';
import { ReadingSessionRepository } from './reading-session.repository';
import { ReadingSessionService } from './reading-session.service';

describe('ReadingSessionModule', () => {
  it('registers expected imports, controller, and providers', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, ReadingSessionModule)).toEqual([
      BookModule,
      AchievementModule,
      UserBookStatusModule,
      UserStatisticsModule,
      KoreaderDeviceDirectoryModule,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ReadingSessionModule)).toEqual([ReadingSessionController, BookReadingSessionController]);
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, ReadingSessionModule)).toEqual([ReadingSessionService, ReadingSessionRepository]);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, ReadingSessionModule)).toEqual([ReadingSessionService]);
  });
});
