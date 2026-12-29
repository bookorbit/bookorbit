import { Test, TestingModule } from '@nestjs/testing';
import { ProviderConfigurations } from '@bookorbit/types';

import { ProviderConfigService } from '../../../metadata-preferences/provider-config.service';
import { HardcoverClient } from './hardcover.client';
import { HardcoverProvider } from './hardcover.provider';
import { HardcoverBookWithEditions, HardcoverSearchDocument } from './hardcover.types';

const mockConfig: ProviderConfigurations = {
  google: { enabled: true, apiKey: '' },
  amazon: { enabled: true, domain: 'amazon.com', cookie: '' },
  goodreads: { enabled: true },
  hardcover: { enabled: true, apiKey: 'test-key' },
  openLibrary: { enabled: true },
  itunes: { enabled: true, coverResolution: 'high' },
  audible: { enabled: false, domain: 'com' },
  audnexus: { enabled: false },
  comicvine: { enabled: false, apiKey: '' },
  ranobedb: { enabled: false },
  kobo: { enabled: false, country: 'us', language: 'en' },
};

const mockDocument: HardcoverSearchDocument = {
  id: '379217',
  slug: 'the-name-of-the-wind',
  title: 'The Name of the Wind',
  author_names: ['Patrick Rothfuss'],
  release_year: 2007,
  image: { url: 'https://assets.hardcover.app/cover.jpg' },
};

const mockBook: HardcoverBookWithEditions = {
  id: 379217,
  slug: 'the-name-of-the-wind',
  title: 'The Name of the Wind',
  editions: [
    {
      id: 1001,
      title: 'The Name of the Wind',
      isbn_13: '9780756404079',
      isbn_10: '0756404079',
      release_year: 2007,
    },
  ],
};

