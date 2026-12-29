import { KoreaderReadingAttemptService } from './koreader-reading-attempt.service';
import { Module } from '@nestjs/common';

import { AchievementModule } from '../achievement/achievement.module';
import { AppSettingsModule } from '../app-settings/app-settings.module';
import { KoboStatusProjectionRepository } from './kobo-status-projection.repository';
import { UserBookStatusRepository } from './user-book-status.repository';
import { UserBookStatusService } from './user-book-status.service';
import { ReadingAttemptRepository } from './reading-attempt.repository';
import { ReadingAttemptService } from './reading-attempt.service';
import { ReadingAttemptBackfillService } from './reading-attempt-backfill.service';
import { ReadingAttemptEventsModule } from './reading-attempt-events.module';
import { ReadingSessionLinkBackfillService } from './reading-session-link-backfill.service';
import { ReadingSessionRelinkService } from './reading-session-relink.service';

@Module({
  imports: [AchievementModule, AppSettingsModule, ReadingAttemptEventsModule],
  providers: [
    UserBookStatusService,
    UserBookStatusRepository,
    KoboStatusProjectionRepository,
    ReadingAttemptService,
    KoreaderReadingAttemptService,
    ReadingAttemptRepository,
    ReadingAttemptBackfillService,
    ReadingSessionLinkBackfillService,
    ReadingSessionRelinkService,
  ],
  exports: [KoreaderReadingAttemptService, UserBookStatusService, ReadingAttemptService, ReadingSessionRelinkService, ReadingAttemptEventsModule],
})
export class UserBookStatusModule {}
