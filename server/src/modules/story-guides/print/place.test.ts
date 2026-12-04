import type { StoryGuideAnchor } from '@bookorbit/types';

import { foldText, type FoldedText } from './fold';
import { landmarksOf } from './landmarks';
import { matchLandmarks } from './match';
import { anchorAt, SpotPlacer } from './place';
import { anchorsOf, madeUpWords, seeded, textOf, type MadeUpSection } from './print.testing';
import { QUOTE_WORDS } from './print-rules';
import { spotsOf } from './spots';

// Whole paragraphs, so the same words make the same blocks wherever the sections are cut.
const story = Array.from({ length: 8 }, (_, index) => madeUpWords(2520, 50 + index));
const source = textOf(story.map((words) => ({ words })));
const anchors = anchorsOf(source);
const spots = spotsOf(source, anchors);
const landmarks = landmarksOf(source);

function carry(target: FoldedText, from = { landmarks, spots }) {
  const placer = new SpotPlacer(matchLandmarks(from.landmarks, target), from.landmarks.length, target);
  const placed = placer.placeAll(from.spots);
  return { placed, anchors: placed.map((place, index) => anchorAt(target, from.spots[index], place)) };
}

const letters = (text: string) => String.fromCharCode(...foldText([{ index: 0, text, blocks: [0] }], []).letters);
const quoteOf = (anchor: StoryGuideAnchor | null) => (anchor && 'q' in anchor ? anchor.q : null);
/** Where an anchor stands among the target's letters: what a reader must have reached. */
function reached(target: FoldedText, anchor: StoryGuideAnchor): number {
  const section = target.sections.find((item) => item.s === anchor.s)!;
  if ('end' in anchor) return section.to;
  let at = section.from;
  while (at < section.to && target.offsets[at] < anchor.o + anchor.q.length) at++;
  return at;
}

