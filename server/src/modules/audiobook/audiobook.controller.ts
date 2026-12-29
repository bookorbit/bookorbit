import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import { basename } from 'node:path';

import type { FastifyReply } from 'fastify';

import { ClientLabel } from '../../common/decorators/client-label.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { sendFileResponse } from '../../common/utils/file-range-response.utils';
import { AudiobookService } from './audiobook.service';
import { CreateAudiobookBookmarkDto } from './dto/create-audiobook-bookmark.dto';
import { PutAudiobookPlaybackStateDto } from './dto/put-audiobook-playback-state.dto';
import { UpdateAudiobookBookmarkDto } from './dto/update-audiobook-bookmark.dto';

const AUDIO_MIME_TYPES: Record<string, string> = {
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

@Controller('audiobooks')
export class AudiobookController {
  constructor(private readonly service: AudiobookService) {}

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/manifest')
  getManifest(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.getManifest(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/assets/:assetId/content')
  @RouteConfig({ compress: false })
  async serveAsset(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('assetId') assetId: string,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
    @Headers('range') range?: string,
    @Headers('if-range') ifRange?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const asset = await this.service.getAsset(bookId, assetId, user);
    const mimeType = AUDIO_MIME_TYPES[asset.format.toLowerCase()] ?? 'application/octet-stream';
    reply.header('Content-Disposition', contentDispositionHeader('inline', basename(asset.path), 'audiobook'));
    reply.type(mimeType);
    sendFileResponse(reply, asset, { range, ifRange, ifNoneMatch });
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/playback-state')
  getPlaybackState(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.getPlaybackState(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Put(':bookId/playback-state')
  putPlaybackState(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Body() dto: PutAudiobookPlaybackStateDto,
    @CurrentUser() user: RequestUser,
    @ClientLabel() savedFrom: string | null,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.service.putPlaybackState(bookId, dto, user, userAgent, savedFrom);
  }

  @Delete(':bookId/playback-state')
  @HttpCode(HttpStatus.NO_CONTENT)
  deletePlaybackState(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.deletePlaybackState(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/bookmarks')
  listBookmarks(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.listBookmarks(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post(':bookId/bookmarks')
  createBookmark(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: CreateAudiobookBookmarkDto, @CurrentUser() user: RequestUser) {
    return this.service.createBookmark(bookId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Patch(':bookId/bookmarks/:bookmarkId')
  updateBookmark(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('bookmarkId', ParseUUIDPipe) bookmarkId: string,
    @Body() dto: UpdateAudiobookBookmarkDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.updateBookmark(bookId, bookmarkId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Delete(':bookId/bookmarks/:bookmarkId')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteBookmark(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('bookmarkId', ParseUUIDPipe) bookmarkId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.deleteBookmark(bookId, bookmarkId, user);
  }
}
