import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  ParseBoolPipe,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import { ZipArchive } from 'archiver';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import type { FastifyReply } from 'fastify';
import { RouteConfig } from '@nestjs/platform-fastify';
import { KeyReadSafe } from '../../common/decorators/api-key-policy.decorator';
import { ClientLabel } from '../../common/decorators/client-label.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequestAbortInterceptor } from '../../common/interceptors/request-abort.interceptor';
import { SaveCawpileDto } from '../../common/dto/save-cawpile.dto';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { sendFileResponse } from '../../common/utils/file-range-response.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import { imageContentTypeFromPath } from '../../common/image-content-type';
import type { RequestUser } from '../../common/types/request-user';
import { BulkRunsService } from '../bulk-runs/bulk-runs.service';
import { FileWriteService } from '../file-write/file-write.service';
import { BookService } from './book.service';
import { openDeliveryStream } from './delivery-stream';
import { BookQueryPipe } from './pipes/book-query.pipe';
import { BulkBookIdsDto } from './dto/bulk-book-ids.dto';
import { BulkRefreshMetadataDto } from './dto/bulk-refresh-metadata.dto';
import { BulkSetStatusDto } from './dto/bulk-set-status.dto';
import { BulkSetRatingDto } from './dto/bulk-set-rating.dto';
import { BulkSetMetadataDto } from './dto/bulk-set-metadata.dto';
import { BulkUpdateTagsDto } from './dto/bulk-update-tags.dto';
import { BulkSetMetadataLockDto } from './dto/bulk-set-metadata-lock.dto';
import { BulkEditMetadataDto } from './dto/bulk-edit-metadata.dto';
import { DeleteBooksDto } from './dto/delete-books.dto';
import { ExportBooksDto } from './dto/export-books.dto';
import { MetadataExportDto } from './dto/metadata-export.dto';
import { SaveProgressDto } from './dto/save-progress.dto';
import { UpsertAudioProgressDto } from './dto/upsert-audio-progress.dto';
import { UpdateBookMetadataAndLocksDto } from './dto/update-book-metadata-and-locks.dto';
import { UpdateBookMetadataDto } from './dto/update-book-metadata.dto';
import { UpdateBookAddedAtDto } from './dto/update-book-added-at.dto';
import { CoverImageQueryDto, ThumbnailQueryDto } from './dto/cover-read-query.dto';
import { ReExtractCoverQueryDto } from './dto/re-extract-cover-query.dto';
import { UpdatePersonalNoteDto } from './dto/update-personal-note.dto';
import { UpdatePersonalRatingDto } from './dto/update-personal-rating.dto';
import { SearchBooksDto } from './dto/search-books.dto';
import { UpdateBookFileDto } from './dto/update-book-file.dto';
import { SetStatusDto } from '../user-book-status/dto/set-status.dto';
import { Permission, AuditAction, AuditResource } from '@bookorbit/types';
import type { BookDeletionAuditMeta } from '@bookorbit/types';
import type { BookIsbnCandidates, BookQuery } from '@bookorbit/types';
import { UpdateBookMetadataLocksDto } from '../book-metadata-lock/dto/update-book-metadata-locks.dto';
import { UpdateReadAloudSyncSettingsDto } from './dto/update-read-aloud-sync-settings.dto';

function shouldSyncFileWrite(value: string | undefined): boolean {
  return value === 'true';
}

