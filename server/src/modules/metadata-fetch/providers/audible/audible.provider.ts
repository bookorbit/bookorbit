import { Injectable, Logger } from '@nestjs/common';
import { MetadataCandidate, MetadataProviderKey } from '@bookorbit/types';

import { ProviderConfigService } from '../../../metadata-preferences/provider-config.service';
import { markProviderFailed } from '../../../../common/provider-cache/provider-call-context';
import type { ProviderCacheSpec } from '../../../../common/provider-cache/provider-cache-spec';
import { boundedResponse } from '../../../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import { audibleApiOrigin } from '../../../../common/utils/metadata-provider-hosts.utils';
import { fetchWithThrottle } from '../../fetch-with-throttle';
import { ProviderThrottleError } from '../../provider-throttle.error';
import { IdentifiableProvider } from '../metadata-provider';
import { MetadataSearchParams } from '../metadata-search-params';
import { audiobookGate, pickSearchInputs, providerCacheContext } from '../provider-cache';
import { PROVIDER_TIMEOUT_MS } from '../provider-constants';
import { allowsAudiobookProviders, buildRequestSignal } from '../provider-utils';
import { mapAudibleProduct } from './audible.mapper';
import { AudibleSearchResponse } from './audible.types';
import { normalizeAudibleDomain } from './normalize-audible-domain';

const AUDIBLE_RESPONSE_GROUPS = 'product_desc,product_extended_attrs,media,product_attrs,series,product_plan_details,category_ladders,rating';

@Injectable()
export class AudibleProvider implements IdentifiableProvider {
  readonly key = MetadataProviderKey.AUDIBLE;
  readonly label = 'Audible';
  readonly identifiable = true as const;
  readonly coverShape = 'square' as const;
  readonly mediaKinds = ['audiobook'] as const;

  private readonly logger = new Logger(AudibleProvider.name);

  readonly cache: ProviderCacheSpec<MetadataSearchParams> = {
    version: 2,
    trustEmpty: true,
    context: async () => {
      const { enabled, domain } = (await this.providerConfig.getConfig()).audible;
      return providerCacheContext(enabled, { domain });
    },
    describeSearch: (params) => ({ inputs: { ...pickSearchInputs(params, ['title', 'author']), audiobook: audiobookGate(params) } }),
    describeLookup: (providerId) => ({ inputs: { id: providerId } }),
  };

  constructor(private readonly providerConfig: ProviderConfigService) {}

  async search(params: MetadataSearchParams): Promise<MetadataCandidate[]> {
    const { enabled, domain } = await this.providerConfig.getConfig().then((c) => c.audible);
    if (!enabled || !allowsAudiobookProviders(params)) return [];
    try {
      return await this.searchCatalog(params, domain);
    } catch (err) {
      if (err instanceof ProviderThrottleError) throw err;
      markProviderFailed('audible.search: unusable response');
      return [];
    }
  }

  async searchCatalog(params: MetadataSearchParams, domain: string): Promise<MetadataCandidate[]> {
    const normalizedDomain = normalizeAudibleDomain(domain);

    const query = this.buildQuery(params);
    if (!query) return [];

    const url = new URL('/1.0/catalog/products', audibleApiOrigin(normalizedDomain));
    url.searchParams.set('num_results', '10');
    url.searchParams.set('keywords', query);
    url.searchParams.set('response_groups', AUDIBLE_RESPONSE_GROUPS);
    // Without it the catalog lists only the 500px image.
    url.searchParams.set('image_sizes', '500,1024');
    const requestUrl = url.toString();
    const startedAt = Date.now();
    this.logger.log(`[audible] [start] op=search`);

    // Every caller sees the same start, end and fail lines, discovery included. Titles stay out of the log.
    try {
      const res = await fetchWithThrottle(requestUrl, { redirect: 'error', signal: buildRequestSignal(PROVIDER_TIMEOUT_MS.DEFAULT, params.signal) });
      if (!res.ok) throw new Error(`Audible catalog answered ${res.status}`);
      const body = (await (res.body ? boundedResponse(res, 2 * 1024 * 1024) : res).json()) as AudibleSearchResponse;
      if (!Array.isArray(body.products)) throw new Error('Invalid Audible catalog response');
      const results = body.products.map(mapAudibleProduct);
      this.logger.log(`[audible] [end] op=search status=${res.status} resultCount=${results.length} durationMs=${Date.now() - startedAt}`);
      return results;
    } catch (err) {
      const line = `[audible] [fail] op=search durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'unknown'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}"`;
      if (err instanceof ProviderThrottleError) this.logger.warn(line);
      else this.logger.error(line);
      throw err;
    }
  }

  async lookupById(providerId: string, signal?: AbortSignal): Promise<MetadataCandidate | null> {
    const { enabled, domain } = await this.providerConfig.getConfig().then((c) => c.audible);
    if (!enabled) return null;
    const normalizedDomain = normalizeAudibleDomain(domain);

    const url = new URL(`/1.0/catalog/products/${encodeURIComponent(providerId)}`, audibleApiOrigin(normalizedDomain));
    url.searchParams.set('response_groups', AUDIBLE_RESPONSE_GROUPS);
    // Without it the catalog lists only the 500px image.
    url.searchParams.set('image_sizes', '500,1024');
    const requestUrl = url.toString();
    const startedAt = Date.now();
    this.logger.log(`[audible] [start] op=lookup providerId="${providerId}"`);

    try {
      const res = await fetchWithThrottle(
        requestUrl,
        { signal: buildRequestSignal(PROVIDER_TIMEOUT_MS.DEFAULT, signal) },
        { acceptedStatuses: [404] },
      );
      if (res.status === 404) {
        this.logger.log(`[audible] [end] op=lookup providerId="${providerId}" status=404 found=false durationMs=${Date.now() - startedAt}`);
        return null;
      }
      if (!res.ok) {
        this.logger.warn(
          `[audible] [fail] op=lookup providerId="${providerId}" status=${res.status} durationMs=${Date.now() - startedAt} message="non-ok response"`,
        );
        return null;
      }
      const body = (await res.json()) as { product: AudibleSearchResponse['products'][0] };
      if (!body.product) markProviderFailed('audible.lookup: response without product');
      const result = body.product ? mapAudibleProduct(body.product) : null;
      this.logger.log(
        `[audible] [end] op=lookup providerId="${providerId}" status=${res.status} found=${result != null} durationMs=${Date.now() - startedAt}`,
      );
      return result;
    } catch (err) {
      if (err instanceof ProviderThrottleError) {
        this.logger.warn(`[audible] [fail] op=lookup providerId="${providerId}" durationMs=${Date.now() - startedAt} message="throttled"`);
        throw err;
      }
      markProviderFailed('audible.lookup: unusable response');
      this.logger.error(
        `[audible] [fail] op=lookup providerId="${providerId}" durationMs=${Date.now() - startedAt} message="${err instanceof Error ? err.message : String(err)}"`,
      );
      return null;
    }
  }

  private buildQuery(params: MetadataSearchParams): string | null {
    const parts: string[] = [];
    if (params.title) parts.push(params.title);
    if (params.author) parts.push(params.author);
    return parts.length ? parts.join(' ') : null;
  }
}
