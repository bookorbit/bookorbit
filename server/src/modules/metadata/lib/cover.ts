import sharp, { type Sharp, type SharpOptions } from 'sharp';

import { bookCoverDirPath } from '../../../common/book-cover-storage';
import { detectComicContainerFormat } from '../../../common/comic-format-detect';
import { extractCb7Cover } from './cover-cb7';
import { extractCbrCover } from './cover-cbr';
import { extractCbzCover } from './cover-cbz';
import { extractEpubCover } from './cover-epub';
import { extractFb2Cover } from './cover-fb2';
import { extractMobiCover } from './mobi-parser';
import { extractPdfCover } from './pdf-cover';

const THUMBNAIL_WIDTH = 400;
const THUMBNAIL_HEIGHT = 600;
const THUMBNAIL_JPEG_QUALITY = 82;
/** Twice the largest the book page draws the cover, for high-density screens. */
const DISPLAY_COVER_WIDTH = 600;
const DISPLAY_COVER_HEIGHT = 900;
/** A cover already inside the display box and this light is served as it is. */
const DISPLAY_COVER_PASSTHROUGH_BYTES = 256 * 1024;

/** An image with more pixels than this is refused from its header, before any pixel is decoded. */
const COVER_MAX_INPUT_PIXELS = 50_000_000;
/**
 * A JPEG decoder passes over the whole image once per scan, so a progressive file of a few dozen
 * bytes per scan can hold enough of them to take minutes. Encoders write about ten.
 */
const COVER_MAX_JPEG_SCANS = 100;
/**
 * A progressive JPEG within the pixel limit holds a few hundred megabytes while it decodes, however
 * few bytes it came in, so this process converts at most this many covers at once.
 */
const COVER_DECODE_CONCURRENCY = 2;

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Start of scan: every scan a decoder reads begins with these two bytes. */
const JPEG_SCAN_MARKER = Buffer.from([0xff, 0xda]);
/** Never part of the picture, and the decoder inflates every one into memory while it reads the header. */
const PNG_TEXT_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt']);
/** A chunk's length, type and checksum, around its data. */
const PNG_CHUNK_FRAME_BYTES = 12;

/** A cover the pipeline will not hand to a decoder. */
export class CoverImageRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoverImageRefusedError';
  }
}

let activeDecodes = 0;
const waitingDecodes: Array<() => void> = [];

/**
 * sharp over cover bytes, safe to read whoever wrote them: an image past the pixel limit is refused
 * from its header, a JPEG past the scan limit is refused before libvips sees it, and a PNG's text
 * chunks are dropped. A PNG's orientation is kept, since it lives in `eXIf`.
 */
export function openCoverImage(bytes: Buffer, failOn?: SharpOptions['failOn']): Sharp {
  if (startsWith(bytes, JPEG_SIGNATURE) && hasMoreJpegScansThan(bytes, COVER_MAX_JPEG_SCANS)) {
    throw new CoverImageRefusedError(`JPEG has more than ${COVER_MAX_JPEG_SCANS} scans`);
  }
  return sharp(withoutPngText(bytes), { limitInputPixels: COVER_MAX_INPUT_PIXELS, failOn });
}

/**
 * The PNG without its text chunks, or the same bytes when there are none or they are not a PNG.
 * Chunks are walked by their declared lengths, as the decoder walks them, up to `IEND`; from a
 * length that runs past the end, the rest is kept as it is, for the decoder to refuse.
 */
export function withoutPngText(bytes: Buffer): Buffer {
  if (!startsWith(bytes, PNG_SIGNATURE)) return bytes;
  const kept: Buffer[] = [bytes.subarray(0, PNG_SIGNATURE.length)];
  let dropped = false;
  let offset = PNG_SIGNATURE.length;
  while (offset + PNG_CHUNK_FRAME_BYTES <= bytes.length) {
    const end = offset + PNG_CHUNK_FRAME_BYTES + bytes.readUInt32BE(offset);
    if (end > bytes.length) break;
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (PNG_TEXT_CHUNKS.has(type)) dropped = true;
    else kept.push(bytes.subarray(offset, end));
    offset = end;
    if (type === 'IEND') break;
  }
  if (!dropped) return bytes;
  kept.push(bytes.subarray(offset));
  return Buffer.concat(kept);
}

/**
 * The marker bytes are counted anywhere in the file, segment data included: a decoder finds every
 * scan by them, and inside compressed data a 0xFF byte is always followed by 0x00 or a restart
 * marker. So no scan is missed; a stray pair in a segment only counts as one more.
 */
function hasMoreJpegScansThan(bytes: Buffer, limit: number): boolean {
  let scans = 0;
  for (let at = bytes.indexOf(JPEG_SCAN_MARKER); at !== -1; at = bytes.indexOf(JPEG_SCAN_MARKER, at + JPEG_SCAN_MARKER.length)) {
    scans += 1;
    if (scans > limit) return true;
  }
  return false;
}

