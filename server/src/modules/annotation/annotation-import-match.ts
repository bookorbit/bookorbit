import { isAudioFormat, type AnnotationImportMatch } from '@bookorbit/types';

import type { BookTitleHit } from '../../common/book-clues/book-clues';
import { authorsAgree } from '../../common/text-match/author-match';
import type { ImportCandidateRow } from './annotation-import.repository';
import type { ParsedImportBook } from './annotation-import-file';

/** Equal fits shown for one book in the file. */
const MAX_EQUAL_FITS = 6;

export interface ImportBookMatch {
  match: AnnotationImportMatch;
  candidates: ImportCandidateRow[];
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
  titleHits: readonly BookTitleHit[],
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
