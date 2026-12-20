import { Injectable } from '@nestjs/common';

import type { GenreDistributionItem, MetadataScoreDistribution, StatisticsResult } from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { hiddenLibrariesCacheKey, visibleIdsOrAllForPlace } from '../../common/library-visibility/library-visibility';
import { principalCacheKey } from '../../common/types/request-user';
import type { RequestUser } from '../../common/types/request-user';
import { StatsCache } from '../../common/cache/stats-cache';
import type { StatisticsFilterQueryDto } from './dto/statistics-filter-query.dto';
import { StatisticsRepository } from './statistics.repository';

const TOP_LIST_LIMIT = 25;
const METADATA_SCORE_BIN_COUNT = 10;
const STATISTICS_CACHE_TTL_MS = 300_000;
const STATISTICS_CACHE_MAX_ENTRIES = 500;

/**
 * The two statistics routes outside the Library Stats cards: `genre-distribution`, which the iOS and
 * Android apps read for search discovery, and `metadata-score-distribution`, which the metadata score
 * settings page reads.
 */
@Injectable()
export class StatisticsService {
  private readonly cache = new StatsCache({ ttlMs: STATISTICS_CACHE_TTL_MS, maxEntries: STATISTICS_CACHE_MAX_ENTRIES });

  constructor(
    private readonly repo: StatisticsRepository,
    private readonly libraryScope: LibraryScopeService,
  ) {}

  async getMetadataScoreDistribution(user: RequestUser, query: StatisticsFilterQueryDto): Promise<MetadataScoreDistribution> {
    return this.withStatisticsCache('metadata-score-distribution', user, query, async () => {
      const raw = await this.repo.metadataScoreDistribution(
        await this.statsLibraryIds(user, query.libraryIds),
        user.isSuperuser,
        user.contentFilters,
        query.libraryIds,
      );
      const byMin = new Map(raw.bins.map((b) => [b.minScore, b.count]));
      const bins = Array.from({ length: METADATA_SCORE_BIN_COUNT }, (_, i) => {
        const minScore = i * 10;
        const maxScore = i === METADATA_SCORE_BIN_COUNT - 1 ? 100 : minScore + 9;
        return {
          minScore,
          maxScore,
          count: byMin.get(minScore) ?? 0,
        };
      });

      return {
        bins,
        unknownCount: raw.unknownCount,
        totalCount: raw.totalCount,
        percentile25: raw.percentile25,
        percentile50: raw.percentile50,
        percentile75: raw.percentile75,
        percentile90: raw.percentile90,
      };
    });
  }

  async getGenreDistribution(user: RequestUser, query: StatisticsFilterQueryDto): Promise<StatisticsResult<GenreDistributionItem>> {
    return this.withStatisticsCache('genre-distribution', user, query, async () => {
      const { items: raw, unknownCount } = await this.repo.genreDistribution(
        await this.statsLibraryIds(user, query.libraryIds),
        user.isSuperuser,
        user.contentFilters,
        query.libraryIds,
      );
      const items = raw.slice(0, TOP_LIST_LIMIT).map((r) => ({ id: r.id, genre: r.genre, count: r.count }));
      return { items, unknownCount };
    });
  }

  private statsLibraryIds(user: RequestUser, requestedLibraryIds?: number[]): Promise<number[] | null> {
    return visibleIdsOrAllForPlace(this.libraryScope, user, 'stats', requestedLibraryIds);
  }

  private withStatisticsCache<T>(
    endpoint: string,
    user: RequestUser,
    query: { libraryIds?: number[] },
    load: () => Promise<T>,
    extraScope: Record<string, string | number | boolean> = {},
  ): Promise<T> {
    const key = this.buildCacheKey(endpoint, user, query.libraryIds, extraScope);
    return this.cache.get(String(user.id), principalCacheKey(user, key), load);
  }

  private buildCacheKey(
    endpoint: string,
    user: RequestUser,
    libraryIds: number[] | undefined,
    extraScope: Record<string, string | number | boolean>,
  ): string {
    const normalizedLibraries = [...new Set(libraryIds ?? [])].sort((a, b) => a - b);
    return JSON.stringify({
      endpoint,
      isSuperuser: user.isSuperuser,
      libraryIds: normalizedLibraries,
      hiddenLibraryIds: hiddenLibrariesCacheKey(user, 'stats'),
      contentFilters: this.normalizeContentFilters(user.contentFilters),
      ...extraScope,
    });
  }

  private normalizeContentFilters(contentFilters: RequestUser['contentFilters']) {
    return {
      includeTagIds: [...new Set(contentFilters.includeTagIds)].sort((a, b) => a - b),
      excludeTagIds: [...new Set(contentFilters.excludeTagIds)].sort((a, b) => a - b),
      includeGenreIds: [...new Set(contentFilters.includeGenreIds)].sort((a, b) => a - b),
      excludeGenreIds: [...new Set(contentFilters.excludeGenreIds)].sort((a, b) => a - b),
    };
  }
}
