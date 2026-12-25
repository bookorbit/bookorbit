import { deflateSync } from 'node:zlib';
import sharp from 'sharp';

import { generateDisplayCover, generateThumbnail, normalizeProgressiveJpeg, prepareEmbeddedCover, withoutPngText } from './cover';
import { compressedTextChunks, jpegScanCount, pngChunk, pngChunkTypes, pngClaimingSize, progressiveJpeg, withPngChunks } from './cover-test-fixtures';

/** How many sharp pipelines are writing their output at once, and the most there ever were. */
const decoding = vi.hoisted(() => ({ active: 0, peak: 0 }));

vi.mock('sharp', async (importOriginal) => {
  const actual = (await importOriginal<{ default: typeof import('sharp') }>()).default;
  const counted = (...args: Parameters<typeof actual>) => {
    const image = actual(...args);
    const toBuffer = image.toBuffer.bind(image) as (...options: unknown[]) => Promise<unknown>;
    image.toBuffer = (async (...options: unknown[]) => {
      decoding.active += 1;
      decoding.peak = Math.max(decoding.peak, decoding.active);
      try {
        return await toBuffer(...options);
      } finally {
        decoding.active -= 1;
      }
    }) as never;
    return image;
  };
  return { default: Object.assign(counted, actual) };
});

const COLOUR = { r: 200, g: 100, b: 50 };
const MB = 1024 * 1024;

function solid(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: COLOUR } });
}

async function pixelAt(bytes: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [data[at]!, data[at + 1]!, data[at + 2]!];
}

function isColour(pixel: number[]): boolean {
  return Math.abs(pixel[0]! - COLOUR.r) <= 12 && Math.abs(pixel[1]! - COLOUR.g) <= 12 && Math.abs(pixel[2]! - COLOUR.b) <= 12;
}

/** The most the process's resident memory grew while `work` ran, sampled every millisecond. */
async function peakMemoryGrowth(work: () => Promise<unknown>): Promise<number> {
  const before = process.memoryUsage.rss();
  let peak = before;
  const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage.rss());
  }, 1);
  try {
    await work();
  } finally {
    clearInterval(sampler);
  }
  return Math.max(peak, process.memoryUsage.rss()) - before;
}

async function refusal(convert: Promise<unknown>): Promise<string> {
  return convert.then(
    () => 'converted',
    (error: Error) => error.name,
  );
}

