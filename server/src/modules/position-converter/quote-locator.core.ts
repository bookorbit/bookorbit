/**
 * Finds a saved quote in a book. Unlike a photographed page, a quote is clean text, so it is looked
 * for word for word first: one occurrence is its place, whatever its length. A quote from another
 * edition differs by a few words, so a longer one may also match most of a passage.
 */
import { findDensestMatch, LOCATE_MIN_QUERY_WORDS, LOCATE_SHINGLE_SIZE, type LocateBookIndex, tokenizeWords } from './text-locator.core';

/** Scripts written without spaces between words, where a quote can begin anywhere in a run of letters. */
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** Enough letters of an unspaced script to stand for `LOCATE_MIN_QUERY_WORDS` words. */
const MIN_UNSPACED_LETTERS = 16;
/** Share of a quote's word groups a passage must contain. Far stricter than a photo: a wrong place is worse than none. */
const MIN_QUOTE_SHARE = 0.5;

/** The whole book as one run of letters, with where each indexed word begins in it. */
export interface QuoteSearchText {
  letters: string;
  /** UTF-16 offset of each word's first letter in `letters`, then the total length. */
  wordOffsets: Int32Array;
}

export interface QuoteMatch {
  firstWord: number;
  lastWord: number;
  /** Indexed letters of the first word before the quote begins; 0 unless it begins inside an unspaced run. */
  skipStart: number;
  /** Indexed letters of the last word that the quote covers; null for all of it. */
  takeEnd: number | null;
  /** `exact`: the words are the same and occur once. `repaired`: the best of several places, or not quite the same words. */
  status: 'exact' | 'repaired';
}

export function buildQuoteSearchText(words: readonly string[]): QuoteSearchText {
  const wordOffsets = new Int32Array(words.length + 1);
  let offset = 0;
  for (let i = 0; i < words.length; i += 1) {
    wordOffsets[i] = offset;
    offset += words[i].length;
  }
  wordOffsets[words.length] = offset;
  return { letters: words.join(''), wordOffsets };
}

/** The index of the word that holds the letter at `offset`. */
function wordAt(offsets: Int32Array, offset: number): number {
  let low = 0;
  let high = offsets.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (offsets[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** How many code points of a word in the book its first `letters` indexed letters take up, with any marks that follow them. */
export function sourceLengthOfLetters(word: string, letters: number): number {
  let seen = 0;
  let length = 0;
  for (const ch of word) {
    const folded = tokenizeWords(ch).words[0]?.length ?? 0;
    if (seen >= letters && folded > 0) break;
    seen += folded;
    length += 1;
  }
  return length;
}

/** Two quotes with the same key are the same text: case, accents, punctuation and spacing do not count. */
export function quoteKey(text: string): string {
  return tokenizeWords(text).words.join(' ') || text.replace(/\s+/g, ' ').trim();
}

function findExact(index: LocateBookIndex, search: QuoteSearchText, query: readonly string[]): QuoteMatch | null {
  const needle = query.join('');
  if (!needle) return null;
  const unspaced = UNSPACED_SCRIPT.test(needle);
  let first: QuoteMatch | null = null;
  let occurrences = 0;

  for (let at = search.letters.indexOf(needle); at >= 0; at = search.letters.indexOf(needle, at + 1)) {
    const firstWord = wordAt(search.wordOffsets, at);
    const lastWord = wordAt(search.wordOffsets, at + needle.length - 1);
    const startsWord = search.wordOffsets[firstWord] === at;
    const endsWord = search.wordOffsets[lastWord + 1] === at + needle.length;
    // Letters alone would find "the men" in "themen". Editions do differ in "good-bye" and "goodbye",
    // so a longer quote may be cut into words a little differently.
    const extraWords = Math.abs(lastWord - firstWord + 1 - query.length);
    if (!unspaced && !(startsWord && endsWord && extraWords <= query.length / 4)) continue;
    occurrences += 1;
    if (occurrences > 1) break;
    first = {
      firstWord,
      lastWord,
      skipStart: at - search.wordOffsets[firstWord],
      takeEnd: endsWord ? null : at + needle.length - search.wordOffsets[lastWord],
      status: 'exact',
    };
  }

  if (!first || occurrences === 1) return first;
  // A short phrase that occurs more than once could be any of them. A long passage printed twice is
  // the same passage, so its first place will do.
  const long = unspaced ? needle.length >= MIN_UNSPACED_LETTERS : query.length >= LOCATE_MIN_QUERY_WORDS;
  return long ? { ...first, status: 'repaired' } : null;
}

/** Finds `query` in the book, or null when it is not there or a short phrase occurs more than once. */
export function findQuote(index: LocateBookIndex, search: QuoteSearchText, query: readonly string[]): QuoteMatch | null {
  const exact = findExact(index, search, query);
  if (exact) return exact;

  const near = findDensestMatch(index.words, query);
  if (!near || near.share < MIN_QUOTE_SHARE) return null;
  return { ...coverWholeQuote(index, query, near.firstWord, near.lastWord), skipStart: 0, takeEnd: null, status: 'repaired' };
}

/**
 * The first and last groups of words that agree can sit a little inside the quote, when a word near
 * either end differs. Takes in as many words on each side as the quote still has there.
 */
function coverWholeQuote(
  index: LocateBookIndex,
  query: readonly string[],
  firstWord: number,
  lastWord: number,
): { firstWord: number; lastWord: number } {
  const groupAt = (words: readonly string[], at: number) => words.slice(at, at + LOCATE_SHINGLE_SIZE).join(' ');
  const positions = query.slice(0, query.length - LOCATE_SHINGLE_SIZE + 1).map((_, at) => groupAt(query, at));
  const before = Math.max(0, positions.indexOf(groupAt(index.words, firstWord)));
  const lastGroup = positions.lastIndexOf(groupAt(index.words, lastWord - LOCATE_SHINGLE_SIZE + 1));
  const after = lastGroup < 0 ? 0 : query.length - LOCATE_SHINGLE_SIZE - lastGroup;
  const chapterStart = index.chapters.findLast((chapter) => chapter.firstWord <= firstWord)?.firstWord ?? 0;
  return {
    firstWord: Math.max(chapterStart, firstWord - before),
    lastWord: Math.min(index.words.length - 1, lastWord + after),
  };
}
