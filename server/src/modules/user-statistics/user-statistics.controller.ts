import { Body, Controller, Get, Param, ParseIntPipe, Patch, Query } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { RequireAppAttest } from '../app-attest/app-attest.guard';
import { ActivityCalendarQueryDto } from './dto/activity-calendar-query.dto';
import { ActivityCompletionSpeedQueryDto } from './dto/activity-completion-speed-query.dto';
import { ActivityDayQueryDto } from './dto/activity-day-query.dto';
import { ActivityPaceQueryDto } from './dto/activity-pace-query.dto';
import { ReadingStatsQueryDto } from './dto/reading-stats-query.dto';
import { StoppedBooksQueryDto } from './dto/stopped-books-query.dto';
import { UserSessionTimelineQueryDto } from './dto/user-session-timeline-query.dto';
import { UpdateUserSessionTimelineSessionDto } from './dto/update-user-session-timeline-session.dto';
import { UserStatisticsFilterQueryDto } from './dto/user-statistics-filter-query.dto';
import { UserStatisticsService } from './user-statistics.service';

@Controller('user-statistics')
export class UserStatisticsController {
  constructor(private readonly userStatisticsService: UserStatisticsService) {}

  @Get('activity-overview')
  @RequireAppAttest()
  getActivityOverview(@CurrentUser() user: RequestUser, @Query() query: UserStatisticsFilterQueryDto) {
    return this.userStatisticsService.getActivityOverview(user, query);
  }

  @Get('activity-calendar/:year')
  @RequireAppAttest()
  getActivityCalendar(@CurrentUser() user: RequestUser, @Param('year', ParseIntPipe) year: number, @Query() query: ActivityCalendarQueryDto) {
    return this.userStatisticsService.getActivityCalendar(user, year, query);
  }

  @Get('activity-days/:day')
  @RequireAppAttest()
  getActivityDay(@CurrentUser() user: RequestUser, @Param('day') day: string, @Query() query: ActivityDayQueryDto) {
    return this.userStatisticsService.getActivityDay(user, day, query);
  }

  @Get('activity-details/session-patterns')
  @RequireAppAttest()
  getActivitySessionPatterns(@CurrentUser() user: RequestUser, @Query() query: UserStatisticsFilterQueryDto) {
    return this.userStatisticsService.getActivitySessionPatterns(user, query);
  }

  @Get('activity-details/completion-speed')
  @RequireAppAttest()
  getActivityCompletionSpeed(@CurrentUser() user: RequestUser, @Query() query: ActivityCompletionSpeedQueryDto) {
    return this.userStatisticsService.getActivityCompletionSpeed(user, query);
  }

  @Get('activity-details/genre-time')
  @RequireAppAttest()
  getActivityGenreTime(@CurrentUser() user: RequestUser, @Query() query: UserStatisticsFilterQueryDto) {
    return this.userStatisticsService.getActivityGenreTime(user, query);
  }

  @Get('activity-details/pace')
  @RequireAppAttest()
  getActivityPaceDetail(@CurrentUser() user: RequestUser, @Query() query: ActivityPaceQueryDto) {
    return this.userStatisticsService.getActivityPaceDetail(user, query);
  }

  @Get('summary')
  getSummary(@CurrentUser() user: RequestUser, @Query() query: UserStatisticsFilterQueryDto) {
    return this.userStatisticsService.getSummary(user, query);
  }

  @Get('session-timeline')
  getSessionTimeline(@CurrentUser() user: RequestUser, @Query() query: UserSessionTimelineQueryDto) {
    return this.userStatisticsService.getSessionTimeline(user, query);
  }

  @Patch('session-timeline/:sessionId')
  updateSessionTimelineSession(
    @CurrentUser() user: RequestUser,
    @Param('sessionId', ParseIntPipe) sessionId: number,
    @Body() dto: UpdateUserSessionTimelineSessionDto,
    @Query() query: UserStatisticsFilterQueryDto,
  ) {
    return this.userStatisticsService.updateSessionTimelineSession(user, sessionId, dto, query);
  }

  @Get('reading-year')
  getReadingYear(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getReadingYear(user, query);
  }

  @Get('reading-calendar')
  getReadingCalendar(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getReadingCalendar(user, query);
  }

  @Get('reading-day/:day')
  getReadingDay(@CurrentUser() user: RequestUser, @Param('day') day: string, @Query() query: UserStatisticsFilterQueryDto) {
    return this.userStatisticsService.getReadingDay(user, day, query);
  }

  @Get('reading-rhythm')
  getReadingRhythm(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getReadingRhythm(user, query);
  }

  @Get('nightstand')
  getNightstand(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getNightstand(user, query);
  }

  @Get('finished-books')
  getFinishedBooks(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getFinishedBooks(user, query);
  }

  @Get('genre-hours')
  getGenreHours(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getGenreHours(user, query);
  }

  @Get('where-you-stop')
  getWhereYouStop(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getWhereYouStop(user, query);
  }

  @Get('where-you-stop/books')
  getStoppedBooks(@CurrentUser() user: RequestUser, @Query() query: StoppedBooksQueryDto) {
    return this.userStatisticsService.getStoppedBooks(user, query);
  }

  @Get('session-length')
  getSessionLength(@CurrentUser() user: RequestUser, @Query() query: ReadingStatsQueryDto) {
    return this.userStatisticsService.getSessionLength(user, query);
  }
}