describe('placing spots', () => {
  it('puts a guide back on its own text unchanged, anchor for anchor', () => {
    const { placed, anchors: back } = carry(source);
    expect(placed.every((place) => place.how === 'exact')).toBe(true);
    expect(back).toEqual(anchors);
  });

  it('keeps the characters around a quote, and takes no letter for one', () => {
    const raw = source.sections[2].raw;
    const word = raw.indexOf('.”“') + 1;
    const around: StoryGuideAnchor[] = [
      { s: 2, o: 0, q: raw.slice(0, 12) },
      { s: 2, o: raw.lastIndexOf(' ', word) + 1, q: raw.slice(raw.lastIndexOf(' ', word) + 1, word + 1) },
    ];
    expect(around[0].s === 2 && quoteOf(around[0])).toMatch(/^“/);
    expect(quoteOf(around[1])).toMatch(/\.”$/);
    expect(carry(source, { landmarks, spots: spotsOf(source, around) }).anchors).toEqual(around);
  });

  it('finds every spot in other sections, and keeps ends where the target ends nothing', () => {
    const words = story.flat();
    const target = textOf([{ words: madeUpWords(200, 1), matter: true }, { words: words.slice(0, 6000) }, { words: words.slice(6000) }]);
    const { placed, anchors: moved } = carry(target);
    expect(placed.every((place) => place.how === 'exact')).toBe(true);
    anchors.forEach((anchor, index) => {
      const there = moved[index]!;
      if (!('end' in anchor)) return expect(letters(quoteOf(there)!)).toBe(letters(quoteOf(anchor)!));
      // Every letter before the end, and no letter after it.
      expect(reached(target, there)).toBe(spots[index].at + target.sections[0].to);
      if (!('end' in there)) expect(there.q.split(/\s+/).length).toBeLessThanOrEqual(QUOTE_WORDS);
    });
    expect(moved[moved.length - 1]).toEqual({ s: 2, end: true });
    expect(moved.filter((anchor) => anchor && 'end' in anchor)).toHaveLength(1);
  });

  it('makes a place in the middle of a section the end of one, when the target ends a section there', () => {
    const whole = textOf([{ words: story.flat() }]);
    const last = story[0][story[0].length - 1];
    const at = source.sections[0].to;
    const offset = whole.offsets[at - 1] + 1;
    const anchor: StoryGuideAnchor = { s: 0, o: offset - last.length, q: whole.sections[0].raw.slice(offset - last.length, offset) };
    const spot = spotsOf(whole, [anchor]);
    const moved = carry(source, { landmarks: landmarksOf(whole), spots: spot }).anchors[0]!;
    expect(reached(source, moved)).toBe(at);
  });

  it('never places early, whatever was changed, and never out of order', () => {
    const random = seeded(77);
    const spare = madeUpWords(5000, 900);
    let exact = 0;
    let total = 0;
    for (const changed of [0.01, 0.03, 0.06]) {
      // Each target word remembers the source word it stands for, so the right place is known.
      let count = 0;
      const truth: number[] = [];
      const target = textOf(
        story.map((words): MadeUpSection => {
          const out: string[] = [];
          for (const word of words) {
            const roll = random();
            truth.push(count);
            if (roll < changed / 3) continue;
            if (roll < (2 * changed) / 3) out.push(spare[Math.floor(random() * spare.length)]);
            else out.push(word);
            count++;
            if (roll > 1 - changed / 3) {
              out.push(spare[Math.floor(random() * spare.length)]);
              count++;
            }
          }
          return { words: out };
        }),
      );
      const wordStarts: number[] = [];
      for (const section of target.sections) {
        for (const match of section.raw.matchAll(/\p{L}+/gu)) {
          let at = section.from;
          while (target.offsets[at] < match.index) at++;
          wordStarts.push(at);
        }
      }
      const { placed, anchors: moved } = carry(target);
      let word = 0;
      let last = 0;
      const sourceWords = new Map<string, number>();
      for (const section of source.sections)
        for (const match of section.raw.matchAll(/\p{L}+/gu)) sourceWords.set(`${section.s}:${match.index}`, word++);
      anchors.forEach((anchor, index) => {
        total++;
        expect(placed[index].how).not.toBe('lost');
        expect(placed[index].at).toBeGreaterThanOrEqual(last);
        last = placed[index].at;
        expect(moved[index]).not.toBeNull();
        if ('end' in anchor) return;
        const right = wordStarts[truth[sourceWords.get(`${anchor.s}:${anchor.o}`)!]] ?? target.letters.length;
        if (placed[index].how !== 'late') exact++;
        expect(placed[index].at).toBeGreaterThanOrEqual(right - 12);
      });
    }
    expect(exact / total).toBeGreaterThan(0.75);
  }, 60_000);

  it('drops what belongs to a missing chapter and keeps the rest exactly', () => {
    const target = textOf(story.filter((_, index) => index !== 3).map((words) => ({ words })));
    const { anchors: moved } = carry(target);
    anchors.forEach((anchor, index) => {
      const there = moved[index];
      if (anchor.s === 3) return expect(there).toBeNull();
      if ('end' in anchor) return expect(there).toEqual({ s: anchor.s < 3 ? anchor.s : anchor.s - 1, end: true });
      expect(there).toEqual({ ...anchor, s: anchor.s < 3 ? anchor.s : anchor.s - 1 });
    });
  });

  it('moves a spot in a rewritten passage to the next place that is certain, at the start of a word', () => {
    const rewritten = madeUpWords(150, 999);
    const target = textOf(
      story.map((words, index) => ({ words: index === 5 ? [...words.slice(0, 1000), ...rewritten, ...words.slice(1150)] : words })),
    );
    const { placed, anchors: moved } = carry(target);
    const late = placed.flatMap((place, index) => (place.how === 'late' ? [index] : []));
    expect(late.length).toBeGreaterThan(0);
    for (const index of late) {
      const anchor = moved[index]!;
      expect('q' in anchor && target.sections[anchor.s].raw.slice(anchor.o - 1, anchor.o)).toMatch(/^[ “]?$/);
    }
  });

  it('says nothing about a text with nothing in it', () => {
    const nothing = textOf([]);
    expect(carry(nothing).anchors.every((anchor) => anchor === null)).toBe(true);
  });
});

describe('spotsOf', () => {
  it('refuses a guide that names a section the text does not have', () => {
    expect(() => spotsOf(source, [{ s: 99, end: true }])).toThrow('section 99');
  });

  it('has no hash where the text is too short for one', () => {
    const [first, last] = spotsOf(source, [
      { s: 0, o: 1, q: source.sections[0].raw.slice(1, 5) },
      { s: 7, end: true },
    ]);
    expect(first.before).toBeNull();
    expect(first.after).not.toBeNull();
    expect(last.after).toBeNull();
    expect(last.before).not.toBeNull();
  });
});
