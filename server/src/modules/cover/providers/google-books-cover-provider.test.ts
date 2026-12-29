import { Test } from '@nestjs/testing';
import { MetadataProviderKey } from '@bookorbit/types';
import { of } from 'rxjs';
import sharp from 'sharp';

import { safeFetch } from '../../../common/utils/safe-fetch';
import { MetadataFetchService } from '../../metadata-fetch/metadata-fetch.service';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { GoogleBooksCoverProvider } from './google-books-cover-provider';

vi.mock('../../../common/utils/safe-fetch', () => ({ safeFetch: vi.fn() }));

describe('GoogleBooksCoverProvider', () => {
  const getConfig = vi.fn();
  const searchCandidates = vi.fn();
  const enabledConfig = { enabled: true, apiKey: 'test-key', coverSearchEnabled: true };
  let provider: GoogleBooksCoverProvider;

  beforeEach(async () => {
    vi.resetAllMocks();
    getConfig.mockResolvedValue({ google: enabledConfig });
    const module = await Test.createTestingModule({
      providers: [
        GoogleBooksCoverProvider,
        { provide: ProviderConfigService, useValue: { getConfig } },
        { provide: MetadataFetchService, useValue: { searchCandidates } },
      ],
    }).compile();
    provider = module.get(GoogleBooksCoverProvider);
  });

  it.each([{ coverSearchEnabled: undefined }, { coverSearchEnabled: false }, { enabled: false }, { apiKey: ' ' }])(
    'skips Google Books when unavailable (%j)',
    async (config) => {
      getConfig.mockResolvedValue({ google: { ...enabledConfig, ...config } });

      await expect(provider.isAvailable()).resolves.toBe(false);
      await expect(provider.search({ title: 'The Hobbit' })).resolves.toEqual([]);
      expect(searchCandidates).not.toHaveBeenCalled();
    },
  );

  it('skips audiobook cover searches even when enabled', async () => {
    await expect(provider.search({ title: 'The Hobbit', isAudiobook: true })).resolves.toEqual([]);
    expect(searchCandidates).not.toHaveBeenCalled();
  });

  it('reports the original cover dimensions from a bounded image request', async () => {
    const sourceUrl = 'https://books.google.com/books/content?id=example&zoom=0';
    searchCandidates.mockReturnValue(of({ coverUrl: sourceUrl }, {}, { coverUrl: 'https://example.com/books/content?id=another-book' }));
    const pixels = await sharp({ create: { width: 480, height: 720, channels: 3, background: '#ffffff' } })
      .jpeg()
      .toBuffer();
    vi.mocked(safeFetch).mockResolvedValue(new Response(Uint8Array.from(pixels), { status: 206, headers: { 'content-type': 'image/jpeg' } }));

    await expect(provider.search({ title: 'The Hobbit', author: 'J. R. R. Tolkien' })).resolves.toEqual([
      {
        url: sourceUrl,
        sourceUrl,
        previewUrl: 'https://books.google.com/books/content?id=example&zoom=3',
        width: 480,
        height: 720,
        source: 'Google Books',
      },
    ]);
    expect(searchCandidates).toHaveBeenCalledWith({ title: 'The Hobbit', author: 'J. R. R. Tolkien', validateCoverPlaceholders: true }, [
      MetadataProviderKey.GOOGLE,
    ]);
    expect(safeFetch).toHaveBeenCalledExactlyOnceWith(
      sourceUrl,
      expect.objectContaining({ headers: { Range: 'bytes=0-65535' }, redirect: 'error' }),
      { pinResolvedAddress: true },
    );
  });

  it('preserves the cover result without a badge if the dimensions cannot be read', async () => {
    const coverUrl = 'https://books.google.com/books/content?id=example&zoom=0';
    searchCandidates.mockReturnValue(of({ coverUrl }));
    vi.mocked(safeFetch).mockRejectedValue(new Error('Image unavailable'));

    await expect(provider.search({ title: 'The Hobbit' })).resolves.toEqual([expect.objectContaining({ url: coverUrl, width: 0, height: 0 })]);
  });
});
