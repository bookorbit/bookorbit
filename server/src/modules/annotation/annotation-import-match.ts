import { isAudioFormat, type AnnotationImportMatch } from '@bookorbit/types';

import { normalizeTitleText } from '../../common/text-match/title-match';
import type { ImportCandidateRow, ImportTitleHit } from './annotation-import.repository';
import type { ParsedImportBook } from './annotation-import-file';

/** Equal fits shown for one book in the file. */
const MAX_EQUAL_FITS = 6;

export interface ImportBookMatch {
  match: AnnotationImportMatch;
  candidates: ImportCandidateRow[];
}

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

function settle(match: 'isbn' | 'title', fits: ImportCandidateRow[]): ImportBookMatch {
  // Highlights are made in text, so an audiobook of the same work is not a rival to the ebook.
  const readable = fits.filter((fit) => fit.format !== null && !isAudioFormat(fit.format));
  const kept = readable.length > 0 ? readable : fits;
  if (kept.length === 0) return { match: 'none', candidates: [] };
  return kept.length === 1 ? { match, candidates: kept } : { match: 'several', candidates: kept.slice(0, MAX_EQUAL_FITS) };
}

/** Names the one book that fits best, by ISBN and then by title and author. Equal fits are never guessed between. */
export function matchImportBook(
  book: Pick<ParsedImportBook, 'author'>,
  isbnBookIds: readonly number[],
  titleHits: readonly ImportTitleHit[],
  candidates: ReadonlyMap<number, ImportCandidateRow>,
): ImportBookMatch {
  const scores = new Map<number, number>();
  for (const hit of titleHits) {
    const candidate = candidates.get(hit.bookId);
    const agree = candidate && authorsAgree(book.author, candidate.authors);
    if (candidate && agree !== false) scores.set(hit.bookId, hit.tier * 2 + (agree ? 1 : 0));
  }
  const bestOf = (ids: readonly number[]) => {
    const best = Math.max(...ids.map((id) => scores.get(id) ?? 0));
    return ids.filter((id) => (scores.get(id) ?? 0) === best).flatMap((id) => candidates.get(id) ?? []);
  };
  if (isbnBookIds.length > 0) return settle('isbn', bestOf(isbnBookIds));
  return scores.size > 0 ? settle('title', bestOf([...scores.keys()])) : { match: 'none', candidates: [] };
}
