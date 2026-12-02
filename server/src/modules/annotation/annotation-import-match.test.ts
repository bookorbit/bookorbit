import { describe, expect, it } from 'vitest';

import { authorsAgree, matchImportBook } from './annotation-import-match';
import type { ImportCandidateRow } from './annotation-import.repository';

const candidate = (bookId: number, authors: string[] = ['Jane Austen'], format: string | null = 'epub'): ImportCandidateRow => ({
  bookId,
  title: `Book ${bookId}`,
  authors,
  year: null,
  fileId: format ? bookId * 10 : null,
  format,
});
const shelf = (...rows: ImportCandidateRow[]) => new Map(rows.map((row) => [row.bookId, row]));
const hit = (bookId: number, tier = 2) => ({ at: 0, bookId, tier });
const ids = (result: ReturnType<typeof matchImportBook>) => [result.match, result.candidates.map((row) => row.bookId)];

describe('matchImportBook', () => {
  const austen = { author: 'Austen, Jane' };

  it('takes the ISBN match over a title match', () => {
    expect(ids(matchImportBook(austen, [1], [hit(2)], shelf(candidate(1, ['Someone Else']), candidate(2))))).toEqual(['isbn', [1]]);
  });

  it('uses title and author to settle an ISBN two books share, and asks when it cannot', () => {
    const books = shelf(candidate(1, ['Someone Else']), candidate(2));
    expect(ids(matchImportBook(austen, [1, 2], [hit(1), hit(2)], books))).toEqual(['isbn', [2]]);
    expect(ids(matchImportBook(austen, [1, 2], [], books))).toEqual(['several', [1, 2]]);
  });

  it('never matches a same-titled book by another author', () => {
    expect(ids(matchImportBook(austen, [], [hit(1)], shelf(candidate(1, ['Ian McEwan']))))).toEqual(['none', []]);
  });

  it('prefers the whole title, then a known author, over a partial title', () => {
    const books = shelf(candidate(1), candidate(2), candidate(3, []));
    expect(ids(matchImportBook(austen, [], [hit(1, 1), hit(2, 2), hit(3, 2)], books))).toEqual(['title', [2]]);
  });

  it('asks between two equal fits instead of guessing', () => {
    expect(ids(matchImportBook(austen, [], [hit(1), hit(2)], shelf(candidate(1), candidate(2))))).toEqual(['several', [1, 2]]);
  });

  it('does not count an audiobook as a rival to the ebook, but keeps one that is all there is', () => {
    const audio = candidate(2, ['Jane Austen'], 'm4b');
    expect(ids(matchImportBook(austen, [], [hit(1), hit(2)], shelf(candidate(1), audio)))).toEqual(['title', [1]]);
    expect(ids(matchImportBook(austen, [], [hit(2)], shelf(audio)))).toEqual(['title', [2]]);
  });

  it('matches by title alone when the file names no author', () => {
    expect(ids(matchImportBook({ author: null }, [], [hit(1)], shelf(candidate(1))))).toEqual(['title', [1]]);
  });
});

describe('authorsAgree', () => {
  it('reads past name order, initials, titles and extra names', () => {
    expect(authorsAgree('Doyle, Arthur Conan', ['Sir Arthur Conan Doyle'])).toBe(true);
    expect(authorsAgree('J.R.R. Tolkien', ['J. R. R. Tolkien'])).toBe(true);
    expect(authorsAgree('Rowling, J. K.', ['J.K. Rowling'])).toBe(true);
    expect(authorsAgree('Terry Pratchett; Neil Gaiman', ['Neil Gaiman', 'Terry Pratchett'])).toBe(true);
  });

  it('tells two people who share a name part apart', () => {
    expect(authorsAgree('John Smith', ['Jane Smith'])).toBe(false);
  });

  it('cannot tell when either side names nobody', () => {
    expect(authorsAgree(null, ['Jane Austen'])).toBeNull();
    expect(authorsAgree('Jane Austen', [])).toBeNull();
  });
});
