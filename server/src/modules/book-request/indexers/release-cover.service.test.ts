import { NotFoundException } from '@nestjs/common';

import type { ReleaseCandidate } from './indexer-adapter';
import { ReleaseCoverService } from './release-cover.service';

const COVER = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), contentType: 'image/jpeg' };

function candidate(overrides: Partial<ReleaseCandidate> = {}): ReleaseCandidate {
  return {
    indexerId: 4,
    guid: 'g1',
    title: 'Dune',
    sizeBytes: null,
    seeders: null,
    leechers: null,
    coverUrl: 'https://cdn.example.com/g1.webp',
    ...overrides,
  };
}

function makeService(options: { found?: ReleaseCandidate | undefined; fetchCover?: ReturnType<typeof vi.fn> | null } = {}) {
  const found = 'found' in options ? options.found : candidate();
  const releases = { find: vi.fn().mockReturnValue(found) };
  const indexers = { resolveConfig: vi.fn().mockResolvedValue({ id: 4, adapterType: 'myanonamouse' }) };
  const fetchCover = options.fetchCover === undefined ? vi.fn().mockResolvedValue(COVER) : options.fetchCover;
  const registry = { find: vi.fn().mockReturnValue(fetchCover ? { fetchCover } : {}) };
  return {
    service: new ReleaseCoverService(releases as never, indexers as never, registry as never),
    releases,
    fetchCover,
  };
}

describe('ReleaseCoverService', () => {
  it('fetches the cover of a release from its own search through the adapter', async () => {
    const { service, releases, fetchCover } = makeService();

    await expect(service.cover(7, 4, 'g1')).resolves.toBe(COVER);
    expect(releases.find).toHaveBeenCalledWith(7, 4, 'g1');
    expect(fetchCover).toHaveBeenCalledWith(
      expect.objectContaining({ coverUrl: 'https://cdn.example.com/g1.webp' }),
      expect.objectContaining({ id: 4 }),
    );
  });

  /** A client names a release, never an address, so one its request never found has no cover. */
  it('404s a release no search of this request found', async () => {
    const { service, fetchCover } = makeService({ found: undefined });

    await expect(service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
    expect(fetchCover).not.toHaveBeenCalled();
  });

  it('404s a release the source gave no cover', async () => {
    const { service, fetchCover } = makeService({ found: candidate({ coverUrl: undefined }) });

    await expect(service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
    expect(fetchCover).not.toHaveBeenCalled();
  });

  it('404s a source whose adapter cannot fetch covers', async () => {
    const { service } = makeService({ fetchCover: null });

    await expect(service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('asks the source once for a cover opened again', async () => {
    const { service, fetchCover } = makeService();

    await service.cover(7, 4, 'g1');
    await service.cover(7, 4, 'g1');

    expect(fetchCover).toHaveBeenCalledTimes(1);
  });

  it('shares one fetch between requests that arrive together', async () => {
    const { service, fetchCover } = makeService();

    await Promise.all([service.cover(7, 4, 'g1'), service.cover(7, 4, 'g1'), service.cover(7, 4, 'g1')]);

    expect(fetchCover).toHaveBeenCalledTimes(1);
  });

  it('remembers a missing cover, and a source that failed, as missing rather than asking again', async () => {
    const missing = makeService({ fetchCover: vi.fn().mockResolvedValue(null) });
    await expect(missing.service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(missing.service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
    expect(missing.fetchCover).toHaveBeenCalledTimes(1);

    const failing = makeService({ fetchCover: vi.fn().mockRejectedValue(new Error('throttled')) });
    await expect(failing.service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(failing.service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
    expect(failing.fetchCover).toHaveBeenCalledTimes(1);
  });

  it('asks again once a missing cover has had time to appear', async () => {
    vi.useFakeTimers();
    try {
      const { service, fetchCover } = makeService({ fetchCover: vi.fn().mockResolvedValueOnce(null).mockResolvedValue(COVER) });

      await expect(service.cover(7, 4, 'g1')).rejects.toBeInstanceOf(NotFoundException);
      vi.advanceTimersByTime(11 * 60 * 1000);
      await expect(service.cover(7, 4, 'g1')).resolves.toBe(COVER);
      expect(fetchCover).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('the full-size cover', () => {
    const LARGE = { bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), contentType: 'image/png' };
    const withLarge = candidate({ coverLargeUrl: 'https://cdn.example.com/large/g1.png' });

    it('fetches the full-size address when asked for it, and only then', async () => {
      const fetchCover = vi.fn((release: ReleaseCandidate) => Promise.resolve(release.coverUrl === withLarge.coverLargeUrl ? LARGE : COVER));
      const { service } = makeService({ found: withLarge, fetchCover });

      await expect(service.cover(7, 4, 'g1')).resolves.toBe(COVER);
      expect(fetchCover).toHaveBeenCalledTimes(1);
      await expect(service.cover(7, 4, 'g1', 'large')).resolves.toBe(LARGE);
      expect(fetchCover).toHaveBeenLastCalledWith(expect.objectContaining({ coverUrl: 'https://cdn.example.com/large/g1.png' }), expect.anything());
    });

    it('falls back to the thumbnail where the full-size cover is missing', async () => {
      const fetchCover = vi.fn((release: ReleaseCandidate) => Promise.resolve(release.coverUrl === withLarge.coverLargeUrl ? null : COVER));
      const { service } = makeService({ found: withLarge, fetchCover });

      await expect(service.cover(7, 4, 'g1', 'large')).resolves.toBe(COVER);
      expect(fetchCover).toHaveBeenCalledTimes(2);
    });

    it('serves the thumbnail for a release with no full-size address', async () => {
      const { service, fetchCover } = makeService();

      await expect(service.cover(7, 4, 'g1', 'large')).resolves.toBe(COVER);
      expect(fetchCover).toHaveBeenCalledTimes(1);
      expect(fetchCover).toHaveBeenCalledWith(expect.objectContaining({ coverUrl: 'https://cdn.example.com/g1.webp' }), expect.anything());
    });
  });

  /** A long list scrolled quickly would otherwise send every cover to a private tracker at once. */
  it('keeps no more than three cover fetches in flight', async () => {
    let active = 0;
    let peak = 0;
    const fetchCover = vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return COVER;
    });
    const releases = {
      find: vi.fn((_request: number, _indexer: number, guid: string) => candidate({ guid, coverUrl: `https://cdn.example.com/${guid}` })),
    };
    const service = new ReleaseCoverService(
      releases as never,
      { resolveConfig: vi.fn().mockResolvedValue({ id: 4, adapterType: 'myanonamouse' }) } as never,
      { find: vi.fn().mockReturnValue({ fetchCover }) } as never,
    );

    await Promise.all(Array.from({ length: 10 }, (_, index) => service.cover(7, 4, `g${index}`)));

    expect(fetchCover).toHaveBeenCalledTimes(10);
    expect(peak).toBe(3);
  });
});
