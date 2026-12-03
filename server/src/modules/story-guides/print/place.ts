import type { StoryGuideAnchor } from '@bookorbit/types';

import { foldCodePoint, letterEnd, sectionOfLetter, type FoldedSection, type FoldedText, type LetterRange } from './fold';
import { spotHashes } from './hashes';
import type { FoundLandmark, StoryMatch } from './match';
import { EXACT_LANDMARKS, LOST_GAP_LANDMARKS, QUOTE_WORDS, SPOT_LETTERS, SPOT_SEARCH_LETTERS, WINDOW_LETTERS } from './print-rules';
import type { StorySpot } from './spots';

/**
 * How a spot was placed: `exact` by the landmarks around it, `own` by its own hash between them,
 * `late` at the next landmark, or `lost` with text the target does not have.
 */
export type SpotPlacing = 'exact' | 'own' | 'late' | 'lost';

export interface PlacedSpot {
  /** The target letter it stands at: the quote's first one, or the one after the end it marks. */
  at: number;
  how: SpotPlacing;
}

/** The found landmarks either side of a source letter. */
function neighbours(found: readonly FoundLandmark[], letter: number): [FoundLandmark | undefined, FoundLandmark | undefined] {
  let low = 0;
  let high = found.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (found[middle].source <= letter) low = middle + 1;
    else high = middle;
  }
  return [found[low - 1], found[low]];
}

/** Where a spot's hash is found, `shift` letters on, in a range: the place, null for several, undefined for none. */
function onePlace(hash: number | null, shift: number, hashes: Uint32Array, range: LetterRange): number | null | undefined {
  if (hash === null) return undefined;
  let place: number | undefined;
  for (let at = Math.max(0, range.from - shift); at < hashes.length && at + shift <= range.to; at++) {
    if (hashes[at] !== hash) continue;
    if (place !== undefined) return null;
    place = at + shift;
  }
  return place;
}

/**
 * Where a spot is by its own hashes. An end belongs to what comes before it and a quote to what it
 * starts, so that side decides. The other side only helps where little is missing: at the edge of a
 * missing chapter it is the neighbouring chapter's text.
 */
function ownPlace(spot: StorySpot, hashes: Uint32Array, range: LetterRange, otherSide: boolean): number | null {
  const after = () => onePlace(spot.after, 0, hashes, range);
  const before = () => onePlace(spot.before, SPOT_LETTERS, hashes, range);
  const [own, other] = spot.end ? [before, after] : [after, before];
  const place = own();
  if (place !== undefined) return place;
  return (otherSide ? other() : null) ?? null;
}

/** Places spots of a matched source in a target text. */
export class SpotPlacer {
  private hashes: Uint32Array | null = null;

  constructor(
    private readonly match: Pick<StoryMatch, 'found'>,
    private readonly landmarks: number,
    private readonly target: Pick<FoldedText, 'letters' | 'story'>,
  ) {}

  /**
   * Every spot, in the order given, which is reading order. A spot never lands before the one ahead
   * of it, so two lines cannot change places.
   */
  placeAll(spots: readonly StorySpot[]): PlacedSpot[] {
    let reached = 0;
    return spots.map((spot) => {
      const placed = this.place(spot);
      if (placed.how === 'lost') return placed;
      reached = Math.max(reached, placed.at);
      return { at: reached, how: placed.how };
    });
  }

