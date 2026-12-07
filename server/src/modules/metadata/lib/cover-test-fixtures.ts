import { crc32, deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The signature, then the IHDR chunk: 8 bytes of frame around its 13 of data. */
const PNG_HEADER_END = PNG_SIGNATURE.length + 25;

export function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, checksum]);
}

/** The PNG with `chunks` put right after its signature (`atStart`) or right after its header. */
export function withPngChunks(png: Buffer, chunks: Buffer[], atStart = false): Buffer {
  const at = atStart ? PNG_SIGNATURE.length : PNG_HEADER_END;
  return Buffer.concat([png.subarray(0, at), ...chunks, png.subarray(at)]);
}

export function pngChunkTypes(png: Buffer): string[] {
  const types: string[] = [];
  for (let offset = PNG_SIGNATURE.length; offset + 12 <= png.length; offset += 12 + png.readUInt32BE(offset)) {
    types.push(png.toString('latin1', offset + 4, offset + 8));
  }
  return types;
}

/** `count` zTXt chunks, each a few kilobytes that a decoder reading them inflates to `inflatedBytes`. */
export function compressedTextChunks(count: number, inflatedBytes: number): Buffer[] {
  const packed = deflateSync(Buffer.alloc(inflatedBytes, 0x41), { level: 9 });
  return Array.from({ length: count }, (_, index) => pngChunk('zTXt', Buffer.concat([Buffer.from(`k${index}\u0000\u0000`, 'latin1'), packed])));
}

/** A greyscale PNG header claiming `width` by `height`, with one row of data: enough for a decoder to read its size. */
export function pngClaimingSize(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.alloc(width + 1))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function jpegScanCount(jpeg: Buffer): number {
  const marker = Buffer.from([0xff, 0xda]);
  let scans = 0;
  for (let at = jpeg.indexOf(marker); at !== -1; at = jpeg.indexOf(marker, at + 2)) scans += 1;
  return scans;
}

function jpegSegment(marker: number, body: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** Huffman-coded bits, a 0xFF byte followed by 0x00 as JPEG requires, padded with ones. */
function entropyCoded(codes: Array<[value: number, bits: number]>): Buffer {
  const bytes: number[] = [];
  let current = 0;
  let filled = 0;
  const put = (value: number, bits: number) => {
    for (let bit = bits - 1; bit >= 0; bit--) {
      current = (current << 1) | ((value >> bit) & 1);
      filled += 1;
      if (filled === 8) {
        bytes.push(current);
        if (current === 0xff) bytes.push(0);
        current = 0;
        filled = 0;
      }
    }
  };
  for (const [value, bits] of codes) put(value, bits);
  if (filled > 0) put((1 << (8 - filled)) - 1, 8 - filled);
  return Buffer.from(bytes);
}

/**
 * A grey progressive JPEG `side` pixels square with one DC scan and `scans - 1` more, each the same
 * full-precision AC scan of the whole image coded as end-of-band runs: a few dozen bytes per scan,
 * and one more pass over the image each. A decoder takes the repeats without a warning.
 */
export function progressiveJpeg(side: number, scans: number): Buffer {
  const blocks = Math.ceil(side / 8) ** 2;
  const dcCodeLengths = Buffer.alloc(16);
  dcCodeLengths[0] = 1;
  const acCodeLengths = Buffer.alloc(16);
  acCodeLengths[3] = 15;
  const runs: Array<[number, number]> = [];
  for (let left = blocks; left > 0;) {
    const run = Math.min(left, 32_767);
    const size = 31 - Math.clz32(run);
    runs.push([size, 4], [run - (1 << size), size]);
    left -= run;
  }
  const acScan = Buffer.concat([jpegSegment(0xda, Buffer.from([1, 1, 0x00, 1, 63, 0x00])), entropyCoded(runs)]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])),
    jpegSegment(0xc2, Buffer.from([8, side >> 8, side & 0xff, side >> 8, side & 0xff, 1, 1, 0x11, 0])),
    jpegSegment(0xc4, Buffer.concat([Buffer.from([0x00]), dcCodeLengths, Buffer.from([0])])),
    jpegSegment(0xc4, Buffer.concat([Buffer.from([0x10]), acCodeLengths, Buffer.from(Array.from({ length: 15 }, (_, size) => size << 4))])),
    jpegSegment(0xda, Buffer.from([1, 1, 0x00, 0, 0, 0x00])),
    entropyCoded(Array.from({ length: blocks }, (): [number, number] => [0, 1])),
    ...Array.from({ length: scans - 1 }, () => acScan),
    Buffer.from([0xff, 0xd9]),
  ]);
}
