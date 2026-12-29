import { describe, expect, it } from 'vitest';

import { buildQuoteSearchText, findQuote, quoteKey, sourceLengthOfLetters } from './quote-locator.core';
import { buildLocateIndex, tokenizeWords } from './text-locator.core';

function find(chapters: string[], quote: string) {
  const index = buildLocateIndex(
    chapters.map((text, chapterIndex) => ({ chapterIndex, text })),
    10_000,
  );
  const match = findQuote(index, buildQuoteSearchText(index.words), tokenizeWords(quote).words);
  return match && { ...match, text: index.words.slice(match.firstWord, match.lastWord + 1).join(' ') };
}

describe('findQuote', () => {
  it('finds a short phrase that occurs once, ignoring case, accents and punctuation', () => {
    expect(find(['The café was closed. Simplify, simplify!'], 'the CAFE')).toMatchObject({ text: 'the cafe', status: 'exact' });
    expect(find(['The café was closed. Simplify, simplify!'], '“simplify; simplify”')).toMatchObject({ text: 'simplify simplify', status: 'exact' });
  });

  it('answers null for a short phrase that occurs more than once', () => {
    expect(find(['so it goes. And so it goes.'], 'so it goes')).toBeNull();
  });

  it('takes the first place of a long passage printed twice, as a likely one', () => {
    const passage = 'it was the best of times it was the worst of times';
    expect(find([`${passage}. Later on. ${passage}.`], passage)).toMatchObject({ firstWord: 0, lastWord: 11, status: 'repaired' });
  });

  it('never matches inside a word', () => {
    expect(find(['He saw the therapist.'], 'the rapist')).toBeNull();
    expect(find(['An unkindness of ravens.'], 'kindness of')).toBeNull();
  });

  it('accepts a longer quote that an edition cuts into words differently', () => {
    expect(find(['She waved good-bye to everyone on the platform.'], 'She waved goodbye to everyone on the platform')).toMatchObject({
      text: 'she waved good bye to everyone on the platform',
      status: 'exact',
    });
  });

  it('covers the whole quote when a word near either end differs', () => {
    const book = 'Nothing more. The colour of the sky that morning was like the colour of old iron left in rain. The end.';
    expect(find([book], 'the color of the sky that morning was like the colour of old iron left in snow')).toMatchObject({
      text: 'the colour of the sky that morning was like the colour of old iron left in rain',
      status: 'repaired',
    });
  });

  it('does not place a passage that shares only a little of the quote', () => {
    const book = 'In the middle of the journey he sat down to rest, and the whole road was quiet before him.';
    expect(find([book], 'he sat down to think about every single thing that had ever happened in the middle of the war')).toBeNull();
  });

  it('never reaches back into the chapter before the passage', () => {
    const quote = 'extra words at first then all the passage that follows stays just the same here';
    const match = find(['The chapter before.', 'Then all the passage that follows stays just the same here.'], quote);
    expect(match).toMatchObject({ firstWord: 3, status: 'repaired' });
  });

  it('finds a quote inside a run of text without spaces', () => {
    const match = find(['吾輩は猫である。名前はまだ無い。'], '猫である。名前');
    expect(match).toMatchObject({ firstWord: 0, lastWord: 1, skipStart: 3, takeEnd: 2, status: 'exact' });
  });

  it('answers null for a quote without any letters', () => {
    expect(find(['Some text.'], '***')).toBeNull();
  });
});

describe('sourceLengthOfLetters', () => {
  it('counts marks with the letter they belong to', () => {
    expect(sourceLengthOfLetters('étude', 1)).toBe(2);
    expect(sourceLengthOfLetters('ﬁnal', 2)).toBe(1);
    expect(sourceLengthOfLetters('猫である', 2)).toBe(2);
  });
});

describe('quoteKey', () => {
  it('is the same for two spellings of one quote', () => {
    expect(quoteKey(' “Don’t  panic.” ')).toBe(quoteKey("Don't panic"));
  });

  it('keeps text without letters apart', () => {
    expect(quoteKey('***')).not.toBe(quoteKey('…'));
  });
});
