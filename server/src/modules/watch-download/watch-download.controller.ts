import { Body, Controller, Get, Headers, NotFoundException, Param, ParseIntPipe, Post, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import { Permission } from '@bookorbit/types';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import type { FastifyReply } from 'fastify';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import { imageContentTypeFromPath } from '../../common/image-content-type';
import type { RequestUser } from '../../common/types/request-user';
import { fileValidators, planFileResponse } from '../../common/utils/file-range.utils';
import { RequireAppAttest } from '../app-attest/app-attest.guard';
import { BookService } from '../book/book.service';
import { EpubService } from '../reader/epub/epub.service';
import { CreateWatchDownloadDto } from './dto/create-watch-download.dto';
import { CreateWatchMediaOverlayDownloadDto } from './dto/create-watch-media-overlay-download.dto';
import { WatchDownloadService } from './watch-download.service';

const AUDIO_MIME_TYPES: Record<string, string> = {
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

@Controller('watch-downloads')
export class WatchDownloadController {
  constructor(
    private readonly watchDownloads: WatchDownloadService,
    private readonly bookService: BookService,
    private readonly epubService: EpubService,
  ) {}

  @ResolvesMergedBook({ body: ['bookId'] })
  @Post()
  @RequireAppAttest()
  @RequirePermission(Permission.LibraryDownload)
  create(@Body() dto: CreateWatchDownloadDto, @CurrentUser() user: RequestUser) {
    return this.watchDownloads.issue(dto.bookId, dto.fileIds, user);
  }

  @ResolvesMergedBook({ body: ['bookId'] })
  @Post('media-overlay')
  @RequireAppAttest()
  @RequirePermission(Permission.LibraryDownload)
  createMediaOverlay(@Body() dto: CreateWatchMediaOverlayDownloadDto, @CurrentUser() user: RequestUser) {
    return this.watchDownloads.issueMediaOverlay(dto.bookId, dto.fileId, dto.hrefs, user);
  }

  @Get('media-overlay/files/:index')
  @RouteConfig({ compress: false })
  @Public()
  async downloadMediaOverlayFile(
    @Param('index', ParseIntPipe) index: number,
    @Headers('authorization') authorization: string | undefined,
    @Headers('range') rangeHeader: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const resource = await this.watchDownloads.authorizeMediaOverlay(authorization, index);
    const { body, length, contentType, size, status, contentRange } = await this.epubService.streamMediaOverlayFile(
      resource.bookId,
      resource.href,
      resource.fileId,
      rangeHeader,
      resource.user,
    );

    reply.code(status);
    reply.header('Content-Type', contentType);
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Length', length);
    if (contentRange) reply.header('Content-Range', contentRange);
    if (!contentRange && size > 0) reply.header('X-Content-Length-Full', size);
    reply.header('Cache-Control', 'private, no-store');
    reply.send(body);
  }

  @Get('files/:fileId')
  @Public()
  async downloadFile(
    @Param('fileId', ParseIntPipe) fileId: number,
    @Headers('authorization') authorization: string | undefined,
    @Headers('range') rangeHeader: string | undefined,
    @Res() reply: FastifyReply,
    @Headers('if-range') ifRange?: string,
  ) {
    const user = await this.watchDownloads.authorize(authorization, undefined, fileId);
    const file = await this.bookService.getFileInfo(fileId, user);
    this.sendRange(
      { id: fileId, path: file.path, size: file.size, mtimeMs: file.mtimeMs },
      AUDIO_MIME_TYPES[file.format.toLowerCase()] ?? 'application/octet-stream',
      rangeHeader,
      ifRange,
      reply,
    );
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get('books/:bookId/cover')
  @Public()
  async downloadCover(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Headers('authorization') authorization: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const user = await this.watchDownloads.authorize(authorization, bookId);
    const path = await this.bookService.getCoverPath(bookId, user, { medium: 'audio' });
    if (!path) throw new NotFoundException(`No cover for book ${bookId}`);
    const info = await stat(path);
    reply.header('Content-Length', info.size);
    reply.header('Cache-Control', 'private, no-store');
    reply.type(imageContentTypeFromPath(path));
    reply.send(createReadStream(path));
  }

  /**
   * Validators let the Watch's background download resume where a dropped connection left it:
   * without an ETag or Last-Modified, URLSession cannot make resume data and starts the file again.
   * The headers match the book file routes, whose downloads already resume this way.
   */
  private sendRange(
    file: { id: number; path: string; size: number; mtimeMs: number },
    contentType: string,
    rangeHeader: string | undefined,
    ifRange: string | undefined,
    reply: FastifyReply,
  ) {
    const validators = fileValidators(file);
    reply.header('Accept-Ranges', 'bytes');
    reply.header('ETag', validators.etag);
    reply.header('Last-Modified', validators.lastModified);
    reply.header('Cache-Control', 'private, no-cache');
    reply.type(contentType);
    const plan = planFileResponse(file.size, validators, { range: rangeHeader, ifRange });
    switch (plan.kind) {
      case 'unsatisfiable':
        reply.status(416).header('Content-Range', `bytes */${file.size}`).send();
        return;
      case 'partial':
        reply.status(206);
        reply.header('Content-Range', `bytes ${plan.start}-${plan.end}/${file.size}`);
        reply.header('Content-Length', plan.end - plan.start + 1);
        reply.send(createReadStream(file.path, { start: plan.start, end: plan.end }));
        return;
      case 'full':
      case 'not-modified':
        reply.header('Content-Length', file.size);
        reply.send(createReadStream(file.path));
        return;
    }
  }
}
