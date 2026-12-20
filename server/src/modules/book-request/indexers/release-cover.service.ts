import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { ReleaseCandidate, ReleaseCover, ReleaseCoverSize } from './indexer-adapter';
import { IndexerConfigService } from './indexer-config.service';
import { IndexerRegistry } from './indexer-registry';
import { IndexerSearchService } from './indexer-search.service';

/** A picker opened twice in an hour should not ask a tracker for the same fifty images again. */
const COVER_TTL_MS = 60 * 60 * 1000;
/** A cover that is not there stays not there, but not for so long that an upload is never seen. */
const MISSING_COVER_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_COVERS = 500;
const MAX_CACHED_COVER_BYTES = 32 * 1024 * 1024;
/**
 * Covers load as rows scroll into view, which on a long list is a burst. A private tracker throttles
 * an account that bursts, so they queue here rather than all leaving at once.
 */
const MAX_CONCURRENT_COVER_FETCHES = 3;

interface CachedCover {
  cover: ReleaseCover | null;
  expiresAt: number;
}

/**
 * Cover images for releases in a search, fetched through the source's own adapter. A cover is named
 * by the release it belongs to, never by its address: the address can need the indexer's credential,
 * so it stays on the server with the rest of the cached search, and a client can only ask for the
 * cover of a release a search of its own request found.
 */
@Injectable()
export class ReleaseCoverService {
  private readonly logger = new Logger(ReleaseCoverService.name);
  private readonly cache = new Map<string, CachedCover>();
  private readonly inFlight = new Map<string, Promise<ReleaseCover | null>>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly releases: IndexerSearchService,
    private readonly indexers: IndexerConfigService,
    private readonly registry: IndexerRegistry,
  ) {}

  /**
   * The thumbnail, or with `large` the full-size cover where the source keeps one. A full-size cover
   * that is missing falls back to the thumbnail, so asking for one never costs the picture.
   */
  async cover(requestId: number, indexerId: number, guid: string, size: ReleaseCoverSize = 'small'): Promise<ReleaseCover> {
    const candidate = this.releases.find(requestId, indexerId, guid);
    if (!candidate?.coverUrl) throw new NotFoundException('That release has no cover');

    if (size === 'large' && candidate.coverLargeUrl) {
      const large = await this.load(indexerId, { ...candidate, coverUrl: candidate.coverLargeUrl });
      if (large) return large;
    }
    const cover = await this.load(indexerId, candidate);
    if (!cover) throw new NotFoundException('That release has no cover');
    return cover;
  }

  /** The image at the candidate's `coverUrl`, cached, with one fetch shared between callers. */
  private async load(indexerId: number, candidate: ReleaseCandidate): Promise<ReleaseCover | null> {
    const key = `${indexerId}:${candidate.coverUrl}`;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.cover;

    let pending = this.inFlight.get(key);
    if (!pending) {
      pending = this.fetch(indexerId, candidate).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, pending);
    }
    return pending;
  }

  private async fetch(indexerId: number, candidate: ReleaseCandidate): Promise<ReleaseCover | null> {
    const key = `${indexerId}:${candidate.coverUrl}`;
    let cover: ReleaseCover | null = null;
    await this.acquire();
    try {
      const config = await this.indexers.resolveConfig(indexerId);
      const adapter = this.registry.find(config.adapterType);
      if (adapter?.fetchCover) cover = await adapter.fetchCover(candidate, config);
    } catch (error) {
      // A cover is decoration. A source that will not serve one costs the row its picture, nothing
      // more, so the failure is logged and remembered as a missing cover for a while.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[book_request.release_cover] [fail] indexerId=${indexerId} errorClass=${error instanceof Error ? error.constructor.name : typeof error} error="${sanitizeLogValue(message)}" - the source did not return a cover`,
      );
    } finally {
      this.release();
    }
    this.remember(key, cover);
    return cover;
  }

  private remember(key: string, cover: ReleaseCover | null): void {
    const now = Date.now();
    this.cache.delete(key);
    this.cache.set(key, { cover, expiresAt: now + (cover ? COVER_TTL_MS : MISSING_COVER_TTL_MS) });

    let bytes = 0;
    for (const [cachedKey, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(cachedKey);
      else bytes += entry.cover?.bytes.byteLength ?? 0;
    }
    // Oldest first, which a Map's insertion order already is.
    for (const [cachedKey, entry] of this.cache) {
      if (this.cache.size <= MAX_CACHED_COVERS && bytes <= MAX_CACHED_COVER_BYTES) break;
      bytes -= entry.cover?.bytes.byteLength ?? 0;
      this.cache.delete(cachedKey);
    }
  }

  private async acquire(): Promise<void> {
    if (this.active < MAX_CONCURRENT_COVER_FETCHES) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  /** Hands the slot straight to the next waiter, so the count never dips and lets two in at once. */
  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
}
