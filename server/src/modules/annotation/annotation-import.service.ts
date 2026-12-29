import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type {
  AnnotationImportBook,
  AnnotationImportBookSearchResponse,
  AnnotationImportCandidate,
  AnnotationImportCheck,
  AnnotationImportFile,
  AnnotationImportResult,
} from '@bookorbit/types';

import type { BookTitleHit } from '../../common/book-clues/book-clues';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookService } from '../book/book.service';
import { LibraryService } from '../library/library.service';
import { type QuotePlace, TextLocatorService } from '../position-converter/text-locator.service';
import { AnnotationImportFileError, parseAnnotationImportFile, type ParsedImportBook } from './annotation-import-file';
import { matchImportBook } from './annotation-import-match';
import { planImport } from './annotation-import-plan';
import { AnnotationImportRepository, type ImportCandidateRow, type ImportedAnnotation } from './annotation-import.repository';
import { normalizeAnnotationNote } from './annotation-note.utils';
import { DEFAULT_ANNOTATION_COLOR_HEX } from './annotation-style-map';
import { DEFAULT_ANNOTATION_STYLE } from './annotation.constants';
import { AnnotationRepository, type HubAccess } from './annotation.repository';
import type { AnnotationImportBooksQueryDto, AnnotationImportCheckDto, AnnotationImportDto } from './dto/annotation-import.dto';

const READ_EVENT = 'annotation.import_read';
const IMPORT_EVENT = 'annotation.import';
const SEARCH_LIMIT = 8;
const SEARCHABLE_FORMATS = new Set(['epub', 'kepub']);

function toCandidate(row: ImportCandidateRow): AnnotationImportCandidate {
  return { bookId: row.bookId, title: row.title, author: row.authors.join(', ') || null, year: row.year, format: row.format };
}

/**
 * Imports highlights from a CSV or JSON file in three steps that keep nothing between them: `read`
 * names the book each highlight belongs to, `check` says what importing one book would do, and
 * `importBook` does it. Each book is its own transaction and only gains what it does not hold yet.
 */
@Injectable()
export class AnnotationImportService {
  private readonly logger = new Logger(AnnotationImportService.name);

  constructor(
    private readonly importRepo: AnnotationImportRepository,
    private readonly annotationRepo: AnnotationRepository,
    private readonly bookService: BookService,
    private readonly libraryService: LibraryService,
    private readonly textLocator: TextLocatorService,
  ) {}

  async read(user: RequestUser, file: Buffer): Promise<AnnotationImportFile> {
    const startedAt = Date.now();
    this.logger.log(`[${READ_EVENT}] [start] userId=${user.id} bytes=${file.length} - reading highlight file`);
    let parsed: ReturnType<typeof parseAnnotationImportFile>;
    try {
      parsed = parseAnnotationImportFile(file);
    } catch (error) {
      if (!(error instanceof AnnotationImportFileError)) throw error;
      this.logger.log(
        `[${READ_EVENT}] [end] userId=${user.id} durationMs=${Date.now() - startedAt} outcome=refused code=${error.code} - highlight file refused`,
      );
      throw new BadRequestException({ message: error.message, errorCode: error.code });
    }
    const books = await this.matchBooks(user, parsed.books);
    this.logger.log(
      `[${READ_EVENT}] [end] userId=${user.id} durationMs=${Date.now() - startedAt} books=${books.length} rows=${books.reduce((sum, book) => sum + book.rows.length, 0)} skipped=${parsed.skippedRows} matched=${books.filter((book) => book.match === 'isbn' || book.match === 'title').length} - highlight file read`,
    );
    return { skippedRows: parsed.skippedRows, books };
  }

  /** The books closest to what the reader typed, or to the title and author the file names. */
  async searchBooks(user: RequestUser, query: AnnotationImportBooksQueryDto): Promise<AnnotationImportBookSearchResponse> {
    const ids = await this.importRepo.search(await this.access(user), query.q.trim(), query.author?.trim() || undefined, SEARCH_LIMIT);
    const candidates = await this.importRepo.findCandidates(ids);
    return { items: ids.flatMap((id) => candidates.get(id) ?? []).map(toCandidate) };
  }

  async check(user: RequestUser, dto: AnnotationImportCheckDto): Promise<AnnotationImportCheck> {
    const target = await this.target(user, dto.bookId);
    const plan = planImport(
      dto.rows.map((row) => ({ text: row.text, cfi: row.cfi ?? null })),
      await this.importRepo.findExisting(user.id, dto.bookId),
    );
    const added = plan.added.map((at) => dto.rows[at]);
    const places = added.length > 0 ? await this.place(target, added) : undefined;
    return {
      bookId: dto.bookId,
      format: target?.format ?? null,
      searchable: places === undefined ? this.searchableFile(target) !== null : places !== null,
      added: added.length,
      present: plan.present,
      deleted: plan.deleted.length,
      addedPlaced: places?.filter((place) => place !== null).length ?? 0,
      deletedPlaced: plan.deleted.filter((quote) => quote.cfi !== null).length,
    };
  }

