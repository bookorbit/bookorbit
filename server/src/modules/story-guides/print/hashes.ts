import { SKETCH_SIZE, SPOT_LETTERS, WINDOW_LETTERS } from './print-rules';

const BASE_HIGH = 0x01000193;
const BASE_LOW = 0x2c1b3c6d;
const SEED_HIGH = 0x9e3779b9;
const SEED_LOW = 0x7f4a7c15;

/** MurmurHash3's 32-bit finaliser. */
function mix(value: number): number {
  let hash = value | 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

interface WindowTables {
  high: Uint32Array;
  low: Uint32Array;
  /** What each letter is worth once it leaves the window. */
  outHigh: Int32Array;
  outLow: Int32Array;
}

let tables: WindowTables | null = null;

function windowTables(): WindowTables {
  if (tables) return tables;
  let powerHigh = 1;
  let powerLow = 1;
  for (let i = 0; i < WINDOW_LETTERS; i++) {
    powerHigh = Math.imul(powerHigh, BASE_HIGH);
    powerLow = Math.imul(powerLow, BASE_LOW);
  }
  const size = 0x10000;
  const made: WindowTables = { high: new Uint32Array(size), low: new Uint32Array(size), outHigh: new Int32Array(size), outLow: new Int32Array(size) };
  for (let letter = 0; letter < size; letter++) {
    made.high[letter] = mix(letter + SEED_HIGH);
    made.low[letter] = mix(letter + SEED_LOW);
    made.outHigh[letter] = Math.imul(made.high[letter], powerHigh);
    made.outLow[letter] = Math.imul(made.low[letter], powerLow);
  }
  tables = made;
  return made;
}

/**
 * Calls back with the 48-bit hash of every window of `WINDOW_LETTERS` letters and where it starts.
 * The hash is two rolling polynomials over the mixed letters, modulo 2^32: the first one mixed for
 * the upper 32 bits, the lowest 16 bits of the second one mixed for the rest.
 */
export function scanWindows(letters: Uint16Array, visit: (hash: number, at: number) => void): void {
  const { high, low, outHigh, outLow } = windowTables();
  let a = 0;
  let b = 0;
  for (let i = 0; i < letters.length; i++) {
    const letter = letters[i];
    a = (Math.imul(a, BASE_HIGH) + high[letter]) | 0;
    b = (Math.imul(b, BASE_LOW) + low[letter]) | 0;
    if (i >= WINDOW_LETTERS) {
      const gone = letters[i - WINDOW_LETTERS];
      a = (a - outHigh[gone]) | 0;
      b = (b - outLow[gone]) | 0;
    }
    if (i >= WINDOW_LETTERS - 1) visit(mix(a) * 0x10000 + (mix(b) & 0xffff), i - WINDOW_LETTERS + 1);
  }
}

/** The 24-bit hash of the `SPOT_LETTERS` letters from an index on: FNV-1a over the letters, mixed. */
export function spotHash(letters: Uint16Array, at: number): number {
  let hash = 0x811c9dc5 | 0;
  for (let i = at; i < at + SPOT_LETTERS; i++) hash = Math.imul(hash ^ letters[i], 0x01000193);
  return mix(hash) & 0xffffff;
}

/** The spot hash at every letter of a text. */
export function spotHashes(letters: Uint16Array): Uint32Array {
  const hashes = new Uint32Array(Math.max(0, letters.length - SPOT_LETTERS + 1));
  for (let at = 0; at < hashes.length; at++) hashes[at] = spotHash(letters, at);
  return hashes;
}

/**
 * The smallest different window hashes of a text, in order. Two copies of a text pick mostly the
 * same ones without knowing of each other, so shared hashes find a book whatever its title says.
 */
export function sketchOf(letters: Uint16Array): number[] {
  let kept = new Set<number>();
  let limit = Infinity;
  const trim = () => {
    const smallest = [...kept].sort((x, y) => x - y).slice(0, SKETCH_SIZE);
    kept = new Set(smallest);
    if (smallest.length === SKETCH_SIZE) limit = smallest[SKETCH_SIZE - 1];
  };
  scanWindows(letters, (hash) => {
    if (hash >= limit) return;
    kept.add(hash);
    if (kept.size >= SKETCH_SIZE * 8) trim();
  });
  trim();
  return [...kept];
}

/** The share of one sketch that is in another. */
export function sketchShare(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const other = new Set(b);
  return a.filter((hash) => other.has(hash)).length / Math.min(a.length, b.length);
}
