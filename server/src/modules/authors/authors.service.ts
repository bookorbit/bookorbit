import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Observable } from 'rxjs';

import type {
  AuthorBooksPage,
  AuthorDetail,
  AuthorMetadataProviderInfo,
  AuthorMetadataSearchCandidateEvent,
  AuthorSummary,
  BookCard,
  AuthorsPage,
  JumpBucketsResponse,
  MergeAuthorsResult,
  MetadataCacheServedProvider,
  MetadataCacheUsage,
  TitleOrderMode,
} from '@bookorbit/types';
import { assembleBookCards, assembleCollapsedBookCards } from '../book/utils/assemble-book-cards';
import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { MAX_OFFSET_ROWS, isOffsetWithinLimit } from '../../common/constants/pagination.constants';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { normalizeMetadataText } from '../../common/utils/metadata-text-normalize.utils';
import type { CacheDirective } from '../../common/provider-cache/provider-cache-spec';
import type { RequestUser } from '../../common/types/request-user';
import { BookReadService } from '../book/book-read.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { LibraryService } from '../library/library.service';
import { UserPreferencesService } from '../user-preferences/user-preferences.service';
import { AuthorMetadataPreferencesService } from './author-metadata-preferences.service';
import { MetadataScoreService } from '../metadata-score/metadata-score.service';
import { AuthorImageStorageError, AuthorImageStorageService } from './author-image-storage.service';
import {
  bulkRefreshCacheDirective,
  CACHE_ONLY_ITEM_YIELD_MS,
  interactiveCacheDirective,
  SINGLE_REFRESH_CACHE_DIRECTIVE,
} from './author-cache-directives';
import { AUTHOR_ENRICHMENT_REASONS } from './author-enrichment-reasons';
import { AuthorEnrichmentExecutorService } from './author-enrichment-executor.service';
import { AuthorEnrichmentOrchestratorService } from './author-enrichment-orchestrator.service';
import { AuthorDetailRow, AuthorsRepository } from './authors.repository';
import { ListAuthorBooksDto } from './dto/list-author-books.dto';
import { DeleteAuthorsDto } from './dto/delete-authors.dto';
import { ListAuthorMetadataDto } from './dto/list-author-metadata.dto';
import { ListAuthorLettersDto, ListAuthorsDto } from './dto/list-authors.dto';
import { LookupAuthorMetadataDto } from './dto/lookup-author-metadata.dto';
import { MergeAuthorsDto } from './dto/merge-authors.dto';
import { PinAuthorMetadataMatchDto } from './dto/pin-author-metadata-match.dto';
import { UpdateAuthorDto } from './dto/update-author.dto';
import { AuthorMetadataFetchService } from './metadata/author-metadata-fetch.service';

/** A refreshed author, plus the providers that failed live and were answered from saved results. */
export type AuthorRefreshResult = AuthorDetail & { metadataCache?: MetadataCacheUsage };

/** The libraries a bulk refresh's actor may see, and the ones it may edit. */
export interface AuthorBulkRefreshScope {
  libraryIds: number[];
  editableLibraryIds: ReadonlySet<number>;
}

/** How one author of a bulk refresh went; `outboundRequests` paces the pause before the next. */
export type AuthorBulkRefreshItem =
  | { kind: 'refreshed'; updated: boolean; imageUpdated: boolean; imageUrl: string | null | undefined; outboundRequests: number }
  | { kind: 'failed'; error: string }
  | { kind: 'not-found' };

type EnrichmentRefreshOutcome = {
  descriptionUpdated: boolean;
  imageUpdated: boolean;
  provider: string | null;
  outboundRequests: number;
  cacheServed: MetadataCacheServedProvider[];
};

type LifeDateUpdate = { date?: string | null; year?: number | null };

/** A full date carries its own year, and a year sent on its own clears a date that may name another. */
function resolveLifeDate(
  field: string,
  hasDate: boolean,
  date: string | null | undefined,
  hasYear: boolean,
  year: number | null | undefined,
): LifeDateUpdate {
  if (hasDate && date) {
    if (!isCalendarDate(date)) throw new BadRequestException(`${field} is not a calendar date`);
    return { date, year: Number(date.slice(0, 4)) };
  }
  if (hasDate) return hasYear ? { date: null, year: year ?? null } : { date: null };
  if (hasYear) return { date: null, year: year ?? null };
  return {};
}

function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1) return false;
  // setUTCFullYear, because Date.UTC reads years below 100 as 19xx.
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function normalizeAuthorList(values: string[] | null | undefined): string[] | null {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values ?? []) {
    const trimmed = value.trim();
    const key = trimmed.toLocaleLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result.length > 0 ? result : null;
}

