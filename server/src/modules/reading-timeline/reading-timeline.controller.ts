import { Controller, Get, Param, Query } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { ReadingTimelineDayDto, ReadingTimelineDaysDto, ReadingTimelineFilterDto } from './dto/reading-timeline-query.dto';
import { ReadingTimelineService } from './reading-timeline.service';

/** Everything a reader read, day by day. Everything here is scoped to the signed-in user. */
@Controller('reading-timeline')
export class ReadingTimelineController {
  constructor(private readonly service: ReadingTimelineService) {}

  @Get('calendar')
  calendar(@CurrentUser() user: RequestUser, @Query() query: ReadingTimelineFilterDto) {
    return this.service.calendar(user, query);
  }

  @Get('days')
  days(@CurrentUser() user: RequestUser, @Query() query: ReadingTimelineDaysDto) {
    return this.service.days(user, query);
  }

  @Get('days/:day')
  day(@CurrentUser() user: RequestUser, @Param('day') day: string, @Query() query: ReadingTimelineDayDto) {
    return this.service.day(user, day, query);
  }
}
