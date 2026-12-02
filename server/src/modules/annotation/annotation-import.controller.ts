import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import { ANNOTATION_IMPORT_MAX_FILE_BYTES, Permission } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import type { MultipartRequest } from '../../common/types/multipart-request';
import type { RequestUser } from '../../common/types/request-user';
import { AnnotationImportService } from './annotation-import.service';
import { AnnotationImportBooksQueryDto, AnnotationImportCheckDto, AnnotationImportDto } from './dto/annotation-import.dto';

/** One book's rows come back as JSON, which spells out more than the file they were read from. */
const BOOK_BODY_LIMIT_BYTES = ANNOTATION_IMPORT_MAX_FILE_BYTES * 3;
const DEMO_MESSAGE = 'Demo-restricted account cannot import highlights';

@Controller('annotations/import')
export class AnnotationImportController {
  constructor(private readonly importService: AnnotationImportService) {}

  @Post('read')
  @HttpCode(200)
  @ForbidPermission(Permission.DemoRestricted, DEMO_MESSAGE)
  async read(@CurrentUser() user: RequestUser, @Req() req: MultipartRequest) {
    const file = await req.file({ limits: { fileSize: ANNOTATION_IMPORT_MAX_FILE_BYTES, files: 1 } });
    if (!file) throw new BadRequestException('No file provided');
    return this.importService.read(user, await file.toBuffer());
  }

  @Get('books')
  searchBooks(@CurrentUser() user: RequestUser, @Query() query: AnnotationImportBooksQueryDto) {
    return this.importService.searchBooks(user, query);
  }

  @Post('check')
  @HttpCode(200)
  @RouteConfig({ bodyLimit: BOOK_BODY_LIMIT_BYTES })
  @ForbidPermission(Permission.DemoRestricted, DEMO_MESSAGE)
  check(@CurrentUser() user: RequestUser, @Body() dto: AnnotationImportCheckDto) {
    return this.importService.check(user, dto);
  }

  @Post()
  @HttpCode(200)
  @RouteConfig({ bodyLimit: BOOK_BODY_LIMIT_BYTES })
  @ForbidPermission(Permission.DemoRestricted, DEMO_MESSAGE)
  importBook(@CurrentUser() user: RequestUser, @Body() dto: AnnotationImportDto) {
    return this.importService.importBook(user, dto);
  }
}
