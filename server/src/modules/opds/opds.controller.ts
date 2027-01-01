import {
  BadRequestException,
  Controller,
  DefaultValuePipe,
  Get,
  Headers,
  Logger,
  NotFoundException,
  Optional,
  Param,
  ParseIntPipe,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { createReadStream } from 'fs';
import { mkdtemp, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { FastifyReply } from 'fastify';

import { MAX_OFFSET_ROWS, isOffsetWithinLimit } from '../../common/constants/pagination.constants';
import { Public } from '../../common/decorators/public.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import { imageContentTypeFromPath } from '../../common/image-content-type';
import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { OPDS_MIME_ACQ, OPDS_MIME_NAV, OPDS_MIME_SEARCH, fileMimeType } from './opds-xml.helpers';
import { OpdsAuthGuard } from './opds-auth.guard';
import type { OpdsRequestUser } from './opds-auth.guard';
import { OpdsEnabledGuard } from './opds-enabled.guard';
import { OpdsUser } from './opds-user.decorator';
import { OpdsBookService } from './opds-book.service';
import { OpdsService } from './opds.service';
import { StaleDeliverySourceException } from '../book/delivery-artifact.service';
import { ScannerService } from '../scanner/scanner.service';
import { DeliverySelectionService } from '../book/delivery-selection.service';
import { READ_ALOUD_DELIVERY_VARIANTS, type ReadAloudDeliveryVariant } from '@bookorbit/types';
import { AudiolessEpubService } from '../book/audioless-epub.service';
import { parseSortParam } from './opds-sort.helpers';
import { BookService } from '../book/book.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';

const MAX_AUTHOR_ID = 2_147_483_647;

@Controller('opds')
@Public()
@UseGuards(OpdsEnabledGuard, OpdsAuthGuard)
export class OpdsController {
  constructor(
    private readonly opdsService: OpdsService,
    private readonly opdsBookService: OpdsBookService,
    private readonly bookService: BookService,
    private readonly coverStore: BookCoverStore,
    private readonly scanner: ScannerService,
    @Optional() private readonly audiolessEpubService?: AudiolessEpubService,
    @Optional() private readonly selections?: DeliverySelectionService,
  ) {}

  private readonly logger = new Logger(OpdsController.name);

  private assertPaginationWindow(page: number, size: number): void {
    if (!isOffsetWithinLimit((page - 1) * size)) {
      throw new BadRequestException(`pagination window is too deep; (page - 1) * size must be <= ${MAX_OFFSET_ROWS}`);
    }
  }

  @Get()
  root(@OpdsUser() _user: OpdsRequestUser, @Res() reply: FastifyReply) {
    const xml = this.opdsService.generateRootNavigation();
    this.sendXml(reply, xml, OPDS_MIME_NAV);
  }

  @Get('libraries')
  async libraries(@OpdsUser() user: OpdsRequestUser, @Res() reply: FastifyReply) {
    const libs = await this.opdsBookService.getAccessibleLibraries(user.userId, user.isSuperuser);
    const xml = this.opdsService.generateLibrariesNavigation(libs);
    this.sendXml(reply, xml, OPDS_MIME_NAV);
  }

  @Get('collections')
  async collections(@OpdsUser() user: OpdsRequestUser, @Res() reply: FastifyReply) {
    const cols = await this.opdsBookService.getUserCollections(user.userId, user.isSuperuser, user.contentFilters);
    const xml = this.opdsService.generateCollectionsNavigation(cols);
    this.sendXml(reply, xml, OPDS_MIME_NAV);
  }

  @Get('smart-scopes')
  async smartScopes(@OpdsUser() user: OpdsRequestUser, @Res() reply: FastifyReply) {
    const items = await this.opdsBookService.getUserSmartScopes(user.userId);
    const xml = this.opdsService.generateSmartScopesNavigation(items);
    this.sendXml(reply, xml, OPDS_MIME_NAV);
  }

  @Get('authors')
  async authors(
    @OpdsUser() user: OpdsRequestUser,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('size', new DefaultValuePipe(50), ParseIntPipe) size: number,
    @Res() reply: FastifyReply,
  ) {
    const clampedSize = Math.min(Math.max(size, 1), 100);
    const clampedPage = Math.max(page, 1);
    const offset = (clampedPage - 1) * clampedSize;
    if (!Number.isSafeInteger(offset)) throw new BadRequestException('Invalid author page');

    // The page query counts the same grouped rows it returns, so `last` always
    // matches the entries a client can actually page through.
    const { items, hasNext, total } = await this.opdsBookService.getDistinctAuthorsPage(
      user.userId,
      { limit: clampedSize, offset, details: false },
      user.isSuperuser,
      user.contentFilters,
    );
    if (!isOffsetWithinLimit(offset) && offset >= total) throw new BadRequestException('Author page exceeds the available results');
    const xml = this.opdsService.generateAuthorsNavigation(items, clampedPage, clampedSize, hasNext, total, Boolean(user.collapseAuthorSeries));
    this.sendXml(reply, xml, OPDS_MIME_NAV);
  }

  @Get('authors/:authorId')
  async authorSeries(@OpdsUser() user: OpdsRequestUser, @Param('authorId') authorIdStr: string, @Res() reply: FastifyReply) {
    const authorId = this.parseOptionalPositiveInt('authorId', authorIdStr)!;
    if (authorId > MAX_AUTHOR_ID) {
      throw new BadRequestException(`authorId must be at most ${MAX_AUTHOR_ID}`);
    }

    const data = await this.opdsBookService.getAuthorSeriesNavigation(user.userId, authorId, user.isSuperuser, user.contentFilters);
    if (!data) throw new NotFoundException('Author not found');

    const xml = this.opdsService.generateAuthorSeriesNavigation(data.author, data.series, data.totalBooks);
    this.sendXml(reply, xml, OPDS_MIME_NAV);
  }

  @Get('series')
  async series(@OpdsUser() user: OpdsRequestUser, @Res() reply: FastifyReply) {
    const items = await this.opdsBookService.getDistinctSeries(user.userId, user.isSuperuser, user.contentFilters);
    const xml = this.opdsService.generateSeriesNavigation(items.filter((s): s is { id: number; name: string; bookCount: number } => s.name !== null));
    this.sendXml(reply, xml, OPDS_MIME_NAV);
  }

  @Get('catalog')
  async catalog(
    @OpdsUser() user: OpdsRequestUser,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('size', new DefaultValuePipe(50), ParseIntPipe) size: number,
    @Query('libraryId') libraryIdStr?: string,
    @Query('collectionId') collectionIdStr?: string,
    @Query('smartScopeId') smartScopeIdStr?: string,
    @Query('author') author?: string,
    @Query('series') series?: string,
    @Query('q') q?: string,
    @Res() reply?: FastifyReply,
    @Query('seriesId') seriesIdStr?: string,
    @Query('sort') sortStr?: string,
    @Query('authorId') authorIdStr?: string,
  ) {
    const clampedSize = Math.min(Math.max(size, 1), 100);
    const clampedPage = Math.max(page, 1);
    this.assertPaginationWindow(clampedPage, clampedSize);

    const requestedSort = parseSortParam(sortStr);
    const sortOrder = requestedSort ?? user.sortOrder;

    const filters: Record<string, string | number> = {};
    const libraryId = this.parseOptionalPositiveInt('libraryId', libraryIdStr);
    const collectionId = this.parseOptionalPositiveInt('collectionId', collectionIdStr);
    const smartScopeId = this.parseOptionalPositiveInt('smartScopeId', smartScopeIdStr);
    const seriesId = this.parseOptionalPositiveInt('seriesId', seriesIdStr);
    const authorId = this.parseOptionalPositiveInt('authorId', authorIdStr);
    if (authorId !== undefined && authorId > MAX_AUTHOR_ID) {
      throw new BadRequestException(`authorId must be at most ${MAX_AUTHOR_ID}`);
    }

    if (libraryId !== undefined) filters.libraryId = libraryId;
    if (collectionId !== undefined) filters.collectionId = collectionId;
    if (smartScopeId !== undefined) filters.smartScopeId = smartScopeId;
    if (seriesId !== undefined) filters.seriesId = seriesId;
    if (authorId !== undefined) filters.authorId = authorId;
    if (author) filters.author = author;
    if (series) filters.series = series;
    if (q) filters.q = q;

    const { entries, total } = await this.opdsBookService.getBooksPage(
      user.userId,
      sortOrder,
      clampedPage,
      clampedSize,
      filters,
      user.isSuperuser,
      user.contentFilters,
    );

    const selfParams = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) selfParams.set(k, String(v));
    selfParams.set('page', String(clampedPage));
    selfParams.set('size', String(clampedSize));
    if (requestedSort) selfParams.set('sort', requestedSort);
    const selfPath = `/api/v1/opds/catalog?${selfParams.toString()}`;

    const filterSuffix = Object.entries(filters)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${encodeURIComponent(String(v))}`)
      .join(':');
    const feedId = filterSuffix ? `urn:bookorbit:catalog:${filterSuffix}` : 'urn:bookorbit:catalog';

    const feedTitle = q ? `Search: ${q}` : 'Catalog';
    const upPath = this.resolveUpPath(filters, Boolean(user.collapseAuthorSeries));
    const xml = this.opdsService.generateAcquisitionFeed(
      feedTitle,
      feedId,
      entries,
      total,
      clampedPage,
      clampedSize,
      selfPath,
      user.coverToken,
      user,
      sortOrder,
      upPath,
    );
    this.sendXml(reply!, xml, OPDS_MIME_ACQ);
  }

  @Get('recent')
  async recent(
    @OpdsUser() user: OpdsRequestUser,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('size', new DefaultValuePipe(50), ParseIntPipe) size: number,
    @Res() reply?: FastifyReply,
  ) {
    const clampedSize = Math.min(Math.max(size, 1), 100);
    const clampedPage = Math.max(page, 1);
    this.assertPaginationWindow(clampedPage, clampedSize);

    const { entries, total } = await this.opdsBookService.getRecentBooksPage(
      user.userId,
      clampedPage,
      clampedSize,
      user.isSuperuser,
      user.contentFilters,
    );
    const selfPath = `/api/v1/opds/recent?page=${clampedPage}&size=${clampedSize}`;
    const xml = this.opdsService.generateAcquisitionFeed(
      'Recent Books',
      'urn:bookorbit:recent',
      entries,
      total,
      clampedPage,
      clampedSize,
      selfPath,
      user.coverToken,
      user,
    );
    this.sendXml(reply!, xml, OPDS_MIME_ACQ);
  }

  @Get('surprise')
  async surprise(@OpdsUser() user: OpdsRequestUser, @Res() reply: FastifyReply) {
    const entries = await this.opdsBookService.getRandomBooks(user.userId, 25, user.isSuperuser, user.contentFilters);
    const xml = this.opdsService.generateAcquisitionFeed(
      'Random Books',
      'urn:bookorbit:surprise',
      entries,
      entries.length,
      1,
      25,
      '/api/v1/opds/surprise',
      user.coverToken,
      user,
    );
    this.sendXml(reply, xml, OPDS_MIME_ACQ);
  }

  @Get('search.opds')
  searchDescription(@OpdsUser() _user: OpdsRequestUser, @Res() reply: FastifyReply) {
    const xml = this.opdsService.generateOpenSearchDescription();
    reply.type(`${OPDS_MIME_SEARCH}; charset=utf-8`).send(xml);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/cover')
  async cover(
    @Param('bookId', ParseIntPipe) bookId: number,
    @OpdsUser() user: OpdsRequestUser,
    @Res() reply: FastifyReply,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    await this.opdsBookService.validateBookAccess(bookId, user.userId, user.isSuperuser, user.contentFilters);
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    try {
      const coverPath = await this.coverStore.resolve(bookId, { medium: 'ebook', variant: 'cover' });
      if (!coverPath) throw new NotFoundException('No cover');
      const { mtimeMs } = await stat(coverPath);
      const etag = `"${Math.floor(mtimeMs)}"`;
      if (ifNoneMatch === etag) {
        reply.status(304).send();
        return;
      }
      reply.header('Cache-Control', 'no-cache');
      reply.header('ETag', etag);
      reply.type(imageContentTypeFromPath(coverPath));
      reply.send(createReadStream(coverPath));
    } catch {
      throw new NotFoundException('No cover');
    }
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/thumbnail')
  async thumbnail(
    @Param('bookId', ParseIntPipe) bookId: number,
    @OpdsUser() user: OpdsRequestUser,
    @Res() reply: FastifyReply,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    await this.opdsBookService.validateBookAccess(bookId, user.userId, user.isSuperuser, user.contentFilters);
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    let thumbnailPath = await this.coverStore.resolve(bookId, { medium: 'ebook', variant: 'thumbnail' });
    if (!thumbnailPath) throw new NotFoundException('No thumbnail');
    let mtimeMs: number;
    try {
      ({ mtimeMs } = await stat(thumbnailPath));
    } catch (error) {
      // Only a missing thumbnail is repairable. Every other failure keeps the answer this route has
      // always given, without spending a cover read and a resize to arrive at it.
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw new NotFoundException('No thumbnail');

      // A thumbnail can be missing beside an intact cover (issue #1475); rebuild it once on demand.
      const repaired = await this.coverStore.resolve(bookId, { medium: 'ebook', variant: 'thumbnail' });
      if (!repaired) throw new NotFoundException('No thumbnail');
      try {
        ({ mtimeMs } = await stat(repaired));
      } catch {
        throw new NotFoundException('No thumbnail');
      }
      thumbnailPath = repaired;
    }

    const etag = `"${Math.floor(mtimeMs)}"`;
    if (ifNoneMatch === etag) {
      reply.status(304).send();
      return;
    }
    reply.header('Cache-Control', 'no-cache');
    reply.header('ETag', etag);
    reply.type('image/jpeg');
    reply.send(createReadStream(thumbnailPath));
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/download')
  async download(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Query('fileId', new DefaultValuePipe(0), ParseIntPipe) fileId: number,
    @OpdsUser() user: OpdsRequestUser,
    @Res() reply: FastifyReply,
    @Query('variant') override?: ReadAloudDeliveryVariant,
    @Query('selection') selection?: string,
  ) {
    if (override !== undefined && !READ_ALOUD_DELIVERY_VARIANTS.includes(override))
      throw new BadRequestException({ code: 'INVALID_DELIVERY_VARIANT' });
    const variant = override ?? user.readAloudDelivery;
    await this.opdsBookService.validateBookAccess(bookId, user.userId, user.isSuperuser, user.contentFilters);

    const bookFiles = await this.opdsBookService.getBookFiles(bookId, fileId, variant === 'original');
    if (!bookFiles) throw new NotFoundException('File not found');

    const { absolutePath, format } = bookFiles;
    if (this.selections) {
      const artifact = await this.selections
        .prepare(
          user.userId,
          `opds:${user.opdsUserId}`,
          { ...bookFiles, id: bookFiles.id, absolutePath, format, mediaOverlayAvailable: bookFiles.readAlong },
          variant ?? null,
          selection,
          bookFiles.contentVersion,
          override !== undefined,
        )
        .catch((error: unknown) => {
          if (error instanceof StaleDeliverySourceException)
            this.scanner.rescanRegisteredFile(bookFiles.libraryId, bookId, bookFiles.id, absolutePath);
          throw error;
        });
      const filename = await this.bookService.resolveDownloadFilename({
        bookId,
        absolutePath,
        format,
        mediaOverlayAvailable: artifact.actualVariant === 'original' && bookFiles.readAlong,
      });
      return this.selections.stream(artifact, filename, fileMimeType(format), reply);
    }

    const served = bookFiles.readAlong ? await this.audiolessCopy(absolutePath, bookId, fileId) : null;
    const servedPath = served?.path ?? absolutePath;
    try {
      const { size: fileSize } = await stat(servedPath);
      const filename = await this.bookService.resolveDownloadFilename({
        bookId,
        absolutePath,
        format: format === 'unknown' ? null : format,
        mediaOverlayAvailable: false,
      });

      reply.header('Content-Disposition', contentDispositionHeader('attachment', filename, 'download'));
      reply.header('Content-Length', fileSize);
      reply.type(fileMimeType(format));
      const stream = createReadStream(servedPath);
      // The rebuilt copy is only safe to delete once the response has finished reading it.
      if (served) stream.once('close', () => void served.cleanup().catch(() => undefined));
      reply.send(stream);
    } catch (error) {
      await served?.cleanup().catch(() => undefined);
      throw error;
    }
  }

  /**
   * A read-along EPUB reaches an OPDS reader without its narration audio, as it reaches Kobo and
   * KOReader: the audio is most of its size and a reader cannot play it. A failed rebuild serves the original.
   */
  private async audiolessCopy(absolutePath: string, bookId: number, fileId: number): Promise<{ path: string; cleanup: () => Promise<void> } | null> {
    if (!this.audiolessEpubService) return null;
    const tempDir = await mkdtemp(join(tmpdir(), 'bookorbit-opds-epub-'));
    const cleanup = () => rm(tempDir, { recursive: true, force: true });
    try {
      const path = join(tempDir, 'download.epub');
      await this.audiolessEpubService.writeArchive(absolutePath, path);
      return { path, cleanup };
    } catch (error) {
      await cleanup().catch(() => undefined);
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        `[opds.download] [fail] bookId=${bookId} fileId=${fileId} errorClass=${err.constructor.name} error="${sanitizeLogValue(err.message)}" - audioless rebuild failed, serving original EPUB`,
      );
      return null;
    }
  }

  private sendXml(reply: FastifyReply, xml: string, mimeType: string) {
    reply.type(`${mimeType}; charset=utf-8`).send(xml);
  }

  // Combined filters link back to the most specific browse dimension.
  private resolveUpPath(filters: Record<string, string | number>, collapseAuthorSeries = false): string {
    const BASE = '/api/v1/opds';
    if (filters.authorId !== undefined) {
      return collapseAuthorSeries ? `${BASE}/authors/${filters.authorId}` : `${BASE}/authors`;
    }
    if (filters.author) return `${BASE}/authors`;
    if (filters.series || filters.seriesId !== undefined) return `${BASE}/series`;
    if (filters.collectionId !== undefined) return `${BASE}/collections`;
    if (filters.smartScopeId !== undefined) return `${BASE}/smart-scopes`;
    if (filters.libraryId !== undefined) return `${BASE}/libraries`;
    return BASE;
  }

  private parseOptionalPositiveInt(name: string, value?: string): number | undefined {
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value)) {
      throw new BadRequestException(`${name} must be a positive integer`);
    }

    const parsed = Number.parseInt(value, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new BadRequestException(`${name} must be a positive integer`);
    }
    return parsed;
  }
}
