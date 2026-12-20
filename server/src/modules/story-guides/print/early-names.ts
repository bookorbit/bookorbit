import type { StoryGuideAnchor } from '@bookorbit/types';

import type { GuideBody, GuideLine } from './guide-body';

/** Words of at least this length, when they stand alone, are judged as names. */
const SINGLE_NAME_MIN = 3;

const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}'’]*[\p{L}\p{N}\p{M}])?/gu;

interface Word {
  text: string;
  end: number;
}

/** A text's words as names are compared: accents and the possessive gone, capitals kept. */
function wordsOf(text: string): Word[] {
  return Array.from(text.matchAll(WORD), (match) => ({
    text: match[0].normalize('NFKD').replace(/\p{M}/gu, '').replace(/’/g, "'").replace(/'s$/, ''),
    end: match.index + match[0].length,
  }));
}

interface SectionWords {
  from: number;
  /** Raw offset just past each word. */
  ends: number[];
}

/** The words of a whole book, and where each name was first printed. */
class BookWords {
  private readonly words: string[] = [];
  private readonly sections = new Map<number, SectionWords>();
  private readonly places = new Map<string, number[]>();
  private readonly lower = new Set<string>();
  private readonly first = new Map<string, number>();

  constructor(sections: readonly { s: number; raw: string }[]) {
    for (const { s, raw } of sections) {
      const from = this.words.length;
      const ends: number[] = [];
      for (const { text, end } of wordsOf(raw)) {
        if (/^\p{Ll}/u.test(text)) this.lower.add(text);
        this.words.push(text);
        ends.push(end);
      }
      this.sections.set(s, { from, ends });
    }
  }

  /** How many words of the book have been read once an anchor is passed. */
  reached(anchor: StoryGuideAnchor): number {
    const section = this.sections.get(anchor.s);
    if (!section) return 0;
    if ('end' in anchor) return section.from + section.ends.length;
    const to = anchor.o + anchor.q.length;
    let low = 0;
    let high = section.ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (section.ends[middle] <= to) low = middle + 1;
      else high = middle;
    }
    return section.from + low;
  }

  /** A single word the book also writes in lower case, such as "Rose", is too common to judge by. */
  judges(name: readonly string[]): boolean {
    if (name.length === 0 || !/^\p{Lu}/u.test(name[0])) return false;
    return name.length > 1 || (name[0].length >= SINGLE_NAME_MIN && !this.lower.has(name[0].toLowerCase()));
  }

  /** Index of the word a name is first printed at; null when it never is. */
  firstOf(name: readonly string[]): number | null {
    const key = name.join(' ');
    let first = this.first.get(key);
    if (first === undefined) {
      first = this.placesOf(name[0]).find((at) => name.every((word, index) => this.words[at + index] === word)) ?? -1;
      this.first.set(key, first);
    }
    return first < 0 ? null : first;
  }

  private placesOf(word: string): readonly number[] {
    if (this.places.size === 0) {
      this.words.forEach((text, at) => {
        const places = this.places.get(text);
        if (places) places.push(at);
        else this.places.set(text, [at]);
      });
    }
    return this.places.get(word) ?? [];
  }
}

export interface LinesChecked {
  /** Lines, profiles and summaries looked at. */
  lines: number;
  /** Those that name somebody the book has not named by the place they show at. */
  early: number;
}

/**
 * Leaves out lines that name somebody before the book does. A guide that was built well has next to
 * none, so many of them mean that its places or its words are wrong. It cannot see a planted line
 * that names nobody new.
 */
export function withoutEarlyLines(
  body: GuideBody<StoryGuideAnchor>,
  sections: readonly { s: number; raw: string }[],
): { body: GuideBody<StoryGuideAnchor>; checked: LinesChecked } {
  const book = new BookWords(sections);
  const names = new Map<string, string[][]>();
  for (const entity of body.entities) {
    for (const entry of [entity, ...entity.joins]) {
      for (const name of [entry.name, ...entry.names.map((item) => item.text)]) {
        const words = wordsOf(name).map((word) => word.text);
        if (!book.judges(words)) continue;
        const known = names.get(words[0]) ?? [];
        if (!known.some((other) => other.join(' ') === words.join(' '))) names.set(words[0], [...known, words]);
      }
    }
  }

  const checked: LinesChecked = { lines: 0, early: 0 };
  const isEarly = (line: GuideLine<StoryGuideAnchor>): boolean => {
    const words = wordsOf(line.text).map((word) => word.text);
    const reached = book.reached(line.through);
    return words.some((word, at) =>
      (names.get(word) ?? []).some((name) => {
        if (!name.every((part, index) => words[at + index] === part)) return false;
        const first = book.firstOf(name);
        return first !== null && first >= reached;
      }),
    );
  };
  const kept = (lines: readonly GuideLine<StoryGuideAnchor>[]) =>
    lines.filter((line) => {
      checked.lines++;
      if (!isEarly(line)) return true;
      checked.early++;
      return false;
    });
  const lists = <T extends { lines: GuideLine<StoryGuideAnchor>[]; profiles?: GuideLine<StoryGuideAnchor>[] }>(entry: T): T => ({
    ...entry,
    lines: kept(entry.lines),
    ...(entry.profiles ? { profiles: kept(entry.profiles) } : {}),
  });
  return {
    body: {
      entities: body.entities.map((entity) => ({ ...lists(entity), joins: entity.joins.map(lists) })),
      ties: body.ties,
      ...(body.summaries ? { summaries: kept(body.summaries) } : {}),
    },
    checked,
  };
}
