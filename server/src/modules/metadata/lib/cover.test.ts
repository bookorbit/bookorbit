vi.mock('./cover-epub', () => ({ extractEpubCover: vi.fn() }));
vi.mock('./cover-cbz', () => ({ extractCbzCover: vi.fn() }));
vi.mock('./cover-cbr', () => ({ extractCbrCover: vi.fn() }));
vi.mock('./cover-cb7', () => ({ extractCb7Cover: vi.fn() }));
vi.mock('./cover-fb2', () => ({ extractFb2Cover: vi.fn() }));
vi.mock('./mobi-parser', () => ({ extractMobiCover: vi.fn() }));
vi.mock('./pdf-cover', () => ({ extractPdfCover: vi.fn() }));
vi.mock('../../../common/comic-format-detect', () => ({
  detectComicContainerFormat: vi.fn().mockImplementation((_: string, fmt: string) => Promise.resolve(fmt)),
}));
vi.mock('sharp', () => {
  const chain = {
    resize: vi.fn(),
    jpeg: vi.fn(),
    toBuffer: vi.fn().mockResolvedValue(Buffer.from('thumbnail')),
  };
  chain.resize.mockReturnValue(chain);
  chain.jpeg.mockReturnValue(chain);
  const mockFn = Object.assign(vi.fn().mockReturnValue(chain), {
    cache: vi.fn().mockReturnValue({ memory: { max: 50 }, files: { max: 20 }, items: { max: 100 } }),
  });
  return { __esModule: true, default: mockFn };
});

import { join } from 'path';
import sharp from 'sharp';
import { extractCb7Cover } from './cover-cb7';
import { extractCbrCover } from './cover-cbr';
import { extractCbzCover } from './cover-cbz';
import { extractEpubCover } from './cover-epub';
import { extractFb2Cover } from './cover-fb2';
import { extractMobiCover } from './mobi-parser';
import { extractPdfCover } from './pdf-cover';
import { coverDirPath, extractCover, generateThumbnail, imageExt } from './cover';
import { detectComicContainerFormat } from '../../../common/comic-format-detect';
const mockEpub = extractEpubCover as MockedFunction<typeof extractEpubCover>;
const mockMobi = extractMobiCover as MockedFunction<typeof extractMobiCover>;
const mockCbz = extractCbzCover as MockedFunction<typeof extractCbzCover>;
const mockCbr = extractCbrCover as MockedFunction<typeof extractCbrCover>;
const mockCb7 = extractCb7Cover as MockedFunction<typeof extractCb7Cover>;
const mockFb2 = extractFb2Cover as MockedFunction<typeof extractFb2Cover>;
const mockPdf = extractPdfCover as MockedFunction<typeof extractPdfCover>;
const mockDetect = detectComicContainerFormat as MockedFunction<typeof detectComicContainerFormat>;

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

beforeEach(() => {
  vi.clearAllMocks();
  // Reset format extractor mocks to return null by default
  mockEpub.mockResolvedValue(null);
  mockMobi.mockResolvedValue(null);
  mockCbz.mockResolvedValue(null);
  mockCbr.mockResolvedValue(null);
  mockCb7.mockResolvedValue(null);
  mockFb2.mockResolvedValue(null);
  mockPdf.mockResolvedValue(null);
  // Default: detection confirms the stored format (no mislabelling)
  mockDetect.mockImplementation((_path, fmt) => Promise.resolve(fmt));
});

// ── imageExt ──────────────────────────────────────────────────────────────────

