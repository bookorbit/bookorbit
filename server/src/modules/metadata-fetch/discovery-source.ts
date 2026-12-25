import type { DiscoveryConfig, DiscoverySource, MetadataCandidate } from '@bookorbit/types';

/** A library book Discover asks a site about. Each site reads the identifier it knows. */
export interface DiscoverySeedBook {
  asin: string | null;
  goodreadsId: string | null;
  title: string;
  author: string | null;
  /** As the library stores it; picks between editions a site lists under one title. */
  language?: string | null;
}

/** Stale candidates can be shown while their seed stays eligible for the next live check. */
export type DiscoveryLookup = MetadataCandidate[] | { stale: MetadataCandidate[] } | 'miss' | 'noMatch' | 'unavailable';

export interface DiscoverySourceService {
  readonly source: DiscoverySource;
  /** Lookups this site may run at once for one shelf. */
  readonly concurrency: number;
  /** Seconds until the site's shared cooldown lifts, when it is cooling down. */
  readonly retryAfterSeconds: number | undefined;
  enabledIn(config: DiscoveryConfig): boolean;
  related(book: DiscoverySeedBook, config: DiscoveryConfig, cacheOnly: boolean, signal: AbortSignal): Promise<DiscoveryLookup>;
}
