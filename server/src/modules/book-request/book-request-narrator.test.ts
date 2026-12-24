import { countRecordings, isSameNarrator, releaseNamesNarrator, toRequestNarrator } from '@bookorbit/types';

describe('toRequestNarrator', () => {
  it.each([
    ['  Ray   Porter ', 'Ray Porter'],
    ['   ', null],
    [null, null],
    [undefined, null],
  ])('reads %j as %j', (given, stored) => {
    expect(toRequestNarrator(given)).toBe(stored);
  });
});

describe('isSameNarrator', () => {
  it.each([
    ['R.C. Bray', 'R C Bray'],
    ['Kobna Holdbrook-Smith', 'kobna holdbrook smith'],
    ['Zoë Wanamaker', 'Zoe Wanamaker'],
  ])('takes %s and %s for one reader', (a, b) => {
    expect(isSameNarrator(a, b)).toBe(true);
  });

  it.each([
    ['Ray Porter', 'Ray Parker'],
    ['', ''],
    [null, null],
    ['Ray Porter', null],
  ])('keeps %j and %j apart', (a, b) => {
    expect(isSameNarrator(a, b)).toBe(false);
  });
});

describe('releaseNamesNarrator', () => {
  const named = (narrators: string[], title = 'The Martian') => ({ title, narrators });

  it('finds the reader anywhere in the list a source gives', () => {
    expect(releaseNamesNarrator(named(['Rosamund Pike', 'R C Bray']), 'R.C. Bray', [])).toBe(true);
    expect(releaseNamesNarrator(named(['Wil Wheaton']), 'R.C. Bray', [])).toBe(false);
  });

  it('reads the release name only when the source lists nobody', () => {
    expect(releaseNamesNarrator(named([], 'Andy.Weir.-.The.Martian.(R.C.Bray).M4B'), 'R C Bray', ['Andy Weir'])).toBe(true);
    expect(releaseNamesNarrator(named(['Wil Wheaton'], 'The Martian (R.C. Bray)'), 'R.C. Bray', [])).toBe(false);
    expect(releaseNamesNarrator(named([]), 'R.C. Bray', [])).toBe(false);
  });

  it('matches whole words, not a run of letters inside other names', () => {
    expect(releaseNamesNarrator(named([], 'Joann Leeson - Winter'), 'Ann Lee', [])).toBe(false);
  });

  it('does not take the author in a release name for the reader', () => {
    const title = 'Neil Gaiman - Coraline (read by Dawn French)';
    expect(releaseNamesNarrator(named([], title), 'Neil Gaiman', ['Neil Gaiman'])).toBe(false);
    expect(releaseNamesNarrator(named([], title), 'Dawn French', ['Neil Gaiman'])).toBe(true);
  });
});

describe('countRecordings', () => {
  const count = (...casts: string[][]) => countRecordings(casts.map((narrators) => ({ narrators })));

  it('counts each different reader once, however the name is punctuated', () => {
    expect(count(['R.C. Bray'], ['R C Bray'], ['Wil Wheaton'])).toBe(2);
  });

  it('takes a full cast and its lead alone for one recording', () => {
    expect(count(['Jay Snyder', 'Allyson Ryan'], ['Allyson Ryan'])).toBe(1);
  });

  it('joins two recordings a later release ties together', () => {
    expect(count(['Jay Snyder'], ['Allyson Ryan'], ['Jay Snyder', 'Allyson Ryan'])).toBe(1);
  });

  it('leaves out releases that name nobody', () => {
    expect(count([], ['Ray Porter'], [])).toBe(1);
    expect(count([], [])).toBe(0);
  });
});
