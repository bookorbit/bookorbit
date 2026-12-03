import { landmarksOf } from './landmarks';
import { askGap, judgeMatch, matchLandmarks } from './match';
import { LANDMARK_STEP, MIN_LANDMARKS, STRETCH_LANDMARKS, WINDOW_LETTERS } from './print-rules';
import { madeUpWords, textOf } from './print.testing';

const chapters = (seed: number, count = 10, words = 2000) => Array.from({ length: count }, (_, index) => madeUpWords(words, seed * 100 + index));
const story = chapters(1);
const source = textOf(story.map((words) => ({ words })));
const landmarks = landmarksOf(source);
const matched = (target: ReturnType<typeof textOf>) => {
  const match = matchLandmarks(landmarks, target);
  return { ...match, ...judgeMatch(match, landmarks.length) };
};

describe('landmarksOf', () => {
  it('holds the whole story, from its first letter to its last', () => {
    expect(landmarks[0].at).toBe(source.story.from);
    expect(landmarks[landmarks.length - 1].at).toBe(source.story.to - WINDOW_LETTERS);
    for (let i = 1; i < landmarks.length; i++) {
      expect(landmarks[i].at - landmarks[i - 1].at).toBeGreaterThan(0);
      expect(landmarks[i].at - landmarks[i - 1].at).toBeLessThanOrEqual(LANDMARK_STEP * 1.6);
    }
    expect(new Set(landmarks.map((landmark) => landmark.hash)).size).toBe(landmarks.length);
  });

  it('leaves out matter before and after the story', () => {
    const text = textOf([{ words: madeUpWords(500, 7), matter: true }, { words: story[0] }, { words: madeUpWords(500, 8), matter: true }]);
    const marks = landmarksOf(text);
    expect(marks[0].at).toBe(text.sections[0].to);
    expect(marks[marks.length - 1].at + WINDOW_LETTERS).toBe(text.sections[1].to);
  });

  it('skips a refrain, which is found more than once', () => {
    const refrain = madeUpWords(150, 9);
    const text = textOf([{ words: [...story[0], ...refrain, ...story[1], ...refrain, ...story[2]] }]);
    const marks = landmarksOf(text);
    const at = text.sections[0].raw.length;
    expect(at).toBeGreaterThan(0);
    expect(new Set(marks.map((mark) => mark.hash)).size).toBe(marks.length);
    expect(matchLandmarks(marks, text).found).toHaveLength(marks.length);
  });

  it('has none in a text too short for one', () => {
    expect(landmarksOf(textOf([{ words: ['tiny'] }]))).toEqual([]);
    expect(landmarksOf(textOf([]))).toEqual([]);
  });
});

describe('matchLandmarks and judgeMatch', () => {
  it('accepts the same words cut into other sections, with other matter around them', () => {
    const words = story.flat();
    const target = textOf([{ words: madeUpWords(300, 5), matter: true }, { words: words.slice(0, 7123) }, { words: words.slice(7123) }]);
    const match = matched(target);
    expect(match).toMatchObject({ located: 1, covers: 1, gap: 0, gapRange: null, verdict: 'accept', reason: null });
    expect(match.found).toHaveLength(landmarks.length);
  });

  it('refuses another book, and a book with only an excerpt of this one', () => {
    expect(matched(textOf(chapters(2).map((words) => ({ words }))))).toMatchObject({ located: 0, verdict: 'refuse', reason: 'no-match' });
    expect(matched(textOf([...chapters(3), story[0].slice(0, 1500)].map((words) => ({ words }))))).toMatchObject({
      verdict: 'refuse',
      reason: 'no-match',
    });
  });

  it('asks when a chapter is missing, and says which letters of the source those are', () => {
    const match = matched(textOf(story.filter((_, index) => index !== 4).map((words) => ({ words }))));
    expect(match).toMatchObject({ verdict: 'ask', reason: 'gap' });
    const chapter = source.sections[4];
    expect(Math.abs(match.gapRange!.from - chapter.from)).toBeLessThan(LANDMARK_STEP * STRETCH_LANDMARKS);
    expect(Math.abs(match.gapRange!.to - chapter.to)).toBeLessThan(LANDMARK_STEP * STRETCH_LANDMARKS);
  });

  it('refuses a copy without the ending, so an ending never shows on a copy that lacks it', () => {
    expect(matched(textOf(story.slice(0, 8).map((words) => ({ words }))))).toMatchObject({ verdict: 'refuse', reason: 'no-match' });
  });

  it('refuses a box set, where the book is only a part of the story', () => {
    const match = matched(textOf([...chapters(4), ...story, ...chapters(5)].map((words) => ({ words }))));
    expect(match).toMatchObject({ located: 1, verdict: 'refuse', reason: 'box-set' });
  });

  it('refuses a text that holds the book twice, where no place is certain', () => {
    expect(matched(textOf([...story, ...story].map((words) => ({ words }))))).toMatchObject({ located: 0, verdict: 'refuse' });
  });

  it('counts only what is in the same order', () => {
    const swapped = [...story.slice(5), ...story.slice(0, 5)];
    const match = matched(textOf(swapped.map((words) => ({ words }))));
    expect(match.located).toBeLessThan(0.6);
    expect(match.verdict).toBe('refuse');
  });

  it('refuses a source too short to say anything', () => {
    const short = textOf([{ words: story[0] }]);
    const marks = landmarksOf(short);
    expect(marks.length).toBeLessThan(MIN_LANDMARKS);
    expect(judgeMatch(matchLandmarks(marks, short), marks.length)).toEqual({ verdict: 'refuse', reason: 'no-match' });
  });

  it('accepts a book of about the shortest length a guide may have', () => {
    const marks = landmarksOf(textOf([{ words: madeUpWords(5000, 11) }]));
    expect(marks.length).toBeGreaterThan(MIN_LANDMARKS);
  });

  it('judges by score, cover and gap in that order', () => {
    const judge = (change: Partial<Parameters<typeof judgeMatch>[0]>) => judgeMatch({ located: 1, covers: 1, gap: 0, ...change }, 1500);
    expect(judge({})).toEqual({ verdict: 'accept', reason: null });
    expect(judge({ located: 0.95 })).toEqual({ verdict: 'accept', reason: null });
    expect(judge({ located: 0.949 })).toEqual({ verdict: 'ask', reason: 'close' });
    expect(judge({ located: 0.879, covers: 0.5 })).toEqual({ verdict: 'refuse', reason: 'no-match' });
    expect(judge({ covers: 0.74 })).toEqual({ verdict: 'refuse', reason: 'box-set' });
    expect(judge({ gap: askGap(1500) })).toEqual({ verdict: 'ask', reason: 'gap' });
    expect(judge({ gap: askGap(1500) - 1 })).toEqual({ verdict: 'accept', reason: null });
  });
});
