import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { MetadataProviderKey, type DiscoveryConfig, type MetadataCandidate } from '@bookorbit/types';
import { DEFAULT_CACHE_DIRECTIVE, type CacheDirective, type ProviderCacheSpec } from '../../common/provider-cache/provider-cache-spec';
import { markProviderDegraded } from '../../common/provider-cache/provider-call-context';
import { authorsAgree } from '../../common/text-match/author-match';
import { discoveryTitle } from '../../common/text-match/discovery-work';
import { readBoundedText } from '../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { MetadataCacheProviderCatalog } from '../metadata-cache/metadata-cache-provider-catalog';
import { ProviderOperationExecutor } from '../metadata-cache/provider-operation-executor.service';
import type { DiscoveryLookup, DiscoverySeedBook, DiscoverySourceService } from './discovery-source';
import { fetchWithThrottle } from './fetch-with-throttle';
import { bookSearchCodec } from './metadata-cache-codecs';
import { classifyBookProviderError } from './metadata-provider-run';
import { canonicalizeSearchParams } from './metadata-search-canonical';
import { ProviderThrottleTracker } from './provider-throttle.tracker';
import { parseGoodreadsSimilarPage } from './providers/goodreads/goodreads-similar.parser';
import {
  GOODREADS_HTML_HEADERS,
  GOODREADS_JSON_HEADERS,
  goodreadsBlockedError,
  isGoodreadsWafChallenge,
} from './providers/goodreads/goodreads.provider';
import type { MetadataSearchParams } from './providers/metadata-search-params';
import { providerCacheContext } from './providers/provider-cache';
import { buildRequestSignal } from './providers/provider-utils';

const GOODREADS = MetadataProviderKey.GOODREADS;
const NUMERIC_ID = /^\d{1,12}$/;
const EDITION_URL = /^https:\/\/www\.goodreads\.com\/book\/show\/(\d{1,12})$/;
const CACHE_ONLY: CacheDirective = { policy: 'only-if-cached', allowFallback: true };
// Some "Readers who enjoyed" pages never answer; a lookup must give up well inside the shelf's 12 s.
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_SEARCH_RESULTS = 20;

interface AutocompleteItem {
  bookId?: unknown;
  workId?: unknown;
  title?: unknown;
  bookTitleBare?: unknown;
  author?: { name?: unknown };
}

function contextFor(config: DiscoveryConfig) {
  return providerCacheContext(config.enabled && config.goodreads.enabled);
}

function text(value: unknown, max: number) {
  return typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : undefined;
}

function numericId(value: unknown) {
  const raw = typeof value === 'number' ? String(value) : value;
  return typeof raw === 'string' && NUMERIC_ID.test(raw) ? raw : undefined;
}

/**
 * Related books from Goodreads' "Readers who enjoyed" page. Goodreads has no API, so this reads
 * public pages: the autocomplete JSON names the book's work, and the work's page lists the books.
 * Search candidates carry the work id as `providerId` and the edition in `sourceUrl`.
 */
@Injectable()
export class GoodreadsDiscoveryService implements OnModuleInit, DiscoverySourceService {
  readonly source = 'goodreads' as const;
  readonly concurrency = 1;
  private readonly logger = new Logger(GoodreadsDiscoveryService.name);

  constructor(
    private readonly settings: AppSettingsService,
    private readonly catalog: MetadataCacheProviderCatalog,
    private readonly executor: ProviderOperationExecutor,
    private readonly tracker: ProviderThrottleTracker,
  ) {}

  private readonly spec: ProviderCacheSpec<MetadataSearchParams> = {
    version: 2,
    trustEmpty: false,
    context: async () => contextFor(await this.settings.getDiscoveryConfig()),
    describeSearch: (params) => ({ inputs: { title: params.title, author: params.author } }),
    describeLookup: (workId) => ({ inputs: { workId } }),
  };

  onModuleInit() {
    this.catalog.register('discover', [{ provider: GOODREADS, label: 'Goodreads', spec: this.spec }]);
  }

  get retryAfterSeconds() {
    return this.tracker.snapshot([GOODREADS]).providers[0]?.remainingSeconds || undefined;
  }

  enabledIn(config: DiscoveryConfig) {
    return config.enabled && config.goodreads.enabled;
  }

  async related(book: DiscoverySeedBook, config: DiscoveryConfig, cacheOnly: boolean, signal: AbortSignal): Promise<DiscoveryLookup> {
    if (!this.enabledIn(config)) return 'unavailable';
    if (!book.author) return 'noMatch';
    const byTitleAndAuthor = await this.search(canonicalizeSearchParams({ title: book.title, author: book.author }), config, cacheOnly, signal);
    if (!byTitleAndAuthor) return cacheOnly ? 'miss' : 'unavailable';
    let workId = this.pickWork(byTitleAndAuthor, book);
    if (!workId) {
      // The quick search matches its words anywhere, so title and author together can fill every
      // slot with study guides "of <title> by <author>". The title alone ranks the book itself first.
      const byTitle = await this.search(canonicalizeSearchParams({ title: book.title }), config, cacheOnly, signal);
      if (!byTitle) return cacheOnly ? 'miss' : 'unavailable';
      workId = this.pickWork(byTitle, book);
    }
    if (!workId) return 'noMatch';

    const similar = await this.executor.execute({
      namespace: 'discover',
      provider: GOODREADS,
      operation: 'lookup',
      spec: this.spec,
      context: contextFor(config),
      descriptor: this.spec.describeLookup(workId),
      directive: this.directive(cacheOnly),
      signal,
      codec: bookSearchCodec,
      live: (abort) => this.fetchSimilar(workId, abort),
      classifyError: classifyBookProviderError,
    });
    if (similar.liveOutcome === 'throttled') this.tracker.record(GOODREADS, similar.retryAfterSeconds);
    return similar.value ?? (cacheOnly ? 'miss' : 'unavailable');
  }

