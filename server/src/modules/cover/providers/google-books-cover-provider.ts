import { Injectable } from '@nestjs/common';
import { MetadataProviderKey, type CoverSearchResult } from '@bookorbit/types';
import { lastValueFrom, toArray } from 'rxjs';
import sharp from 'sharp';

import { readBoundedBytes } from '../../../common/utils/bounded-response';
import { ConcurrencyLimiter } from '../../../common/utils/concurrency-limiter';
import { safeFetch } from '../../../common/utils/safe-fetch';
import { MetadataFetchService } from '../../metadata-fetch/metadata-fetch.service';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { GOOGLE_BOOKS_PROVIDER_KEY, type CoverProvider, type CoverSearchParams } from './cover-provider';

const COVER_HEADER_MAX_BYTES = 64 * 1024;
const COVER_DIMENSION_TIMEOUT_MS = 3_000;
const COVER_DIMENSION_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

@Injectable()
export class GoogleBooksCoverProvider implements CoverProvider {
  readonly key = GOOGLE_BOOKS_PROVIDER_KEY;
  private readonly dimensionReads = new ConcurrencyLimiter(6);

  constructor(
    private readonly providerConfig: ProviderConfigService,
    private readonly metadataFetch: MetadataFetchService,
  ) {}

  async isAvailable(): Promise<boolean> {
    const { google } = await this.providerConfig.getConfig();
    return google.enabled && google.coverSearchEnabled === true && google.apiKey.trim().length > 0;
  }

  async search({ title, author, isAudiobook }: CoverSearchParams): Promise<CoverSearchResult[]> {
    if (isAudiobook || !(await this.isAvailable())) return [];

    const candidates = await lastValueFrom(
      this.metadataFetch.searchCandidates({ title, author, validateCoverPlaceholders: true }, [MetadataProviderKey.GOOGLE]).pipe(toArray()),
    );

    const results = candidates.flatMap((candidate): CoverSearchResult[] => {
      const url = candidate.coverUrl && URL.parse(candidate.coverUrl);
      if (!url || url.origin !== 'https://books.google.com' || url.pathname !== '/books/content' || url.username || url.password) return [];

      const sourceUrl = url.href;
      url.searchParams.set('zoom', '3');
      return [
        {
          url: sourceUrl,
          sourceUrl,
          previewUrl: url.href,
          width: candidate.coverWidth ?? 0,
          height: candidate.coverHeight ?? 0,
          source: 'Google Books',
        },
      ];
    });
    const signal = AbortSignal.timeout(COVER_DIMENSION_TIMEOUT_MS);
    return Promise.all(results.map((result) => this.withDimensions(result, signal)));
  }

  private async withDimensions(result: CoverSearchResult, signal: AbortSignal): Promise<CoverSearchResult> {
    if (result.width > 0 && result.height > 0) return result;

    return this.dimensionReads.run(async () => {
      try {
        signal.throwIfAborted();
        const response = await safeFetch(
          result.sourceUrl,
          { headers: { Range: `bytes=0-${COVER_HEADER_MAX_BYTES - 1}` }, signal, redirect: 'error' },
          { pinResolvedAddress: true },
        );
        const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (!response.ok || !contentType || !COVER_DIMENSION_TYPES.has(contentType)) {
          await response.body?.cancel().catch(() => undefined);
          return result;
        }

        const prefix = await readBoundedBytes(response, COVER_HEADER_MAX_BYTES);
        const { width, height } = (await sharp(prefix, { failOn: 'none' }).metadata()).autoOrient;
        return { ...result, width, height };
      } catch {
        return result;
      }
    });
  }
}
