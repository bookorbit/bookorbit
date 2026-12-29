import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put } from '@nestjs/common';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { AudiobookUpNextService } from './audiobook-up-next.service';
import { AddAudiobookUpNextItemDto } from './dto/add-audiobook-up-next-item.dto';
import { ReplaceAudiobookUpNextDto } from './dto/replace-audiobook-up-next.dto';

@Controller('audiobooks/up-next')
export class AudiobookUpNextController {
  constructor(private readonly service: AudiobookUpNextService) {}

  @Get()
  getQueue(@CurrentUser() user: RequestUser) {
    return this.service.getQueue(user);
  }

  @ResolvesMergedBook({ body: ['bookIds'] })
  @Put()
  replace(@Body() dto: ReplaceAudiobookUpNextDto, @CurrentUser() user: RequestUser) {
    return this.service.replace(user, dto.bookIds);
  }

  @ResolvesMergedBook({ body: ['bookId'] })
  @Post('items')
  @HttpCode(HttpStatus.OK)
  addItem(@Body() dto: AddAudiobookUpNextItemDto, @CurrentUser() user: RequestUser) {
    return this.service.add(user, dto.bookId, dto.placement);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Delete('items/:bookId')
  removeItem(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.remove(user, bookId);
  }
}
