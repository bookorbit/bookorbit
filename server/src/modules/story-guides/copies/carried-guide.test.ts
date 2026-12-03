import type { StoryGuideAnchor, StoryGuidePayloadV1 } from '@bookorbit/types';

import { publicDomainGuide } from '../print/public-domain-guide.testing';
import { anchorKey, guideAnchors } from '../print/spots';
import type { StorySection } from '../text/story-sections';
import { carriedGuide, packPlaces, PlaceTranslator, unpackPlaces, type GuidePlaces } from './carried-guide';

const at = (s: number, o: number, q = 'some words here'): StoryGuideAnchor => ({ s, o, q });
const end = (s: number): StoryGuideAnchor => ({ s, end: true });

describe('carriedGuide', () => {
  let guide: StoryGuidePayloadV1;
  const sections = [{ s: 1, title: 'One', chars: 10, h: 'abc', start: 0, end: 10, words: 2 }] as unknown as StorySection[];

  beforeAll(async () => {
    guide = await publicDomainGuide();
  });

  it('is the same guide for the other text, with its sections and no fixes yet', () => {
    const anchors = guideAnchors(guide);
    const { payload, losses } = carriedGuide({ ...guide, fixesRevision: 9 }, anchors, { textKey: 'k', sections });
    expect(payload).toEqual({ ...guide, textKey: 'k', fixesRevision: 0, sections: [{ s: 1, title: 'One', chars: 10, h: 'abc' }] });
    expect(losses).toEqual({ entries: 0, names: 0, lines: 0, ties: 0, summaries: 0 });
  });

  it('leaves out what has no place and remembers where everything went', () => {
    const own = guideAnchors(guide);
    const lost = own.findIndex((anchor) => 'end' in anchor);
    const anchors = own.map((anchor, index) => (index === lost ? null : { ...anchor, s: anchor.s + 1 }));
    const { payload, losses, places } = carriedGuide(guide, anchors, { textKey: 'k', sections });
    expect(losses.summaries).toBe(1);
    expect(payload.summaries).toHaveLength(guide.summaries.length - 1);
    expect(guideAnchors(payload).map(anchorKey)).toEqual(anchors.flatMap((anchor) => (anchor ? [anchorKey(anchor)] : [])));
    expect(places.places[lost]).toEqual([own[lost], null]);
    expect(unpackPlaces(packPlaces(places))).toEqual(places);
    expect(places.copySections).toEqual([1]);
  });

  it('refuses places that are not one for each of the guide', () => {
    expect(() => carriedGuide(guide, [], { textKey: 'k', sections })).toThrow(/places/);
  });
});

describe('PlaceTranslator', () => {
  // Chapters 2, 3 and 4 of the source are 5, 6 and 7 of the copy, whose 6 lacks a piece.
  const places: GuidePlaces = {
    places: [
      [at(2, 10), at(5, 12)],
      [end(2), end(5)],
      [at(3, 40), null],
      [at(3, 80), at(6, 44)],
      [end(3), end(6)],
      [at(4, 5), at(7, 5)],
      [end(4), end(7)],
    ],
    sourceSections: [2, 3, 4],
    copySections: [5, 6, 7],
  };
  const toCopy = new PlaceTranslator(places, 'to-copy');
  const toSource = new PlaceTranslator(places, 'to-source');

  it('gives the same place in both directions', () => {
    expect(toCopy.anchor(at(3, 80))).toEqual(at(6, 44));
    expect(toSource.anchor(at(6, 44))).toEqual(at(3, 80));
    expect(toSource.anchor(end(7))).toEqual(end(4));
  });

  it('gives the next place when the guide has none there, and none past the last', () => {
    expect(toCopy.anchor(at(3, 40))).toEqual(at(6, 44));
    expect(toCopy.anchor(at(3, 81))).toEqual(end(6));
    expect(toCopy.anchor(at(2, 1))).toEqual(at(5, 12));
    expect(toCopy.anchor(at(9, 0))).toBeNull();
  });

  it('gives the last of several places that became one', () => {
    const one = new PlaceTranslator(
      {
        ...places,
        places: [
          [at(2, 10), end(5)],
          [end(2), end(5)],
        ],
      },
      'to-source',
    );
    expect(one.anchor(end(5))).toEqual(end(2));
  });

  it('takes the place a change holds from to the section after the same end', () => {
    expect(toCopy.position({ s: 3, o: 0 })).toEqual({ s: 6, o: 0 });
    expect(toSource.position({ s: 6, o: 0 })).toEqual({ s: 3, o: 0 });
    expect(toCopy.position({ s: 2, o: 0 })).toEqual({ s: 5, o: 0 });
    // Back matter after the last story section: still after everything.
    expect(toCopy.position({ s: 5, o: 0 }).s).toBeGreaterThan(7);
  });

  it('never gives an earlier place for a later one', () => {
    const inputs = [at(1, 0), at(2, 10), at(2, 11), end(2), at(3, 40), at(3, 80), end(3), at(4, 5), end(4)];
    const rank = (anchor: StoryGuideAnchor | null) => (anchor ? anchor.s * 1e6 + ('end' in anchor ? 9e5 : anchor.o) : Infinity);
    const outputs = inputs.map((anchor) => rank(toCopy.anchor(anchor)));
    expect([...outputs].sort((a, b) => a - b)).toEqual(outputs);
  });
});
