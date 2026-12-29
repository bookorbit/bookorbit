import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { lookup } from 'dns/promises';
import { fetch as undiciFetch } from 'undici';
import { generateThumbnail, imageExt } from '../metadata/lib/cover';

import { PrivateAddressException } from '../../common/utils/ssrf.utils';
import { AuthorImageStorageService } from './author-image-storage.service';

vi.mock('../metadata/lib/cover', () => ({
  generateThumbnail: vi.fn(() => Promise.resolve(Buffer.from('thumbnail-bytes'))),
  imageExt: vi.fn(() => 'jpg'),
}));

vi.mock('dns/promises', () => ({
  lookup: vi.fn(),
}));

vi.mock('undici', async (importOriginal) => ({ ...(await importOriginal<typeof import('undici')>()), fetch: vi.fn() }));

const fetchMock = vi.mocked(undiciFetch);

describe('AuthorImageStorageService', () => {
  let booksPath: string;
  let service: AuthorImageStorageService;

  beforeEach(async () => {
    vi.resetAllMocks();
    booksPath = await mkdtemp(join(tmpdir(), 'authors-image-storage-'));
    service = new AuthorImageStorageService({
      get: vi.fn().mockReturnValue(booksPath),
    } as never);
  });

  afterEach(async () => {
    await rm(booksPath, { recursive: true, force: true });
  });

  it('rejects localhost URLs before fetch', async () => {
    await expect(service.saveFromUrl(1, 'http://localhost/image.jpg')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects URLs that resolve to private IPs', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as never);

    await expect(service.saveFromUrl(1, 'https://example.test/image.jpg')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects direct private IP URLs', async () => {
    await expect(service.saveFromUrl(1, 'http://10.0.0.4/image.jpg')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects non-http protocols and private IPv6 loopback URLs', async () => {
    await expect(service.saveFromUrl(1, 'ftp://example.com/image.jpg')).resolves.toBe(false);
    await expect(service.saveFromUrl(1, 'http://[::1]/image.jpg')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /** NAT64, 6to4 and the IPv4-compatible form deliver to the IPv4 address they carry. */
  it.each([
    ['64:ff9b::a00:1', 6],
    ['64:ff9b::a9fe:a9fe', 6],
    ['2002:c0a8:101::1', 6],
    ['::7f00:1', 6],
    ['100.64.0.1', 4],
  ])('rejects a name that resolves to %s', async (address, family) => {
    vi.mocked(lookup).mockResolvedValue([{ address, family }] as never);

    await expect(service.saveFromUrl(1, 'https://example.test/image.jpg')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks redirects to a name that resolves to a NAT64 private address', async () => {
    vi.mocked(lookup)
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
      .mockResolvedValueOnce([{ address: '64:ff9b::7f00:1', family: 6 }] as never);
    fetchMock.mockResolvedValue({
      status: 302,
      ok: false,
      headers: { get: vi.fn((name: string) => (name === 'location' ? 'https://rebound.example.org/blocked.jpg' : null)) },
    } as never);

    await expect(service.saveFromUrl(8, 'https://cdn.example.com/author.jpg')).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('saves image and thumbnail for public hosts and removes old photo files', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      ok: true,
      headers: { get: vi.fn().mockReturnValue('image/jpeg') },
      body: (async function* () {
        await Promise.resolve();
        yield Buffer.from('image-bytes');
      })(),
    } as never);

    const authorDir = join(booksPath, 'authors', '42');
    await mkdir(authorDir, { recursive: true });
    await writeFile(join(authorDir, 'photo.png'), Buffer.from('old-photo'));

    await expect(service.saveFromUrl(42, 'https://cdn.example.com/author.jpg')).resolves.toBe(true);

    await expect(readFile(join(authorDir, 'photo.jpg'))).resolves.toEqual(Buffer.from('image-bytes'));
    await expect(readFile(join(authorDir, 'thumbnail.jpg'))).resolves.toEqual(Buffer.from('thumbnail-bytes'));
    await expect(readFile(join(authorDir, 'photo.png'))).rejects.toThrow();
  });

  it('follows safe redirects and persists image', async () => {
    vi.mocked(lookup)
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
      .mockResolvedValueOnce([{ address: '203.0.113.10', family: 4 }] as never);
    fetchMock
      .mockResolvedValueOnce({
        status: 302,
        ok: false,
        headers: { get: vi.fn((name: string) => (name === 'location' ? 'https://img.example.org/author.jpg' : null)) },
      } as never)
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: vi.fn().mockReturnValue('image/jpeg') },
        body: (async function* () {
          await Promise.resolve();
          yield Buffer.from('redirected-image');
        })(),
      } as never);

    await expect(service.saveFromUrl(7, 'https://cdn.example.com/author.jpg')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('blocks redirects to private hosts', async () => {
    vi.mocked(lookup)
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 302,
      ok: false,
      headers: { get: vi.fn((name: string) => (name === 'location' ? 'http://127.0.0.1/blocked.jpg' : null)) },
    } as never);

    await expect(service.saveFromUrl(8, 'https://cdn.example.com/author.jpg')).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats a refusal by the connect lookup as final, not as a transient failure to retry', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockRejectedValue(new TypeError('fetch failed', { cause: new PrivateAddressException() }));

    await expect(service.saveFromUrl(8, 'https://rebound.example.com/author.jpg')).resolves.toBe(false);
  });

  it('throws typed transient error on upstream 429 status', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 429,
      ok: false,
      headers: { get: vi.fn((name: string) => (name === 'retry-after' ? '30' : null)) },
    } as never);

    await expect(service.saveFromUrl(99, 'https://cdn.example.com/author.jpg')).rejects.toMatchObject({
      name: 'AuthorImageStorageError',
      transient: true,
      httpStatus: 429,
      retryAfterMs: 30_000,
    });
  });

  it('returns false for empty or invalid URLs', async () => {
    await expect(service.saveFromUrl(1, '   ')).resolves.toBe(false);
    await expect(service.saveFromUrl(1, 'not-a-url')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('normalizes protocol-relative URLs to https', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 200,
      ok: true,
      headers: { get: vi.fn().mockReturnValue('image/jpeg') },
      body: (async function* () {
        await Promise.resolve();
        yield Buffer.from('protocol-relative-image');
      })(),
    } as never);

    await expect(service.saveFromUrl(3, '//cdn.example.com/a.jpg')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('https://cdn.example.com/a.jpg'), expect.objectContaining({ redirect: 'manual' }));
  });

  it('returns false for non-image responses, missing bodies, and non-ok statuses', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock
      .mockResolvedValueOnce(new Response('{}', { headers: { 'content-type': 'application/json' } }) as never)
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: vi.fn().mockReturnValue('image/jpeg') },
        body: null,
      } as never)
      .mockResolvedValueOnce({
        status: 404,
        ok: false,
        headers: { get: vi.fn().mockReturnValue('image/jpeg') },
      } as never);

    await expect(service.saveFromUrl(10, 'https://cdn.example.com/a.jpg')).resolves.toBe(false);
    await expect(service.saveFromUrl(10, 'https://cdn.example.com/b.jpg')).resolves.toBe(false);
    await expect(service.saveFromUrl(10, 'https://cdn.example.com/c.jpg')).resolves.toBe(false);
  });

  it('returns false when image payload exceeds hard size limit', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 200,
      ok: true,
      headers: { get: vi.fn().mockReturnValue('image/jpeg') },
      body: (async function* () {
        await Promise.resolve();
        yield Buffer.alloc(11 * 1024 * 1024, 1);
        yield Buffer.alloc(11 * 1024 * 1024, 1);
      })(),
    } as never);

    await expect(service.saveFromUrl(12, 'https://cdn.example.com/large.jpg')).resolves.toBe(false);
  });

  it('returns false on redirects without location', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 302,
      ok: false,
      headers: { get: vi.fn().mockReturnValue(null) },
    } as never);

    await expect(service.saveFromUrl(13, 'https://cdn.example.com/redirect.jpg')).resolves.toBe(false);
  });

  it('returns false when redirect location is invalid', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 302,
      ok: false,
      headers: { get: vi.fn((name: string) => (name === 'location' ? 'http://%' : null)) },
    } as never);

    await expect(service.saveFromUrl(13, 'https://cdn.example.com/redirect.jpg')).resolves.toBe(false);
  });

  it('throws non-transient error when redirect limit is exceeded', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 302,
      ok: false,
      headers: { get: vi.fn((name: string) => (name === 'location' ? 'https://cdn.example.com/again.jpg' : null)) },
    } as never);

    await expect(service.saveFromUrl(14, 'https://cdn.example.com/first.jpg')).rejects.toMatchObject({
      name: 'AuthorImageStorageError',
      transient: false,
      message: 'Too many image redirects',
    });
  });

  it('wraps unexpected fetch failures in typed transient errors', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockRejectedValue(new Error('network down'));

    await expect(service.saveFromUrl(15, 'https://cdn.example.com/image.jpg')).rejects.toMatchObject({
      name: 'AuthorImageStorageError',
      transient: true,
      httpStatus: null,
      retryAfterMs: null,
    });
  });

  it('rejects URL when DNS resolution fails', async () => {
    vi.mocked(lookup).mockRejectedValueOnce(new Error('dns lookup failed'));

    await expect(service.saveFromUrl(15, 'https://cdn.example.com/image.jpg')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('parses HTTP-date retry-after values for 5xx failures', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    const retryAt = new Date(Date.now() + 60_000).toUTCString();
    fetchMock.mockResolvedValue({
      status: 503,
      ok: false,
      headers: { get: vi.fn((name: string) => (name === 'retry-after' ? retryAt : null)) },
    } as never);

    await expect(service.saveFromUrl(15, 'https://cdn.example.com/image.jpg')).rejects.toMatchObject({
      name: 'AuthorImageStorageError',
      transient: true,
      httpStatus: 503,
      retryAfterMs: expect.any(Number),
    });
  });

  it('throws typed error when persist pipeline fails after download', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);
    fetchMock.mockResolvedValue({
      status: 200,
      ok: true,
      headers: { get: vi.fn().mockReturnValue('image/jpeg') },
      body: (async function* () {
        await Promise.resolve();
        yield Buffer.from('image');
      })(),
    } as never);
    vi.mocked(imageExt).mockImplementationOnce(() => {
      throw new Error('unrecognized image');
    });

    await expect(service.saveFromUrl(16, 'https://cdn.example.com/image.jpg')).rejects.toMatchObject({
      name: 'AuthorImageStorageError',
      transient: true,
      message: expect.stringContaining('Failed to persist author image'),
    });
    expect(generateThumbnail).not.toHaveBeenCalled();
  });

  it('returns disk paths and cache-busted URLs when files exist', async () => {
    const authorDir = join(booksPath, 'authors', '21');
    await mkdir(authorDir, { recursive: true });
    await writeFile(join(authorDir, 'photo.png'), Buffer.from('img'));
    await writeFile(join(authorDir, 'thumbnail.jpg'), Buffer.from('thumb'));

    const imagePath = await service.getImagePath(21);
    const thumbPath = await service.getThumbnailPath(21);
    const imageUrl = await service.getImageUrlIfExists(21);
    const thumbUrl = await service.getThumbnailUrlIfExists(21);

    expect(imagePath).toBe(join(authorDir, 'photo.png'));
    expect(thumbPath).toBe(join(authorDir, 'thumbnail.jpg'));
    expect(imageUrl).toMatch(/^\/api\/v1\/authors\/21\/image\?t=\d+$/);
    expect(thumbUrl).toMatch(/^\/api\/v1\/authors\/21\/thumbnail\?t=\d+$/);
  });

  it('returns null paths when image files are missing', async () => {
    await expect(service.getImagePath(777)).resolves.toBeNull();
    await expect(service.getThumbnailPath(777)).resolves.toBeNull();
  });

  it('falls back to plain image and thumbnail URLs when stat fails', async () => {
    vi.spyOn(service, 'getImagePath').mockResolvedValue('/tmp/missing-image.jpg');
    vi.spyOn(service, 'getThumbnailPath').mockResolvedValue('/tmp/missing-thumb.jpg');

    await expect(service.getImageUrlIfExists(22)).resolves.toBe('/api/v1/authors/22/image');
    await expect(service.getThumbnailUrlIfExists(22)).resolves.toBe('/api/v1/authors/22/thumbnail');
  });

  it('deleteAuthorDir removes the author directory when it exists', async () => {
    const authorDir = join(booksPath, 'authors', '50');
    await mkdir(authorDir, { recursive: true });
    await writeFile(join(authorDir, 'photo.jpg'), Buffer.from('img'));

    await expect(service.deleteAuthorDir(50)).resolves.toBeUndefined();

    const { access } = await import('fs/promises');
    await expect(access(authorDir)).rejects.toThrow();
  });

  it('deleteAuthorDir resolves without throwing when directory does not exist', async () => {
    await expect(service.deleteAuthorDir(9999)).resolves.toBeUndefined();
  });

  it('saveFromUrl logs cleanup failure and continues when an old photo file cannot be deleted', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);

    const authorDir = join(booksPath, 'authors', '60');
    await mkdir(authorDir, { recursive: true });
    const existingPhoto = join(authorDir, 'photo.webp');
    await writeFile(existingPhoto, Buffer.from('old'));

    await rm(existingPhoto);

    fetchMock.mockResolvedValue({
      status: 200,
      ok: true,
      headers: { get: vi.fn().mockReturnValue('image/jpeg') },
      body: (async function* () {
        await Promise.resolve();
        yield Buffer.from('new-image');
      })(),
    } as never);

    await expect(service.saveFromUrl(60, 'https://cdn.example.com/image.jpg')).resolves.toBe(true);
  });
});
