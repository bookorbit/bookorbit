import { comparableText, compareForKeeping, sameNameKey, splitName, suggestSortName, untidiness } from './name-text';
import { trigrams } from './name-similarity';

describe('sameNameKey', () => {
  it.each([
    ['Stephen King', 'king, STEPHEN'],
    ['History of Art', 'Art History'],
    ['Science-Fiction', 'Science Fiction'],
    ['Crime and Mystery', 'The Mystery & Crime'],
  ])('reads "%s" and "%s" as the same words', (a, b) => {
    expect(sameNameKey(a)).toBe(sameNameKey(b));
  });

  it.each([
    ['\u0930\u093e\u092e', '\u0930\u0940\u092e'],
    ['\u0915\u093e\u0932', '\u0915\u0940\u0932'],
  ])('tells "%s" and "%s", which differ in a combining mark, apart', (a, b) => {
    expect(sameNameKey(a)).not.toBe(sameNameKey(b));
    expect(trigrams(a)).not.toEqual(trigrams(b));
  });

  it('reads a name the same however its accents are encoded', () => {
    const composed = 'Zo\u00eb \u00c9mile';
    const decomposed = composed.normalize('NFD');

    expect(decomposed).not.toBe(composed);
    expect(sameNameKey(decomposed)).toBe(sameNameKey(composed));
    expect(trigrams(decomposed)).toEqual(trigrams(composed));
  });

  it('keeps "C", "C++" and "C#" apart', () => {
    expect(new Set(['C', 'C++', 'C#'].map(sameNameKey)).size).toBe(3);
  });

  it('compares names made of filler words or signs by their text', () => {
    expect(sameNameKey(' The ')).toBe('the');
    expect(sameNameKey('The')).not.toBe(sameNameKey('Of'));
    expect(sameNameKey('&&')).toBe('&&');
  });
});

describe('untidiness', () => {
  it.each([
    ['Stephen King', 'author', 0],
    ['stephen king', 'author', 1],
    ['de Balzac', 'author', 0],
    ['van Gogh', 'author', 0],
    ['STEPHEN KING', 'author', 1],
    ['YA', 'genre', 0],
    ['1984', 'tag', 0],
    ['Fiction / Fantasy', 'genre', 1],
    ['King, Stephen', 'author', 1],
    ['Crime, Mystery', 'genre', 0],
    ['J. R. R. Tolkien', 'author', 0.5],
    ['J.R.R. Tolkien', 'author', 0],
  ] as const)('scores "%s" as %s with %d', (name, kind, score) => {
    expect(untidiness(name, kind)).toBe(score);
  });
});

describe('compareForKeeping', () => {
  const order = (names: { name: string; bookCount: number }[]) =>
    [...names].sort((a, b) => compareForKeeping(a, b, 'author')).map((entry) => entry.name);

  it('prefers the well written name over the one on more books', () => {
    expect(
      order([
        { name: 'STEPHEN KING', bookCount: 40 },
        { name: 'Stephen King', bookCount: 2 },
      ]),
    ).toEqual(['Stephen King', 'STEPHEN KING']);
  });

  it('prefers the name on more books among equally written ones, then the alphabet', () => {
    expect(
      order([
        { name: 'Beta Writer', bookCount: 1 },
        { name: 'Gamma Writer', bookCount: 5 },
        { name: 'Alpha Writer', bookCount: 1 },
      ]),
    ).toEqual(['Gamma Writer', 'Alpha Writer', 'Beta Writer']);
  });
});

describe('comparableText', () => {
  it('compares dotted and undotted initials of a person as the same text', () => {
    expect(trigrams(comparableText('A.J. Finn', 'author'))).toEqual(trigrams(comparableText('Aj Finn', 'author')));
  });

  it('leaves names that are not people as written', () => {
    expect(comparableText('A.J. Press', 'publisher')).toBe('A.J. Press');
  });
});

describe('splitName', () => {
  it.each(['series', 'publisher', 'language'] as const)('never splits a %s', (kind) => {
    expect(splitName('Fiction / Fantasy', kind)).toBeNull();
  });

  it('cuts labels at spaced slashes, double dashes and semicolons', () => {
    expect(splitName('Fiction / Fantasy -- Epic; Magic', 'genre')).toEqual({
      pieces: ['Fiction', 'Fantasy', 'Epic', 'Magic'],
      separators: ['/', '--', ';'],
    });
  });

  it.each(['Science/Fiction', 'Sci-Fi', 'Crime, Mystery'])('keeps the label "%s" whole', (name) => {
    expect(splitName(name, 'tag')).toBeNull();
  });

  it.each(['Stephen King', 'King, Stephen', 'Robert Downey, Jr.', 'Le Guin, Ursula K.', 'Tolkien, J. R. R.', 'Poul Anderson'])(
    'reads "%s" as one person',
    (name) => {
      expect(splitName(name, 'author')).toBeNull();
    },
  );

  it.each([
    ['Stephen King, Peter Straub', ['Stephen King', 'Peter Straub'], [',']],
    ['Stephen King & Peter Straub', ['Stephen King', 'Peter Straub'], ['&']],
    ['Terry Pratchett and Neil Gaiman', ['Terry Pratchett', 'Neil Gaiman'], ['and']],
    ['Ann Leckie; N.K. Jemisin', ['Ann Leckie', 'N.K. Jemisin'], [';']],
    ['King, Stephen and Straub, Peter', ['King, Stephen', 'Straub, Peter'], ['and']],
    ['Robert Downey, Jr., Chris Evans', ['Robert Downey, Jr.', 'Chris Evans'], [',']],
  ])('finds the people in "%s"', (name, pieces, separators) => {
    expect(splitName(name, 'narrator')).toEqual({ pieces, separators });
  });
});

describe('suggestSortName', () => {
  it.each([
    ['N.K. Jemisin', 'Jemisin, N.K.'],
    ['Ursula K. Le Guin', 'Le Guin, Ursula K.'],
    ['Ludwig van Beethoven', 'van Beethoven, Ludwig'],
    ['Robert Downey Jr.', 'Downey, Robert Jr.'],
  ])('turns "%s" around', (name, sortName) => {
    expect(suggestSortName(name)).toBe(sortName);
  });

  it.each(['Homer', 'King, Stephen'])('has nothing to suggest for "%s"', (name) => {
    expect(suggestSortName(name)).toBeNull();
  });
});