describe('cover conversion of hostile images', () => {
  describe('a JPEG with many scans', () => {
    it('is refused past 100 scans before it is decoded, and converted at 100', async () => {
      expect(jpegScanCount(await solid(64, 48).jpeg({ progressive: true }).toBuffer())).toBeLessThanOrEqual(10);
      const atLimit = progressiveJpeg(64, 100);
      expect(jpegScanCount(atLimit)).toBe(100);
      expect(await sharp(await generateThumbnail(atLimit)).metadata()).toMatchObject({ format: 'jpeg', width: 64, height: 64 });

      const overLimit = progressiveJpeg(64, 101);
      expect(await refusal(generateThumbnail(overLimit))).toBe('CoverImageRefusedError');
      expect(await refusal(generateDisplayCover(overLimit))).toBe('CoverImageRefusedError');
      expect(await refusal(normalizeProgressiveJpeg(overLimit))).toBe('CoverImageRefusedError');
    });

    it('costs no time when it is a megabyte of scans over 49 megapixels, which take about 20 s of CPU to decode', async () => {
      const flood = progressiveJpeg(7_000, 10_000);
      expect(flood.length).toBeLessThan(1_100_000);

      const startedAt = Date.now();
      expect(await refusal(generateThumbnail(flood))).toBe('CoverImageRefusedError');
      expect(await refusal(generateDisplayCover(flood))).toBe('CoverImageRefusedError');
      expect(Date.now() - startedAt).toBeLessThan(500);
    });
  });

  describe('a PNG with text chunks', () => {
    it('is converted without inflating them: 100 compressed chunks of 16 MB each would take gigabytes', async () => {
      const png = await solid(40, 30).png().toBuffer();
      const flood = withPngChunks(png, compressedTextChunks(100, 16 * MB));
      expect(flood.length).toBeLessThan(2 * MB);

      let thumbnail = Buffer.alloc(0);
      const growth = await peakMemoryGrowth(async () => {
        thumbnail = await generateThumbnail(flood);
        await generateDisplayCover(flood);
      });

      expect(growth).toBeLessThan(256 * MB);
      expect(isColour(await pixelAt(thumbnail, 5, 5))).toBe(true);
    });

    it('never hands them to the decoder, and keeps the orientation from eXIf', async () => {
      const png = await solid(40, 30).png().toBuffer();
      // A text chunk before the header is a fault the decoder refuses; dropped first, it is never read.
      const early = withPngChunks(png, [pngChunk('tEXt', Buffer.from('Comment\u0000before the header', 'latin1'))], true);
      await expect(sharp(early).toBuffer()).rejects.toThrow();
      expect(await prepareEmbeddedCover(early)).toEqual(png);
      expect(isColour(await pixelAt(await generateThumbnail(early), 5, 5))).toBe(true);

      const turned = await solid(900, 600).withMetadata({ orientation: 6 }).png().toBuffer();
      expect(pngChunkTypes(turned)).toContain('eXIf');
      const display = await generateDisplayCover(withPngChunks(turned, compressedTextChunks(3, 1024)));
      expect(await sharp(display!).metadata()).toMatchObject({ width: 600, height: 900 });
    });
  });

  it('refuses an image past 50 megapixels from its header', async () => {
    const oversized = pngClaimingSize(10_000, 10_000);
    expect(await sharp(oversized).metadata()).toMatchObject({ width: 10_000, height: 10_000 });

    await expect(generateThumbnail(oversized)).rejects.toThrow(/pixel limit/);
    await expect(generateDisplayCover(oversized)).rejects.toThrow(/pixel limit/);
    await expect(normalizeProgressiveJpeg(oversized)).rejects.toThrow(/pixel limit/);
    await expect(generateThumbnail(pngClaimingSize(7_000, 7_000))).rejects.not.toThrow(/pixel limit/);
  });

  it('decodes at most two covers at once, and converts every one', async () => {
    const covers = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        solid(64 + index, 96)
          .jpeg({ progressive: true })
          .toBuffer(),
      ),
    );
    decoding.peak = 0;

    const thumbnails = await Promise.all([
      ...covers.slice(0, 3).map(prepareEmbeddedCover),
      ...covers.slice(3, 6).map(generateThumbnail),
      ...covers.slice(6).map(normalizeProgressiveJpeg),
    ]);

    expect(decoding.peak).toBe(2);
    expect(thumbnails).toHaveLength(8);
    for (const thumbnail of thumbnails) expect((await sharp(thumbnail!).metadata()).format).toBe('jpeg');
  });

  it("leaves no decoder in libvips's operation cache once a conversion ends, and keeps the cache's limits", async () => {
    const limits = sharp.cache();
    const progressive = await solid(700, 1_000).jpeg({ progressive: true }).toBuffer();
    expect(sharp.cache().items.current).toBeGreaterThan(0);

    await generateThumbnail(progressive);
    expect(sharp.cache().items.current).toBe(0);
    await generateDisplayCover(progressive);
    expect(sharp.cache().items.current).toBe(0);
    await normalizeProgressiveJpeg(progressive);
    expect(sharp.cache().items.current).toBe(0);

    const after = sharp.cache();
    expect([after.memory.max, after.files.max, after.items.max]).toEqual([limits.memory.max, limits.files.max, limits.items.max]);
  });
});

describe('withoutPngText', () => {
  const text = [
    pngChunk('tEXt', Buffer.from('Comment\u0000plain', 'latin1')),
    pngChunk('zTXt', Buffer.concat([Buffer.from('Raw profile type exif\u0000\u0000', 'latin1'), deflateSync(Buffer.from('exif'))])),
    pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\u0000\u0000\u0000\u0000\u0000<x/>', 'latin1')),
  ];

  it('drops tEXt, zTXt and iTXt and keeps every other chunk byte for byte, in order', async () => {
    const png = await solid(8, 8).withIccProfile('p3').png().toBuffer();
    expect(pngChunkTypes(png)).toContain('iCCP');
    const withText = withPngChunks(png, text);
    expect(pngChunkTypes(withText)).toEqual(expect.arrayContaining(['tEXt', 'zTXt', 'iTXt']));

    expect(withoutPngText(withText).equals(png)).toBe(true);
  });

  it('answers the same bytes without text or for another format, and keeps a chunk that runs past the end, or anything after IEND, as it is', async () => {
    const png = await solid(8, 8).png().toBuffer();
    expect(withoutPngText(png)).toBe(png);
    const jpeg = await solid(8, 8).jpeg().toBuffer();
    expect(withoutPngText(jpeg)).toBe(jpeg);

    const afterEnd = pngChunk('tEXt', Buffer.from('Comment\u0000after the end', 'latin1'));
    expect(withoutPngText(Buffer.concat([withPngChunks(png, text), afterEnd])).equals(Buffer.concat([png, afterEnd]))).toBe(true);

    // The header, then text, then a chunk claiming more bytes than there are, with text behind it.
    const header = png.subarray(0, 33);
    const runsPast = Buffer.concat([Buffer.from([0x00, 0x10, 0x00, 0x00]), Buffer.from('IDAT', 'latin1'), Buffer.alloc(8), text[0]!]);
    expect(withoutPngText(Buffer.concat([header, ...text, runsPast])).equals(Buffer.concat([header, runsPast]))).toBe(true);
  });
});
