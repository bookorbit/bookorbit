import { Injectable, OnModuleInit } from '@nestjs/common';
import { languageSubtagOf, MetadataProviderKey, type DiscoveryConfig } from '@bookorbit/types';
import { DEFAULT_CACHE_DIRECTIVE, type CacheDirective, type ProviderCacheSpec } from '../../common/provider-cache/provider-cache-spec';
import { markProviderDegraded } from '../../common/provider-cache/provider-call-context';
import { authorsAgree } from '../../common/text-match/author-match';
import { canonicalIsbn13 } from '../../common/text-match/isbn-normalize';
import { discoveryTitle } from '../../common/text-match/discovery-work';
import { readBoundedText } from '../../common/utils/bounded-response';
import { audibleApiOrigin, normalizeAudibleDomain } from '../../common/utils/metadata-provider-hosts.utils';
import { MetadataCacheProviderCatalog } from '../metadata-cache/metadata-cache-provider-catalog';
import { ProviderOperationExecutor } from '../metadata-cache/provider-operation-executor.service';
import { AppSettingsService } from '../app-settings/app-settings.service';
import type { MetadataSearchParams } from './providers/metadata-search-params';
import type { DiscoveryLookup, DiscoverySeedBook, DiscoverySourceService } from './discovery-source';
import { fetchWithThrottle } from './fetch-with-throttle';
import { bookSearchCodec } from './metadata-cache-codecs';
import { classifyBookProviderError } from './metadata-provider-run';
import { canonicalizeSearchParams } from './metadata-search-canonical';
import { ProviderThrottleTracker } from './provider-throttle.tracker';
import { mapAudibleProduct } from './providers/audible/audible.mapper';
import { AudibleProvider } from './providers/audible/audible.provider';
import type { AudibleProduct } from './providers/audible/audible.types';
import { providerCacheContext } from './providers/provider-cache';
import { buildRequestSignal } from './providers/provider-utils';

const AUDIBLE = MetadataProviderKey.AUDIBLE;
type CatalogProduct = AudibleProduct & { isbn?: string; content_type?: unknown; content_delivery_type?: unknown };

/** Shows and episodes share the catalog with books; Discover only suggests books. */
function isPodcast(product: CatalogProduct) {
  return (
    product?.content_type === 'Podcast' || (typeof product?.content_delivery_type === 'string' && product.content_delivery_type.startsWith('Podcast'))
  );
}
const ASIN = /^[A-Z0-9]{10}$/;
const CACHE_ONLY: CacheDirective = { policy: 'only-if-cached', allowFallback: true };
const RESPONSE = { response_groups: 'product_desc,contributors,media,product_attrs,rating,series', image_sizes: '500' };
const PARAMETERS = { num_results: '25', similarity_type: 'RawSimilarities', ...RESPONSE };
/** An author's catalog, newest first, so the titles still to come lead. */
const RELEASES = { num_results: '50', products_sort_by: '-ReleaseDate', ...RESPONSE };

function contextFor(config: DiscoveryConfig) {
  return providerCacheContext(config.enabled && config.audible.enabled, { domain: normalizeAudibleDomain(config.audible.domain) });
}

@Injectable()
export class AudibleDiscoveryService implements OnModuleInit, DiscoverySourceService {
  readonly source = 'audible' as const;
  readonly concurrency = 2;

  constructor(
    private readonly settings: AppSettingsService,
    private readonly catalog: MetadataCacheProviderCatalog,
    private readonly executor: ProviderOperationExecutor,
    private readonly tracker: ProviderThrottleTracker,
    private readonly audible: AudibleProvider,
  ) {}

  private readonly spec: ProviderCacheSpec<MetadataSearchParams> = {
    version: 3,
    trustEmpty: false,
    context: async () => contextFor(await this.settings.getDiscoveryConfig()),
    describeSearch: (params) => ({ inputs: { title: params.title, author: params.author, catalogVersion: this.audible.cache.version } }),
    describeLookup: (asin) => ({ inputs: { asin, ...PARAMETERS } }),
  };

  onModuleInit() {
    this.catalog.register('discover', [{ provider: AUDIBLE, label: 'Audible', spec: this.spec }]);
  }

  get retryAfterSeconds() {
    return this.tracker.snapshot([AUDIBLE]).providers[0]?.remainingSeconds || undefined;
  }

  enabledIn(config: DiscoveryConfig) {
    return config.enabled && config.audible.enabled;
  }

