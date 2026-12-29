import { Module } from '@nestjs/common';

import { UserStatisticsModule } from '../user-statistics/user-statistics.module';
import { ReadingTimelineController } from './reading-timeline.controller';
import { ReadingTimelineRepository } from './reading-timeline.repository';
import { ReadingTimelineService } from './reading-timeline.service';

@Module({
  imports: [UserStatisticsModule],
  controllers: [ReadingTimelineController],
  providers: [ReadingTimelineService, ReadingTimelineRepository],
})
export class ReadingTimelineModule {}