@Injectable()
export class AuthorsService {
  static readonly MAX_AUTHOR_IMAGE_BYTES = 20 * 1024 * 1024;
  private static readonly BULK_AUDNEXUS_DELAY_MIN_MS = 250;
  private static readonly BULK_AUDNEXUS_DELAY_MAX_MS = 1_000;
  private readonly logger = new Logger(AuthorsService.name);

  constructor(
    private readonly authorsRepo: AuthorsRepository,
    private readonly bookReadService: BookReadService,
    private readonly libraryService: LibraryService,
    private readonly metadataPreferences: AuthorMetadataPreferencesService,
    private readonly authorMetadataFetchService: AuthorMetadataFetchService,
    private readonly authorImageStorage: AuthorImageStorageService,
    private readonly enrichmentExecutor: AuthorEnrichmentExecutorService,
    private readonly enrichmentOrchestrator: AuthorEnrichmentOrchestratorService,
    private readonly metadataScoreService: MetadataScoreService,
    private readonly coverStore: BookCoverStore,
    private readonly bookChanges: BookChangesService,
    private readonly userPreferences: UserPreferencesService,
  ) {}

  private assertPaginationWindow(page: number, size: number): void {
    if (!isOffsetWithinLimit(page * size)) {
      throw new BadRequestException(`pagination window is too deep; page * size must be <= ${MAX_OFFSET_ROWS}`);
    }
  }

  async findAll(user: RequestUser, dto: ListAuthorsDto): Promise<AuthorsPage> {
    this.assertPaginationWindow(dto.page ?? 0, dto.size ?? 50);
    const libraryIds = await this.resolveLibraryIds(user, dto.libraryId);
    if (libraryIds.length === 0) {
      return { items: [], total: 0, page: dto.page ?? 0, size: dto.size ?? 50 };
    }

    const page = await this.authorsRepo.findPage({
      q: dto.q,
      page: dto.page ?? 0,
      size: dto.size ?? 50,
      sort: dto.sort ?? 'name',
      order: dto.order ?? 'asc',
      libraryIds,
      hasPhoto: dto.hasPhoto,
      hasSortName: dto.hasSortName,
      addedWithinDays: dto.addedWithinDays,
      minBookCount: dto.minBookCount,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });

    const mapped = page.items.map((item) => this.mapAuthorSummary(item));
    const versions = await this.coverStore.versionsFor(mapped.flatMap((item) => (item.coverBookId ? [item.coverBookId] : [])));
    const versioned = mapped.map((item) => {
      const coverVersion = item.coverBookId ? versions.get(item.coverBookId) : undefined;
      return coverVersion === undefined ? item : { ...item, coverVersion };
    });
    return {
      ...page,
      items: await this.withAuthorImageUrls(versioned),
    };
  }

  /**
   * A-Z jump buckets under the current filters, in the same shape the book views use so
   * the existing rail renders them unchanged. `index` is the offset of the bucket's first
   * author in the sorted list, which is what the rail jumps to. One grouped query, so the
   * rail is correct for the whole filtered set and not only the pages already loaded.
   */
  async findJumpBuckets(user: RequestUser, dto: ListAuthorLettersDto): Promise<JumpBucketsResponse> {
    const empty: JumpBucketsResponse = { buckets: [], total: 0, kind: 'letter', granularity: null };
    const libraryIds = await this.resolveLibraryIds(user, dto.libraryId);
    if (libraryIds.length === 0) return empty;

    const counts = await this.authorsRepo.findLetterCounts({
      q: dto.q,
      sort: dto.sort === 'sortName' ? 'sortName' : 'name',
      order: dto.order ?? 'asc',
      libraryIds,
      hasPhoto: dto.hasPhoto,
      hasSortName: dto.hasSortName,
      addedWithinDays: dto.addedWithinDays,
      minBookCount: dto.minBookCount,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });

    let offset = 0;
    const buckets = counts.map((row) => {
      const bucket = { key: row.letter, label: row.letter, index: offset, isUnknown: row.letter === '#' };
      offset += row.count;
      return bucket;
    });

    return { buckets, total: offset, kind: 'letter', granularity: null };
  }

  /** Total authors the user can browse; matches the unfiltered total of {@link findAll}. */
  async countAll(user: RequestUser): Promise<number> {
    const libraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    if (libraryIds.length === 0) return 0;
    return this.authorsRepo.countAuthors({ libraryIds, contentFilters: user.isSuperuser ? undefined : user.contentFilters });
  }

  async findOne(user: RequestUser, authorId: number): Promise<AuthorDetail> {
    const libraryIds = await this.resolveLibraryIds(user);
    const row = await this.authorsRepo.findById(authorId, libraryIds, user.isSuperuser ? undefined : user.contentFilters);
    if (!row) throw new NotFoundException('Author not found');
    return this.withAuthorImageUrl(this.mapAuthorDetail(row), 'full');
  }

