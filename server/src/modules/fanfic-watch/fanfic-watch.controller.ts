import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Query, Req } from '@nestjs/common';
import { FANFIC_SITES, Permission, type FanficSite } from '@bookorbit/types';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Min, ValidateIf } from 'class-validator';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { KeyReadSafe } from '../../common/decorators/api-key-policy.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { MultipartRequest } from '../../common/types/multipart-request';
import type { RequestUser } from '../../common/types/request-user';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { ListFanficWatchesQueryDto } from './dto/list-fanfic-watches-query.dto';
import { ReportFanficUpdateDto } from './dto/report-fanfic-update.dto';
import { UpsertFanficWatchDto } from './dto/upsert-fanfic-watch.dto';
import { FanficWatchService } from './fanfic-watch.service';

class ReplaceFanficQueryDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @Type(() => Number)
  @IsInt()
  @Min(0)
  chapterCount?: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @Type(() => Number)
  @IsInt()
  @Min(0)
  wordCount?: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsISO8601()
  updatedAt?: string;

  @IsOptional()
  @IsString()
  @IsIn(FANFIC_SITES)
  site?: FanficSite;
}

@Controller()
export class FanficWatchController {
  constructor(
    private readonly fanficWatchService: FanficWatchService,
    private readonly appSettings: AppSettingsService,
  ) {}

  @Get('fanfic-watches')
  @KeyReadSafe()
  list(@CurrentUser() user: RequestUser, @Query() query: ListFanficWatchesQueryDto) {
    return this.fanficWatchService.list(user, query);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get('books/:bookId/fanfic-watch')
  @KeyReadSafe()
  getOne(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.fanficWatchService.getForBook(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Put('books/:bookId/fanfic-watch')
  upsert(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: UpsertFanficWatchDto, @CurrentUser() user: RequestUser) {
    return this.fanficWatchService.upsert(bookId, user, dto);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post('books/:bookId/fanfic-watch/report-update')
  @HttpCode(HttpStatus.OK)
  reportUpdate(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: ReportFanficUpdateDto, @CurrentUser() user: RequestUser) {
    return this.fanficWatchService.reportUpdate(bookId, user, dto);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post('books/:bookId/fanfic-watch/pull')
  @HttpCode(HttpStatus.OK)
  requestPull(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.fanficWatchService.requestPull(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post('books/:bookId/fanfic-watch/dismiss')
  @HttpCode(HttpStatus.OK)
  dismiss(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.fanficWatchService.dismiss(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post('books/:bookId/fanfic-watch/replace')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.LibraryUpload)
  async replace(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Query() query: ReplaceFanficQueryDto,
    @CurrentUser() user: RequestUser,
    @Req() req: MultipartRequest,
  ) {
    const limitMb = await this.appSettings.getMaxUploadSizeMb();
    const data = await req.file({ limits: { fileSize: limitMb * 1024 * 1024 } });
    if (!data) throw new BadRequestException('No file provided');

    return this.fanficWatchService.replaceEpub(bookId, user, data.filename, data.file, {
      chapterCount: query.chapterCount,
      wordCount: query.wordCount,
      updatedAt: query.updatedAt,
      site: query.site,
    });
  }
}
