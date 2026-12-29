const ROMAN_VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
const ROMAN_NUMERAL = /^(?=[IVXLC])(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;

function romanToNumber(numeral: string): number {
  let total = 0;
  for (let index = 0; index < numeral.length; index++) {
    const value = ROMAN_VALUES[numeral[index]!]!;
    total += value < (ROMAN_VALUES[numeral[index + 1] ?? ''] ?? 0) ? -value : value;
  }
  return total;
}

/**
 * The number a chapter title opens with, alone or after one word such as "Chapter" or "Kapitel".
 * A number further in belongs to the title ("The Year 1984"), so it is left alone.
 */
export function chapterNumberOf(title: string | null): number | null {
  if (!title) return null;
  const words = title
    .trim()
    .split(/[\s:.,)–-]+/)
    .filter(Boolean);
  const hasLeadWord = words.length > 1 && /^\p{L}{2,}$/u.test(words[0]!) && !ROMAN_NUMERAL.test(words[0]!);
  const candidate = hasLeadWord ? words[1]! : words[0];
  if (candidate === undefined) return null;
  if (/^\d{1,3}$/.test(candidate)) return hasLeadWord && words.length > 2 && !/[:.,)–-]|^\S+\s+\d+\s*$/.test(title) ? null : Number(candidate);
  // One letter after a name is more often an initial or "I" than a chapter, so it has to stand alone.
  if (ROMAN_NUMERAL.test(candidate) && (words.length <= 2 || /^\S*\s*[IVXLC]+\s*[:.]/.test(title))) return romanToNumber(candidate);
  return null;
}

const SENTENCE_END = /[.!?。！？]["'’”)]*\s/g;

/**
 * Text cut back to a sentence end, and to a whole number of `step` characters. A reader who moves a
 * few pages on gets the same passage, so the same answer is found again instead of being paid for.
 */
export function settledPassage(text: string, step: number, maxLength: number): string {
  const reach = text.length > step ? Math.floor(text.length / step) * step : text.length;
  const cut = text.slice(0, reach);
  let end = reach;
  if (reach < text.length) {
    let last = 0;
    for (const match of cut.matchAll(SENTENCE_END)) last = match.index + match[0].trimEnd().length;
    if (last > reach / 2) end = last;
  }
  return cut.slice(Math.max(0, end - maxLength), end).trim();
}

/** One long chapter as up to `parts` passages, for a reader who has not reached a second one. */
export function splitPassage(text: string, parts: number, minLength: number): string[] {
  const count = Math.max(1, Math.min(parts, Math.floor(text.length / minLength)));
  const size = Math.ceil(text.length / count);
  return Array.from({ length: count }, (_, index) => text.slice(index * size, (index + 1) * size));
}

/** A line of the timeline: no closing full stop, as a heading has none. */
export function beatLine(answer: string): string {
  return answer.trim().replace(/[.。]+$/, '');
}
