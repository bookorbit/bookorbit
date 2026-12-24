import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { KOREADER_DASHBOARD_SECTION_TYPE } from '@bookorbit/types';
import type { KoreaderDashboardSectionType } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { KoreaderAuthGuard } from './koreader-auth.guard';
import { KoreaderCatalogService } from './koreader-catalog.service';
import {
  KoreaderCatalogBookDetailQueryDto,
  KoreaderCatalogDownloadQueryDto,
  KoreaderCatalogBooksQueryDto,
  KoreaderCatalogBooksSearchDto,
  KoreaderCatalogDashboardQueryDto,
  KoreaderCatalogDashboardSectionQueryDto,
  KoreaderCatalogDeviceBooksDto,
  KoreaderCatalogManifestQueryDto,
  KoreaderCatalogSectionQueryDto,
  KoreaderCatalogSetRatingDto,
  KoreaderCatalogSetReadStatusDto,
} from './dto/koreader-catalog-query.dto';

@Public()
@UseGuards(KoreaderAuthGuard)
@Controller('koreader/plugin/catalog')
export class KoreaderCatalogController {
  constructor(private readonly catalogService: KoreaderCatalogService) {}

  @Get('root')
  @Header('Cache-Control', 'private, max-age=30')
  root() {
    return this.catalogService.getRoot();
  }

  @Get('dashboard')
  @Header('Cache-Control', 'private, max-age=30')
  dashboard(@CurrentUser() user: RequestUser, @Query() query: KoreaderCatalogDashboardQueryDto) {
    const section = query.section ? { type: query.section, ...(query.smartScopeId ? { smartScopeId: query.smartScopeId } : {}) } : undefined;
    return this.catalogService.getDashboard(user, section);
  }

  @Get('dashboard/discover')
  @Header('Cache-Control', 'no-store')
  discover(@CurrentUser() user: RequestUser) {
    return this.catalogService.getDiscover(user);
  }

  @Get('dashboard/sections/:type')
  @Header('Cache-Control', 'no-store')
  dashboardSection(
    @CurrentUser() user: RequestUser,
    @Param('type', new ParseEnumPipe(KOREADER_DASHBOARD_SECTION_TYPE)) type: KoreaderDashboardSectionType,
    @Query() query: KoreaderCatalogDashboardSectionQueryDto,
  ) {
    return this.catalogService.getDashboardSection(user, { type, ...(query.smartScopeId ? { smartScopeId: query.smartScopeId } : {}) });
  }

  @Get('sections/:section')
  @Header('Cache-Control', 'private, max-age=30')
  sections(@CurrentUser() user: RequestUser, @Param('section') section: string, @Query() query: KoreaderCatalogSectionQueryDto) {
    return this.catalogService.getSectionEntries(user, section, query);
  }

  @Get('books')
  @Header('Cache-Control', 'private, max-age=30')
  books(@CurrentUser() user: RequestUser, @Query() query: KoreaderCatalogBooksQueryDto) {
    return this.catalogService.getBooksPage(user, query);
  }

  @Post('books/query')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  booksQuery(@CurrentUser() user: RequestUser, @Body() body: KoreaderCatalogBooksSearchDto) {
    return this.catalogService.getBooksPage(user, body);
  }

  @Post('books/device')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  deviceBooks(@CurrentUser() user: RequestUser, @Body() body: KoreaderCatalogDeviceBooksDto) {
    return this.catalogService.getDeviceBooks(user, body.ids);
  }

  @Get('manifest')
  @Header('Cache-Control', 'no-store')
  manifest(@CurrentUser() user: RequestUser, @Query() query: KoreaderCatalogManifestQueryDto) {
    return this.catalogService.getBulkManifest(user, query);
  }

  @Get('books/:bookId')
  @Header('Cache-Control', 'private, max-age=30')
  bookDetail(@CurrentUser() user: RequestUser, @Param('bookId', ParseIntPipe) bookId: number, @Query() query: KoreaderCatalogBookDetailQueryDto) {
    return this.catalogService.getBookDetail(user, bookId, query.deviceId, query.variant);
  }

  @Put('books/:bookId/read-status')
  setReadStatus(@CurrentUser() user: RequestUser, @Param('bookId', ParseIntPipe) bookId: number, @Body() body: KoreaderCatalogSetReadStatusDto) {
    return this.catalogService.setReadStatus(user, bookId, body.status);
  }

  @Put('books/:bookId/rating')
  setRating(@CurrentUser() user: RequestUser, @Param('bookId', ParseIntPipe) bookId: number, @Body() body: KoreaderCatalogSetRatingDto) {
    return this.catalogService.setRating(user, bookId, body.rating ?? null);
  }

  @Get('books/:bookId/thumbnail')
  thumbnail(
    @CurrentUser() user: RequestUser,
    @Param('bookId', ParseIntPipe) bookId: number,
    @Res() reply: FastifyReply,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    return this.catalogService.streamThumbnail(user, bookId, reply, ifNoneMatch);
  }

  @Get('authors/:authorId/photo')
  authorPhoto(
    @CurrentUser() user: RequestUser,
    @Param('authorId', ParseIntPipe) authorId: number,
    @Res() reply: FastifyReply,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    return this.catalogService.streamAuthorPhoto(user, authorId, reply, ifNoneMatch);
  }

  @Get('files/:fileId/download')
  download(
    @CurrentUser() user: RequestUser,
    @Param('fileId', ParseIntPipe) fileId: number,
    @Res() reply: FastifyReply,
    @Query() query: KoreaderCatalogDownloadQueryDto = {},
  ) {
    return this.catalogService.streamFile(user, fileId, reply, query.variant, query.selection);
  }
}
