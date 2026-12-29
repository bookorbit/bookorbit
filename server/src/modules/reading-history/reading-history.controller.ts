import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Put, Query } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SaveCawpileDto } from '../../common/dto/save-cawpile.dto';
import type { RequestUser } from '../../common/types/request-user';
import { ReadingHistoryPeriodQueryDto, ReadingHistoryQueryDto, UpdateReadRatingDto } from './dto/reading-history-query.dto';
import { ReadingHistoryService } from './reading-history.service';

/** A reader's own finished reads. Everything here is scoped to the signed-in user. */
@Controller('reading-history')
export class ReadingHistoryController {
  constructor(private readonly service: ReadingHistoryService) {}

  @Get()
  list(@CurrentUser() user: RequestUser, @Query() query: ReadingHistoryQueryDto) {
    return this.service.list(user, query);
  }

  @Get('summary')
  summary(@CurrentUser() user: RequestUser, @Query() query: ReadingHistoryPeriodQueryDto) {
    return this.service.summary(user, query);
  }

  @Get(':attemptId/marks')
  marks(@CurrentUser() user: RequestUser, @Param('attemptId', ParseIntPipe) attemptId: number) {
    return this.service.marks(user, attemptId);
  }

  @Patch(':attemptId/rating')
  setRating(@CurrentUser() user: RequestUser, @Param('attemptId', ParseIntPipe) attemptId: number, @Body() dto: UpdateReadRatingDto) {
    return this.service.setRating(user, attemptId, dto.rating);
  }

  @Put(':attemptId/cawpile')
  saveCawpile(@CurrentUser() user: RequestUser, @Param('attemptId', ParseIntPipe) attemptId: number, @Body() dto: SaveCawpileDto) {
    return this.service.saveCawpile(user, attemptId, dto);
  }

  @Delete(':attemptId/cawpile')
  removeCawpile(@CurrentUser() user: RequestUser, @Param('attemptId', ParseIntPipe) attemptId: number) {
    return this.service.removeCawpile(user, attemptId);
  }

  @Delete(':attemptId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: RequestUser, @Param('attemptId', ParseIntPipe) attemptId: number): Promise<void> {
    await this.service.remove(user, attemptId);
  }
}