  async findBooks(user: RequestUser, authorId: number, dto: ListAuthorBooksDto): Promise<AuthorBooksPage> {
    this.assertPaginationWindow(dto.page ?? 0, dto.size ?? 50);
    const libraryIds = await this.resolveLibraryIds(user, dto.libraryId);
    if (libraryIds.length === 0) {
      return { items: [], total: 0, bookTotal: 0, page: dto.page ?? 0, size: dto.size ?? 50 };
    }

    const author = await this.authorsRepo.findById(authorId, libraryIds, user.isSuperuser ? undefined : user.contentFilters);
    if (!author) throw new NotFoundException('Author not found');

    if (dto.collapseSeries === true) {
      return this.findBooksCollapsed(user, authorId, dto, libraryIds);
    }
    if (dto.collapseLinked === true) {
      return this.findBooksLinkCollapsed(user, authorId, dto, libraryIds);
    }

    const titleOrder = await this.titleOrderFor(user, dto);
    const page = await this.authorsRepo.findBookIdsPage({
      authorId,
      page: dto.page ?? 0,
      size: dto.size ?? 50,
      sort: dto.sort ?? 'addedAt',
      order: dto.order ?? 'desc',
      libraryIds,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
      ...(titleOrder ? { titleOrder } : {}),
    });

    if (page.bookIds.length === 0) {
      return { items: [], total: page.total, bookTotal: page.total, page: page.page, size: page.size };
    }

    const orderMap = new Map(page.bookIds.map((id, index) => [id, index]));
    const cardData = await this.bookReadService.findCardsByBookIds(page.bookIds, user.id);
    const items = assembleBookCards(
      cardData.rows,
      cardData.authorRows,
      cardData.fileRows,
      cardData.genreRows,
      cardData.progressRows,
      cardData.statusRows,
      cardData.narratorRows,
      cardData.tagRows,
      cardData.seriesMembershipRows,
    );
    await this.coverStore.enrichCardFaces(items);
    await this.bookReadService.attachCardGuides(items);
    items.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

    return { items, total: page.total, bookTotal: page.total, page: page.page, size: page.size };
  }

  /**
   * The collapsed half of {@link findBooks}: the same author scope, run through the book module's
   * collapsed query so a series arrives as one card carrying its `collapsedSeries` payload. The
   * per-series counts come out of that query scoped to the rows it saw, so they say "books by this
   * author in the series" - which is the number an author page should show.
   *
   * `total` is the row count the collapsed query reports, so paging still walks the list it is
   * actually rendering; `bookTotal` counts the books behind those rows for the callers that speak
   * in books. Counting both under one visibility rule keeps them from disagreeing.
   */
  private async findBooksCollapsed(user: RequestUser, authorId: number, dto: ListAuthorBooksDto, libraryIds: number[]): Promise<AuthorBooksPage> {
    const page = dto.page ?? 0;
    const size = dto.size ?? 50;
    const where = this.authorsRepo.buildBooksWhere({
      authorId,
      libraryIds,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });

    const collapsed = await this.bookReadService.findCardsCollapsed({
      where,
      sort: [{ field: dto.sort ?? 'addedAt', dir: dto.order ?? 'desc' }],
      limit: size,
      offset: page * size,
      userId: user.id,
      ...(dto.collapseLinked === true ? { collapseLinked: true } : {}),
    });

    const items = assembleCollapsedBookCards(
      collapsed.rows,
      collapsed.authorRows,
      collapsed.fileRows,
      collapsed.genreRows,
      collapsed.progressRows,
      collapsed.statusRows,
      collapsed.narratorRows,
      collapsed.tagRows,
      collapsed.seriesMembershipRows,
    );
    await this.coverStore.enrichCardFaces(items);
    await this.bookReadService.attachCardGuides(items);
    if (dto.collapseLinked === true) await this.attachCardLinks(user, items);

    return {
      items,
      total: collapsed.total,
      bookTotal: collapsed.bookTotal,
      ...(dto.collapseLinked === true ? { workTotal: collapsed.workTotal } : {}),
      page,
      size,
    };
  }

  /**
   * {@link findBooks} with linked editions folded into the one this user read last, else the main
   * one, placed where the sort puts its first matching edition. Only editions by this author compete.
   */
  private async findBooksLinkCollapsed(user: RequestUser, authorId: number, dto: ListAuthorBooksDto, libraryIds: number[]): Promise<AuthorBooksPage> {
    const page = dto.page ?? 0;
    const size = dto.size ?? 50;
    const where = this.authorsRepo.buildBooksWhere({
      authorId,
      libraryIds,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });
    const folded = await this.bookReadService.findCardsLinkCollapsed({
      where,
      orderBy: this.authorsRepo.buildBookOrderBy(dto.sort ?? 'addedAt', dto.order ?? 'desc', await this.titleOrderFor(user, dto)),
      limit: size,
      offset: page * size,
      userId: user.id,
    });
    const items = assembleBookCards(
      folded.rows,
      folded.authorRows,
      folded.fileRows,
      folded.genreRows,
      folded.progressRows,
      folded.statusRows,
      folded.narratorRows,
      folded.tagRows,
      folded.seriesMembershipRows,
    );
    await this.coverStore.enrichCardFaces(items);
    await this.bookReadService.attachCardGuides(items);
    await this.attachCardLinks(user, items);
    return { items, total: folded.total, bookTotal: folded.bookTotal, workTotal: folded.total, page, size };
  }