const AUDIO_MIME_TYPES: Record<string, string> = {
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

const BOOK_MIME_TYPES: Record<string, string> = {
  epub: 'application/epub+zip',
  kepub: 'application/epub+zip',
  pdf: 'application/pdf',
  djvu: 'image/vnd.djvu',
  mobi: 'application/x-mobipocket-ebook',
  azw: 'application/vnd.amazon.ebook',
  azw3: 'application/vnd.amazon.ebook',
  fb2: 'application/x-fictionbook+xml',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  cb7: 'application/x-cb7',
};

function resolveAudioMimeType(format: string | null): string | null {
  return format ? (AUDIO_MIME_TYPES[format.toLowerCase()] ?? null) : null;
}

function resolveBookMimeType(format: string): string {
  return resolveAudioMimeType(format) ?? BOOK_MIME_TYPES[format.toLowerCase()] ?? 'application/octet-stream';
}

@Controller('books')
export class BookController {
  private readonly logger = new Logger(BookController.name);

  constructor(
    private readonly bookService: BookService,
    private readonly fileWriteService: FileWriteService,
    private readonly bulkRuns: BulkRunsService,
  ) {}

  @Post('embed-all')
  @RequirePermission(Permission.ManageAppSettings)
  embedAll() {
    return this.bookService.embedAll();
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryDeleteBooks)
  @Auditable({
    action: AuditAction.BookBulkDelete,
    resource: AuditResource.Book,
    getResourceId: (_req, responseBody) => {
      const result = responseBody as BookDeletionAuditMeta;
      return result.total === 1 ? result.books[0]?.id : undefined;
    },
    getMeta: (_req, responseBody) => {
      const result = responseBody as BookDeletionAuditMeta;
      return {
        total: result.total,
        books: result.books,
        omitted: result.omitted,
      };
    },
    description: (_req, responseBody) => {
      const result = responseBody as BookDeletionAuditMeta;
      if (result.total === 1) {
        const book = result.books[0];
        return book?.title ? `Deleted "${book.title}" (#${book.id})` : `Deleted book #${book?.id ?? 'unknown'}`;
      }
      return `Deleted ${result.total} books`;
    },
  })
  async deleteBooks(@Body() dto: DeleteBooksDto, @CurrentUser() user: RequestUser) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user, 'editor');
    return this.bookService.deleteBooks(ids, user);
  }

  // Must be before @Get(':id') so NestJS does not treat 'search' as an :id param
  @Get('search')
  searchBooks(@Query() dto: SearchBooksDto, @CurrentUser() user: RequestUser) {
    return this.bookService.searchAcrossLibraries(dto.q, dto.limit ?? 10, user);
  }

  @Post('query')
  @UseInterceptors(RequestAbortInterceptor)
  @KeyReadSafe()
  globalQuery(
    @Body(BookQueryPipe) query: BookQuery,
    @CurrentUser() user: RequestUser,
    @Query('matchAllTerms', new DefaultValuePipe(false), ParseBoolPipe) matchAllTerms: boolean,
  ) {
    return this.bookService.globalQuery(user, query, matchAllTerms);
  }

  @Post('bulk-refresh-metadata')
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  async bulkRefreshMetadata(@Body() dto: BulkRefreshMetadataDto, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user, 'editor');
    await this.bulkRuns.startAndStream(reply, {
      kind: 'book-refresh-metadata',
      subjectIds: ids,
      options: dto.ignoreCache === true ? { ignoreCache: true } : {},
      actor: user,
      audit: {
        action: AuditAction.BookBulkMetadataRefresh,
        resource: AuditResource.Book,
        description: (count) => `Bulk refreshed metadata for ${count} book${count !== 1 ? 's' : ''}`,
      },
    });
  }

  @Post('bulk-re-extract-cover')
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  async bulkReExtractCover(@Body() dto: BulkBookIdsDto, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user, 'editor');
    await this.bulkRuns.startAndStream(reply, {
      kind: 'book-re-extract-cover',
      subjectIds: ids,
      actor: user,
      audit: {
        action: AuditAction.BookBulkCoverReextract,
        resource: AuditResource.Book,
        description: (count) => `Bulk re-extracted covers for ${count} book${count !== 1 ? 's' : ''}`,
      },
    });
  }

  @Post('bulk-reset-sort-title')
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  async bulkResetSortTitle(@Body() dto: BulkBookIdsDto, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user, 'editor');
    await this.bulkRuns.startAndStream(reply, {
      kind: 'book-reset-sort-title',
      subjectIds: ids,
      actor: user,
      audit: {
        action: AuditAction.BookBulkResetSortTitle,
        resource: AuditResource.Book,
        description: (count) => `Bulk reset sort titles for ${count} book${count !== 1 ? 's' : ''}`,
      },
    });
  }

  @Post('bulk-embed-audio-cover')
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  async bulkEmbedAudioCover(@Body() dto: BulkBookIdsDto, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user, 'editor');
    await this.bulkRuns.startAndStream(reply, {
      kind: 'book-embed-audio-cover',
      subjectIds: ids,
      actor: user,
      audit: {
        action: AuditAction.BookBulkEmbedAudioCover,
        resource: AuditResource.Book,
        description: (count) => `Bulk embedded audiobook covers for ${count} book${count !== 1 ? 's' : ''}`,
      },
    });
  }

  @Post(':id/re-extract-cover')
  @RequirePermission(Permission.LibraryEditMetadata)
  reExtractCover(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser, @Query() query?: ReExtractCoverQueryDto) {
    return this.bookService.reExtractCover(id, user, query?.medium, query?.replaceCustom === 'true');
  }

  @Post('export')
  @KeyReadSafe()
  @RequirePermission(Permission.LibraryDownload)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk downloads')
  async exportBooks(@Body() dto: ExportBooksDto, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const scope = dto.audioOnly ? 'audio' : dto.allFormats ? 'all' : 'primary';
    await this.streamBookExport(dto.bookIds, scope, user, reply);
  }

  @Get('export/download')
  @RequirePermission(Permission.LibraryDownload)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk downloads')
  async exportBooksDownload(
    @Query('bookIds') bookIdsQuery: string | undefined,
    @Query('scope') scopeQuery: string | undefined,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
  ) {
    const bookIds = this.parseBookIdsQuery(bookIdsQuery);
    const scope = this.parseExportScopeQuery(scopeQuery);
    await this.streamBookExport(bookIds, scope, user, reply);
  }

  @Post('metadata-export/preflight')
  @KeyReadSafe()
  @RequirePermission(Permission.LibraryDownload)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk downloads')
  metadataExportPreflight(@Body() dto: MetadataExportDto, @CurrentUser() user: RequestUser) {
    return this.bookService.getMetadataExportPreflight(dto, user);
  }

  @Post('metadata-export/download')
  @KeyReadSafe()
  @RequirePermission(Permission.LibraryDownload)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk downloads')
  async downloadMetadataExport(@Body() dto: MetadataExportDto, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const event = 'book.export_metadata';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} format=${dto.format} scope=${dto.query ? 'all-matching' : 'selected'} - export started`);
    const releaseExportSlot = this.bookService.acquireExportSlot(user.id);
    try {
      const exported = await this.bookService.buildMetadataExport(dto, user);

      reply.raw.setHeader('Content-Type', exported.contentType);
      reply.raw.setHeader('Content-Disposition', contentDispositionHeader('attachment', exported.fileName, 'book-metadata-export'));
      reply.send(exported.content);

      this.logger.log(
        `[${event}] [end] userId=${user.id} format=${dto.format} scope=${exported.preflight.scope} rows=${exported.preflight.rowCount} durationMs=${Date.now() - startedAt} - export completed`,
      );
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} format=${dto.format} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - export failed`,
      );
      throw err;
    } finally {
      releaseExportSlot();
    }
  }

  private async streamBookExport(bookIds: number[], scope: 'primary' | 'all' | 'audio', user: RequestUser, reply: FastifyReply) {
    const event = 'book.export_books';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${bookIds.length} scope=${scope} - export books started`);
    const releaseExportSlot = this.bookService.acquireExportSlot(user.id);
    let plannedFiles = 0;
    let projectedBytes = 0;
    const archive = new ZipArchive({ zlib: { level: 0 } });
    let clientDisconnected = false;
    const handleDisconnect = () => {
      clientDisconnected = true;
      archive.abort();
    };
    reply.raw.on('close', handleDisconnect);
    reply.raw.on('aborted', handleDisconnect);
    const archiveFailure = new Promise<never>((_, reject) => {
      archive.on('warning', reject);
      archive.on('error', reject);
    });
    try {
      const plan = await this.bookService.getExportFiles(bookIds, user, scope);
      plannedFiles = plan.files.length;
      projectedBytes = plan.projectedBytes;

      reply.raw.setHeader('Content-Type', 'application/zip');
      reply.raw.setHeader('Content-Disposition', contentDispositionHeader('attachment', plan.archiveFilename || 'books.zip', 'books.zip'));
      archive.pipe(reply.raw);
      for (const file of plan.files) {
        archive.file(file.absolutePath, { name: file.zipPath });
      }
      await Promise.race([archive.finalize(), archiveFailure]);

      if (!clientDisconnected) {
        this.logger.log(
          `[${event}] [end] userId=${user.id} count=${bookIds.length} scope=${scope} files=${plannedFiles} projectedBytes=${projectedBytes} durationMs=${Date.now() - startedAt} - export books completed`,
        );
      }
    } catch (err) {
      if (clientDisconnected) {
        this.logger.log(
          `[${event}] [end] userId=${user.id} count=${bookIds.length} scope=${scope} files=${plannedFiles} projectedBytes=${projectedBytes} durationMs=${Date.now() - startedAt} disconnected=true - export books disconnected`,
        );
        return;
      }

      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} count=${bookIds.length} scope=${scope} files=${plannedFiles} projectedBytes=${projectedBytes} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - export books failed`,
      );
      throw err;
    } finally {
      releaseExportSlot();
      reply.raw.off('close', handleDisconnect);
      reply.raw.off('aborted', handleDisconnect);
    }
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Get(':id/cover')
  @RouteConfig({ compress: false })
  async getCover(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
    @Query() query: CoverImageQueryDto = {},
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const coverPath = await this.bookService.getCoverPath(id, user, { medium: query.medium, strict: query.strict, size: query.size });
    if (!coverPath) throw new NotFoundException(`No cover for book ${id}`);

    const { mtimeMs } = await stat(coverPath);
    const etag = `"${Math.floor(mtimeMs)}"`;
    const cacheControl = query.t ? 'public, max-age=31536000, immutable' : 'private, max-age=86400';

    if (ifNoneMatch === etag) {
      reply.status(304).header('Cache-Control', cacheControl).header('ETag', etag).send();
      return;
    }

    const contentType = imageContentTypeFromPath(coverPath);
    reply.header('Cache-Control', cacheControl);
    reply.header('ETag', etag);
    reply.type(contentType);
    reply.send(createReadStream(coverPath));
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Get(':id/thumbnail')
  @RouteConfig({ compress: false })
  async getThumbnail(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
    @Query() query: ThumbnailQueryDto = {},
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const thumbnailPath = await this.bookService.getThumbnailPath(id, user, {
      medium: query.medium,
      strict: query.strict,
      preferredMediaKind: query.preferredMediaKind,
    });
    if (!thumbnailPath) throw new NotFoundException(`No thumbnail for book ${id}`);

    const { mtimeMs } = await stat(thumbnailPath);
    const etag = `"${Math.floor(mtimeMs)}"`;
    const cacheControl = query.t ? 'public, max-age=31536000, immutable' : 'private, max-age=86400';

    if (ifNoneMatch === etag) {
      reply.status(304).header('Cache-Control', cacheControl).header('ETag', etag).send();
      return;
    }

    reply.header('Cache-Control', cacheControl);
    reply.header('ETag', etag);
    reply.type('image/jpeg');
    reply.send(createReadStream(thumbnailPath));
  }

  // Flat file routes — no bookId needed since fileId is globally unique.
  // These MUST come before `:id/*` routes to avoid NestJS matching 'files' as :id.

  @Get('files/:fileId/serve')
  @RouteConfig({ compress: false })
  async serveFile(
    @Param('fileId', ParseIntPipe) fileId: number,
    @CurrentUser() user: RequestUser,
    @Headers('range') rangeHeader: string | undefined,
    @Res() reply: FastifyReply,
    @Headers('if-range') ifRange?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const file = await this.bookService.getFileInfo(fileId, user);
    if (resolveAudioMimeType(file.format)) throw new NotFoundException('File route not found');

    reply.header('Content-Disposition', contentDispositionHeader('inline', file.originalFilename, 'download'));
    reply.type(resolveBookMimeType(file.format));
    sendFileResponse(reply, { id: fileId, path: file.path, size: file.size, mtimeMs: file.mtimeMs }, { range: rangeHeader, ifRange, ifNoneMatch });
  }

  @Get('files/:fileId/download')
  @RequirePermission(Permission.LibraryDownload)
  @RouteConfig({ compress: false })
  async downloadFile(
    @Param('fileId', ParseIntPipe) fileId: number,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
    @Headers('range') rangeHeader?: string,
    @Headers('if-range') ifRange?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const event = 'book.download_file';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] fileId=${fileId} userId=${user.id} - download file started`);
    try {
      const { path, size, mtimeMs, format, bookId, mediaOverlayAvailable } = await this.bookService.getFileInfo(fileId, user);
      const mimeType = resolveBookMimeType(format);
      const filename = await this.bookService.resolveDownloadFilename({
        bookId,
        absolutePath: path,
        format: format === 'unknown' ? null : format,
        mediaOverlayAvailable,
      });

      reply.header('Content-Disposition', contentDispositionHeader('attachment', filename, 'download'));
      reply.type(mimeType);
      sendFileResponse(reply, { id: fileId, path, size, mtimeMs }, { range: rangeHeader, ifRange, ifNoneMatch });
      this.logger.log(
        `[${event}] [end] fileId=${fileId} userId=${user.id} durationMs=${Date.now() - startedAt} sizeBytes=${size} - download file completed`,
      );
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] fileId=${fileId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - download file failed`,
      );
      throw err;
    }
  }

  @Get('files/:fileId/audioless-epub/download')
  @RequirePermission(Permission.LibraryDownload)
  @RouteConfig({ compress: false })
  async downloadAudiolessEpub(@Param('fileId', ParseIntPipe) fileId: number, @CurrentUser() user: RequestUser, @Res() reply: FastifyReply) {
    const event = 'book.download_audioless_epub';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] fileId=${fileId} userId=${user.id} - audioless EPUB download started`);
    let removedEntries: number | null = 0;
    let sanitizedEntries: number | null = 0;
    let sizeBytes = 0;
    let clientDisconnected = false;
    const handleDisconnect = () => {
      clientDisconnected = true;
    };
    reply.raw.on('close', handleDisconnect);
    reply.raw.on('aborted', handleDisconnect);

    try {
      const result = await this.bookService.createAudiolessEpubDownload(fileId, user, { linkKoreaderHash: true });
      removedEntries = result.removedEntries;
      sanitizedEntries = result.sanitizedEntries;
      sizeBytes = result.size;
      const stream = result.artifact ? await openDeliveryStream(result.artifact) : createReadStream(result.path);
      reply.raw.once('close', () => stream.destroy());
      stream.once('close', () => {
        void result.cleanup();
      });
      if (clientDisconnected || reply.raw.destroyed) {
        stream.destroy();
        return;
      }

      reply.raw.setHeader('Content-Type', 'application/epub+zip');
      reply.raw.setHeader('Content-Disposition', contentDispositionHeader('attachment', result.filename, 'download'));
      reply.raw.setHeader('Content-Length', result.size);
      stream.once('end', () => {
        this.logger.log(
          `[${event}] [end] fileId=${fileId} userId=${user.id} durationMs=${Date.now() - startedAt} sizeBytes=${sizeBytes} removedEntries=${removedEntries} sanitizedEntries=${sanitizedEntries} hash=${result.koreaderHash.slice(0, 8)} - audioless EPUB download completed`,
        );
      });
      reply.send(stream);
    } catch (err) {
      if (clientDisconnected) {
        this.logger.log(
          `[${event}] [end] fileId=${fileId} userId=${user.id} durationMs=${Date.now() - startedAt} sizeBytes=${sizeBytes} removedEntries=${removedEntries} sanitizedEntries=${sanitizedEntries} disconnected=true - audioless EPUB download disconnected`,
        );
        return;
      }

      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] fileId=${fileId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - audioless EPUB download failed`,
      );
      throw err;
    } finally {
      reply.raw.off('close', handleDisconnect);
      reply.raw.off('aborted', handleDisconnect);
    }
  }

  @Get('files/:fileId/progress')
  async getFileProgress(@Param('fileId', ParseIntPipe) fileId: number, @CurrentUser() user: RequestUser) {
    return (
      (await this.bookService.getProgress(user.id, fileId, user)) ?? {
        cfi: null,
        pageNumber: null,
        positionSeconds: null,
        mediaOverlayFragment: null,
        mediaOverlaySectionIndex: null,
        percentage: 0,
        koboLocationSource: null,
        koboLocationType: null,
        koboLocationValue: null,
        koboContentSourceProgressPercent: null,
        koreaderProgress: null,
        narrationPercentage: null,
        narrationUpdatedAt: null,
        textUpdatedAt: null,
      }
    );
  }

  @Post('files/:fileId/progress')
  async saveFileProgress(
    @Param('fileId', ParseIntPipe) fileId: number,
    @Body() dto: SaveProgressDto,
    @CurrentUser() user: RequestUser,
    @ClientLabel() savedFrom: string | null,
  ) {
    await this.bookService.saveProgress(user.id, fileId, dto, user, undefined, savedFrom);
  }

  @Delete('files/:fileId/progress')
  @HttpCode(HttpStatus.NO_CONTENT)
  async clearFileProgress(@Param('fileId', ParseIntPipe) fileId: number, @CurrentUser() user: RequestUser) {
    await this.bookService.clearFileProgress(user.id, fileId, user);
  }

  /**
   * Renaming rewrites the file on disk, so it takes the same permission as any other
   * metadata-driven write rather than library access alone.
   */
  @Patch('files/:fileId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata)
  async renameFile(@Param('fileId', ParseIntPipe) fileId: number, @Body() dto: UpdateBookFileDto, @CurrentUser() user: RequestUser) {
    await this.bookService.renameFile(fileId, dto, user);
  }

  /**
   * Deleting removes the file from disk permanently. Verifying library access alone let an editor
   * without delete rights destroy content, which `DELETE /books` has never permitted.
   */
  @Delete('files/:fileId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryDeleteBooks)
  async deleteFile(@Param('fileId', ParseIntPipe) fileId: number, @CurrentUser() user: RequestUser) {
    await this.bookService.deleteFile(fileId, user);
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Get(':id/audio-progress')
  async getAudioProgress(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return (await this.bookService.getAudioProgress(user.id, id, user)) ?? null;
  }

  @Patch(':id/audio-progress')
  @HttpCode(HttpStatus.NO_CONTENT)
  async saveAudioProgress(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpsertAudioProgressDto,
    @CurrentUser() user: RequestUser,
    @ClientLabel() savedFrom: string | null,
  ) {
    await this.bookService.saveAudioProgress(user.id, id, dto, user, savedFrom);
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Get(':id/personal-note')
  @Header('Cache-Control', 'private, no-store')
  getPersonalNote(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.getPersonalNote(id, user);
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Patch(':id/personal-note')
  updatePersonalNote(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdatePersonalNoteDto, @CurrentUser() user: RequestUser) {
    return this.bookService.updatePersonalNote(id, dto, user);
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Patch(':id/personal-rating')
  updatePersonalRating(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdatePersonalRatingDto, @CurrentUser() user: RequestUser) {
    return this.bookService.updatePersonalRating(id, dto.rating, user);
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Put(':id/cawpile')
  saveCawpile(@Param('id', ParseIntPipe) id: number, @Body() dto: SaveCawpileDto, @CurrentUser() user: RequestUser) {
    return this.bookService.saveCawpile(id, dto, user);
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Delete(':id/cawpile')
  removeCawpile(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.removeCawpile(id, user);
  }

  @Patch(':id/metadata')
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookMetadataUpdate,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated metadata for book #${req.params['id']}`,
  })
  async updateMetadata(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBookMetadataDto,
    @CurrentUser() user: RequestUser,
    @Query('syncFileWrite') syncFileWrite?: string,
  ) {
    const sync = shouldSyncFileWrite(syncFileWrite);
    const result = await this.bookService.updateMetadata(id, dto, user, { postSaveMode: sync ? 'sync' : 'schedule' });
    return sync ? result : result.book;
  }

  @Patch(':id/added-at')
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookMetadataUpdate,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated added date for book #${req.params['id']}`,
  })
  updateAddedAt(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateBookAddedAtDto, @CurrentUser() user: RequestUser) {
    return this.bookService.updateAddedAt(id, dto, user);
  }

  @Patch(':id/metadata-and-locks')
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookMetadataUpdate,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated metadata and locks for book #${req.params['id']}`,
  })
  async updateMetadataAndLocks(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBookMetadataAndLocksDto,
    @CurrentUser() user: RequestUser,
    @Query('syncFileWrite') syncFileWrite?: string,
  ) {
    const sync = shouldSyncFileWrite(syncFileWrite);
    const result = await this.bookService.updateMetadataAndLocks(id, dto, user, { postSaveMode: sync ? 'sync' : 'schedule' });
    return sync ? result : result.book;
  }

  @Patch(':id/metadata-locks')
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookMetadataLocksUpdate,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated metadata locks for book #${req.params['id']}`,
  })
  updateMetadataLocks(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateBookMetadataLocksDto, @CurrentUser() user: RequestUser) {
    return this.bookService.updateMetadataLocks(id, dto.lockedFields, user);
  }

  @Post(':id/refresh-metadata')
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookMetadataUpdate,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['id'], 10),
    description: (req) => `Refreshed metadata for book #${req.params['id']}`,
    // A preview writes nothing, so recording it would fill the log with refreshes that never happened.
    when: (req) => (req.query as { preview?: string } | undefined)?.preview !== 'true',
  })
  refreshMetadata(@Param('id', ParseIntPipe) id: number, @Query('preview') preview: string | undefined, @CurrentUser() user: RequestUser) {
    return this.bookService.refreshMetadata(id, preview === 'true', user);
  }

  @Get(':id/metadata-from-file')
  @RequirePermission(Permission.LibraryEditMetadata)
  getMetadataFromFile(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.getMetadataFromFile(id, user);
  }

  @Get(':id/isbn-candidates')
  @RequirePermission(Permission.LibraryEditMetadata)
  getIsbnCandidates(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser): Promise<BookIsbnCandidates> {
    return this.bookService.getIsbnCandidates(id, user);
  }

  @Post(':id/write-and-rename')
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookWriteAndRename,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['id'], 10),
    description: (req) => `Wrote metadata to file and renamed book #${req.params['id']}`,
  })
  writeAndRename(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.writeAndRename(id, user);
  }

  @Post(':id/embed-audio-cover')
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookEmbedAudioCover,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['id'], 10),
    description: (req) => `Embedded audiobook cover in read-along EPUB of book #${req.params['id']}`,
  })
  embedAudioCover(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.embedAudioCover(id, user);
  }

  @Get(':id/write-log')
  @RequirePermission(Permission.LibraryEditMetadata)
  async getWriteLog(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    await this.bookService.verifyBookAccess(id, user);
    const entries = await this.fileWriteService.findWriteLog(id);
    return { entries };
  }

  @Get(':id/kobo-state')
  @RequirePermission(Permission.KoboSync)
  getKoboState(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.getKoboState(id, user);
  }

  @Get(':id/progress')
  async getBookProgress(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.getBookProgress(user.id, id, user);
  }

  @Get(':id/read-aloud-sync')
  getReadAloudSync(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.bookService.getReadAloudSync(id, user);
  }

  @Patch(':id/read-aloud-sync')
  updateReadAloudSync(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateReadAloudSyncSettingsDto, @CurrentUser() user: RequestUser) {
    return this.bookService.updateReadAloudSyncMode(id, dto.mode, user);
  }

  @ResolvesMergedBook({ params: ['id'] })
  @Patch(':id/status')
  setReadStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: SetStatusDto, @CurrentUser() user: RequestUser) {
    return this.bookService.setReadStatus(id, dto, user);
  }

  @Post('bulk-set-status')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  @Auditable({
    action: AuditAction.BookBulkSetStatus,
    resource: AuditResource.Book,
    description: (req) => {
      const body = req.body as { bookIds?: number[]; status?: string };
      const count = body?.bookIds?.length ?? 0;
      return `Bulk set status to ${body?.status ?? 'unknown'} for ${count} book${count !== 1 ? 's' : ''}`;
    },
  })
  async bulkSetStatus(@Body() dto: BulkSetStatusDto, @CurrentUser() user: RequestUser) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user);
    return this.bookService.bulkSetStatus(ids, dto, user);
  }

  @Post('bulk-set-rating')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  @Auditable({
    action: AuditAction.BookBulkSetRating,
    resource: AuditResource.Book,
    description: (req) => {
      const body = req.body as { bookIds?: number[]; rating?: number | null };
      const count = body?.bookIds?.length ?? 0;
      return `Bulk set rating to ${body?.rating ?? 'null'} for ${count} book${count !== 1 ? 's' : ''}`;
    },
  })
  async bulkSetRating(@Body() dto: BulkSetRatingDto, @CurrentUser() user: RequestUser) {
    const ids = dto.bookIds && !dto.query ? dto.bookIds : await this.bookService.resolveSelectionToIds(dto, user);
    try {
      await this.bookService.bulkSetRating(ids, dto.rating ?? null, user);
    } catch (error) {
      if (error instanceof ForbiddenException) throw new NotFoundException('One or more books were not found');
      throw error;
    }
  }

  @Post('bulk-set-metadata')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  @Auditable({
    action: AuditAction.BookBulkSetMetadata,
    resource: AuditResource.Book,
    description: (req) => {
      const body = req.body as { bookIds?: number[]; field?: string };
      const count = body?.bookIds?.length ?? 0;
      return `Bulk set ${body?.field ?? 'metadata'} for ${count} book${count !== 1 ? 's' : ''}`;
    },
  })
  async bulkSetMetadata(@Body() dto: BulkSetMetadataDto, @CurrentUser() user: RequestUser) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user);
    return this.bookService.bulkSetMetadata(ids, dto.field, dto.value ?? null, user);
  }

  @Post('bulk-update-tags')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  @Auditable({
    action: AuditAction.BookBulkUpdateTags,
    resource: AuditResource.Book,
    description: (req) => {
      const body = req.body as { bookIds?: number[]; mode?: string };
      const count = body?.bookIds?.length ?? 0;
      return `Bulk ${body?.mode ?? 'update'} tags for ${count} book${count !== 1 ? 's' : ''}`;
    },
  })
  async bulkUpdateTags(@Body() dto: BulkUpdateTagsDto, @CurrentUser() user: RequestUser) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user);
    return this.bookService.bulkUpdateTags(ids, dto.mode, dto.tags, user);
  }

  @Post('bulk-set-metadata-lock')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  @Auditable({
    action: AuditAction.BookBulkSetMetadataLock,
    resource: AuditResource.Book,
    description: (req) => {
      const body = req.body as { bookIds?: number[]; locked?: boolean };
      const count = body?.bookIds?.length ?? 0;
      return `Bulk ${body?.locked ? 'locked' : 'unlocked'} metadata for ${count} book${count !== 1 ? 's' : ''}`;
    },
  })
  async bulkSetMetadataLock(@Body() dto: BulkSetMetadataLockDto, @CurrentUser() user: RequestUser) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user);
    return this.bookService.bulkSetMetadataLock(ids, dto.locked, user);
  }

  @Post('bulk-edit-metadata')
  @RequirePermission(Permission.LibraryEditMetadata)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot perform bulk edits')
  @Auditable({
    action: AuditAction.BookBulkEditMetadata,
    resource: AuditResource.Book,
    description: (req) => {
      const body = req.body as { bookIds?: number[]; query?: unknown };
      const count = body?.bookIds?.length ?? 0;
      const via = body?.query ? 'query' : `${count} id${count !== 1 ? 's' : ''}`;
      return `Bulk edit metadata for ${via}`;
    },
  })
  async bulkEditMetadata(@Body() dto: BulkEditMetadataDto, @CurrentUser() user: RequestUser) {
    const ids = await this.bookService.resolveSelectionToIds(dto, user);
    return this.bookService.bulkEditMetadata(ids, dto.fields, user);
  }

  @Get(':id')
  getDetail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser, @Query('deferReadAloudSync') deferReadAloudSync?: string) {
    return this.bookService.getDetail(id, user, { deferReadAloudSync: deferReadAloudSync === 'true' });
  }

  private parseBookIdsQuery(raw: string | undefined): number[] {
    if (!raw) {
      throw new BadRequestException('bookIds query parameter is required');
    }

    const parsed = raw
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => Number.parseInt(part, 10));
    if (parsed.length === 0 || parsed.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new BadRequestException('bookIds must be a comma-separated list of positive integers');
    }
    return parsed;
  }

  private parseExportScopeQuery(raw: string | undefined): 'primary' | 'all' | 'audio' {
    if (!raw) return 'primary';
    if (raw === 'primary' || raw === 'all' || raw === 'audio') return raw;
    throw new BadRequestException('scope must be one of: primary, all, audio');
  }
}
