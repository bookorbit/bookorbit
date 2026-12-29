const KEPT = /[\p{L}\p{N}]/u;
const MARK = /\p{M}/u;

/** What every code point of a text folds to, kept because books use few of them. */
const folded = new Map<number, readonly number[]>();
const NOTHING: readonly number[] = [];
const FOLDED_MAX = 50_000;

/**
 * One code point as the letters it counts for: letters and digits only, decomposed (NFKD), in lower
 * case, without their marks. Everything else counts for nothing, so spaces, punctuation, soft
 * hyphens, accents and drop caps cannot make two copies of a text differ.
 */
export function foldCodePoint(codePoint: number): readonly number[] {
  const known = folded.get(codePoint);
  if (known) return known;
  const char = String.fromCodePoint(codePoint);
  let letters = NOTHING;
  if (KEPT.test(char)) {
    letters = Array.from(char.normalize('NFKD').toLowerCase())
      .filter((part) => KEPT.test(part) && !MARK.test(part))
      .map((part) => part.codePointAt(0)! & 0xffff);
  }
  if (folded.size < FOLDED_MAX) folded.set(codePoint, letters);
  return letters;
}

/** A range of letters. */
export interface LetterRange {
  from: number;
  to: number;
}

export interface FoldedSection extends LetterRange {
  /** The section's index in `book.sections`; `from` and `to` are its letters in the whole text. */
  s: number;
  raw: string;
  /** Where each block of the raw text starts. */
  blocks: readonly number[];
}

/** A whole book as one run of folded letters, in section order. */
export interface FoldedText {
  letters: Uint16Array;
  /** Raw UTF-16 offset of each letter within its section. */
  offsets: Uint32Array;
  sections: FoldedSection[];
  /** The letters of the story: from the start of its first section to the end of its last one. */
  story: LetterRange;
}

export function foldText(
  sections: readonly { index: number; text: string; blocks: readonly number[] }[],
  story: readonly { s: number; start: number; end: number }[],
): FoldedText {
  let capacity = 0;
  for (const section of sections) capacity += section.text.length;
  let letters = new Uint16Array(capacity);
  let offsets = new Uint32Array(capacity);
  let count = 0;
  const ranges: FoldedSection[] = [];
  for (const section of sections) {
    const from = count;
    const text = section.text;
    for (let at = 0; at < text.length;) {
      const codePoint = text.codePointAt(at)!;
      for (const letter of foldCodePoint(codePoint)) {
        if (count === letters.length) {
          letters = grown(letters);
          offsets = grown(offsets);
        }
        letters[count] = letter;
        offsets[count++] = at;
      }
      at += codePoint > 0xffff ? 2 : 1;
    }
    ranges.push({ s: section.index, from, to: count, raw: text, blocks: section.blocks });
  }
  const folded: FoldedText = { letters: letters.slice(0, count), offsets: offsets.slice(0, count), sections: ranges, story: { from: 0, to: 0 } };
  folded.story = storyLetters(folded, story);
  return folded;
}

function storyLetters(text: FoldedText, story: readonly { s: number; start: number; end: number }[]): LetterRange {
  const bySection = new Map(text.sections.map((section) => [section.s, section]));
  let from = Infinity;
  let to = 0;
  for (const part of story) {
    const section = bySection.get(part.s);
    if (!section) continue;
    from = Math.min(from, letterAt(text, section, part.start));
    to = Math.max(to, letterAt(text, section, part.end));
  }
  return from < to ? { from, to } : { from: 0, to: 0 };
}

/** Only ligatures and fractions fold to more letters than they have characters, so this is rare. */
function grown<T extends Uint16Array | Uint32Array>(array: T): T {
  const larger = new (array.constructor as new (length: number) => T)(array.length * 2 + 64);
  larger.set(array);
  return larger;
}

/** The first letter of a section at or after a raw offset, as an index into the whole text. */
export function letterAt(text: FoldedText, section: FoldedSection, offset: number): number {
  let low = section.from;
  let high = section.to;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (text.offsets[middle] < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The raw offset just past a letter of a section. */
export function letterEnd(text: FoldedText, section: FoldedSection, letter: number): number {
  const at = text.offsets[letter];
  return at + (section.raw.codePointAt(at)! > 0xffff ? 2 : 1);
}

/** The section that holds the letter at an index. */
export function sectionOfLetter(text: FoldedText, letter: number): FoldedSection | null {
  return text.sections.find((section) => letter >= section.from && letter < section.to) ?? null;
}
