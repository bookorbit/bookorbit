import { compareForKeeping, isPersonKind, nameUntidiness, type EntityType } from '@bookorbit/types';

/** Shared with the page, so the name it puts first is the one the server would. */
export { compareForKeeping, isPersonKind, nameUntidiness as untidiness };

/** Words that say nothing about which name it is, so "History of Art" and "Art History" stay the same words. */
const FILLER_WORDS = new Set(['and', 'the', 'of']);
/** "+" and "#" belong to the word before them: "C", "C++" and "C#" are three names. */
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*[+#]*/gu;

/** Two names with the same key are the same words, whatever their order, capitals and signs. */
export function sameNameKey(name: string): string {
  const lower = name.normalize('NFC').toLowerCase();
  const words = (lower.match(WORD) ?? []).filter((word) => !FILLER_WORDS.has(word));
  return words.length > 0 ? words.sort().join(' ') : lower.trim();
}

/** The text two names are compared by. "A.J." and "Aj" are the same initials. */
export function comparableText(name: string, kind: EntityType): string {
  return isPersonKind(kind) ? name.replace(/\b(\p{L})\.\s*(?=\p{L}\b\.?)/gu, '$1') : name;
}

export interface SplitName {
  pieces: string[];
  /** What stood between the pieces, one fewer than there are pieces. */
  separators: string[];
}

/** A capture group keeps the separators in the result of `split`. */
const LABEL_SEPARATOR = /(\s+\/\s+|\s+--\s+|;)/;
const PEOPLE_SEPARATOR = /(;|\s+&\s+|\s*,\s+and\s+|\s+and\s+)/i;
const NAME_SUFFIX = /^(jr|sr|ii|iii|iv|phd|ph\.d|md|m\.d|esq)\.?$/i;
/** Words a surname can start with, so "de la Motte, Anders" is one person. */
const SURNAME_PARTICLE = /^(d'|al|da|de|del|della|den|der|di|du|el|la|le|san|st\.?|ten|ter|van|von)\b/i;

function cut(name: string, separator: RegExp): SplitName {
  const parts = name.split(separator);
  const pieces: string[] = [];
  const separators: string[] = [];
  let pending = '';
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      pending = part.trim();
      return;
    }
    const piece = part.trim();
    if (!piece) return;
    if (pieces.length > 0) separators.push(pending);
    pieces.push(piece);
  });
  return { pieces, separators };
}

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** "King, Stephen" and "Downey, Jr." are one person. "Stephen King, Peter Straub" is two. */
function isOnePersonWithComma(text: string): boolean {
  const parts = text
    .replace(/[\s,]+$/, '')
    .split(',')
    .map((part) => part.trim());
  if (parts.length === 1) return true;
  if (parts.length !== 2) return false;
  const [before, after] = parts as [string, string];
  if (!before || !after || NAME_SUFFIX.test(after)) return true;
  return wordCount(before) < 2 || wordCount(after) < 2 || SURNAME_PARTICLE.test(before);
}

function cutPeople(name: string): SplitName {
  const outer = cut(name, PEOPLE_SEPARATOR);
  const pieces: string[] = [];
  const separators: string[] = [];
  // Written as "King, Stephen and Straub, Peter", every piece carries its own comma.
  const allReversed = outer.pieces.every((piece) => piece.includes(',') && isOnePersonWithComma(piece));
  outer.pieces.forEach((piece, index) => {
    if (index > 0) separators.push(outer.separators[index - 1]!);
    const inner = allReversed || !piece.includes(',') ? null : cut(piece, /(,)/);
    if (!inner) {
      pieces.push(piece);
      return;
    }
    // "Robert Downey, Jr." keeps its suffix while its neighbours are cut.
    inner.pieces.forEach((part, at) => {
      if (at > 0 && NAME_SUFFIX.test(part)) {
        pieces[pieces.length - 1] = `${pieces.at(-1)}, ${part}`;
        return;
      }
      if (at > 0) separators.push(inner.separators[at - 1]!);
      pieces.push(part);
    });
  });
  return { pieces, separators };
}

/** The names inside a name, or null when it holds only one. */
export function splitName(name: string, kind: EntityType): SplitName | null {
  if (kind !== 'author' && kind !== 'narrator' && kind !== 'genre' && kind !== 'tag') return null;
  const result = isPersonKind(kind) ? cutPeople(name) : cut(name, LABEL_SEPARATOR);
  return result.pieces.length > 1 ? result : null;
}

/** "Jemisin, N.K." from "N.K. Jemisin". Null when there is nothing to turn around. */
export function suggestSortName(name: string): string | null {
  const words = name.trim().split(/\s+/);
  if (words.length < 2 || name.includes(',')) return null;
  let suffix = '';
  if (words.length > 2 && NAME_SUFFIX.test(words.at(-1)!)) suffix = ` ${words.pop()!}`;
  let start = words.length - 1;
  while (start > 1 && /^(da|de|del|della|den|der|di|du|la|le|ten|ter|van|von)$/i.test(words[start - 1]!)) start--;
  return `${words.slice(start).join(' ')}, ${words.slice(0, start).join(' ')}${suffix}`;
}