  async importBook(user: RequestUser, dto: AnnotationImportDto): Promise<AnnotationImportResult> {
    const startedAt = Date.now();
    const { bookId } = dto;
    const target = await this.target(user, bookId);
    this.logger.log(`[${IMPORT_EVENT}] [start] userId=${user.id} bookId=${bookId} rows=${dto.rows.length} - importing highlights`);
    try {
      const rows = dto.rows.map((row) => ({ ...row, cfi: row.cfi ?? null }));
      // The text is searched before the transaction opens, so the lock is held only while rows are written.
      const ahead = planImport(rows, await this.importRepo.findExisting(user.id, bookId)).added;
      const places =
        ahead.length > 0
          ? await this.place(
              target,
              ahead.map((at) => rows[at]),
            )
          : null;
      const placeByRow = new Map<number, QuotePlace | null>(ahead.map((at, index) => [at, places?.[index] ?? null]));

      const result = await this.importRepo.exclusively(user.id, bookId, async (existing, tx): Promise<AnnotationImportResult> => {
        const plan = planImport(rows, existing);
        const imported = plan.added.map((at) => this.toAnnotation(user.id, bookId, rows[at], placeByRow.get(at) ?? null, target));
        await this.importRepo.insert(imported, tx);
        const back = dto.restoreDeleted === true ? plan.deleted : [];
        const restored = await this.annotationRepo.bulkRestore(
          user.id,
          back.map((quote) => quote.id),
          undefined,
          tx,
        );
        return {
          bookId,
          added: imported.length,
          restored,
          unchanged: rows.length - imported.length - restored,
          unplaced: imported.filter((row) => row.position.pos0 === null).length + back.filter((quote) => quote.cfi === null).length,
        };
      });
      this.logger.log(
        `[${IMPORT_EVENT}] [end] userId=${user.id} bookId=${bookId} durationMs=${Date.now() - startedAt} added=${result.added} restored=${result.restored} unchanged=${result.unchanged} unplaced=${result.unplaced} - highlights imported`,
      );
      return result;
    } catch (error) {
      this.logger.error(
        `[${IMPORT_EVENT}] [fail] userId=${user.id} bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.constructor.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - highlight import failed`,
      );
      throw error;
    }
  }

  private async matchBooks(user: RequestUser, books: readonly ParsedImportBook[]): Promise<AnnotationImportBook[]> {
    const access = await this.access(user);
    const isbns = [...new Set(books.flatMap((book) => book.isbn ?? []))];
    const [isbnHits, titleHits] = await Promise.all([
      this.importRepo.findByIsbn(access, isbns),
      this.importRepo.findByTitle(
        access,
        books.map((book) => book.title),
      ),
    ]);
    const byIsbn = new Map<string, Set<number>>();
    for (const [isbn, bookId] of isbnHits) byIsbn.set(isbn, (byIsbn.get(isbn) ?? new Set()).add(bookId));
    const byTitle = new Map<number, BookTitleHit[]>();
    for (const hit of titleHits) byTitle.set(hit.at, [...(byTitle.get(hit.at) ?? []), hit]);

    const candidates = await this.importRepo.findCandidates([...new Set([...isbnHits.map(([, id]) => id), ...titleHits.map((hit) => hit.bookId)])]);
    return books.map((book, at) => {
      const isbnBookIds = [...((book.isbn ? byIsbn.get(book.isbn) : undefined) ?? [])];
      const { match, candidates: fits } = matchImportBook(book, isbnBookIds, byTitle.get(at) ?? [], candidates);
      return { title: book.title, author: book.author, isbn: book.isbn, match, candidates: fits.map(toCandidate), rows: book.rows };
    });
  }

  private async access(user: RequestUser): Promise<HubAccess> {
    const libraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    return { libraryIds, contentFilters: user.isSuperuser ? undefined : user.contentFilters };
  }

  private async target(user: RequestUser, bookId: number): Promise<ImportCandidateRow | null> {
    await this.bookService.verifyBookAccess(bookId, user);
    return (await this.importRepo.findCandidates([bookId])).get(bookId) ?? null;
  }

  private searchableFile(target: ImportCandidateRow | null): number | null {
    return target?.fileId != null && SEARCHABLE_FORMATS.has(target.format ?? '') ? target.fileId : null;
  }

  private async place(target: ImportCandidateRow | null, quotes: readonly { text: string; cfi?: string | null }[]) {
    const fileId = this.searchableFile(target);
    return fileId === null ? null : this.textLocator.placeQuotes(fileId, quotes);
  }

  private toAnnotation(
    userId: number,
    bookId: number,
    row: AnnotationImportDto['rows'][number],
    place: QuotePlace | null,
    target: ImportCandidateRow | null,
  ): ImportedAnnotation {
    return {
      annotation: {
        userId,
        bookId,
        text: row.text,
        color: row.color?.toUpperCase() ?? DEFAULT_ANNOTATION_COLOR_HEX,
        style: row.style ?? DEFAULT_ANNOTATION_STYLE,
        note: normalizeAnnotationNote(row.note),
        chapterTitle: row.chapter?.trim() || null,
        origin: 'import',
        sourceCreatedAt: row.highlightedAt ? new Date(row.highlightedAt) : null,
      },
      // A row with no place says so, which is what lists the highlight under "needs review".
      position: {
        userId,
        bookFileId: target?.fileId ?? null,
        format: 'cfi',
        pos0: place?.cfi ?? null,
        status: place?.status ?? 'failed',
        extras: place ? { chapterIndex: place.chapterIndex } : null,
      },
    };
  }
}
