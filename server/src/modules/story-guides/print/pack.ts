import { SKETCH_SIZE, SPOT_LETTERS, WINDOW_LETTERS } from './print-rules';
import type { StoryLandmark } from './landmarks';
import type { StorySpot } from './spots';

/** The most landmarks and spots a packed part may hold, about ten times the largest seen. */
export const LANDMARKS_MAX = 100_000;
export const SPOTS_MAX = 200_000;

const HASH_BYTES = 6;
const SPOT_HASH_BYTES = 3;

/** A packed part that is cut short, out of order or outside its text. */
export class PrintFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrintFormatError';
  }
}

class Writer {
  private buffer = Buffer.alloc(4096);
  private length = 0;

  varint(value: number): void {
    let rest = value;
    while (rest >= 0x80) {
      this.bytes((rest % 0x80) | 0x80, 1);
      rest = Math.floor(rest / 0x80);
    }
    this.bytes(rest, 1);
  }

  bytes(value: number, size: number): void {
    if (this.length + size > this.buffer.length) this.buffer = Buffer.concat([this.buffer, Buffer.alloc(this.buffer.length)]);
    this.buffer.writeUIntBE(value, this.length, size);
    this.length += size;
  }

  done(): Buffer {
    return Buffer.from(this.buffer.subarray(0, this.length));
  }
}

class Reader {
  private at = 0;
  private readonly buffer: Buffer;

  constructor(packed: Uint8Array) {
    this.buffer = Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength);
  }

  get more(): boolean {
    return this.at < this.buffer.length;
  }

  varint(): number {
    let value = 0;
    let scale = 1;
    for (let size = 0; size < 5; size++) {
      const byte = this.bytes(1);
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
      scale *= 0x80;
    }
    throw new PrintFormatError('a number is too long');
  }

  bytes(size: number): number {
    if (this.at + size > this.buffer.length) throw new PrintFormatError('the data ends too early');
    const value = this.buffer.readUIntBE(this.at, size);
    this.at += size;
    return value;
  }
}

/** Each landmark: letters since the one before it, then its hash. Big endian. */
export function packLandmarks(landmarks: readonly StoryLandmark[]): Buffer {
  const writer = new Writer();
  let previous = 0;
  for (const landmark of landmarks) {
    writer.varint(landmark.at - previous);
    writer.bytes(landmark.hash, HASH_BYTES);
    previous = landmark.at;
  }
  return writer.done();
}

export function unpackLandmarks(packed: Uint8Array, letters: number): StoryLandmark[] {
  const reader = new Reader(packed);
  const landmarks: StoryLandmark[] = [];
  const hashes = new Set<number>();
  let at = 0;
  while (reader.more) {
    if (landmarks.length === LANDMARKS_MAX) throw new PrintFormatError('too many landmarks');
    const step = reader.varint();
    if (step === 0 && landmarks.length > 0) throw new PrintFormatError('two landmarks share a place');
    at += step;
    const hash = reader.bytes(HASH_BYTES);
    if (at + WINDOW_LETTERS > letters) throw new PrintFormatError('a landmark is outside the text');
    if (hashes.has(hash)) throw new PrintFormatError('two landmarks share a hash');
    hashes.add(hash);
    landmarks.push({ at, hash });
  }
  return landmarks;
}

/**
 * Each spot: letters since the one before it, letters in its quote, the hash of the letters after
 * it and of those before it, and a byte for the end of a section and the characters around the quote.
 */
export function packSpots(spots: readonly StorySpot[]): Buffer {
  const writer = new Writer();
  let previous = 0;
  for (const spot of spots) {
    writer.varint(spot.at - previous);
    writer.varint(spot.letters);
    writer.bytes(spot.after ?? 0, SPOT_HASH_BYTES);
    writer.bytes(spot.before ?? 0, SPOT_HASH_BYTES);
    writer.bytes((spot.end ? 1 : 0) | (spot.lead << 1) | (spot.tail << 4), 1);
    previous = spot.at;
  }
  return writer.done();
}

export function unpackSpots(packed: Uint8Array, letters: number): StorySpot[] {
  const reader = new Reader(packed);
  const spots: StorySpot[] = [];
  let at = 0;
  while (reader.more) {
    if (spots.length === SPOTS_MAX) throw new PrintFormatError('too many spots');
    at += reader.varint();
    const count = reader.varint();
    if (at + count > letters) throw new PrintFormatError('a spot is outside the text');
    const after = reader.bytes(SPOT_HASH_BYTES);
    const before = reader.bytes(SPOT_HASH_BYTES);
    const flags = reader.bytes(1);
    spots.push({
      at,
      letters: count,
      after: at + SPOT_LETTERS <= letters ? after : null,
      before: at >= SPOT_LETTERS ? before : null,
      end: (flags & 1) === 1,
      lead: (flags >> 1) & 0x7,
      tail: flags >> 4,
    });
  }
  return spots;
}

export function packSketch(sketch: readonly number[]): Buffer {
  const writer = new Writer();
  for (const hash of sketch) writer.bytes(hash, HASH_BYTES);
  return writer.done();
}

export function unpackSketch(packed: Uint8Array): number[] {
  const reader = new Reader(packed);
  const sketch: number[] = [];
  while (reader.more) {
    if (sketch.length === SKETCH_SIZE) throw new PrintFormatError('the sketch is too long');
    const hash = reader.bytes(HASH_BYTES);
    if (sketch.length > 0 && hash <= sketch[sketch.length - 1]) throw new PrintFormatError('the sketch is out of order');
    sketch.push(hash);
  }
  return sketch;
}
