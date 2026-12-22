import { Permission } from '@bookorbit/types';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { MultipartRequest } from '../../common/types/multipart-request';
import type { RequestUser } from '../../common/types/request-user';
import { CoverService } from './cover.service';
import { SearchCoversQueryDto } from './dto/search-covers-query.dto';
import { UploadCoverFromUrlDto } from './dto/upload-cover-from-url.dto';
import { ProxyCoverQueryDto } from './dto/proxy-cover-query.dto';
import { CoverMediumQueryDto } from './dto/cover-medium-query.dto';

@Controller('books')
export class CoverController {
  constructor(private readonly coverService: CoverService) {}

  @Get('cover/providers')
  @RequirePermission(Permission.LibraryEditMetadata)
  listProviders() {
    return this.coverService.listProviders();
  }

  @Get('cover/search')
  @RequirePermission(Permission.LibraryEditMetadata)
  async searchCovers(@Query() query: SearchCoversQueryDto) {
    return this.coverService.searchCovers({
      title: query.title,
      author: query.author,
      isAudiobook: query.isAudiobook,
      provider: query.provider,
    });
  }

  @Get('cover/proxy')
  @RequirePermission(Permission.LibraryEditMetadata)
  async proxyImage(@Query() query: ProxyCoverQueryDto, @Res() res: FastifyReply) {
    const { buffer, contentType } = await this.coverService.proxyImage(query.url);
    res.type(contentType).send(buffer);
  }

  @Post(':id/cover')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata)
  async uploadCover(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: RequestUser,
    @Req() req: MultipartRequest,
    @Query() query?: CoverMediumQueryDto,
  ) {
    const data = await req.file();
    if (!data) throw new BadRequestException('No file provided');
    const buffer = await data.toBuffer();
    if (query?.medium) await this.coverService.uploadCover(id, buffer, data.mimetype, user, query.medium);
    else await this.coverService.uploadCover(id, buffer, data.mimetype, user);
  }

  @Post(':id/cover/from-url')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata)
  uploadCoverFromUrl(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UploadCoverFromUrlDto,
    @CurrentUser() user: RequestUser,
    @Query() query?: CoverMediumQueryDto,
  ) {
    return query?.medium
      ? this.coverService.uploadCoverFromUrl(id, dto.url, user, query.medium)
      : this.coverService.uploadCoverFromUrl(id, dto.url, user);
  }

  @Delete(':id/cover')
  @RequirePermission(Permission.LibraryEditMetadata)
  async deleteCover(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser, @Query() query?: CoverMediumQueryDto) {
    const coverSource = query?.medium ? await this.coverService.deleteCover(id, user, query.medium) : await this.coverService.deleteCover(id, user);
    return { coverSource };
  }
}
