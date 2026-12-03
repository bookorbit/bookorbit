import { Body, Controller, Get, HttpStatus, Param, ParseIntPipe, Post, Query, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { Permission, type StoryGuideExport } from '@bookorbit/types';

import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../../common/decorators/forbid-permission.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { contentDispositionHeader } from '../../../common/utils/content-disposition.utils';
import { StoryGuideExportQueryDto, StoryGuideFileQueryDto, StoryGuideRestoreDto } from '../dto/story-guide.dto';
import { StoryGuideExportService } from './story-guide-export.service';
import { StoryGuideRestoreService } from './story-guide-restore.service';

/** Takes a book's story guide out as a file, and puts back the one an import replaced. */
@Controller('books/:bookId/story-guide')
@RequirePermission(Permission.LibraryGenerateStoryGuide)
export class StoryGuideFilesController {
  constructor(
    private readonly exports: StoryGuideExportService,
    private readonly restores: StoryGuideRestoreService,
  ) {}

  /** What the file would hold. */
  @Get('export')
  describe(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Query() query: StoryGuideFileQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<StoryGuideExport> {
    return this.exports.describe(bookId, query.fileId, user);
  }

  /** Packed already: compressed on the way, the browser would unpack it and save something else. */
  @Get('file')
  @RouteConfig({ compress: false })
  async file(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Query() query: StoryGuideExportQueryDto,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const { fileName, bytes } = await this.exports.file(bookId, query.fileId, query.fixes ?? 'include', user);
    reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', contentDispositionHeader('attachment', fileName, 'guide.storyguide'))
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(bytes);
  }

  /** `409` with the status while a guide is being built. Asked again about the same guide, it changes nothing. */
  @Post('previous/restore')
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot replace story guides')
  async restore(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Body() dto: StoryGuideRestoreDto,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const { building, status } = await this.restores.restore(bookId, dto.fileId, dto.tag, user);
    reply.status(building ? HttpStatus.CONFLICT : HttpStatus.OK).send(status);
  }
}