  /** The reader's title order, looked up only for a title sort, the one order that depends on it. */
  private async titleOrderFor(user: RequestUser, dto: ListAuthorBooksDto): Promise<TitleOrderMode | undefined> {
    return dto.sort === 'title' ? this.userPreferences.getTitleOrderMode(user.id) : undefined;
  }

  private async attachCardLinks(user: RequestUser, cards: BookCard[]): Promise<void> {
    const visibleLibraryIds = await this.resolveLibraryIds(user);
    await this.bookReadService.attachCardLinks(
      cards,
      this.authorsRepo.buildVisibleBooksWhere(visibleLibraryIds, user.isSuperuser ? undefined : user.contentFilters),
    );
  }

  listMetadataProviders(): AuthorMetadataProviderInfo[] {
    return this.authorMetadataFetchService.listProviders();
  }

  async searchMetadata(dto: ListAuthorMetadataDto): Promise<AuthorMetadataSearchCandidateEvent[]> {
    const event = 'author.search_metadata';
    const startedAt = Date.now();
    this.logger.log(
      `[${event}] [start] query=${JSON.stringify(dto.q)} region=${dto.region ?? 'default'} limit=${dto.limit ?? 0} providerCount=${dto.providers?.length ?? 0} cache=${dto.cache ?? 'default'} - author metadata search started`,
    );
    try {
      const result = await this.authorMetadataFetchService.search(
        {
          name: dto.q,
          region: dto.region,
          limit: dto.limit,
        },
        { keys: dto.providers, directive: interactiveCacheDirective(dto.cache) },
      );
      this.logger.log(
        `[${event}] [end] query=${JSON.stringify(dto.q)} durationMs=${Date.now() - startedAt} resultCount=${result.length} - author metadata search completed`,
      );
      return result;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] query=${JSON.stringify(dto.q)} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author metadata search failed`,
      );
      throw err;
    }
  }

  async lookupMetadata(dto: LookupAuthorMetadataDto): Promise<AuthorMetadataSearchCandidateEvent | null> {
    const event = 'author.lookup_metadata';
    const startedAt = Date.now();
    this.logger.log(
      `[${event}] [start] provider=${dto.provider} providerId=${JSON.stringify(dto.id)} region=${dto.region ?? 'default'} cache=${dto.cache ?? 'default'} - author metadata lookup started`,
    );
    try {
      const { candidate, failure } = await this.authorMetadataFetchService.lookupByIdDetailed(dto.provider, dto.id, dto.region, {
        directive: interactiveCacheDirective(dto.cache),
      });
      if (failure && failure.httpStatus !== 404) {
        throw new ServiceUnavailableException({
          message: 'The metadata provider could not retrieve the author profile',
          errorCode: 'AUTHOR_METADATA_PROVIDER_UNAVAILABLE',
        });
      }
      this.logger.log(
        `[${event}] [end] provider=${dto.provider} providerId=${JSON.stringify(dto.id)} durationMs=${Date.now() - startedAt} found=${candidate != null} - author metadata lookup completed`,
      );
      return candidate;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] provider=${dto.provider} providerId=${JSON.stringify(dto.id)} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author metadata lookup failed`,
      );
      throw err;
    }
  }

  streamMetadata(dto: ListAuthorMetadataDto): Observable<AuthorMetadataSearchCandidateEvent> {
    return this.authorMetadataFetchService.stream(
      {
        name: dto.q,
        region: dto.region,
        limit: dto.limit,
      },
      { keys: dto.providers, directive: interactiveCacheDirective(dto.cache) },
    );
  }

  async update(user: RequestUser, authorId: number, dto: UpdateAuthorDto): Promise<AuthorDetail> {
    const event = 'author.update';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} authorId=${authorId} - author update started`);
    try {
      await this.assertMutationAccess(user, [authorId]);

      const values: Parameters<AuthorsRepository['updateAuthorById']>[1] = {};

      if ('name' in dto) {
        const name = normalizeMetadataText(dto.name);
        if (!name) throw new BadRequestException('name cannot be empty');
        values.name = name;
      }

      if ('sortName' in dto) {
        values.sortName = normalizeMetadataText(dto.sortName);
      }

      if ('description' in dto) {
        values.description = dto.description?.trim() || null;
      }

      if ('gender' in dto) {
        values.gender = dto.gender ?? null;
      }

      if ('website' in dto) {
        values.website = dto.website?.trim() || null;
      }

      const birth = resolveLifeDate('birthDate', 'birthDate' in dto, dto.birthDate, 'birthYear' in dto, dto.birthYear);
      if (birth.date !== undefined) values.birthDate = birth.date;
      if (birth.year !== undefined) values.birthYear = birth.year;

      const death = resolveLifeDate('deathDate', 'deathDate' in dto, dto.deathDate, 'deathYear' in dto, dto.deathYear);
      if (death.date !== undefined) values.deathDate = death.date;
      if (death.year !== undefined) values.deathYear = death.year;

      if ('genres' in dto) {
        values.genres = normalizeAuthorList(dto.genres);
      }

      if ('influences' in dto) {
        values.influences = normalizeAuthorList(dto.influences);
      }

      const fieldNames = Object.keys(values);
      if (fieldNames.length === 0) {
        const detail = await this.findOne(user, authorId);
        this.logger.log(
          `[${event}] [end] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} fields=none noChange=true - author update completed`,
        );
        return detail;
      }

      const updated = await this.authorsRepo.updateAuthorById(authorId, values);
      if (!updated) throw new NotFoundException('Author not found');
      if (values.name !== undefined || values.gender !== undefined) this.bookChanges.notify({ everyone: true });
      if (values.name !== undefined) {
        await this.enrichmentOrchestrator.schedule(authorId, AUTHOR_ENRICHMENT_REASONS.AUTHOR_RENAME);
      }
      const detail = await this.findOne(user, authorId);
      this.logger.log(
        `[${event}] [end] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} fields=${fieldNames.join(',')} noChange=false - author update completed`,
      );
      return detail;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author update failed`,
      );
      throw err;
    }
  }

  async merge(user: RequestUser, dto: MergeAuthorsDto): Promise<MergeAuthorsResult> {
    const event = 'author.merge';
    const startedAt = Date.now();
    this.logger.log(
      `[${event}] [start] userId=${user.id} targetAuthorId=${dto.targetAuthorId} sourceCount=${dto.sourceAuthorIds.length} - author merge started`,
    );
    try {
      if (!this.isSuperuser(user)) {
        throw new ForbiddenException('Only superusers can merge authors');
      }

      const uniqueSourceIds = [...new Set(dto.sourceAuthorIds)].filter((id) => id !== dto.targetAuthorId);
      if (uniqueSourceIds.length === 0) {
        throw new BadRequestException('sourceAuthorIds must include at least one author different from targetAuthorId');
      }

      const allAuthorIds = [dto.targetAuthorId, ...uniqueSourceIds];
      await this.assertMutationAccess(user, allAuthorIds);

      const affectedBookIds = await this.authorsRepo.findBookIdsByAuthorIds(uniqueSourceIds);
      await this.authorsRepo.mergeAuthors(dto.targetAuthorId, uniqueSourceIds);
      await this.metadataScoreService.calculateAndSaveMany(affectedBookIds);
      await this.enrichmentOrchestrator.schedule(dto.targetAuthorId, AUTHOR_ENRICHMENT_REASONS.AUTHOR_MERGE_TARGET);
      const target = await this.findOne(user, dto.targetAuthorId);

      this.logger.log(
        `[${event}] [end] userId=${user.id} targetAuthorId=${dto.targetAuthorId} durationMs=${Date.now() - startedAt} mergedCount=${uniqueSourceIds.length} affectedBookCount=${affectedBookIds.length} - author merge completed`,
      );
      return {
        target,
        mergedAuthorIds: uniqueSourceIds,
        affectedBookCount: affectedBookIds.length,
      };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} targetAuthorId=${dto.targetAuthorId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author merge failed`,
      );
      throw err;
    }
  }

  async delete(user: RequestUser, dto: DeleteAuthorsDto): Promise<{ deletedAuthorIds: number[]; affectedBookCount: number }> {
    const event = 'author.delete';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${dto.authorIds.length} - author delete started`);
    try {
      if (!this.isSuperuser(user)) {
        throw new ForbiddenException('Only superusers can delete authors');
      }

      const authorIds = [...new Set(dto.authorIds)];
      await this.assertMutationAccess(user, authorIds);

      const affectedBookIds = await this.authorsRepo.findBookIdsByAuthorIds(authorIds);
      await this.authorsRepo.deleteAuthors(authorIds);
      await this.metadataScoreService.calculateAndSaveMany(affectedBookIds);
      this.logger.log(
        `[${event}] [end] userId=${user.id} durationMs=${Date.now() - startedAt} deletedCount=${authorIds.length} affectedBookCount=${affectedBookIds.length} - author delete completed`,
      );

      return {
        deletedAuthorIds: authorIds,
        affectedBookCount: affectedBookIds.length,
      };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} count=${dto.authorIds.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author delete failed`,
      );
      throw err;
    }
  }

  async refreshEnrichment(user: RequestUser, authorId: number): Promise<AuthorRefreshResult> {
    const event = 'author.refresh_enrichment';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} authorId=${authorId} - author enrichment refresh started`);
    try {
      await this.assertMutationAccess(user, [authorId]);

      const result = await this.refreshEnrichmentInternal(authorId, SINGLE_REFRESH_CACHE_DIRECTIVE);
      const detail = await this.findOne(user, authorId);
      const fallbackProviders = result.cacheServed.filter((served) => served.source === 'fallback');
      this.logger.log(
        `[${event}] [end] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} provider=${result.provider ?? 'none'} descriptionUpdated=${result.descriptionUpdated} imageUpdated=${result.imageUpdated} cacheFallbacks=${fallbackProviders.length} - author enrichment refresh completed`,
      );
      return fallbackProviders.length > 0 ? { ...detail, metadataCache: { fallbackProviders } } : detail;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author enrichment refresh failed`,
      );
      throw err;
    }
  }

  /** Points the author at one provider's person, replacing its metadata, and keeps refreshes on that id. */
  async pinMetadataMatch(user: RequestUser, authorId: number, dto: PinAuthorMetadataMatchDto): Promise<AuthorRefreshResult> {
    const event = 'author.pin_metadata_match';
    const startedAt = Date.now();
    this.logger.log(
      `[${event}] [start] userId=${user.id} authorId=${authorId} provider=${dto.provider} providerId=${JSON.stringify(dto.providerId)} - author metadata match pin started`,
    );
    try {
      await this.assertMutationAccess(user, [authorId]);
      const author = await this.authorsRepo.findByIdForEnrichment(authorId);
      if (!author) throw new NotFoundException('Author not found');

      const lookup = await this.authorMetadataFetchService.lookupByIdDetailed(dto.provider, dto.providerId, 'us', {
        directive: SINGLE_REFRESH_CACHE_DIRECTIVE,
      });
      if (lookup.failure) {
        if (lookup.failure.httpStatus === 404) throw new NotFoundException(`No ${dto.provider} author has that id`);
        throw new ServiceUnavailableException(`Author lookup failed for provider ${dto.provider}: ${lookup.failure.message}`);
      }
      if (!lookup.candidate) throw new NotFoundException(`No ${dto.provider} author has that id`);

      const preferences = await this.metadataPreferences.getPreferences();
      const applied = await this.enrichmentExecutor.applyMatch(author, preferences, lookup.candidate);
      if (applied.kind === 'failed') {
        throw new ServiceUnavailableException(`Author image download failed for provider ${dto.provider}: ${applied.message}`);
      }

      const detail = await this.findOne(user, authorId);
      const fallbackProviders = lookup.cacheServed.filter((served) => served.source === 'fallback');
      this.logger.log(
        `[${event}] [end] userId=${user.id} authorId=${authorId} provider=${dto.provider} durationMs=${Date.now() - startedAt} fields=${applied.fieldsUpdated.join(',') || 'none'} imageUpdated=${applied.imageUpdated} cacheFallbacks=${fallbackProviders.length} - author metadata match pin completed`,
      );
      return fallbackProviders.length > 0 ? { ...detail, metadataCache: { fallbackProviders } } : detail;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} authorId=${authorId} provider=${dto.provider} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author metadata match pin failed`,
      );
      throw err;
    }
  }

  /** Lets refreshes search by name again; the metadata and the provider id stay as they are. */
  async unpinMetadataMatch(user: RequestUser, authorId: number): Promise<AuthorDetail> {
    await this.assertMutationAccess(user, [authorId]);
    const updated = await this.authorsRepo.updateAuthorById(authorId, { metadataProviderPinned: false });
    if (!updated) throw new NotFoundException('Author not found');
    return this.findOne(user, authorId);
  }

  async getThumbnailPath(user: RequestUser, authorId: number): Promise<string | null> {
    await this.assertAuthorReadable(user, [authorId]);
    return this.authorImageStorage.getThumbnailPath(authorId);
  }

  async getImagePath(user: RequestUser, authorId: number): Promise<string | null> {
    await this.assertAuthorReadable(user, [authorId]);
    return this.authorImageStorage.getImagePath(authorId);
  }

  async uploadImage(user: RequestUser, authorId: number, bytes: Buffer, mimeType: string): Promise<AuthorDetail> {
    const event = 'author.upload_image';
    const startedAt = Date.now();
    this.logger.log(
      `[${event}] [start] userId=${user.id} authorId=${authorId} mimeType=${mimeType} bytes=${bytes.length} - author image upload started`,
    );
    try {
      if (!mimeType.startsWith('image/')) {
        throw new BadRequestException('File must be an image');
      }
      if (bytes.length === 0) {
        throw new BadRequestException('File is empty');
      }
      if (bytes.length > AuthorsService.MAX_AUTHOR_IMAGE_BYTES) {
        throw new BadRequestException('Image exceeds 20 MB limit');
      }

      await this.assertMutationAccess(user, [authorId]);

      try {
        await this.authorImageStorage.saveFromBuffer(authorId, bytes);
      } catch (error) {
        if (error instanceof AuthorImageStorageError) {
          if (this.isLikelyInvalidImageError(error)) {
            throw new BadRequestException('Invalid image file');
          }
          throw new ServiceUnavailableException('Failed to persist author image');
        }
        throw error;
      }

      await this.authorsRepo.updateAuthorById(authorId, { hasPhoto: true });
      const detail = await this.findOne(user, authorId);
      this.logger.log(
        `[${event}] [end] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} hasPhoto=true - author image upload completed`,
      );
      return detail;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author image upload failed`,
      );
      throw error;
    }
  }

  async deleteImage(user: RequestUser, authorId: number): Promise<AuthorDetail> {
    const event = 'author.delete_image';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} authorId=${authorId} - author image delete started`);
    try {
      await this.assertMutationAccess(user, [authorId]);
      await this.authorImageStorage.deleteAuthorDir(authorId);
      await this.authorsRepo.updateAuthorById(authorId, { hasPhoto: false });
      const detail = await this.findOne(user, authorId);
      this.logger.log(
        `[${event}] [end] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} hasPhoto=false - author image delete completed`,
      );
      return detail;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} authorId=${authorId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - author image delete failed`,
      );
      throw error;
    }
  }

  /**
   * Checks a bulk refresh selection before its run is created: every author must be visible to
   * `user`, and every library holding their books editable. Answers the ids without duplicates.
   */
  async authorizeBulkRefresh(user: RequestUser, authorIds: readonly number[]): Promise<number[]> {
    const uniqueAuthorIds = [...new Set(authorIds)];
    if (uniqueAuthorIds.length > 0) await this.assertMutationAccess(user, uniqueAuthorIds);
    return uniqueAuthorIds;
  }

  /** The libraries a bulk run's actor may see and edit; worked out once per actor, not per author. */
  async bulkRefreshScope(user: RequestUser): Promise<AuthorBulkRefreshScope> {
    const [libraryIds, editableLibraryIds] = await Promise.all([this.resolveLibraryIds(user), this.libraryService.findEditableLibraryIds(user)]);
    return { libraryIds, editableLibraryIds: new Set(editableLibraryIds) };
  }

  /** The selection check for one author as a run reaches it: its books may have moved, or it may be gone. */
  async bulkRefreshItemAccess(authorId: number, scope: AuthorBulkRefreshScope): Promise<'ok' | 'not-found' | 'no-access'> {
    const [visible, relatedLibraryIds] = await Promise.all([
      this.authorsRepo.findVisibleAuthorIds([authorId], scope.libraryIds),
      this.authorsRepo.findRelatedLibraryIds([authorId]),
    ]);
    if (visible.length === 0) return 'not-found';
    return relatedLibraryIds.every((libraryId) => scope.editableLibraryIds.has(libraryId)) ? 'ok' : 'no-access';
  }

  /** Refreshes one author of a bulk run; the caller has already checked access. A failure is reported, never thrown. */
  async refreshAuthorForBulk(authorId: number, ignoreCache: boolean, userId: number): Promise<AuthorBulkRefreshItem> {
    const event = 'author.bulk_refresh_metadata';
    const startedAt = Date.now();
    try {
      const result = await this.refreshEnrichmentInternal(authorId, bulkRefreshCacheDirective(ignoreCache));
      const imageUrl = result.imageUpdated ? await this.authorImageStorage.getThumbnailUrlIfExists(authorId) : undefined;
      return {
        kind: 'refreshed',
        updated: result.descriptionUpdated || result.imageUpdated,
        imageUpdated: result.imageUpdated,
        imageUrl,
        outboundRequests: result.outboundRequests,
      };
    } catch (error) {
      if (error instanceof NotFoundException) return { kind: 'not-found' };
      const errorMessage = error instanceof Error ? error.message : 'Failed to refresh metadata';
      this.logger.warn(
        `[${event}] [fail] userId=${userId} authorId=${authorId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(errorMessage)}" - author metadata refresh item failed`,
      );
      return { kind: 'failed', error: errorMessage };
    }
  }

  /**
   * The pause before a bulk run's next author: a short yield after one served from the cache, and
   * the provider delay otherwise, a failed author included.
   */
  async pauseBetweenBulkAuthors(previousOutboundRequests: number | undefined): Promise<void> {
    await this.sleep(previousOutboundRequests === 0 ? CACHE_ONLY_ITEM_YIELD_MS : this.getBulkAudnexusDelayMs());
  }

  private async resolveLibraryIds(user: RequestUser, scopedLibraryId?: number): Promise<number[]> {
    const accessibleIds = await this.libraryService.findAccessibleLibraryIds(user);

    if (!scopedLibraryId) return accessibleIds;
    return accessibleIds.includes(scopedLibraryId) ? [scopedLibraryId] : [];
  }

  private async assertAuthorReadable(user: RequestUser, authorIds: number[]) {
    const libraryIds = await this.resolveLibraryIds(user);
    const visible = await this.authorsRepo.findVisibleAuthorIds(authorIds, libraryIds);
    if (visible.length !== authorIds.length) {
      throw new NotFoundException('Author not found');
    }
  }

  private async assertMutationAccess(user: RequestUser, authorIds: number[]) {
    const [libraryIds, editableLibraryIds] = await Promise.all([this.resolveLibraryIds(user), this.libraryService.findEditableLibraryIds(user)]);
    const [visible, relatedLibraryIds] = await Promise.all([
      this.authorsRepo.findVisibleAuthorIds(authorIds, libraryIds),
      this.authorsRepo.findRelatedLibraryIds(authorIds),
    ]);
    if (visible.length !== authorIds.length) {
      throw new NotFoundException('Author not found');
    }
    const editableSet = new Set(editableLibraryIds);
    if (relatedLibraryIds.some((libraryId) => !editableSet.has(libraryId))) {
      throw new ForbiddenException('Insufficient library access to mutate one or more selected authors');
    }
  }

  private isSuperuser(user: RequestUser): boolean {
    return user.isSuperuser;
  }

  private mapAuthorDetail(row: AuthorDetailRow): AuthorDetail {
    return {
      ...this.mapAuthorSummary(row),
      description: row.description,
      gender: row.gender,
      birthDate: row.birthDate,
      birthYear: row.birthYear,
      deathDate: row.deathDate,
      deathYear: row.deathYear,
      website: row.website,
      genres: row.genres ?? [],
      influences: row.influences ?? [],
      metadataProvider: (row.metadataProvider as AuthorDetail['metadataProvider']) ?? null,
      metadataProviderId: row.metadataProviderId,
      metadataProviderPinned: row.metadataProviderPinned,
    };
  }

  private mapAuthorSummary(row: {
    id: number;
    name: string;
    sortName: string | null;
    description: string | null;
    bookCount: number;
    workCount?: number;
    lastAddedAt: Date | null;
    coverBookId?: number | null;
  }): AuthorSummary {
    return {
      id: row.id,
      name: row.name,
      sortName: row.sortName,
      description: row.description,
      bookCount: row.bookCount,
      ...(row.workCount !== undefined ? { workCount: row.workCount } : {}),
      lastAddedAt: row.lastAddedAt ? row.lastAddedAt.toISOString() : null,
      coverBookId: row.coverBookId ?? null,
    };
  }

  private async withAuthorImageUrls(items: AuthorSummary[]): Promise<AuthorSummary[]> {
    return Promise.all(items.map((item) => this.withAuthorImageUrl(item)));
  }

  private async withAuthorImageUrl<T extends AuthorSummary>(item: T, size: 'thumbnail' | 'full' = 'thumbnail'): Promise<T> {
    let imageUrl: string | null;
    if (size === 'full') {
      imageUrl = await this.authorImageStorage.getImageUrlIfExists(item.id);
      if (!imageUrl) {
        imageUrl = await this.authorImageStorage.getThumbnailUrlIfExists(item.id);
      }
    } else {
      imageUrl = await this.authorImageStorage.getThumbnailUrlIfExists(item.id);
    }

    return {
      ...item,
      imageUrl,
    };
  }

  private async refreshEnrichmentInternal(authorId: number, directive: CacheDirective): Promise<EnrichmentRefreshOutcome> {
    const preferences = await this.metadataPreferences.getPreferences();
    const result = await this.enrichmentExecutor.execute({ authorId, preferences }, directive);

    if (result.kind === 'skipped' && result.reason === 'author_not_found') {
      throw new NotFoundException('Author not found');
    }

    if (result.kind === 'failed') {
      const provider = result.provider ?? 'unknown';
      throw new ServiceUnavailableException(`Author enrichment failed for provider ${provider}: ${result.message}`);
    }

    return {
      descriptionUpdated: result.descriptionUpdated,
      imageUpdated: result.imageUpdated,
      provider: result.provider,
      outboundRequests: result.outboundRequests,
      cacheServed: result.cacheServed,
    };
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  private getBulkAudnexusDelayMs(): number {
    const min = AuthorsService.BULK_AUDNEXUS_DELAY_MIN_MS;
    const max = AuthorsService.BULK_AUDNEXUS_DELAY_MAX_MS;
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  private isLikelyInvalidImageError(error: AuthorImageStorageError): boolean {
    const msg = error.message.toLowerCase();
    return (
      msg.includes('image bytes are empty') ||
      msg.includes('input buffer') ||
      msg.includes('unsupported image format') ||
      msg.includes('vips') ||
      msg.includes('corrupt') ||
      msg.includes('invalid')
    );
  }
}
