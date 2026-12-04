import { gunzipSync, gzipSync } from 'zlib';
import type { StoryGuideAnchor, StoryGuideFixPosition, StoryGuidePayloadV1 } from '@bookorbit/types';

import { guideBody, mapGuideBody, type GuideLosses } from '../print/guide-body';
import { anchorKey, compareAnchors, guideAnchors } from '../print/spots';
import type { StorySection } from '../text/story-sections';

/** How a guide's places and the story sections of its two texts correspond. */
export interface GuidePlaces {
  /** Each place of the guide and where it went, null where it has none, in reading order. */
  places: readonly (readonly [StoryGuideAnchor, StoryGuideAnchor | null])[];
  sourceSections: readonly number[];
  copySections: readonly number[];
}

/** The text a guide is written for. */
export interface GuideTarget {
  textKey: string;
  sections: readonly StorySection[];
}

/**
 * A guide written for another text: the same content with every place given anew, as an ordinary
 * guide of that text. `anchors` has one for each of `guideAnchors(guide)`, in that order.
 */
export function carriedGuide(
  guide: StoryGuidePayloadV1,
  anchors: readonly (StoryGuideAnchor | null)[],
  target: GuideTarget,
): { payload: StoryGuidePayloadV1; losses: GuideLosses; places: GuidePlaces } {
  const own = guideAnchors(guide);
  if (own.length !== anchors.length) throw new Error(`the guide has ${own.length} places and ${anchors.length} were given`);
  const placed = new Map(own.map((anchor, index) => [anchorKey(anchor), anchors[index]]));
  const { body, losses } = mapGuideBody(
    guideBody(guide),
    (anchor) => placed.get(anchorKey(anchor)) ?? null,
    (a, b) => anchorKey(a) === anchorKey(b),
  );
  const payload: StoryGuidePayloadV1 = {
    format: 1,
    textKey: target.textKey,
    pipeline: guide.pipeline,
    builtAt: guide.builtAt,
    language: guide.language,
    models: guide.models,
    coverage: guide.coverage,
    fixesRevision: 0,
    sections: target.sections.map(({ s, title, chars, h }) => ({ s, title, chars, h })),
    ...body,
  };
  return {
    payload,
    losses,
    places: {
      places: own.map((anchor, index) => [anchor, anchors[index]]),
      sourceSections: guide.sections.map((section) => section.s),
      copySections: target.sections.map((section) => section.s),
    },
  };
}

export function packPlaces(places: GuidePlaces): Buffer {
  return gzipSync(JSON.stringify(places));
}

export function unpackPlaces(packed: Buffer): GuidePlaces {
  return JSON.parse(gunzipSync(packed).toString('utf8')) as GuidePlaces;
}

/** Takes places of one text to those of the other, by the places a guide has in both. */
export class PlaceTranslator {
  private readonly pairs: { from: StoryGuideAnchor; to: StoryGuideAnchor }[];
  private readonly fromSections: readonly number[];
  private readonly toSections: readonly number[];

  constructor(places: GuidePlaces, direction: 'to-copy' | 'to-source') {
    const toCopy = direction === 'to-copy';
    this.fromSections = toCopy ? places.sourceSections : places.copySections;
    this.toSections = toCopy ? places.copySections : places.sourceSections;
    this.pairs = places.places
      .flatMap(([source, copy]) => (copy ? [toCopy ? { from: source, to: copy } : { from: copy, to: source }] : []))
      .sort((a, b) => compareAnchors(a.from, b.from));
  }

  /**
   * The same place when the guide has it in both texts, the last of several that became one; else
   * the next one it has, so nothing shows early. Null past the last.
   */
  anchor(anchor: StoryGuideAnchor): StoryGuideAnchor | null {
    const key = anchorKey(anchor);
    let same: StoryGuideAnchor | null = null;
    let next: StoryGuideAnchor | null = null;
    for (const pair of this.pairs) {
      if (anchorKey(pair.from) === key) same = pair.to;
      else if (!next && compareAnchors(pair.from, anchor) > 0) next = pair.to;
    }
    return same ?? next;
  }

  /**
   * Where a change holds from. It shows from the end of the story section before that place, so that
   * end is what is taken over, and the section after the place it went to is the answer.
   */
  position(position: StoryGuideFixPosition): StoryGuideFixPosition {
    const before = this.fromSections.filter((s) => s < position.s).at(-1);
    if (before === undefined) return { s: this.toSections[0] ?? 0, o: 0 };
    const end = this.anchor({ s: before, end: true });
    const after = end ? end.s : (this.toSections.at(-1) ?? 0);
    return { s: this.toSections.find((s) => s > after) ?? after + 1, o: 0 };
  }
}