  async related(source: DiscoverySeedBook, config: DiscoveryConfig, cacheOnly: boolean, signal: AbortSignal): Promise<DiscoveryLookup> {
    if (!this.enabledIn(config)) return 'unavailable';
    let asin = source.asin?.trim().toUpperCase();
    if (!asin || !ASIN.test(asin)) {
      if (!source.author) return 'noMatch';
      const params = canonicalizeSearchParams({ title: source.title, author: source.author, includeAudiobookProviders: true });
      const result = await this.executor.execute({
        namespace: 'discover',
        provider: AUDIBLE,
        operation: 'search',
        spec: this.spec,
        context: contextFor(config),
        descriptor: this.spec.describeSearch(params),
        directive: this.directive(cacheOnly),
        signal,
        codec: bookSearchCodec,
        live: (abort) => this.audible.searchCatalog({ ...params, signal: abort }, config.audible.domain),
        classifyError: classifyBookProviderError,
      });
      if (result.liveOutcome === 'throttled') this.tracker.record(AUDIBLE, result.retryAfterSeconds);
      const { value } = result;
      if (!value) return cacheOnly ? 'miss' : 'unavailable';
      const matches = value.filter(
        (item) =>
          typeof item.title === 'string' &&
          ASIN.test(item.providerId) &&
          Array.isArray(item.authors) &&
          item.authors.every((name) => typeof name === 'string') &&
          discoveryTitle(item.title) === discoveryTitle(source.title) &&
          authorsAgree(source.author, item.authors),
      );
      if (!matches.length) return 'noMatch';
      // The same title by the same author is one book in several recordings (a new cast, an anniversary
      // edition). Audible lists the best known first; one in the book's own language comes before it.
      const language = languageSubtagOf(source.language);
      asin = ((language && matches.find((item) => languageSubtagOf(item.language) === language)) || matches[0]).providerId;
    }

    const id = asin;
    const result = await this.executor.execute({
      namespace: 'discover',
      provider: AUDIBLE,
      operation: 'lookup',
      spec: this.spec,
      context: contextFor(config),
      descriptor: this.spec.describeLookup(id),
      directive: this.directive(cacheOnly),
      signal,
      codec: bookSearchCodec,
      live: (abort) => this.fetchRelated(config.audible.domain, id, abort),
      classifyError: classifyBookProviderError,
    });
    if (result.liveOutcome === 'throttled') this.tracker.record(AUDIBLE, result.retryAfterSeconds);
    return result.value ?? (cacheOnly ? 'miss' : 'unavailable');
  }

  /** The newest books Audible lists for an author, pre-orders included. */
  async releases(author: string, config: DiscoveryConfig, cacheOnly: boolean, signal: AbortSignal): Promise<DiscoveryLookup> {
    if (!this.enabledIn(config)) return 'unavailable';
    const name = author.trim().slice(0, 200);
    if (!name) return 'noMatch';
    const result = await this.executor.execute({
      namespace: 'discover',
      provider: AUDIBLE,
      operation: 'search',
      spec: this.spec,
      context: contextFor(config),
      descriptor: { inputs: { author: name, ...RELEASES } },
      directive: this.directive(cacheOnly),
      signal,
      codec: bookSearchCodec,
      live: (abort) => this.fetchReleases(config.audible.domain, name, abort),
      classifyError: classifyBookProviderError,
    });
    if (result.liveOutcome === 'throttled') this.tracker.record(AUDIBLE, result.retryAfterSeconds);
    if (result.stale && result.value) return { stale: result.value };
    return result.value ?? (cacheOnly ? 'miss' : 'unavailable');
  }

  private directive(cacheOnly: boolean): CacheDirective {
    return cacheOnly || this.tracker.isThrottled(AUDIBLE) ? CACHE_ONLY : DEFAULT_CACHE_DIRECTIVE;
  }

  private async fetchRelated(domain: string, asin: string, signal: AbortSignal) {
    const url = new URL(`/1.0/catalog/products/${asin}/sims`, audibleApiOrigin(domain));
    url.search = new URLSearchParams(PARAMETERS).toString();
    const response = await fetchWithThrottle(url, { redirect: 'error', signal: buildRequestSignal(10_000, signal) }, { acceptedStatuses: [404] });
    // The marketplace does not list this ASIN (another store's id, or withdrawn): nothing related, not an outage.
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`Audible related titles answered ${response.status}`);
    const data = JSON.parse(await readBoundedText(response, 2 * 1024 * 1024)) as { similar_products?: CatalogProduct[] };
    if (!Array.isArray(data?.similar_products)) throw new Error('Invalid Audible catalog response');
    return this.candidates(data.similar_products.slice(0, 25), 'audible.sims').filter((candidate) => candidate.providerId !== asin);
  }

  private async fetchReleases(domain: string, author: string, signal: AbortSignal) {
    const url = new URL('/1.0/catalog/products', audibleApiOrigin(domain));
    url.search = new URLSearchParams({ author, ...RELEASES }).toString();
    const response = await fetchWithThrottle(url, { redirect: 'error', signal: buildRequestSignal(10_000, signal) });
    if (!response.ok) throw new Error(`Audible catalog answered ${response.status}`);
    const data = JSON.parse(await readBoundedText(response, 4 * 1024 * 1024)) as { products?: CatalogProduct[] };
    if (!Array.isArray(data?.products)) throw new Error('Invalid Audible catalog response');
    return this.candidates(data.products.slice(0, 50), 'audible.releases');
  }

  /** Catalog products as candidates; malformed ones are dropped and reported. */
  private candidates(catalog: CatalogProduct[], operation: string) {
    const products = catalog.filter((product) => !isPodcast(product));
    const candidates = products.filter(
      (product) =>
        typeof product?.asin === 'string' &&
        ASIN.test(product.asin) &&
        typeof product.title === 'string' &&
        product.title.trim() &&
        product.title.length <= 1000 &&
        Array.isArray(product.authors) &&
        product.authors.length &&
        product.authors.length <= 50 &&
        product.authors.every((a) => typeof a?.name === 'string' && a.name.trim() && a.name.length <= 500),
    );
    if (products.length && !candidates.length) throw new Error('Invalid Audible products');
    if (products.length !== candidates.length) markProviderDegraded(`${operation}: malformed products`);
    return candidates.map((product) => {
      const candidate = mapAudibleProduct(product);
      if (typeof product.isbn === 'string') candidate.isbn13 = canonicalIsbn13(product.isbn);
      if (typeof candidate.coverUrl !== 'string') delete candidate.coverUrl;
      candidate.narrators = candidate.narrators?.filter((name) => typeof name === 'string' && name.length <= 500).slice(0, 50);
      if (!Number.isFinite(candidate.durationSeconds) || (candidate.durationSeconds ?? 0) <= 0) delete candidate.durationSeconds;
      return candidate;
    });
  }
}
