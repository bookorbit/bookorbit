import {
  isAuthorCreator,
  isNarratorCreator,
  pickOpfIdentifier,
  readCalibreSeriesIndex,
  readCreatorRoles,
  readOpfIdentifier,
} from './opf-metadata.utils';

describe('readOpfIdentifier', () => {
  it.each([
    ['ISBN', '978-0-441-17271-9', 'isbn13', '9780441172719'],
    ['', 'urn:isbn:9780441172719', 'isbn13', '9780441172719'],
    ['', '9780441172719', 'isbn13', '9780441172719'],
    ['', '0441172717', 'isbn10', '0441172717'],
    ['isbn', '0-441-17271-X', 'isbn10', '044117271X'],
    ['GOODREADS', '44767458', 'goodreadsId', '44767458'],
    ['', 'urn:goodreads:44767458', 'goodreadsId', '44767458'],
    ['', 'goodreads:44767458', 'goodreadsId', '44767458'],
    ['', 'MOBI-ASIN:B00B7NPRY8', 'amazonId', 'B00B7NPRY8'],
    ['hardcover-edition', '8941973', 'hardcoverEditionId', '8941973'],
    ['', 'urn:hardcover-edition:8941973', 'hardcoverEditionId', '8941973'],
  ])('reads scheme "%s" with "%s" as %s', (scheme, value, field, expected) => {
    expect(readOpfIdentifier(scheme, value)).toEqual([expect.objectContaining({ field, value: expected })]);
  });

  it.each([
    ['DOI', '10.1000/182'],
    ['', 'doi:10.1000/182'],
    ['calibre', '2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c12'],
    ['uuid', '2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c12'],
    ['', 'urn:uuid:2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c12'],
    ['MOBI-ASIN', 'B00B7NPRY8'],
    ['ISBN', 'unknown'],
    ['AMAZON', 'https://www.amazon.com/dp/B00B7NPRY8'],
    ['GOODREADS', ' '],
  ])('reads nothing from scheme "%s" with "%s"', (scheme, value) => {
    expect(readOpfIdentifier(scheme, value)).toEqual([]);
  });
});

describe('pickOpfIdentifier', () => {
  it('prefers a scheme over a urn over a prefix, then the first in the file', () => {
    const prefix = readOpfIdentifier('', 'goodreads:1');
    const urn = readOpfIdentifier('', 'urn:goodreads:2');
    const scheme = readOpfIdentifier('GOODREADS', '3');
    const laterScheme = readOpfIdentifier('GOODREADS', '4');

    expect(pickOpfIdentifier([...prefix, ...urn, ...scheme, ...laterScheme], 'goodreadsId')).toBe('3');
    expect(pickOpfIdentifier([...prefix, ...urn], 'goodreadsId')).toBe('2');
    expect(pickOpfIdentifier(prefix, 'goodreadsId')).toBe('1');
    expect(pickOpfIdentifier(prefix, 'amazonId')).toBeNull();
  });
});

describe('creator roles', () => {
  it('goes by the refinements when there are any', () => {
    expect(readCreatorRoles(['http://id.loc.gov/vocabulary/relators/ILL', 'marc:aut'], 'nrt')).toEqual(['ill', 'aut']);
    expect(readCreatorRoles([], 'nrt')).toEqual(['nrt']);
    expect(readCreatorRoles([], undefined)).toEqual([]);
  });

  it('counts a creator without a role as an author', () => {
    expect(isAuthorCreator([])).toBe(true);
    expect(isAuthorCreator(['ill', 'aut'])).toBe(true);
    expect(isAuthorCreator(['ill'])).toBe(false);
  });

  it('recognizes a narrator by code and by word', () => {
    expect(isNarratorCreator(['nrt'])).toBe(true);
    expect(isNarratorCreator(['narrator'])).toBe(true);
    expect(isNarratorCreator(['aut'])).toBe(false);
  });
});

describe('readCalibreSeriesIndex', () => {
  it.each([
    ['3.0', '3'],
    ['3.5', '3.5'],
    ['1.10', '1.10'],
    ['', null],
  ])('reads "%s" as %s', (raw, expected) => {
    expect(readCalibreSeriesIndex(raw)).toBe(expected);
  });
});
