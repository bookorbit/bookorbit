import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, type SQL } from 'drizzle-orm';

import type { BookQuery, BooksPage, GroupRule, JumpBucketsQuery, JumpBucketsResponse, SortSpec } from '@bookorbit/types';
import { normalizeCoverAspectRatio } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { excludeAudioOnlyBooks } from '../../common/utils/audio-only-book-sql.utils';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { normalizeIconValue } from '../../common/utils/icon-value.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import type { SmartScope } from '../../db/schema/smart-scopes';
import { BookService } from '../book/book.service';
import type { BookListingQuery, ResolvedBookListing } from '../book/book-listing.registry';
import { BookQueryBuilder } from '../book/book-query-builder.service';
import { BookReadService } from '../book/book-read.service';
import { validateGroupRule } from '../book/utils/group-rule.validator';
import { LibraryService } from '../library/library.service';
import { CreateSmartScopeDto } from './dto/create-smart-scope.dto';
import { ReorderSmartScopesDto } from './dto/reorder-smart-scopes.dto';
import { UpdateSmartScopeDto } from './dto/update-smart-scope.dto';
import { SmartScopeRepository } from './smart-scope.repository';

/**
 * Counting every scope is the one place a single request scales with how many scopes a user has
 * kept, and each count is a full aggregate over their library. Unbounded, a user with enough scopes
 * takes the whole connection pool for themselves and starves every other request until they finish.
 * Four keeps the listing responsive while leaving most of the pool for everyone else.
 */
const SCOPE_COUNT_CONCURRENCY = 4;

/**
 * SmartScopes: server-backed, rule-based dynamic datasets.
 *
 * A SmartScope is a saved filter rule (GroupRule) stored in the database.
 * When queried it executes the rule against the book catalog and returns a
 * live, always-up-to-date subset of books. It is the server-side equivalent
 * of a smart playlist.
 *
 * Concept boundaries:
 *   - SmartScope    → server-backed, rule-based data filtering (what books appear)
 *   - Saved view    → client-only snapshot of presentation state (layout + sort + filter UI)
 *   - Column preset → client-only column layout template (visibility / order / widths)
 *
 * SmartScopes own data scoping. Saved views and presets own presentation state.
 * They are independent: a saved view may be applied on top of any scope.
 */
@Injectable()
export class SmartScopeService {
  private readonly logger = new Logger(SmartScopeService.name);

  constructor(
    private readonly smartScopeRepo: SmartScopeRepository,
    private readonly bookReadService: BookReadService,
    private readonly queryBuilder: BookQueryBuilder,
    private readonly libraryService: LibraryService,
    private readonly bookService: BookService,
  ) {}

  private async getSmartScopeOrThrow(id: number): Promise<SmartScope> {
    const [smartScope] = await this.smartScopeRepo.findById(id);
    if (!smartScope) {
      throw new NotFoundException('SmartScope not found');
    }
    return smartScope;
  }

  private assertReadAccess(smartScope: SmartScope, user: RequestUser): void {
    if (!smartScope.isPublic && smartScope.userId !== user.id && !user.isSuperuser) {
      throw new ForbiddenException('No access to this smartScope');
    }
  }

  private assertWriteAccess(smartScope: SmartScope, user: RequestUser, action: 'modify' | 'delete'): void {
    if (smartScope.userId !== user.id && !user.isSuperuser) {
      const message = action === 'modify' ? 'Cannot modify this smartScope' : 'Cannot delete this smartScope';
      throw new ForbiddenException(message);
    }
  }

  private toResponse(smartScope: SmartScope, user: RequestUser, koboSyncEnabled: boolean) {
    return {
      ...smartScope,
      coverAspectRatio: normalizeCoverAspectRatio(smartScope.coverAspectRatio),
      isOwner: smartScope.userId === user.id,
      koboSyncEnabled,
    };
  }

