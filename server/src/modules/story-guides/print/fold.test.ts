import { foldText, letterAt, letterEnd } from './fold';

const fold = (...texts: string[]) =>
  foldText(
    texts.map((text, index) => ({ index, text, blocks: [0] })),
    texts.map((text, s) => ({ s, start: 0, end: text.length })),
  );
const folded = (text: string) => String.fromCharCode(...fold(text).letters);

describe('foldText', () => {
  it.each([
    ['spaces, quotes and dashes', '“It’s late,” she said\u2014and left.', 'itslateshesaidandleft'],
    ['accents, composed or not', 'Café café NAÏVE', 'cafecafenaive'],
    ['ligatures', 'ﬁrst oﬃce', 'firstoffice'],
    ['soft hyphens and zero width spaces', 'extra­ordinary​﻿', 'extraordinary'],
    ['a drop cap set apart', 'D ear Sir', 'dearsir'],
    ['words glued at a line break', 'hallsit', 'hallsit'],
    ['a word split by a hyphen', 'to-morrow', 'tomorrow'],
    ['digits and fractions', 'No. 221½', 'no22112'],
    ['full width letters', 'ＡＢＣ', 'abc'],
    ['Greek, whatever its sigma', 'ΣΟΦΟΣ', 'σοφοσ'],
    ['Cyrillic with a mark', 'Ёлка', 'елка'],
    ['symbols', '™ ★ 🚀 § &', ''],
  ])('folds %s', (_, text, letters) => {
    expect(folded(text)).toBe(letters);
  });

  it('knows where every letter came from', () => {
    const text = fold('A', '“ﬁne” 𝐀b');
    expect(text.sections.map(({ s, from, to }) => [s, from, to])).toEqual([
      [0, 0, 1],
      [1, 1, 7],
    ]);
    expect([...text.offsets]).toEqual([0, 1, 1, 2, 3, 6, 8]);
    const section = text.sections[1];
    expect(letterAt(text, section, 0)).toBe(1);
    expect(letterAt(text, section, 2)).toBe(3);
    expect(letterAt(text, section, 99)).toBe(7);
    expect(letterEnd(text, section, 5)).toBe(8);
  });

  it('takes a story from its first section to its last, across what lies between', () => {
    const sections = ['Cover', 'One *** two', 'Map', 'Three four'].map((text, index) => ({ index, text, blocks: [0] }));
    const text = foldText(sections, [
      { s: 1, start: 3, end: 11 },
      { s: 3, start: 0, end: 5 },
    ]);
    expect(String.fromCharCode(...text.letters.slice(text.story.from, text.story.to))).toBe('twomapthree');
    expect(foldText(sections, []).story).toEqual({ from: 0, to: 0 });
    expect(foldText([], []).letters).toHaveLength(0);
  });
});
