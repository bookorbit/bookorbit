import { normalizeTitleText } from './title-match';

/** The words that tell two names apart; initials are written too many ways to count. */
function nameWords(name: string): string[] {
  const words = normalizeTitleText(name).split(' ').filter(Boolean);
  const long = words.filter((word) => word.length > 1);
  return long.length > 0 ? long : words;
}

/**
 * Whether the author a file names wrote the book: "Doyle, Arthur Conan" agrees with "Sir Arthur Conan
 * Doyle", and one name of "Pratchett; Gaiman" is enough. Null when either side names nobody.
 */
export function authorsAgree(fileAuthor: string | null, bookAuthors: readonly string[]): boolean | null {
  const asked = fileAuthor ? nameWords(fileAuthor) : [];
  const known = bookAuthors.map(nameWords).filter((words) => words.length > 0);
  if (asked.length === 0 || known.length === 0) return null;
  return known.some((words) => words.every((word) => asked.includes(word)) || asked.every((word) => words.includes(word)));
}
