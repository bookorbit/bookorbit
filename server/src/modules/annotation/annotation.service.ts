import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';

import { PAGE_NOTE_FORMATS, type AnnotationListResponse, type AnnotationOrigin } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { AchievementEventsService, ACHIEVEMENT_EVENT_ANNOTATION_CREATED } from '../achievement/achievement-events.service';
import { DEFAULT_ANNOTATION_COLOR, DEFAULT_ANNOTATION_STYLE } from './annotation.constants';
import { normalizeAnnotationNote } from './annotation-note.utils';
import { AnnotationConversionService } from './annotation-conversion.service';
import { AnnotationRepository, type AnnotationFilters, type AnnotationSort } from './annotation.repository';
import { AnnotationResponseDto } from './dto/annotation-response.dto';
import { CreateAnnotationDto } from './dto/create-annotation.dto';
import { AnnotationQueryDto } from './dto/annotation-query.dto';
import { UpdateAnnotationDto } from './dto/update-annotation.dto';

@Injectable()
export class AnnotationService {
  private readonly logger = new Logger(AnnotationService.name);

  constructor(
    private readonly annotationRepo: AnnotationRepository,
    private readonly bookService: BookService,
    private readonly achievementEvents: AchievementEventsService,
    private readonly conversionService: AnnotationConversionService,
  ) {}

  async getAnnotations(bookId: number, user: RequestUser, readerFileId?: number): Promise<AnnotationResponseDto[]> {
    await this.bookService.verifyBookAccess(bookId, user);
    if (readerFileId != null) {
      const file = await this.bookService.verifyFileAccess(readerFileId, user);
      if (file.bookId !== bookId) throw new BadRequestException('The selected file does not belong to this book');
    }
    await this.conversionService.ensureCfiPositionsForBook(user.id, bookId);
    const rows = await this.annotationRepo.findByBookId(bookId, user.id);
    const readerRows = readerFileId != null ? await this.conversionService.projectReaderPositions(rows, readerFileId) : rows;
    return readerRows.map((row) => AnnotationResponseDto.from(row));
  }

  async getAnnotationsPaginated(bookId: number, user: RequestUser, query: AnnotationQueryDto): Promise<AnnotationListResponse> {
    await this.bookService.verifyBookAccess(bookId, user);
    if (query.readerFileId != null) {
      const file = await this.bookService.verifyFileAccess(query.readerFileId, user);
      if (file.bookId !== bookId) throw new BadRequestException('The selected file does not belong to this book');
      await this.conversionService.ensureCfiPositionsForBook(user.id, bookId, 100);
    }
    if (query.bookFileId != null) {
      const file = await this.bookService.verifyFileAccess(query.bookFileId, user);
      if (file.bookId !== bookId) throw new BadRequestException('The selected file does not belong to this book');
    }

    const filters = this.buildFilters(query);
    const sort = this.buildSort(query);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;

    const [{ items, total }, statsResult, chapters] = await Promise.all([
      this.annotationRepo.findPaginated(bookId, user.id, filters, sort, page, pageSize),
      this.annotationRepo.getStats(bookId, user.id, filters),
      query.annotationId == null ? this.annotationRepo.getDistinctChapters(bookId, user.id) : null,
    ]);

    const readerItems = query.readerFileId != null ? await this.conversionService.projectReaderPositions(items, query.readerFileId) : items;

    return {
      items: readerItems.map((row) => {
        const dto = AnnotationResponseDto.from(row);
        return {
          id: dto.id,
          bookId: dto.bookId,
          cfi: dto.cfi,
          jumpFileId: dto.jumpFileId,
          pageno: dto.pageno,
          text: dto.text,
          color: dto.color,
          style: dto.style,
          note: dto.note,
          chapterTitle: dto.chapterTitle,
          origin: dto.origin as AnnotationOrigin,
          positionStatus: dto.positionStatus as AnnotationListResponse['items'][number]['positionStatus'],
          chapterIndex: dto.chapterIndex,
          highlightedAt: dto.highlightedAt.toISOString(),
          createdAt: dto.createdAt instanceof Date ? dto.createdAt.toISOString() : String(dto.createdAt),
          pdf: dto.pdf,
          page: dto.page,
          starredAt: dto.starredAt ? dto.starredAt.toISOString() : null,
        };
      }),
      total,
      page,
      pageSize,
      stats: {
        ...statsResult,
        chapters: chapters ?? statsResult.chapterBreakdown.flatMap(({ title }) => (title == null ? [] : [title])),
      },
    };
  }

