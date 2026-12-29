import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';

import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { NarrationTimingsService } from './narration-timings.service';

@Controller('books/:id/narration-timings')
export class NarrationTimingsController {
  constructor(private readonly narrationTimings: NarrationTimingsService) {}

  @Get()
  getTimings(@Param('id', ParseIntPipe) id: number, @Query('fileId', ParseIntPipe) fileId: number, @CurrentUser() user: RequestUser) {
    return this.narrationTimings.getTimings(id, fileId, user);
  }

  @Get(':sectionIndex')
  getChapter(
    @Param('id', ParseIntPipe) id: number,
    @Param('sectionIndex', ParseIntPipe) sectionIndex: number,
    @Query('fileId', ParseIntPipe) fileId: number,
    @CurrentUser() user: RequestUser,
  ) {
    return this.narrationTimings.getChapter(id, sectionIndex, fileId, user);
  }
}