describe('imageExt', () => {
  it('returns "png" for PNG magic bytes (0x89 0x50)', () => {
    expect(imageExt(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('png');
  });

  it('returns "jpg" for JPEG magic bytes (0xFF 0xD8)', () => {
    expect(imageExt(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg');
  });

  it('returns "gif" for GIF magic bytes (GIF8)', () => {
    expect(imageExt(Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe('gif');
  });

  it('returns "webp" for RIFF/WEBP magic bytes', () => {
    expect(imageExt(Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]))).toBe('webp');
  });

  it('returns "bmp" for BMP magic bytes (BM)', () => {
    expect(imageExt(Buffer.from([0x42, 0x4d, 0x00, 0x00]))).toBe('bmp');
  });

  it('returns "jpg" as default for unknown magic bytes', () => {
    expect(imageExt(Buffer.from([0x00, 0x11, 0x22, 0x33]))).toBe('jpg');
  });

  it('returns "jpg" when first byte is 0x89 but second byte is not 0x50', () => {
    expect(imageExt(Buffer.from([0x89, 0x51, 0x00, 0x00]))).toBe('jpg');
  });

  it('does not throw on a single-byte buffer', () => {
    expect(imageExt(Buffer.from([0x89]))).toBe('jpg');
  });
});

// ── coverDirPath ──────────────────────────────────────────────────────────────

describe('coverDirPath', () => {
  it('returns path under booksPath/covers/<bookId>', () => {
    expect(coverDirPath('/data/books', 42)).toBe(join('/data/books', 'covers', '42'));
  });

  it('stringifies numeric bookId', () => {
    expect(coverDirPath('/data/books', 100)).toContain('100');
  });
});

// ── generateThumbnail ─────────────────────────────────────────────────────────

describe('generateThumbnail', () => {
  it('returns a Buffer', async () => {
    const result = await generateThumbnail(JPEG_BYTES);
    expect(result).toBeInstanceOf(Buffer);
  });

  it('resizes with inside-fit to avoid cropping', async () => {
    await generateThumbnail(JPEG_BYTES);
    const sharpMock = sharp as unknown as MockedFunction<typeof sharp>;
    expect(sharpMock).toHaveBeenCalledWith(JPEG_BYTES, expect.objectContaining({ limitInputPixels: 50_000_000 }));
    const chain = sharpMock.mock.results[0]?.value as { resize: Mock };
    expect(chain.resize).toHaveBeenCalledWith(400, 600, { fit: 'inside', withoutEnlargement: true });
  });

  it('encodes a mozjpeg JPEG so every client that reads thumbnails directly can still decode it', async () => {
    await generateThumbnail(JPEG_BYTES);
    const sharpMock = sharp as unknown as MockedFunction<typeof sharp>;
    const chain = sharpMock.mock.results.at(-1)?.value as { jpeg: Mock };
    expect(chain.jpeg).toHaveBeenCalledWith({ quality: 82, mozjpeg: true });
  });
});

// ── extractCover (routing) ────────────────────────────────────────────────────

describe('extractCover', () => {
  it('routes epub to extractEpubCover', async () => {
    mockEpub.mockResolvedValue(JPEG_BYTES);
    const result = await extractCover('/book.epub', 'epub');
    expect(mockEpub).toHaveBeenCalledWith('/book.epub');
    expect(result).toBe(JPEG_BYTES);
  });

  it('routes mobi to extractMobiCover', async () => {
    mockMobi.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.mobi', 'mobi');
    expect(mockMobi).toHaveBeenCalledWith('/book.mobi');
  });

  it('routes azw3 to extractMobiCover', async () => {
    mockMobi.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.azw3', 'azw3');
    expect(mockMobi).toHaveBeenCalledWith('/book.azw3');
  });

  it('routes azw to extractMobiCover', async () => {
    mockMobi.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.azw', 'azw');
    expect(mockMobi).toHaveBeenCalledWith('/book.azw');
  });

  it('routes cbz to extractCbzCover', async () => {
    mockCbz.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.cbz', 'cbz');
    expect(mockCbz).toHaveBeenCalledWith('/book.cbz');
  });

  it('routes cbr to extractCbrCover', async () => {
    mockCbr.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.cbr', 'cbr');
    expect(mockCbr).toHaveBeenCalledWith('/book.cbr');
  });

  it('routes cb7 to extractCb7Cover', async () => {
    mockCb7.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.cb7', 'cb7');
    expect(mockCb7).toHaveBeenCalledWith('/book.cb7');
  });

  it('routes fb2 to extractFb2Cover', async () => {
    mockFb2.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.fb2', 'fb2');
    expect(mockFb2).toHaveBeenCalledWith('/book.fb2');
  });

  it('routes pdf to extractPdfCover', async () => {
    mockPdf.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.pdf', 'pdf');
    expect(mockPdf).toHaveBeenCalledWith('/book.pdf');
  });

  it('returns null for unsupported format', async () => {
    expect(await extractCover('/book.txt', 'txt')).toBeNull();
  });

  it('format matching is case-insensitive', async () => {
    mockEpub.mockResolvedValue(JPEG_BYTES);
    await extractCover('/book.epub', 'EPUB');
    expect(mockEpub).toHaveBeenCalled();
  });

  it('routes cbz-stored-as-rar to extractCbrCover', async () => {
    mockDetect.mockResolvedValue('cbr');
    mockCbr.mockResolvedValue(JPEG_BYTES);
    const result = await extractCover('/mislabelled.cbz', 'cbz');
    expect(mockDetect).toHaveBeenCalledWith('/mislabelled.cbz', 'cbz');
    expect(mockCbr).toHaveBeenCalledWith('/mislabelled.cbz');
    expect(mockCbz).not.toHaveBeenCalled();
    expect(result).toBe(JPEG_BYTES);
  });

  it('routes cbr-stored-as-zip to extractCbzCover', async () => {
    mockDetect.mockResolvedValue('cbz');
    mockCbz.mockResolvedValue(JPEG_BYTES);
    const result = await extractCover('/mislabelled.cbr', 'cbr');
    expect(mockDetect).toHaveBeenCalledWith('/mislabelled.cbr', 'cbr');
    expect(mockCbz).toHaveBeenCalledWith('/mislabelled.cbr');
    expect(mockCbr).not.toHaveBeenCalled();
    expect(result).toBe(JPEG_BYTES);
  });
});
