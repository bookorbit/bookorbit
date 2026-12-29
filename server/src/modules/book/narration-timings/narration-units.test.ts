import type { AlignmentChapter } from '../../read-aloud-alignment/alignment-timeline';
import { narrationSpans, textRanges, unitsInTimeOrder } from './narration-units';

const chapter = (units: Array<[audio: number, begin: number, duration: number]>, overrides: Partial<AlignmentChapter> = {}): AlignmentChapter => ({
  href: 'one.xhtml',
  chapterIndex: 0,
  textHash: 'hash',
  starts: units.map((_, index) => index * 10),
  audio: units.map(([audio]) => audio),
  begins: units.map(([, begin]) => begin),
  durations: units.map(([, , duration]) => duration),
  ...overrides,
});
const place = (sectionIndex: number | null, sameText = true) => ({ sectionIndex, sameText });

describe('unitsInTimeOrder', () => {
  it("puts units on the book's clock in the order they are heard", () => {
    const outOfOrder = chapter([
      [0, 5000, 1000],
      [1, 0, 500],
      [0, 2000, 3000],
    ]);
    expect(unitsInTimeOrder(outOfOrder, [0, 60_000])).toEqual([
      { index: 2, startMs: 2000, endMs: 5000 },
      { index: 0, startMs: 5000, endMs: 6000 },
      { index: 1, startMs: 60_000, endMs: 60_500 },
    ]);
  });

  it('leaves out audio the book no longer plays', () => {
    const units = unitsInTimeOrder(
      chapter([
        [0, 0, 1000],
        [1, 0, 1000],
      ]),
      [null, 1000],
    );
    expect(units).toEqual([{ index: 1, startMs: 1000, endMs: 2000 }]);
  });
});

describe('narrationSpans', () => {
  it('gives a chapter that another interrupts a span for each part', () => {
    const chapters = [
      chapter([
        [0, 0, 1000],
        [0, 1000, 1000],
        [0, 9000, 1000],
      ]),
      chapter([[0, 3000, 5000]]),
    ];
    expect(narrationSpans(chapters, [place(4), place(7, false)], [0])).toEqual([
      { sectionIndex: 4, startMs: 0, endMs: 2000, hasText: true },
      { sectionIndex: 7, startMs: 3000, endMs: 8000, hasText: false },
      { sectionIndex: 4, startMs: 9000, endMs: 10_000, hasText: true },
    ]);
  });

  it('leaves out a chapter this EPUB does not have', () => {
    const chapters = [chapter([[0, 0, 1000]]), chapter([[0, 1000, 1000]])];
    expect(narrationSpans(chapters, [place(null, false), place(2)], [0])).toMatchObject([{ sectionIndex: 2 }]);
  });
});

describe('textRanges', () => {
  it('uses the saved ends', () => {
    expect(textRanges(chapter([[0, 0, 1]], { starts: [5], ends: [9] }))).toEqual([{ start: 5, end: 9 }]);
  });

  it('takes the next start in the text when none were saved, whatever order the units are spoken in', () => {
    expect(textRanges(chapter([], { starts: [20, 0, 10] }))).toEqual([
      { start: 20, end: Infinity },
      { start: 0, end: 10 },
      { start: 10, end: 20 },
    ]);
  });
});