function startsWith(bytes: Buffer, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

/**
 * Runs a conversion once a decode slot is free, then empties libvips's operation cache. The cache
 * keeps every load and, with a progressive JPEG's load, the decoder's memory, which it does not
 * count: left alone, a few conversions hold gigabytes long after they end. Its limits are then set
 * back as they were.
 */
async function inDecodeSlot<T>(convert: () => Promise<T>): Promise<T> {
  if (activeDecodes < COVER_DECODE_CONCURRENCY) activeDecodes++;
  else await new Promise<void>((resolve) => waitingDecodes.push(resolve));
  try {
    return await convert();
  } finally {
    const next = waitingDecodes.shift();
    if (next) next();
    else activeDecodes--;
    const { memory, files, items } = sharp.cache();
    sharp.cache(false);
    sharp.cache({ memory: memory.max, files: files.max, items: items.max });
  }
}

/**
 * A policy refusal returns null so callers never retry it in another decoder.
 * Decode errors propagate to allow recovery from the original media stream.
 */
export async function prepareEmbeddedCover(bytes: Buffer): Promise<Buffer | null> {
  return inDecodeSlot(async () => {
    try {
      const clean = withoutPngText(bytes);
      const image = openCoverImage(clean, 'error');
      const { format } = await image.metadata();
      if (format !== 'jpeg' && format !== 'png' && format !== 'gif' && format !== 'webp') {
        return await image.rotate().jpeg({ quality: 92 }).toBuffer();
      }
      // Header inspection alone accepts truncated images.
      await image.resize(16, 16, { fit: 'inside' }).raw().toBuffer();
      return clean;
    } catch (error) {
      if (error instanceof CoverImageRefusedError || (error instanceof Error && error.message.includes('pixel limit'))) return null;
      throw error;
    }
  });
}

/** Returns extension based on magic bytes, defaulting to 'jpg'. */
export function imageExt(bytes: Buffer): string {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'gif';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'bmp';
  return 'jpg';
}

/**
 * mozjpeg at 82 is about 40% smaller than libjpeg at 90 with no visible difference at grid sizes, and
 * stays JPEG for the Kobo, OPDS and iOS clients that read thumbnails directly.
 */
export async function generateThumbnail(bytes: Buffer): Promise<Buffer> {
  return inDecodeSlot(() =>
    openCoverImage(bytes)
      .resize(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: THUMBNAIL_JPEG_QUALITY, mozjpeg: true })
      .toBuffer(),
  );
}

/**
 * A screen-sized copy of a cover for pages that show it large, or null when the cover is already
 * small enough to serve as it is. Oriented first, since the copy carries no EXIF to rotate by.
 */
export async function generateDisplayCover(bytes: Buffer): Promise<Buffer | null> {
  return inDecodeSlot(async () => {
    const image = openCoverImage(bytes, 'error');
    const { width = 0, height = 0 } = await image.metadata();
    if (width <= DISPLAY_COVER_WIDTH && height <= DISPLAY_COVER_HEIGHT && bytes.length <= DISPLAY_COVER_PASSTHROUGH_BYTES) return null;
    return image
      .rotate()
      .resize(DISPLAY_COVER_WIDTH, DISPLAY_COVER_HEIGHT, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: THUMBNAIL_JPEG_QUALITY, mozjpeg: true })
      .toBuffer();
  });
}

export async function normalizeProgressiveJpeg(bytes: Buffer): Promise<Buffer> {
  const metadata = await openCoverImage(bytes, 'error').metadata();
  if (metadata.format !== 'jpeg' || !metadata.isProgressive) return bytes;

  return inDecodeSlot(() => openCoverImage(bytes, 'error').keepMetadata().jpeg({ quality: 90, progressive: false }).toBuffer());
}

/**
 * Extract cover bytes from a book file based on its format.
 * Returns null if no cover can be extracted.
 */
export async function extractCover(absolutePath: string, format: string): Promise<Buffer | null> {
  switch (format.toLowerCase()) {
    case 'epub':
      return extractEpubCover(absolutePath);
    case 'mobi':
    case 'azw3':
    case 'azw':
      return extractMobiCover(absolutePath);
    case 'cbz':
    case 'cbr': {
      const actual = await detectComicContainerFormat(absolutePath, format.toLowerCase() as 'cbz' | 'cbr');
      return actual === 'cbr' ? extractCbrCover(absolutePath) : extractCbzCover(absolutePath);
    }
    case 'cb7':
      return extractCb7Cover(absolutePath);
    case 'fb2':
      return extractFb2Cover(absolutePath);
    case 'pdf':
      return extractPdfCover(absolutePath).catch(() => null);
    default:
      return null;
  }
}

/** Resolve the cover directory for a book on disk. */
export function coverDirPath(appDataPath: string, bookId: number): string {
  return bookCoverDirPath(appDataPath, bookId);
}
