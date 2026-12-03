import { foldText } from './fold';
import { scanWindows, sketchOf, sketchShare, spotHash, spotHashes } from './hashes';
import { SKETCH_SIZE, SPOT_LETTERS, WINDOW_LETTERS } from './print-rules';
import { madeUpWords } from './print.testing';
import vectors from '../test-fixtures/print-vectors.json';

const lettersOf = (text: string) => foldText([{ index: 0, text, blocks: [0] }], []).letters;
const windows = (letters: Uint16Array) => {
  const hashes: number[] = [];
  scanWindows(letters, (hash, at) => {
    expect(at).toBe(hashes.length);
    hashes.push(hash);
  });
  return hashes;
};

describe('print hashes', () => {
  // The vectors are quoted by the file format: a change here breaks every exported guide.
  it.each(vectors.texts)('match the published vectors: $name', ({ text, letters, window, spot }) => {
    const folded = lettersOf(text);
    expect(String.fromCharCode(...folded)).toBe(letters);
    expect(windows(folded).map((hash) => hash.toString(16).padStart(12, '0'))).toEqual(window);
    expect([...spotHashes(folded)].map((hash) => hash.toString(16).padStart(6, '0'))).toEqual(spot);
  });

  it('hash a window the same wherever it stands', () => {
    const letters = lettersOf(madeUpWords(400, 1).join(' '));
    const all = windows(letters);
    expect(all).toHaveLength(letters.length - WINDOW_LETTERS + 1);
    for (const at of [0, 1, 59, 60, 61, 700]) expect(windows(letters.slice(at, at + WINDOW_LETTERS))).toEqual([all[at]]);
    expect(all.every((hash) => Number.isSafeInteger(hash) && hash >= 0 && hash < 2 ** 48)).toBe(true);
    expect(spotHash(letters, 5)).toBe(spotHash(letters.slice(5, 5 + SPOT_LETTERS), 0));
  });

  it('find nothing in a text shorter than a window', () => {
    expect(windows(lettersOf('a'.repeat(WINDOW_LETTERS - 1)))).toEqual([]);
    expect(spotHashes(lettersOf('short'))).toHaveLength(0);
    expect(sketchOf(lettersOf('short'))).toEqual([]);
  });
});

describe('sketchOf', () => {
  const words = madeUpWords(20_000, 2);
  const sketch = sketchOf(lettersOf(words.join(' ')));

  it('is the smallest different window hashes, in order', () => {
    const all = [...new Set(windows(lettersOf(words.join(' '))))].sort((a, b) => a - b);
    expect(sketch).toEqual(all.slice(0, SKETCH_SIZE));
  });

  it('is shared by copies of a text and not by other texts', () => {
    const withMatter = sketchOf(lettersOf(`Cover Copyright ${words.join('  ')} About the author`));
    expect(sketchShare(sketch, withMatter)).toBeGreaterThan(0.95);
    const revised = words.map((word, index) => (index % 40 === 0 ? 'changed' : word));
    expect(sketchShare(sketch, sketchOf(lettersOf(revised.join(' '))))).toBeGreaterThan(0.4);
    expect(sketchShare(sketch, sketchOf(lettersOf(madeUpWords(20_000, 3).join(' '))))).toBe(0);
    expect(sketchShare(sketch, [])).toBe(0);
  });
});
