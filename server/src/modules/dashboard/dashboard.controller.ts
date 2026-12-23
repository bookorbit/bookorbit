import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { Locale } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequestLocale } from '../../common/decorators/request-locale.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { RequireAppAttest } from '../app-attest/app-attest.guard';
import { DashboardService } from './dashboard.service';
import { DashboardWidgetBatchService } from './dashboard-widget-batch.service';
import { DashboardWidgetService } from './dashboard-widget.service';
import { DashboardScrollerBatchDto } from './dto/dashboard-scroller-batch.dto';
import { DashboardWidgetBatchDto } from './dto/dashboard-widget-batch.dto';
import { ScrollerType } from './dto/scroller-type.enum';

@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly widgetService: DashboardWidgetService,
    private readonly widgetBatchService: DashboardWidgetBatchService,
  ) {}

  @Get('scrollers/:type')
  getScroller(
    @Param('type', new ParseEnumPipe(ScrollerType)) type: ScrollerType,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('smartScopeId', new DefaultValuePipe(0), ParseIntPipe) smartScopeId: number,
    @Query('collectionId', new DefaultValuePipe(0), ParseIntPipe) collectionId: number,
    @CurrentUser() user: RequestUser,
  ) {
    return this.dashboardService.getScroller(type, user, limit, smartScopeId, collectionId);
  }

  @Post('scrollers/batch')
  @HttpCode(HttpStatus.OK)
  getScrollers(@CurrentUser() user: RequestUser, @Body() dto: DashboardScrollerBatchDto) {
    return this.dashboardService.getScrollers(dto, user);
  }

  @Post('widgets/batch')
  @HttpCode(HttpStatus.OK)
  @Header('Vary', 'Accept-Language')
  getWidgets(@CurrentUser() user: RequestUser, @Body() dto: DashboardWidgetBatchDto, @RequestLocale() locale: Locale) {
    return this.widgetBatchService.getWidgets([...new Set(dto.widgets)], user, locale);
  }

  /** The same answers as `widgets/batch`, each sent as soon as it is ready, so one slow widget holds up no other. */
  @Post('widgets/stream')
  async streamWidgets(
    @CurrentUser() user: RequestUser,
    @Body() dto: DashboardWidgetBatchDto,
    @RequestLocale() locale: Locale,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const gone = () => reply.raw.writableEnded || reply.raw.destroyed;
    reply.raw.writeHead(HttpStatus.OK, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    try {
      await this.widgetBatchService.getWidgets([...new Set(dto.widgets)], user, locale, {
        onResult: (result) => {
          if (!gone()) reply.raw.write(`data: ${JSON.stringify(result)}\n\n`);
        },
        isCancelled: gone,
      });
    } finally {
      if (!gone()) reply.raw.end();
    }
  }

  @Post('refresh')
  @RequireAppAttest()
  @HttpCode(HttpStatus.NO_CONTENT)
  refresh(@CurrentUser() user: RequestUser) {
    this.widgetBatchService.clearCacheForUser(user.id);
  }

  @Get('widgets/reading-goal')
  @RequireAppAttest()
  getReadingGoal(@CurrentUser() user: RequestUser) {
    return this.widgetService.getReadingGoal(user);
  }

  @Get('widgets/currently-reading')
  @RequireAppAttest()
  getCurrentlyReading(@CurrentUser() user: RequestUser) {
    return this.widgetService.getCurrentlyReading(user);
  }

  @Get('widgets/reading-streak')
  @RequireAppAttest()
  getReadingStreak(@CurrentUser() user: RequestUser) {
    return this.widgetService.getReadingStreak(user);
  }

  @Get('widgets/library-overview')
  getLibraryOverview(@CurrentUser() user: RequestUser) {
    return this.widgetService.getLibraryOverview(user);
  }

  @Get('widgets/highlight-of-the-day')
  @RequireAppAttest()
  getHighlightOfTheDay(@CurrentUser() user: RequestUser) {
    return this.widgetService.getHighlightOfTheDay(user);
  }

  @Get('widgets/highlights')
  @RequireAppAttest()
  getHighlights(@CurrentUser() user: RequestUser) {
    return this.widgetService.getHighlights(user);
  }

  @Get('widgets/monthly-challenge')
  @RequireAppAttest()
  @Header('Vary', 'Accept-Language')
  getMonthlyChallenge(@CurrentUser() user: RequestUser, @RequestLocale() locale: Locale) {
    return this.widgetService.getMonthlyChallenge(user, locale);
  }

  @Get('widgets/year-projection')
  @RequireAppAttest()
  getYearProjection(@CurrentUser() user: RequestUser) {
    return this.widgetService.getYearProjection(user);
  }

  @Get('widgets/neglected-gems')
  getNeglectedGems(@CurrentUser() user: RequestUser) {
    return this.widgetService.getNeglectedGems(user);
  }

  @Get('widgets/reading-dna')
  getReadingDna(@CurrentUser() user: RequestUser) {
    return this.widgetService.getReadingDna(user);
  }

  @Get('widgets/long-wait')
  getLongWait(@CurrentUser() user: RequestUser) {
    return this.widgetService.getLongWait(user);
  }

  @Get('widgets/diversity-score')
  getDiversityScore(@CurrentUser() user: RequestUser) {
    return this.widgetService.getDiversityScore(user);
  }

  @Get('widgets/reading-rhythm')
  @RequireAppAttest()
  getReadingRhythm(@CurrentUser() user: RequestUser) {
    return this.widgetService.getReadingRhythm(user);
  }
}
