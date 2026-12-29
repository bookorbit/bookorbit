import type { StoryGuideAnchor } from '@bookorbit/types';

import { foldText, type FoldedText } from './fold';

/** The same numbers for the same seed, so a failing test fails again. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const VOWELS = 'aeiou';
const CONSONANTS = 'bcdfghjklmnprstvwyz';

/** A made-up story of `words` words in sentences, from words of its own. */
export function madeUpWords(words: number, seed: number): string[] {
  const random = seeded(seed);
  const pick = (from: string) => from[Math.floor(random() * from.length)];
  const vocabulary = Array.from({ length: 2000 }, () =>
    Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(CONSONANTS) + pick(VOWELS) + (random() < 0.4 ? pick(CONSONANTS) : '')).join(''),
  );
  return Array.from({ length: words }, () => vocabulary[Math.floor(random() ** 2 * vocabulary.length)]);
}

export interface MadeUpSection {
  words: string[];
  /** Not part of the story, such as a contents page. */
  matter?: boolean;
}

const PARAGRAPH_WORDS = 60;

/** Sections of words as a book's text: one block for every 60 words, with nothing between blocks. */
export function textOf(sections: readonly MadeUpSection[], firstIndex = 0): FoldedText {
  const read = sections.map((section, position) => {
    const blocks: number[] = [];
    let text = '';
    for (let at = 0; at < section.words.length; at += PARAGRAPH_WORDS) {
      blocks.push(text.length);
      const words = section.words.slice(at, at + PARAGRAPH_WORDS);
      text += `“${words[0][0].toUpperCase()}${words[0].slice(1)} ${words.slice(1).join(' ')}.”`;
    }
    return { index: firstIndex + position, text, blocks };
  });
  return foldText(
    read,
    read.filter((_, position) => !sections[position].matter).map((section) => ({ s: section.index, start: 0, end: section.text.length })),
  );
}

/** Anchors on every `every`th word of the story whose quote stays in its block, and on the end of each of its sections. */
export function anchorsOf(text: FoldedText, every = 97, words = 3): StoryGuideAnchor[] {
  return text.sections.flatMap((section): StoryGuideAnchor[] => {
    const starts = [...section.raw.matchAll(/[\p{L}]+/gu)];
    const quotes = starts.flatMap((match, index) => {
      const last = starts[index + words - 1];
      if (index % every !== 0 || !last) return [];
      const q = section.raw.slice(match.index, last.index + last[0].length);
      return q.includes('“') ? [] : [{ s: section.s, o: match.index, q }];
    });
    return [...quotes, { s: section.s, end: true }];
  });
}
