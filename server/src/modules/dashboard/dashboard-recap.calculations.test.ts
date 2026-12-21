import { beatLine, chapterNumberOf, settledPassage, splitPassage } from './dashboard-recap.calculations';

describe('chapterNumberOf', () => {
  it.each([
    ['11', 11],
    ['Chapter 12', 12],
    ['Kapitel 7', 7],
    ['3. The Long Way', 3],
    ['Chapter 4: Arrival', 4],
    ['XIV', 14],
    ['Chapter IX', 9],
  ])('reads %s', (title, expected) => {
    expect(chapterNumberOf(title)).toBe(expected);
  });

  it.each([[null], [''], ['Tornadoes'], ['Strange Phenomena IV'], ['The Year 1984'], ['I Am Legend'], ['Part of the Plan']])(
    'finds none in %s',
    (title) => {
      expect(chapterNumberOf(title)).toBeNull();
    },
  );
});

describe('settledPassage', () => {
  const sentence = 'One more sentence of the story. ';
  const text = sentence.repeat(400);

  it('gives the same passage a few pages further on', () => {
    const before = settledPassage(text.slice(0, 7_000), 3_000, 12_000);
    const after = settledPassage(text.slice(0, 8_500), 3_000, 12_000);
    expect(after).toBe(before);
    expect(before.endsWith('.')).toBe(true);
    expect(before.length).toBeLessThanOrEqual(6_000);
  });

  it('never runs past what it was given and keeps the end of a long chapter', () => {
    const passage = settledPassage(`${'a'.repeat(20_000)} The end.`, 3_000, 5_000);
    expect(passage.length).toBeLessThanOrEqual(5_000);
    expect(settledPassage('Short.', 3_000, 5_000)).toBe('Short.');
  });
});

describe('splitPassage', () => {
  it('splits a long chapter and leaves a short one whole', () => {
    expect(splitPassage('x'.repeat(9_000), 3, 1_500)).toHaveLength(3);
    expect(splitPassage('x'.repeat(9_000), 3, 1_500).join('')).toHaveLength(9_000);
    expect(splitPassage('x'.repeat(2_000), 3, 1_500)).toHaveLength(1);
  });
});

describe('beatLine', () => {
  it('drops the closing full stop only', () => {
    expect(beatLine(' Harry hears a snake. ')).toBe('Harry hears a snake');
    expect(beatLine('Who opened the chamber?')).toBe('Who opened the chamber?');
  });
});
