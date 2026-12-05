import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  Permission,
  STORY_GUIDE_IMPORT_MAX_BYTES,
  type StoryGuideImport,
  type StoryGuideImportList,
  type StoryGuideImportsChanged,
} from '@bookorbit/types';

import { InteractiveOnly } from '../../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../../common/decorators/forbid-permission.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { MultipartRequest } from '../../../common/types/multipart-request';
import type { RequestUser } from '../../../common/types/request-user';
import {
  StoryGuideImportBookDto,
  StoryGuideImportDecideAllDto,
  StoryGuideImportDecisionDto,
  StoryGuideImportGroupDto,
  StoryGuideImportListQueryDto,
  StoryGuideImportQueryDto,
} from '../dto/story-guide.dto';
import { StoryGuideImportsService } from './story-guide-imports.service';

/** Dropping a folder of guides sends one request a file. */
const UPLOAD_THROTTLE = { default: { limit: 600, ttl: 60_000 } };
const PAGE = 25;
const DEMO_MESSAGE = 'Demo-restricted account cannot import story guides';

/**
 * Story guides from files. An import is checked after the request, with everything its account may
 * open, so an API key, which may be limited to less, cannot start one.
 */
@Controller('story-guides/imports')
@InteractiveOnly()
@RequirePermission(Permission.LibraryGenerateStoryGuide)
@ForbidPermission(Permission.DemoRestricted, DEMO_MESSAGE)
export class StoryGuideImportsController {
  constructor(private readonly imports: StoryGuideImportsService) {}

  /** A file that cannot be used is an import too, `refused` with the reason. */
  @Post()
  @Throttle(UPLOAD_THROTTLE)
  async create(@Query() query: StoryGuideImportQueryDto, @CurrentUser() user: RequestUser, @Req() req: MultipartRequest): Promise<StoryGuideImport> {
    const file = await req.file({ limits: { fileSize: STORY_GUIDE_IMPORT_MAX_BYTES, files: 1 } });
    if (!file) throw new BadRequestException('No file provided');
    const bytes = await file.toBuffer().catch((error: unknown) => {
      if (file.file.truncated) return null;
      throw error;
    });
    const { bookId = null, fileId = null, batchId, files = 1 } = query;
    const batch = batchId ? { id: batchId, files } : null;
    return this.imports.create({ bookId, fileId, batch }, { fileName: file.filename, bytes }, user);
  }

  /** The caller's own imports: one group of them, and how many there are of each. */
  @Get()
  list(@Query() { group, offset = 0, limit = PAGE }: StoryGuideImportListQueryDto, @CurrentUser() user: RequestUser): Promise<StoryGuideImportList> {
    return this.imports.list(group, offset, limit, user);
  }

  /** One decision about every import that waits for one. */
  @Post('decide')
  @HttpCode(HttpStatus.OK)
  async decideAll(@Body() dto: StoryGuideImportDecideAllDto, @CurrentUser() user: RequestUser): Promise<StoryGuideImportsChanged> {
    return { changed: await this.imports.decideAll(dto.use, new Date(dto.asOf), user) };
  }

  /** Forgets every import of a group. Those being checked end without changing anything. */
  @Delete()
  async removeGroup(@Query() { group }: StoryGuideImportGroupDto, @CurrentUser() user: RequestUser): Promise<StoryGuideImportsChanged> {
    return { changed: await this.imports.removeGroup(group, user) };
  }

  @Get(':id')
  find(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser): Promise<StoryGuideImport> {
    return this.imports.find(id, user);
  }

  /** Uses the guide, or keeps things as they are. */
  @Post(':id/decide')
  @HttpCode(HttpStatus.OK)
  decide(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: StoryGuideImportDecisionDto,
    @CurrentUser() user: RequestUser,
  ): Promise<StoryGuideImport> {
    return this.imports.decide(id, dto, user);
  }

  /** Keeps a refused guide until a book arrives that it is for. */
  @Post(':id/wait')
  @HttpCode(HttpStatus.OK)
  wait(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser): Promise<StoryGuideImport> {
    return this.imports.wait(id, user);
  }

  /** Tries a refused or waiting guide on another book, or on the same one again. */
  @Post(':id/book')
  @HttpCode(HttpStatus.OK)
  moveTo(@Param('id', ParseIntPipe) id: number, @Body() dto: StoryGuideImportBookDto, @CurrentUser() user: RequestUser): Promise<StoryGuideImport> {
    return this.imports.moveTo(id, dto.bookId, dto.fileId, user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser): Promise<void> {
    await this.imports.remove(id, user);
  }
}