  /**
   * One spot. An end is placed by the letter before it, because what follows a chapter can differ
   * between two copies of it.
   */
  place(spot: StorySpot): PlacedSpot {
    const { letters, story } = this.target;
    const back = spot.end && spot.at > 0 ? 1 : 0;
    const letter = spot.at - back;
    const [left, right] = neighbours(this.match.found, letter);
    if (left && letter < left.source + WINDOW_LETTERS) return { at: left.target + letter - left.source + back, how: 'exact' };
    if (left && right && right.target - left.target === right.source - left.source && right.index - left.index <= EXACT_LANDMARKS) {
      return { at: left.target + letter - left.source + back, how: 'exact' };
    }
    const from = left ? left.target + WINDOW_LETTERS : 0;
    const to = right ? right.target : letters.length;
    const gone = (right?.index ?? this.landmarks) - (left?.index ?? -1) - 1 > LOST_GAP_LANDMARKS;
    if (to >= from && to - from < SPOT_SEARCH_LETTERS) {
      this.hashes ??= spotHashes(letters);
      const own = ownPlace(spot, this.hashes, { from, to }, !gone);
      if (own !== null) return { at: own, how: 'own' };
    }
    if (gone) return { at: to, how: 'lost' };
    if (right) return { at: right.target, how: 'late' };
    // Past the last landmark found: the end of the target's story, unless the landmark itself is past it.
    return { at: Math.max(from, Math.min(letters.length, story.to)), how: 'late' };
  }
}

function isLetter(raw: string, at: number): boolean {
  const codePoint = raw.codePointAt(at);
  return codePoint !== undefined && foldCodePoint(codePoint).length > 0;
}

/** Whether a letter continues the word of the one before it. */
function insideWord(text: FoldedText, section: FoldedSection, letter: number): boolean {
  return letter > section.from && letter < section.to && text.offsets[letter] - text.offsets[letter - 1] <= 1;
}

/** The raw range of the block an offset is in. */
function blockRange(section: FoldedSection, offset: number): [number, number] {
  let low = 0;
  let high = section.blocks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (section.blocks[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  return [section.blocks[low - 1] ?? 0, section.blocks[low] ?? section.raw.length];
}

/**
 * A placed spot as an anchor of the target, with its quote cut from the target's own text, or null
 * when there is no such place in it. Only a late spot can stand inside a word, and moves on to the
 * next one.
 */
export function anchorAt(target: FoldedText, spot: StorySpot, placed: PlacedSpot): StoryGuideAnchor | null {
  if (placed.how === 'lost') return null;
  if (spot.end) {
    const section = placed.at > 0 ? sectionOfLetter(target, placed.at - 1) : null;
    if (!section) return null;
    return placed.at === section.to ? { s: section.s, end: true } : quoteBefore(target, section, placed.at);
  }
  const section = sectionOfLetter(target, placed.at) ?? sectionOfLetter(target, placed.at - 1);
  if (!section) return null;
  let at = placed.at;
  if (placed.how === 'late') while (insideWord(target, section, at)) at++;
  if (at >= section.to) return { s: section.s, end: true };
  return quoteFrom(target, section, at, spot);
}

/** The quote of a spot from a letter on, inside that letter's block. */
function quoteFrom(text: FoldedText, section: FoldedSection, letter: number, spot: StorySpot): StoryGuideAnchor {
  const { raw } = section;
  let start = text.offsets[letter];
  const [blockStart, blockEnd] = blockRange(section, start);
  let last = letter;
  while (last + 1 < section.to && last + 1 < letter + spot.letters && text.offsets[last + 1] < blockEnd) last++;
  let end = letterEnd(text, section, last);
  for (let taken = 0; taken < spot.lead && start > blockStart && !isLetter(raw, start - 1); taken++) start--;
  for (let taken = 0; taken < spot.tail && end < blockEnd && !isLetter(raw, end); taken++) end++;
  return { s: section.s, o: start, q: raw.slice(start, end) };
}

/** The last words before a letter, for an end that falls inside a section of the target. */
function quoteBefore(text: FoldedText, section: FoldedSection, letter: number): StoryGuideAnchor {
  const end = letterEnd(text, section, letter - 1);
  const [blockStart] = blockRange(section, text.offsets[letter - 1]);
  let first = letter - 1;
  for (let words = 1; first > section.from && text.offsets[first - 1] >= blockStart; first--) {
    if (!insideWord(text, section, first) && ++words > QUOTE_WORDS) break;
  }
  const start = text.offsets[first];
  return { s: section.s, o: start, q: section.raw.slice(start, end) };
}
