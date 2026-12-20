import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import type { BrowseCounts } from '@bookorbit/types';
import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { StatsCache } from '../../common/cache/stats-cache';
import { hiddenLibrariesCacheKey } from '../../common/library-visibility/library-visibility';
import { principalCacheKey, type RequestUser } from '../../common/types/request-user';
import { AnnotationHubService } from '../annotation/annotation-hub.service';
import { AuthorsService } from '../authors/authors.service';
import { SeriesService } from '../series/series.service';
import { TaxonomyService } from '../taxonomy/taxonomy.service';

const BROWSE_COUNTS_TTL_MS = 60_000;
const BROWSE_COUNTS_CACHE_MAX_ENTRIES = 200;

/**
 * Feeds the sidebar Browse badges. Every shell mount asks for every total at once,
 * so they are fanned out in parallel and cached per user to keep them off the hot path. The cache is
 * cleared as books change, before any client hears of it, so the re-read that follows is never an old answer.
 */
@Injectable()
export class BrowseCountsService implements OnModuleInit, OnModuleDestroy {
  private readonly cache = new StatsCache({ ttlMs: BROWSE_COUNTS_TTL_MS, maxEntries: BROWSE_COUNTS_CACHE_MAX_ENTRIES });
  private stopListening: (() => void) | null = null;

  constructor(
    private readonly authorsService: AuthorsService,
    private readonly seriesService: SeriesService,
    private readonly annotationHubService: AnnotationHubService,
    private readonly taxonomyService: TaxonomyService,
    private readonly bookChanges: BookChangesService,
  ) {}

  onModuleInit(): void {
    this.stopListening = this.bookChanges.listen((change) => {
      if ('userId' in change) this.cache.clearForScope(String(change.userId));
      else this.cache.clear();
    });
  }

  onModuleDestroy(): void {
    this.stopListening?.();
    this.stopListening = null;
  }

  async getCounts(user: RequestUser): Promise<BrowseCounts> {
    const key = `browse-counts:${hiddenLibrariesCacheKey(user, 'series')}`;
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const [authors, { books, periodicals }, annotations, genres] = await Promise.all([
        this.authorsService.countAll(user),
        this.seriesService.countByKind(user),
        this.annotationHubService.countActive(user),
        this.taxonomyService.countVisible('genre', user),
      ]);
      return { authors, series: books + periodicals, bookSeries: books, magazines: periodicals, annotations, genres };
    });
  }
}
