import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { DeleteBookReadingSessionsDto, MoveBookReadingSessionsDto } from './dto/book-reading-sessions-selection.dto';
import { CreateManualReadingSessionDto } from './dto/create-manual-reading-session.dto';
import { ListBookReadingSessionsDto } from './dto/list-book-reading-sessions.dto';
import { UpdateBookReadingSessionDto } from './dto/update-book-reading-session.dto';
import { ReadingSessionService } from './reading-session.service';

@Controller('books')
export class BookReadingSessionController {
  constructor(private readonly service: ReadingSessionService) {}

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/sessions')
  listSessions(@Param('bookId', ParseIntPipe) bookId: number, @Query() query: ListBookReadingSessionsDto, @CurrentUser() user: RequestUser) {
    return this.service.listByBook(bookId, user, query);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post(':bookId/sessions')
  createSession(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: CreateManualReadingSessionDto, @CurrentUser() user: RequestUser) {
    return this.service.createManualSession(bookId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Delete(':bookId/sessions/:sessionId')
  @HttpCode(204)
  async deleteSession(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('sessionId', ParseIntPipe) sessionId: number,
    @CurrentUser() user: RequestUser,
  ) {
    await this.service.deleteSessions(bookId, [sessionId], user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Patch(':bookId/sessions/:sessionId')
  updateSession(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('sessionId', ParseIntPipe) sessionId: number,
    @Body() dto: UpdateBookReadingSessionDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.updateSession(bookId, sessionId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post(':bookId/sessions/move')
  @HttpCode(204)
  async moveSessions(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: MoveBookReadingSessionsDto, @CurrentUser() user: RequestUser) {
    await this.service.moveSessions(bookId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post(':bookId/sessions/delete')
  @HttpCode(204)
  async deleteSessions(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: DeleteBookReadingSessionsDto, @CurrentUser() user: RequestUser) {
    await this.service.deleteSessions(bookId, dto.sessionIds, user);
  }
}
