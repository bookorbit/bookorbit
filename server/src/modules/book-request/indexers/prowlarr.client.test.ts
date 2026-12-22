vi.mock('../../../common/utils/safe-fetch', () => ({ safeFetch: vi.fn() }));
vi.mock('../../../common/utils/ssrf.utils', () => ({ ensureSafeUrl: vi.fn((value: string) => Promise.resolve(new URL(value))) }));

import { BadGatewayException } from '@nestjs/common';

import { safeFetch } from '../../../common/utils/safe-fetch';
import { ProwlarrClient, type ProwlarrConnection } from './prowlarr.client';

const fetchMock = vi.mocked(safeFetch);
const connection: ProwlarrConnection = {
  baseUrl: 'https://prowlarr.example.test/root',
  apiKey: 'secret-key',
  allowPrivateAddress: false,
  networkProfile: null,
};

describe('ProwlarrClient', () => {
  beforeEach(() => fetchMock.mockReset());

  it('reads status and discovers bounded torrent and Usenet child sources', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ version: '1.2.3' }))).mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: 4,
            name: 'Torrent source',
            implementation: 'Cardigann',
            protocol: 'torrent',
            enable: true,
            priority: 10,
            fields: [
              { name: 'torrentBaseSettings.seedRatio', value: '2.5' },
              { name: 'torrentBaseSettings.seedTime', value: 7200 },
            ],
            capabilities: {
              categories: [
                { id: 7000, subCategories: [{ id: 7010 }] },
                { id: 3000, subCategories: [{ id: 3030 }] },
              ],
            },
          },
          { id: 8, name: 'Usenet source', protocol: 'usenet', enable: false, priority: 20 },
          { id: 9, name: 'Unsupported source', protocol: 'http', enable: true },
        ]),
      ),
    );

    const client = new ProwlarrClient();
    await expect(client.status(connection)).resolves.toEqual({ version: '1.2.3' });
    await expect(client.indexers(connection)).resolves.toEqual([
      {
        id: 4,
        name: 'Torrent source',
        implementation: 'Cardigann',
        protocol: 'torrent',
        enabled: true,
        priority: 10,
        seedRatioGoal: 2.5,
        seedTimeMinutes: 7200,
        categories: { ebook: [7000], audiobook: [3030] },
      },
      {
        id: 8,
        name: 'Usenet source',
        implementation: null,
        protocol: 'usenet',
        enabled: false,
        priority: 20,
        seedRatioGoal: null,
        seedTimeMinutes: null,
        categories: { ebook: [7020, 7030], audiobook: [3030] },
      },
    ]);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual(expect.objectContaining({ 'X-Api-Key': 'secret-key' }));
  });

  it('drops a seed time the column could never hold rather than losing the whole synchronization', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: 4,
            name: 'Torrent source',
            protocol: 'torrent',
            enable: true,
            fields: [
              { name: 'torrentBaseSettings.seedRatio', value: 1.5 },
              { name: 'torrentBaseSettings.seedTime', value: 9_000_000_000 },
            ],
          },
        ]),
      ),
    );

    await expect(new ProwlarrClient().indexers(connection)).resolves.toEqual([
      expect.objectContaining({ id: 4, seedRatioGoal: 1.5, seedTimeMinutes: null }),
    ]);
  });

  it('uses exact Prowlarr book categories when the source advertises them', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: 4,
            name: 'Book source',
            protocol: 'torrent',
            enable: true,
            capabilities: { categories: [{ id: 7000, subCategories: [{ id: 7020 }] }, { id: 3030 }] },
          },
        ]),
      ),
    );

    await expect(new ProwlarrClient().indexers(connection)).resolves.toEqual([
      expect.objectContaining({ categories: { ebook: [7020], audiobook: [3030] } }),
    ]);
  });

  it('searches comics beside ebooks when the source files them under 7030', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: 4,
            name: 'Manga source',
            protocol: 'torrent',
            enable: true,
            capabilities: { categories: [{ id: 7000, subCategories: [{ id: 7020 }, { id: 7030 }] }, { id: 3030 }] },
          },
        ]),
      ),
    );

    await expect(new ProwlarrClient().indexers(connection)).resolves.toEqual([
      expect.objectContaining({ categories: { ebook: [7020, 7030], audiobook: [3030] } }),
    ]);
  });

  it('leaves the parent book category alone because it already reaches comics', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: 4,
            name: 'Parent-only source',
            protocol: 'torrent',
            enable: true,
            capabilities: { categories: [{ id: 7000, subCategories: [{ id: 7030 }] }] },
          },
        ]),
      ),
    );

    await expect(new ProwlarrClient().indexers(connection)).resolves.toEqual([
      expect.objectContaining({ categories: { ebook: [7000], audiobook: [] } }),
    ]);
  });

  it('keeps an uncategorised ebook search rather than narrowing it to comics', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([{ id: 4, name: 'Comics-only source', protocol: 'torrent', enable: true, capabilities: { categories: [{ id: 7030 }] } }]),
      ),
    );

    await expect(new ProwlarrClient().indexers(connection)).resolves.toEqual([expect.objectContaining({ categories: { ebook: [], audiobook: [] } })]);
  });

  describe('audiobooks an indexer splits by language', () => {
    async function audiobookCategories(categories: unknown[]): Promise<number[]> {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify([{ id: 4, name: 'Split source', protocol: 'usenet', enable: true, capabilities: { categories } }])),
      );
      return (await new ProwlarrClient().indexers(connection))[0].categories.audiobook;
    }

    const audio = {
      id: 3000,
      name: 'Audio',
      subCategories: [
        { id: 3030, name: 'Audio/Audiobook' },
        { id: 3050, name: 'Audio/Other' },
      ],
    };

    it('searches the custom category Prowlarr publishes beside 3030', async () => {
      await expect(
        audiobookCategories([
          audio,
          { id: 103000, name: 'Audio' },
          { id: 103030, name: 'Audio/Audiobook' },
          { id: 103040, name: 'Audio/Lossless' },
          { id: 103130, name: 'Audio/Audiobook - DE' },
          { id: 103140, name: 'Audio/Lossless - DE' },
        ]),
      ).resolves.toEqual([3030, 103130]);
    });

    it('leaves out a tracker category outside the Audio range, which Prowlarr already maps to 3030', async () => {
      await expect(audiobookCategories([audio, { id: 100013, name: 'AudioBooks' }, { id: 100039, name: 'Audiobooks - Crime' }])).resolves.toEqual([
        3030,
      ]);
    });

    it('keeps the parent category alone because it already reaches every split', async () => {
      await expect(
        audiobookCategories([
          { id: 3000, name: 'Audio' },
          { id: 103130, name: 'Audio/Audiobook - DE' },
        ]),
      ).resolves.toEqual([3000]);
    });

    it('bounds how many it takes and ignores one without a name', async () => {
      const splits = Array.from({ length: 60 }, (_, index) => ({ id: 103100 + index, name: `Audio/Audiobook - ${index}` }));
      const found = await audiobookCategories([audio, { id: 103099 }, ...splits]);
      expect(found).toHaveLength(30);
      expect(found.slice(0, 2)).toEqual([3030, 103100]);
    });
  });

  it('searches without a category when Prowlarr advertises no compatible book category', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: 4,
            name: 'Uncategorised source',
            protocol: 'torrent',
            enable: true,
            capabilities: { categories: [{ id: 5000 }] },
          },
        ]),
      ),
    );

    await expect(new ProwlarrClient().indexers(connection)).resolves.toEqual([expect.objectContaining({ categories: { ebook: [], audiobook: [] } })]);
  });

  it('rejects invalid discovery payloads and oversized responses', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ indexers: [] })));
    await expect(new ProwlarrClient().indexers(connection)).rejects.toBeInstanceOf(BadGatewayException);

    fetchMock.mockResolvedValueOnce(new Response('x'.repeat(2 * 1024 * 1024 + 1)));
    await expect(new ProwlarrClient().indexers(connection)).rejects.toThrow(/more data/);
  });

  it('never forwards the API key across an origin-changing redirect', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://other.example.test/api' } }));

    await expect(new ProwlarrClient().status(connection)).rejects.toThrow(/different host/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports an authentication refusal distinctly', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));

    await expect(new ProwlarrClient().status(connection)).rejects.toThrow(/rejected the API key/);
  });
});