describe('HardcoverProvider', () => {
  let provider: HardcoverProvider;
  let client: HardcoverClient;
  let providerConfig: ProviderConfigService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HardcoverProvider,
        {
          provide: HardcoverClient,
          useValue: {
            searchByIsbn: vi.fn().mockResolvedValue([]),
            searchBooks: vi.fn().mockResolvedValue([]),
            searchBooksByAuthor: vi.fn().mockResolvedValue([]),
            lookupBySlug: vi.fn().mockResolvedValue(null),
          },
        },
        {
          provide: ProviderConfigService,
          useValue: {
            getConfig: vi.fn().mockResolvedValue(mockConfig),
          },
        },
      ],
    }).compile();

    provider = module.get(HardcoverProvider);
    client = module.get(HardcoverClient);
    providerConfig = module.get(ProviderConfigService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('search', () => {
    it('returns empty array when disabled', async () => {
      vi.spyOn(providerConfig, 'getConfig').mockResolvedValue({ ...mockConfig, hardcover: { enabled: false, apiKey: 'test-key' } });
      expect(await provider.search({ title: 'Test' })).toEqual([]);
      expect(client.searchByIsbn).not.toHaveBeenCalled();
      expect(client.searchBooks).not.toHaveBeenCalled();
    });

    it('returns empty array when apiKey is missing', async () => {
      vi.spyOn(providerConfig, 'getConfig').mockResolvedValue({ ...mockConfig, hardcover: { enabled: true, apiKey: '' } });
      expect(await provider.search({ title: 'Test' })).toEqual([]);
      expect(client.searchByIsbn).not.toHaveBeenCalled();
      expect(client.searchBooks).not.toHaveBeenCalled();
    });

    it('returns empty array when no isbn and no title', async () => {
      expect(await provider.search({})).toEqual([]);
      expect(client.searchByIsbn).not.toHaveBeenCalled();
      expect(client.searchBooks).not.toHaveBeenCalled();
    });

    it('searches by ISBN and returns mapped editions when found', async () => {
      vi.spyOn(client, 'searchByIsbn').mockResolvedValue([
        {
          ...mockBook,
          cached_tags: { Genre: [{ tag: 'Fantasy' }, { tag: 'Fiction' }] },
        },
      ]);

      const results = await provider.search({ isbn: '9780756404079' });

      expect(client.searchByIsbn).toHaveBeenCalledWith('9780756404079', 'test-key', undefined, undefined);
      expect(client.searchBooks).not.toHaveBeenCalled();
      expect(results).toHaveLength(1);
      expect(results[0].providerId).toBe('the-name-of-the-wind');
      expect(results[0].isbn13).toBe('9780756404079');
      expect(results[0].genres).toEqual(['Fantasy', 'Fiction']);
    });

    it('orders physical editions before audiobooks in ISBN search results', async () => {
      vi.spyOn(client, 'searchByIsbn').mockResolvedValue([
        {
          ...mockBook,
          pages: 600,
          editions: [
            { id: 1, isbn_13: 'AUDIO', reading_format_id: 2 },
            { id: 2, isbn_13: 'PRINT', reading_format_id: 1, pages: 600 },
          ],
        },
      ]);

      const results = await provider.search({ isbn: '9780756404079' });

      expect(results[0].isbn13).toBe('PRINT');
      expect(results[0].pageCount).toBe(600);
      expect(results[1].isbn13).toBe('AUDIO');
      expect(results[1].pageCount).toBeUndefined();
    });

    it('returns the pinned audiobook even when only the print edition has the requested ISBN', async () => {
      vi.spyOn(client, 'searchByIsbn').mockResolvedValue([
        {
          ...mockBook,
          editions: [
            { id: 1001, isbn_13: '9780756404079', reading_format_id: 1 },
            { id: 1002, reading_format_id: 2, audio_seconds: 3600 },
          ],
        },
      ]);

      const signal = new AbortController().signal;
      const results = await provider.search({ isbn: '9780756404079', hardcoverEditionId: '1002', isAudiobook: true, signal });

      expect(client.searchByIsbn).toHaveBeenCalledWith('9780756404079', 'test-key', signal, 1002);
      expect(results).toHaveLength(1);
      expect(results[0].hardcoverEditionId).toBe('1002');
      expect(results[0].isbn13).toBeUndefined();
    });

    it('returns all candidates from an ISBN search when the pinned edition is not among them', async () => {
      vi.spyOn(client, 'searchByIsbn').mockResolvedValue([
        {
          ...mockBook,
          editions: [
            { id: 1001, isbn_13: '9780756404079', reading_format_id: 1 },
            { id: 1002, isbn_13: '9780756404079', reading_format_id: 2 },
          ],
        },
      ]);

      const results = await provider.search({ isbn: '9780756404079', hardcoverEditionId: '999999' });

      expect(results).toHaveLength(2);
      expect(results.map((result) => result.hardcoverEditionId)).toEqual(expect.arrayContaining(['1001', '1002']));
    });

    it('falls through to title search when ISBN returns no results', async () => {
      vi.spyOn(client, 'searchByIsbn').mockResolvedValue([]);
      vi.spyOn(client, 'searchBooks').mockResolvedValue([mockDocument]);

      const results = await provider.search({ isbn: '9780756404079', title: 'The Name of the Wind' });

      expect(client.searchByIsbn).toHaveBeenCalledWith('9780756404079', 'test-key', undefined, undefined);
      expect(client.searchBooks).toHaveBeenCalled();
      expect(results).toHaveLength(1);
    });

    it('searches title+author combined when author is provided', async () => {
      vi.spyOn(client, 'searchBooks').mockResolvedValue([mockDocument]);

      await provider.search({ title: 'The Name of the Wind', author: 'Patrick Rothfuss' });

      expect(client.searchBooks).toHaveBeenCalledWith('The Name of the Wind Patrick Rothfuss', 'test-key', undefined, 10);
    });

    it('retries with title only when title+author returns no results', async () => {
      vi.spyOn(client, 'searchBooks').mockResolvedValueOnce([]).mockResolvedValueOnce([mockDocument]);

      const results = await provider.search({ title: 'The Name of the Wind', author: 'Patrick Rothfuss' });

      expect(client.searchBooks).toHaveBeenCalledTimes(2);
      expect(client.searchBooks).toHaveBeenNthCalledWith(1, 'The Name of the Wind Patrick Rothfuss', 'test-key', undefined, 10);
      expect(client.searchBooks).toHaveBeenNthCalledWith(2, 'The Name of the Wind', 'test-key', undefined, 10);
      expect(results).toHaveLength(1);
    });

    it('searches by title only when no author is provided', async () => {
      vi.spyOn(client, 'searchBooks').mockResolvedValue([mockDocument]);

      await provider.search({ title: 'The Name of the Wind' });

      expect(client.searchBooks).toHaveBeenCalledTimes(1);
      expect(client.searchBooks).toHaveBeenCalledWith('The Name of the Wind', 'test-key', undefined, 10);
    });

    it('returns empty array when title search returns nothing', async () => {
      vi.spyOn(client, 'searchBooks').mockResolvedValue([]);

      expect(await provider.search({ title: 'Unknown Book' })).toEqual([]);
    });

    it('passes the apiKey to the client', async () => {
      vi.spyOn(providerConfig, 'getConfig').mockResolvedValue({ ...mockConfig, hardcover: { enabled: true, apiKey: 'my-secret-key' } });
      vi.spyOn(client, 'searchBooks').mockResolvedValue([mockDocument]);

      await provider.search({ title: 'Test' });

      expect(client.searchBooks).toHaveBeenCalledWith('Test', 'my-secret-key', undefined, 10);
    });

    it('browses by author name when no title is given', async () => {
      vi.spyOn(client, 'searchBooksByAuthor').mockResolvedValue([mockDocument]);

      const results = await provider.search({ author: 'Terry Pratchett' });

      expect(client.searchBooksByAuthor).toHaveBeenCalledWith('Terry Pratchett', 'test-key', undefined, 10);
      expect(client.searchBooks).not.toHaveBeenCalled();
      expect(results).toHaveLength(1);
    });

    it('does not browse by author after an ISBN search finds nothing', async () => {
      vi.spyOn(client, 'searchByIsbn').mockResolvedValue([]);
      vi.spyOn(client, 'searchBooksByAuthor');

      expect(await provider.search({ isbn: '9780756404079', author: 'Patrick Rothfuss' })).toEqual([]);
      expect(client.searchBooksByAuthor).not.toHaveBeenCalled();
      expect(client.searchBooks).not.toHaveBeenCalled();
    });

    it('widens the page when a browsing search asks for more results', async () => {
      vi.spyOn(client, 'searchBooks').mockResolvedValue([mockDocument]);
      vi.spyOn(client, 'searchBooksByAuthor').mockResolvedValue([mockDocument]);

      await provider.search({ author: 'Terry Pratchett', resultsPerProvider: 20 });
      await provider.search({ title: 'Mort', resultsPerProvider: 20 });

      expect(client.searchBooksByAuthor).toHaveBeenCalledWith('Terry Pratchett', 'test-key', undefined, 20);
      expect(client.searchBooks).toHaveBeenCalledWith('Mort', 'test-key', undefined, 20);
    });
  });

  describe('lookupById', () => {
    it('returns null when disabled', async () => {
      vi.spyOn(providerConfig, 'getConfig').mockResolvedValue({ ...mockConfig, hardcover: { enabled: false, apiKey: 'test-key' } });
      expect(await provider.lookupById('the-name-of-the-wind')).toBeNull();
      expect(client.lookupBySlug).not.toHaveBeenCalled();
    });

    it('returns null when apiKey is missing', async () => {
      vi.spyOn(providerConfig, 'getConfig').mockResolvedValue({ ...mockConfig, hardcover: { enabled: true, apiKey: '' } });
      expect(await provider.lookupById('the-name-of-the-wind')).toBeNull();
      expect(client.lookupBySlug).not.toHaveBeenCalled();
    });

    it('looks up by slug and returns the first mapped candidate', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue({
        ...mockBook,
        cached_tags: { Genre: [{ tag: 'Fantasy' }, { tag: 'Fiction' }] },
      });

      const result = await provider.lookupById('the-name-of-the-wind');

      expect(client.lookupBySlug).toHaveBeenCalledWith('the-name-of-the-wind', 'test-key', undefined, undefined);
      expect(result).not.toBeNull();
      expect(result?.providerId).toBe('the-name-of-the-wind');
      expect(result?.isbn13).toBe('9780756404079');
      expect(result?.genres).toEqual(['Fantasy', 'Fiction']);
    });

    it('returns the physical edition even when an audiobook is listed first', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue({
        ...mockBook,
        pages: 662,
        editions: [
          { id: 1, isbn_13: 'AUDIO', reading_format_id: 2 },
          { id: 2, isbn_13: 'PRINT', reading_format_id: 1, pages: 662 },
        ],
      });

      const result = await provider.lookupById('the-name-of-the-wind');

      expect(result?.isbn13).toBe('PRINT');
      expect(result?.pageCount).toBe(662);
    });

    it('returns the requested ISBN edition from a stored work slug even when another edition ranks first', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue({
        ...mockBook,
        editions: [
          {
            id: 1,
            title: 'Kometen kommer',
            isbn_13: '9788203250132',
            release_year: 1946,
            pages: 154,
            language: { code2: 'no' },
            publisher: { name: 'Aschehoug' },
            reading_format_id: 1,
          },
          {
            id: 2,
            title: 'Kometen kommer',
            isbn_13: '9789523331587',
            release_year: 2019,
            pages: 150,
            language: { code2: 'sv' },
            publisher: { name: 'Forlaget M' },
            reading_format_id: 1,
          },
        ],
      });

      const result = await provider.lookupById('comet-in-moominland', undefined, {
        title: 'Kometen kommer',
        author: 'Tove Jansson',
        isbn: '978-952-333-158-7',
      });

      expect(result?.isbn13).toBe('9789523331587');
      expect(result?.language).toBe('sv');
      expect(result?.publisher).toBe('Forlaget M');
      expect(result?.publishedYear).toBe(2019);
      expect(result?.pageCount).toBe(150);
    });

    it('returns null for a stored work slug when the requested ISBN is missing so ISBN search can run', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue({
        ...mockBook,
        slug: 'comet-in-moominland',
        title: 'Kometen kommer',
        editions: [
          {
            id: 1,
            title: 'Kometen kommer',
            isbn_13: '9788203250132',
            release_year: 1946,
            pages: 154,
            language: { code2: 'no' },
            publisher: { name: 'Aschehoug' },
            reading_format_id: 1,
          },
        ],
      });

      const result = await provider.lookupById('comet-in-moominland', undefined, {
        title: 'Kometen kommer',
        author: 'Tove Jansson',
        isbn: '9789523331587',
      });

      expect(result).toBeNull();
    });

    it('returns null when the slug is not found', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue(null);
      expect(await provider.lookupById('nonexistent-book')).toBeNull();
    });

    it('returns null when the book has no editions', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue({ ...mockBook, editions: [] });
      expect(await provider.lookupById('the-name-of-the-wind')).toBeNull();
    });

    it('returns the pinned edition when hardcoverEditionId is provided, even if ISBN would match a different one', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue({
        ...mockBook,
        editions: [
          { id: 1001, isbn_13: '9780756404079', reading_format_id: 1, pages: 662 },
          { id: 1002, isbn_13: '9780756404079', reading_format_id: 2 },
        ],
      });

      const result = await provider.lookupById('the-name-of-the-wind', undefined, {
        isbn: '9780756404079',
        hardcoverEditionId: '1002',
      });

      expect(client.lookupBySlug).toHaveBeenCalledWith('the-name-of-the-wind', 'test-key', undefined, 1002);
      expect(result?.hardcoverEditionId).toBe('1002');
    });

    it('falls back to ISBN match when the pinned edition id is no longer present', async () => {
      vi.spyOn(client, 'lookupBySlug').mockResolvedValue({
        ...mockBook,
        editions: [
          { id: 1001, isbn_13: 'OTHER-ISBN', reading_format_id: 1 },
          { id: 1002, isbn_13: '9780756404079', reading_format_id: 1 },
        ],
      });

      const result = await provider.lookupById('the-name-of-the-wind', undefined, {
        isbn: '9780756404079',
        hardcoverEditionId: '999999',
      });

      expect(result?.hardcoverEditionId).toBe('1002');
    });
  });
});