  async createAnnotation(bookId: number, user: RequestUser, dto: CreateAnnotationDto): Promise<AnnotationResponseDto> {
    await this.bookService.verifyBookAccess(bookId, user);
    if ((dto.pdf || dto.page) && dto.bookFileId == null) throw new BadRequestException('bookFileId is required for pdf and page annotations');
    if (dto.bookFileId != null) {
      const file = await this.bookService.verifyFileAccess(dto.bookFileId, user);
      if (file.bookId !== bookId) throw new BadRequestException('The selected file does not belong to this book');
      const fileFormat = file.format?.toLowerCase() ?? '';
      if (dto.pdf && fileFormat !== 'pdf') throw new BadRequestException('PDF annotations require a PDF book file');
      if (dto.page && !(PAGE_NOTE_FORMATS as readonly string[]).includes(fileFormat)) {
        throw new BadRequestException('Page annotations require a comic or DjVu book file');
      }
    }
    const startedAtMs = Date.now();
    const format = dto.pdf ? 'pdf' : dto.page ? 'page' : 'cfi';
    this.logger.log(`[annotation.create] [start] bookId=${bookId} userId=${user.id} format=${format} - create annotation started`);
    try {
      const base = {
        userId: user.id,
        bookId,
        text: dto.text,
        color: dto.color ?? DEFAULT_ANNOTATION_COLOR,
        style: dto.style ?? DEFAULT_ANNOTATION_STYLE,
        note: normalizeAnnotationNote(dto.note),
        chapterTitle: dto.chapterTitle ?? null,
      };
      const row = dto.pdf
        ? await this.annotationRepo.createPdf(
            { ...base, bookFileId: dto.bookFileId! },
            { page: dto.pdf.page, pos0: JSON.stringify({ page: dto.pdf.page, rect: dto.pdf.rect, rects: dto.pdf.rects }) },
          )
        : dto.page
          ? await this.annotationRepo.createPage({ ...base, text: '', chapterTitle: null, bookFileId: dto.bookFileId! }, dto.page.page)
          : await this.annotationRepo.create({ ...base, cfi: dto.cfi!, bookFileId: dto.bookFileId ?? null });
      this.achievementEvents.emit(ACHIEVEMENT_EVENT_ANNOTATION_CREATED, {
        userId: user.id,
        bookId,
        annotationId: row.id,
      });
      this.logger.log(
        `[annotation.create] [end] bookId=${bookId} userId=${user.id} annotationId=${row.id} format=${format} durationMs=${Date.now() - startedAtMs} - create annotation completed`,
      );
      return AnnotationResponseDto.from(row);
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[annotation.create] [fail] bookId=${bookId} userId=${user.id} format=${format} durationMs=${Date.now() - startedAtMs} errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : 'unknown error')}" - create annotation failed`,
      );
      throw error;
    }
  }

  async updateAnnotation(bookId: number, annotationId: number, user: RequestUser, dto: UpdateAnnotationDto): Promise<AnnotationResponseDto> {
    await this.bookService.verifyBookAccess(bookId, user);
    const content = {
      ...(dto.note !== undefined && { note: normalizeAnnotationNote(dto.note) }),
      ...(dto.color !== undefined && { color: dto.color }),
      ...(dto.style !== undefined && { style: dto.style }),
    };
    const row =
      dto.starred === undefined
        ? await this.annotationRepo.update(bookId, annotationId, user.id, content)
        : await this.annotationRepo.update(bookId, annotationId, user.id, content, { starred: dto.starred });
    if (!row) throw new NotFoundException(this.notFoundMessage(bookId, annotationId));
    return AnnotationResponseDto.from(row);
  }

  async deleteAnnotation(bookId: number, annotationId: number, user: RequestUser): Promise<void> {
    await this.bookService.verifyBookAccess(bookId, user);
    const deleted = await this.annotationRepo.softDelete(bookId, annotationId, user.id);
    if (!deleted) throw new NotFoundException(this.notFoundMessage(bookId, annotationId));
  }

  private buildFilters(query: AnnotationQueryDto): AnnotationFilters {
    return {
      ...(query.annotationId != null && { annotationId: query.annotationId }),
      colors: query.colors
        ? query.colors
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean)
        : undefined,
      search: query.search || undefined,
      chapter: query.chapter || undefined,
      dateFrom: query.dateFrom ? new Date(query.dateFrom) : undefined,
      dateTo: query.dateTo ? new Date(query.dateTo) : undefined,
      hasNote: query.hasNote || undefined,
      needsReview: query.needsReview || undefined,
      bookFileId: query.bookFileId,
    };
  }

  private buildSort(query: AnnotationQueryDto): AnnotationSort {
    return {
      by: query.sortBy ?? 'position',
      dir: query.sortDir ?? 'asc',
    };
  }

  private notFoundMessage(bookId: number, annotationId: number): string {
    return `Annotation ${annotationId} not found for book ${bookId}`;
  }
}
