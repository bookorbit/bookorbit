import { describe, expect, it } from 'vitest';

import { authorsAgree } from './author-match';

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
