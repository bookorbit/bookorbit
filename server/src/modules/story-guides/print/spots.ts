import type { StoryGuideAnchor, StoryGuideEntity, StoryGuideJoin, StoryGuidePayloadV1 } from '@bookorbit/types';

import { letterAt, letterEnd, type FoldedSection, type FoldedText } from './fold';
import { spotHash } from './hashes';
import { SPOT_LETTERS } from './print-rules';

/** Characters around a quote's letters that a spot can remember, such as a closing quotation mark. */
export const SPOT_LEAD_MAX = 7;
export const SPOT_TAIL_MAX = 15;

/** An anchor of a guide as a place in its book's letters, with no words of the book. */
export interface StorySpot {
  /** The first letter of the quote, or the letter after a section's last one. */
  at: number;
  /** How many letters the quote has; 0 for the end of a section. */
  letters: number;
  /** The hash of the letters from `at` on and of those before it; null too close to the text's edge. */
  after: number | null;
  before: number | null;
  /** The anchor is the end of a section. */
  end: boolean;
  /** Characters of the quote before its first and after its last letter. */
  lead: number;
  tail: number;
}

type Entry = StoryGuideEntity | StoryGuideJoin;
type GuideBody = Pick<StoryGuidePayloadV1, 'entities' | 'ties' | 'summaries'>;

/** One key for one place: anchors of one text with the same key have the same quote. */
export function anchorKey(anchor: StoryGuideAnchor): string {
  return 'end' in anchor ? `${anchor.s}:end` : `${anchor.s}:${anchor.o}:${anchor.q.length}`;
}

/** Reading order; the end of a section comes after everything in it. */
export function compareAnchors(a: StoryGuideAnchor, b: StoryGuideAnchor): number {
  if (a.s !== b.s) return a.s - b.s;
  if ('end' in a || 'end' in b) return Number('end' in a) - Number('end' in b);
  return a.o - b.o || a.q.length - b.q.length;
}

function visitEntry(entry: Entry, visit: (anchor: StoryGuideAnchor) => void): void {
  for (const name of entry.names) visit(name.at);
  for (const line of entry.lines) visit(line.through);
  for (const line of entry.profiles ?? []) visit(line.through);
}

/**
 * Every different anchor of a guide in reading order. The order depends on the payload alone, so a
 * list of spots made from it needs no other link back to the guide than its place in the list.
 */
export function guideAnchors(guide: GuideBody): StoryGuideAnchor[] {
  const anchors = new Map<string, StoryGuideAnchor>();
  const visit = (anchor: StoryGuideAnchor) => {
    const key = anchorKey(anchor);
    if (!anchors.has(key)) anchors.set(key, anchor);
  };
  for (const entity of guide.entities) {
    visitEntry(entity, visit);
    for (const join of entity.joins) {
      visit(join.at);
      visitEntry(join, visit);
    }
  }
  for (const tie of guide.ties) {
    visit(tie.at);
    tie.quotes.forEach(visit);
  }
  for (const summary of guide.summaries ?? []) visit(summary.through);
  return [...anchors.values()].sort(compareAnchors);
}

/**
 * The spots of anchors in their own text, one each and in the same order. None stands before the one
 * ahead of it, even when a quote has moved since the guide was built.
 */
export function spotsOf(text: FoldedText, anchors: readonly StoryGuideAnchor[]): StorySpot[] {
  const bySection = new Map(text.sections.map((section) => [section.s, section]));
  let reached = 0;
  return anchors.map((anchor) => {
    const section = bySection.get(anchor.s);
    if (!section) throw new Error(`the guide names section ${anchor.s}, which the text does not have`);
    const spot = spotOf(text, section, anchor);
    if (spot.at < reached)
      return { ...spot, ...hashesAt(text.letters, reached), at: reached, letters: Math.min(spot.letters, text.letters.length - reached) };
    reached = spot.at;
    return spot;
  });
}

/** Where a quote stands now: at its offset, or the nearest place to it, as when the reading rules changed since. */
function quoteOffset(raw: string, o: number, q: string): number {
  if (raw.startsWith(q, o)) return o;
  const after = raw.indexOf(q, o);
  const before = raw.lastIndexOf(q, o);
  if (after < 0 && before < 0) return o;
  if (after < 0) return before;
  return before >= 0 && o - before < after - o ? before : after;
}

function spotOf(text: FoldedText, section: FoldedSection, anchor: StoryGuideAnchor): StorySpot {
  if ('end' in anchor) return { ...hashesAt(text.letters, section.to), at: section.to, letters: 0, end: true, lead: 0, tail: 0 };
  const offset = quoteOffset(section.raw, anchor.o, anchor.q);
  const end = offset + anchor.q.length;
  const at = letterAt(text, section, offset);
  const stop = letterAt(text, section, end);
  const letters = Math.max(0, stop - at);
  const first = letters > 0 ? text.offsets[at] : offset;
  const lastEnd = letters > 0 ? letterEnd(text, section, stop - 1) : end;
  return {
    ...hashesAt(text.letters, at),
    at,
    letters,
    end: false,
    lead: Math.min(SPOT_LEAD_MAX, Math.max(0, first - offset)),
    tail: Math.min(SPOT_TAIL_MAX, Math.max(0, end - lastEnd)),
  };
}

function hashesAt(letters: Uint16Array, at: number): Pick<StorySpot, 'after' | 'before'> {
  return {
    after: at + SPOT_LETTERS <= letters.length ? spotHash(letters, at) : null,
    before: at >= SPOT_LETTERS ? spotHash(letters, at - SPOT_LETTERS) : null,
  };
}