  private async search(params: MetadataSearchParams, config: DiscoveryConfig, cacheOnly: boolean, signal: AbortSignal) {
    const result = await this.executor.execute({
      namespace: 'discover',
      provider: GOODREADS,
      operation: 'search',
      spec: this.spec,
      context: contextFor(config),
      descriptor: this.spec.describeSearch(params),
      directive: this.directive(cacheOnly),
      signal,
      codec: bookSearchCodec,
      live: (abort) => this.searchWorks(params, abort),
      classifyError: classifyBookProviderError,
    });
    if (result.liveOutcome === 'throttled') this.tracker.record(GOODREADS, result.retryAfterSeconds);
    return result.value;
  }

  private directive(cacheOnly: boolean): CacheDirective {
    return cacheOnly || this.tracker.isThrottled(GOODREADS) ? CACHE_ONLY : DEFAULT_CACHE_DIRECTIVE;
  }

  /** The stored edition decides when Goodreads lists it; otherwise title and author must name one work. */
  private pickWork(candidates: MetadataCandidate[], book: DiscoverySeedBook): string | null {
    const works = candidates.filter((item) => NUMERIC_ID.test(item.providerId));
    const edition = book.goodreadsId?.trim();
    const stored = edition ? works.find((item) => item.sourceUrl?.match(EDITION_URL)?.[1] === edition) : undefined;
    if (stored) return stored.providerId;
    const title = discoveryTitle(book.title);
    const matches = new Set(
      works
        .filter((item) => item.title && discoveryTitle(item.title) === title && authorsAgree(book.author, item.authors ?? []))
        .map((item) => item.providerId),
    );
    return matches.size === 1 ? [...matches][0] : null;
  }

  private async searchWorks(params: MetadataSearchParams, signal: AbortSignal): Promise<MetadataCandidate[]> {
    const url = new URL('https://www.goodreads.com/book/auto_complete');
    url.search = new URLSearchParams({ format: 'json', q: [params.title, params.author].filter(Boolean).join(' ') }).toString();
    const response = await fetchWithThrottle(url, {
      headers: GOODREADS_JSON_HEADERS,
      redirect: 'error',
      signal: buildRequestSignal(REQUEST_TIMEOUT_MS, signal),
    });
    // The same bot wall guards search, so it backs off the same way as the similar-books page.
    if (response.status === 401 || response.status === 403) throw goodreadsBlockedError();
    if (!response.ok) throw new Error(`Goodreads search answered ${response.status}`);
    const body = await readBoundedText(response, 512 * 1024);
    if (isGoodreadsWafChallenge(response.status, body)) {
      markProviderDegraded('goodreads.discover-search: bot challenge');
      throw goodreadsBlockedError();
    }
    const items = JSON.parse(body) as unknown;
    if (!Array.isArray(items)) throw new Error('Invalid Goodreads search response');
    const listed = (items as AutocompleteItem[]).slice(0, MAX_SEARCH_RESULTS);
    const candidates = listed.flatMap((item): MetadataCandidate[] => {
      const workId = numericId(item?.workId);
      const bookId = numericId(item?.bookId);
      const title = text(item?.bookTitleBare, 1000) ?? text(item?.title, 1000);
      const author = text(item?.author?.name, 500);
      if (!workId || !bookId || !title || !author) return [];
      return [{ provider: GOODREADS, providerId: workId, title, authors: [author], sourceUrl: `https://www.goodreads.com/book/show/${bookId}` }];
    });
    if (listed.length && !candidates.length) throw new Error('Invalid Goodreads search results');
    if (candidates.length < listed.length) markProviderDegraded('goodreads.discover-search: malformed results');
    return candidates;
  }

  private async fetchSimilar(workId: string, signal: AbortSignal): Promise<MetadataCandidate[]> {
    const startedAt = Date.now();
    this.logger.log(`[goodreads.discover] [start] op=similar workId=${workId}`);
    try {
      const response = await fetchWithThrottle(`https://www.goodreads.com/book/similar/${workId}`, {
        headers: GOODREADS_HTML_HEADERS,
        redirect: 'error',
        signal: buildRequestSignal(REQUEST_TIMEOUT_MS, signal),
      });
      if (response.status === 401 || response.status === 403) throw goodreadsBlockedError();
      if (!response.ok) throw new Error(`Goodreads answered ${response.status}`);
      const html = await readBoundedText(response, 3 * 1024 * 1024);
      if (isGoodreadsWafChallenge(response.status, html)) {
        markProviderDegraded('goodreads.discover-similar: bot challenge');
        throw goodreadsBlockedError();
      }
      const page = parseGoodreadsSimilarPage(html, workId);
      if (!page) throw new Error('Goodreads similar books page did not parse');
      if (page.malformed) markProviderDegraded('goodreads.discover-similar: malformed books');
      this.logger.log(
        `[goodreads.discover] [end] op=similar workId=${workId} durationMs=${Date.now() - startedAt} books=${page.candidates.length} malformed=${page.malformed}`,
      );
      return page.candidates;
    } catch (error) {
      this.logger.warn(
        `[goodreads.discover] [fail] op=similar workId=${workId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}"`,
      );
      throw error;
    }
  }
}