  private async resolveKoboSyncEnabled(smartScope: SmartScope, user: RequestUser): Promise<boolean> {
    if (smartScope.userId === user.id) return smartScope.syncToKobo;
    const subscribed = await this.smartScopeRepo.findKoboSubscribedScopeIds(user.id, [smartScope.id]);
    return subscribed.length > 0;
  }

  async findAll(user: RequestUser) {
    const smartScopes = await this.smartScopeRepo.findAllForUser(user.id);
    const accessibleLibraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    const sharedScopeIds = smartScopes.filter((smartScope) => smartScope.userId !== user.id).map((smartScope) => smartScope.id);
    const subscribedIds = new Set(await this.smartScopeRepo.findKoboSubscribedScopeIds(user.id, sharedScopeIds));
    const koboSyncEnabledFor = (smartScope: SmartScope) => (smartScope.userId === user.id ? smartScope.syncToKobo : subscribedIds.has(smartScope.id));
    return mapWithConcurrency(smartScopes, SCOPE_COUNT_CONCURRENCY, (smartScope) =>
      this.toCountedResponse(smartScope, user, koboSyncEnabledFor(smartScope), accessibleLibraryIds),
    );
  }

  private async toCountedResponse(smartScope: SmartScope, user: RequestUser, koboSyncEnabled: boolean, accessibleLibraryIds?: number[]) {
    const response = this.toResponse(smartScope, user, koboSyncEnabled);
    if (!smartScope.filter) return { ...response, bookCount: 0, workCount: 0 };

    const startedAt = Date.now();
    try {
      const filter = validateGroupRule(smartScope.filter);
      if (!filter) return { ...response, bookCount: 0, workCount: 0 };
      const libraryIds = accessibleLibraryIds ?? (await this.libraryService.findAccessibleLibraryIds(user));
      const timeZone = resolveTimeZone((user.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
      const where = this.queryBuilder.buildWhere(filter, {
        accessibleLibraryIds: libraryIds,
        userId: user.id,
        timeZone,
        contentFilters: user.isSuperuser ? undefined : user.contentFilters,
      });
      return { ...response, ...(await this.bookReadService.countBooksAndWorks(where)) };
    } catch (err) {
      if (!(err instanceof BadRequestException)) throw err;
      const errorClass = err.constructor.name;
      const error = sanitizeLogValue(err.message);
      this.logger.error(
        `[smart_scope.count] [fail] scopeId=${smartScope.id} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${error}" - smart scope filter is invalid`,
      );
      return { ...response, bookCount: null, workCount: null };
    }
  }

  async findOne(id: number, user: RequestUser) {
    const smartScope = await this.getSmartScopeOrThrow(id);
    this.assertReadAccess(smartScope, user);
    return this.toResponse(smartScope, user, await this.resolveKoboSyncEnabled(smartScope, user));
  }

  /**
   * Scopes whose books belong on this user's Kobo. Exposed for the Kobo module so
   * shared-scope opt-in stays owned by this feature.
   */
  findKoboSyncScopes(userId: number): Promise<SmartScope[]> {
    return this.smartScopeRepo.findKoboSyncScopesForUser(userId);
  }

  async setKoboSync(id: number, user: RequestUser, enabled: boolean) {
    const smartScope = await this.getSmartScopeOrThrow(id);
    this.assertReadAccess(smartScope, user);

    if (smartScope.userId === user.id) {
      const [updated] = await this.smartScopeRepo.update(id, user.id, { syncToKobo: enabled });
      return this.toResponse(updated ?? { ...smartScope, syncToKobo: enabled }, user, enabled);
    }

    if (!smartScope.isPublic) {
      throw new ForbiddenException('Cannot sync a smartScope that is not shared');
    }

    if (enabled) {
      await this.smartScopeRepo.subscribeToKobo(user.id, id);
    } else {
      await this.smartScopeRepo.unsubscribeFromKobo(user.id, id);
    }
    return this.toResponse(smartScope, user, enabled);
  }

  async create(dto: CreateSmartScopeDto, user: RequestUser) {
    const filter = validateGroupRule(dto.filter);
    const icon = normalizeIconValue(dto.icon);
    if (!icon) {
      throw new BadRequestException('Icon is required');
    }
    const [smartScope] = await this.smartScopeRepo.insert({
      userId: user.id,
      name: dto.name,
      icon,
      filter,
      defaultSort: dto.defaultSort ?? [],
      isPublic: dto.isPublic ?? false,
      syncToKobo: dto.syncToKobo ?? false,
      coverAspectRatio: dto.coverAspectRatio,
    });
    return this.toCountedResponse(smartScope, user, smartScope.syncToKobo);
  }

  async update(id: number, dto: UpdateSmartScopeDto, user: RequestUser) {
    const smartScope = await this.getSmartScopeOrThrow(id);
    this.assertWriteAccess(smartScope, user, 'modify');

    const hasFilterField = Object.prototype.hasOwnProperty.call(dto, 'filter');
    const filter = hasFilterField ? validateGroupRule(dto.filter) : undefined;
    const icon = dto.icon !== undefined ? normalizeIconValue(dto.icon) : normalizeIconValue(smartScope.icon);
    if (!icon) {
      throw new BadRequestException('Icon is required');
    }
    const [updated] = await this.smartScopeRepo.update(id, smartScope.userId, {
      name: dto.name,
      icon: dto.icon !== undefined ? icon : undefined,
      filter,
      defaultSort: dto.defaultSort,
      isPublic: dto.isPublic,
      syncToKobo: dto.syncToKobo,
      coverAspectRatio: dto.coverAspectRatio,
    });
    return this.toCountedResponse(updated, user, await this.resolveKoboSyncEnabled(updated, user));
  }

  async remove(id: number, user: RequestUser) {
    const smartScope = await this.getSmartScopeOrThrow(id);
    this.assertWriteAccess(smartScope, user, 'delete');
    await this.smartScopeRepo.delete(id, smartScope.userId);
  }

  async reorder(dto: ReorderSmartScopesDto, user: RequestUser) {
    const distinctIds = new Set(dto.order.map((item) => item.id));
    if (distinctIds.size !== dto.order.length) {
      throw new BadRequestException('Duplicate smartScope IDs are not allowed in reorder payload');
    }

    const updatedCount = await this.smartScopeRepo.updateDisplayOrders(user.id, dto.order);
    if (updatedCount !== dto.order.length) {
      throw new ForbiddenException('Cannot reorder one or more smartScopes');
    }
  }

  async executeSmartScope(
    id: number,
    user: RequestUser,
    page: number,
    size: number,
    q?: string,
    libraryIdsRestriction?: readonly number[],
  ): Promise<BooksPage> {
    return this.queryBooks(
      id,
      user,
      {
        sort: [],
        pagination: { page, size },
        ...(q?.trim() ? { q: q.trim() } : {}),
      },
      libraryIdsRestriction,
    );
  }

  async executeSmartScopeBookIds(
    id: number,
    user: RequestUser,
    size: number,
    libraryIdsRestriction?: readonly number[],
    options: { excludeAudioOnly?: boolean } = {},
  ): Promise<number[]> {
    const query: BookQuery = { sort: [], pagination: { page: 0, size } };
    const prepared = await this.prepareBooksQuery(id, user, query, libraryIdsRestriction);
    if (!prepared) return [];
    const where = options.excludeAudioOnly ? and(prepared.where, excludeAudioOnlyBooks()) : prepared.where;
    return this.bookService.executeBookIdsQuery(user.id, where, prepared.effectiveQuery);
  }

  async queryBooks(id: number, user: RequestUser, query: BookQuery, libraryIdsRestriction?: readonly number[]): Promise<BooksPage> {
    const start = Date.now();
    this.logger.debug(
      `[smart_scope.query_books] [start] scopeId=${id} userId=${user.id} page=${query.pagination.page} size=${query.pagination.size} - query started`,
    );

    const prepared = await this.prepareBooksQuery(id, user, query, libraryIdsRestriction);
    if (!prepared) {
      return { items: [], total: 0, page: query.pagination.page, size: query.pagination.size };
    }
    const { where, effectiveQuery } = prepared;

    try {
      const result = await this.bookService.executeBooksQuery(user.id, where, effectiveQuery, {
        seriesSelectionFilter: query.filter,
        viewer: user,
      });
      const durationMs = Date.now() - start;
      if (durationMs >= 500) {
        this.logger.warn(
          `[smart_scope.query_books] [end] scopeId=${id} userId=${user.id} resultCount=${result.items.length} durationMs=${durationMs} - slow query`,
        );
      }
      return result;
    } catch (err) {
      const durationMs = Date.now() - start;
      this.logger.error(
        `[smart_scope.query_books] [fail] scopeId=${id} userId=${user.id} durationMs=${durationMs} errorClass=${(err as Error).constructor?.name} error="${(err as Error).message}" - query failed`,
      );
      throw err;
    }
  }

  async queryJumpBuckets(id: number, user: RequestUser, query: JumpBucketsQuery): Promise<JumpBucketsResponse> {
    const prepared = await this.prepareBooksQuery(id, user, query);
    if (!prepared) {
      return { buckets: [], total: 0, kind: 'letter', granularity: null };
    }
    // Eligibility is validated by the book service against effectiveQuery.sort,
    // i.e. after the scope's defaultSort has been resolved.
    const timeZone = resolveTimeZone((user.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
    return this.bookService.executeJumpBucketsQuery(user.id, prepared.where, prepared.effectiveQuery, timeZone, {
      seriesSelectionFilter: query.filter,
    });
  }

  /** The books the scope's page lists, for a request that acts on all of them. */
  async resolveListing(id: number, user: RequestUser, query: BookListingQuery): Promise<ResolvedBookListing | null> {
    const prepared = await this.prepareBooksQuery(id, user, query);
    return prepared?.where ? { where: prepared.where, sort: prepared.effectiveQuery.sort } : null;
  }

  private async prepareBooksQuery<T extends BookListingQuery>(
    id: number,
    user: RequestUser,
    query: T,
    libraryIdsRestriction?: readonly number[],
  ): Promise<{ where: SQL | undefined; effectiveQuery: T } | null> {
    const smartScope = await this.getSmartScopeOrThrow(id);
    this.assertReadAccess(smartScope, user);

    const scopeFilter = validateGroupRule(smartScope.filter);
    if (!scopeFilter) return null;

    const accessibleLibraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    const restriction = libraryIdsRestriction ? new Set(libraryIdsRestriction) : undefined;
    const restrictedLibraryIds = restriction ? accessibleLibraryIds.filter((libraryId) => restriction.has(libraryId)) : accessibleLibraryIds;
    const timeZone = resolveTimeZone((user.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
    const filter = this.combineFilters(scopeFilter, query.filter);
    const effectiveQuery: T = {
      ...query,
      filter,
      sort: this.resolveSort(query.sort, smartScope),
    };
    const where = this.queryBuilder.buildWhere(filter, {
      accessibleLibraryIds: restrictedLibraryIds,
      userId: user.id,
      q: query.q,
      timeZone,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });
    return { where, effectiveQuery };
  }

  private combineFilters(scopeFilter: GroupRule | null, queryFilter?: GroupRule): GroupRule | undefined {
    if (!scopeFilter) return undefined;
    if (!queryFilter) return scopeFilter;
    return {
      type: 'group',
      join: 'AND',
      rules: [scopeFilter, queryFilter],
    };
  }

  private resolveSort(querySort: SortSpec[] | undefined, smartScope: SmartScope): SortSpec[] {
    if (querySort && querySort.length > 0) {
      return querySort;
    }
    return smartScope.defaultSort ?? [];
  }
}
