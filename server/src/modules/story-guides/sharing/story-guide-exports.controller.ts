import { Body, Controller, HttpCode, HttpStatus, Post, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { Permission, type StoryGuideExportPreview } from '@bookorbit/types';

import { KeyReadSafe } from '../../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../../common/decorators/forbid-permission.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { StoryGuideExportManyDto } from '../dto/story-guide.dto';
import { StoryGuideBulkExportService } from './story-guide-bulk-export.service';

const DEMO_MESSAGE = 'Demo-restricted account cannot export many story guides';

/** Takes many guides out as one ZIP. They are `POST` for the books they name, and change nothing. */
@Controller('story-guides/export')
@RequirePermission(Permission.LibraryGenerateStoryGuide)
@ForbidPermission(Permission.DemoRestricted, DEMO_MESSAGE)
export class StoryGuideExportsController {
  constructor(private readonly exports: StoryGuideBulkExportService) {}

  @Post('preview')
  @KeyReadSafe()
  @HttpCode(HttpStatus.OK)
  preview(@Body() dto: StoryGuideExportManyDto, @CurrentUser() user: RequestUser): Promise<StoryGuideExportPreview> {
    return this.exports.preview(dto, user);
  }

  @Post()
  @KeyReadSafe()
  @HttpCode(HttpStatus.OK)
  @RouteConfig({ compress: false })
  async download(@Body() dto: StoryGuideExportManyDto, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply): Promise<void> {
    await this.exports.send(dto, user, reply.raw);
  }
}
