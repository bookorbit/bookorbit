import type { StoryGuideAnchor } from '@bookorbit/types';

import type { BookText } from '../text/book-text.types';
import type { StorySection } from '../text/story-sections';
import { withoutEarlyLines, type LinesChecked } from './early-names';
import { foldText, type FoldedText } from './fold';
import { mapGuideBody, type GuideBody, type GuideLosses } from './guide-body';
import { sketchOf } from './hashes';
import { landmarksOf, type StoryLandmark } from './landmarks';
import { judgeMatch, matchLandmarks, type StoryMatch, type StoryMatchReason, type StoryMatchVerdict } from './match';
import { anchorAt, SpotPlacer, type SpotPlacing } from './place';
import { anchorKey, spotsOf, type StorySpot } from './spots';

/** A story section as a print remembers it, to say which chapters a copy lacks. */
export interface PrintSection {
  s: number;
  title: string | null;
  /** Its letters in the whole text. */
  from: number;
  to: number;
}

/** What a guide needs to be matched with and placed in another copy, with no words of the book. */
export interface StoryPrint {
  letters: number;
  sketch: number[];
  landmarks: StoryLandmark[];
  /** One for each of `guideAnchors(guide)`, in that order. */
  spots: StorySpot[];
  sections: PrintSection[];
}

/** How a guide's source fits a text. */
export interface StoryFit extends Omit<StoryMatch, 'found'> {
  verdict: StoryMatchVerdict;
  reason: StoryMatchReason | null;
  /** The target's anchor for each spot, null where it has no place; null as a whole when refused. */
  anchors: (StoryGuideAnchor | null)[] | null;
  placed: Record<SpotPlacing, number>;
}

export function foldBook(book: BookText, sections: readonly StorySection[]): FoldedText {
  return foldText(book.sections, sections);
}

export function printOf(text: FoldedText, sections: readonly StorySection[], anchors: readonly StoryGuideAnchor[]): StoryPrint {
  const folded = new Map(text.sections.map((section) => [section.s, section]));
  return {
    letters: text.letters.length,
    sketch: sketchOf(text.letters),
    landmarks: landmarksOf(text),
    spots: spotsOf(text, anchors),
    sections: sections.map((section) => {
      const { from, to } = folded.get(section.s)!;
      return { s: section.s, title: section.title, from, to };
    }),
  };
}

/** Matches a source with a text and, unless it is another book, places every spot in it. */
export function fitPrint(source: Pick<StoryPrint, 'landmarks' | 'spots'>, text: FoldedText): StoryFit {
  const { found, ...match } = matchLandmarks(source.landmarks, text);
  const judged = judgeMatch(match, source.landmarks.length);
  const placed: Record<SpotPlacing, number> = { exact: 0, own: 0, late: 0, lost: 0 };
  if (judged.verdict === 'refuse') return { ...match, ...judged, anchors: null, placed };
  const places = new SpotPlacer({ found }, source.landmarks.length, text).placeAll(source.spots);
  const anchors = places.map((place, index) => {
    const anchor = anchorAt(text, source.spots[index], place);
    placed[anchor ? place.how : 'lost']++;
    return anchor;
  });
  return { ...match, ...judged, anchors, placed };
}

const MISSING_TITLES = 20;

/** The titles of the source's chapters that lie mostly in the part a copy does not have. */
export function missingChapters(fit: Pick<StoryFit, 'gapRange' | 'reason'>, sections: readonly PrintSection[]): string[] | null {
  const range = fit.gapRange;
  if (fit.reason !== 'gap' || !range) return null;
  return sections
    .filter((section) => mostlyIn(section, range))
    .flatMap((section) => (section.title ? [section.title.slice(0, 200)] : []))
    .slice(0, MISSING_TITLES);
}

/** Every chapter of a guide's source, with its part of the text and whether it is in the target. */
export function chaptersHere(
  fit: Pick<StoryFit, 'gapRange' | 'reason'>,
  sections: readonly PrintSection[],
): { share: number; here: boolean }[] | undefined {
  const range = fit.gapRange;
  if (fit.reason !== 'gap' || !range) return undefined;
  const total = sections.reduce((sum, section) => sum + section.to - section.from, 0);
  return sections.map((section) => ({ share: Number(((section.to - section.from) / total).toFixed(4)), here: !mostlyIn(section, range) }));
}

function mostlyIn(section: PrintSection, range: { from: number; to: number }): boolean {
  return Math.min(section.to, range.to) - Math.max(section.from, range.from) > (section.to - section.from) / 2;
}

/** A guide from a file, whose places are numbers of its spots, written for a text. */
export interface PlacedGuide {
  fit: Omit<StoryFit, 'anchors'>;
  /** Where each spot went, null without a place. Null as a whole, as the guide is, when the text is another book. */
  anchors: (StoryGuideAnchor | null)[] | null;
  body: GuideBody<StoryGuideAnchor> | null;
  /** Without the lines that would name somebody too early there; null when there are none. */
  safe: GuideBody<StoryGuideAnchor> | null;
  losses: GuideLosses | null;
  checked: LinesChecked | null;
}

/** Places a guide from a file in a text and looks for lines that would name somebody too early there. */
export function placeGuide(source: Pick<StoryPrint, 'landmarks' | 'spots'>, guide: GuideBody<number>, text: FoldedText): PlacedGuide {
  const { anchors, ...fit } = fitPrint(source, text);
  if (!anchors) return { fit, anchors: null, body: null, safe: null, losses: null, checked: null };
  const placed = mapGuideBody(
    guide,
    (spot) => anchors[spot] ?? null,
    (a, b) => anchorKey(a) === anchorKey(b),
  );
  const { body, checked } = withoutEarlyLines(placed.body, text.sections);
  return { fit, anchors, body: placed.body, safe: checked.early > 0 ? body : null, losses: placed.losses, checked };
}
