import { resolveUploadPath } from '@bookorbit/types';
import { describe, expect, it } from 'vitest';

import { buildPatternTokens, patternReferencesPrimaryVolume, patternReferencesToken, type PatternSeriesMembership } from './pattern-tokens.utils';

describe('pattern-tokens.utils', () => {
  describe('buildPatternTokens', () => {
    it('uses either ISBN for the naming token and prefers ISBN-13', () => {
      const input = { authors: [], originalStem: 'book', format: 'mobi' };
      expect(buildPatternTokens({ ...input, metadata: { isbn10: '097522980X' } }).isbn).toBe('097522980X');
      expect(buildPatternTokens({ ...input, metadata: { isbn10: '0306406152', isbn13: '9780306406157' } }).isbn).toBe('9780306406157');
      expect(buildPatternTokens({ ...input, metadata: { isbn10: '0306406152', isbn13: ' ' } }).isbn).toBe('0306406152');
    });

    const metadata = {
      title: 'Dune',
      subtitle: 'A Novel',
      publisher: 'Ace',
      language: 'en',
      isbn13: '9780441172719',
      publishedYear: 1965,
      seriesName: 'Dune Chronicles',
      seriesIndex: '1',
    };

    it('builds all tokens from full metadata', () => {
      const tokens = buildPatternTokens({ metadata, authors: ['Frank Herbert'], originalStem: 'dune', format: 'epub' });

      expect(tokens).toEqual({
        originalFilename: 'dune',
        extension: 'epub',
        title: 'Dune',
        subtitle: 'A Novel',
        publisher: 'Ace',
        language: 'en',
        isbn: '9780441172719',
        year: '1965',
        series: 'Dune Chronicles',
        seriesIndex: '01',
        authors: 'Frank Herbert',
      });
    });

    it('resolves ordered memberships as pairs, including a missing number and a fractional number', () => {
      const tokens = buildPatternTokens({
        metadata: {
          seriesMemberships: [
            { seriesName: 'First', seriesIndex: '15' },
            { seriesName: 'Second', seriesIndex: null },
            { seriesName: 'Third', seriesIndex: '2.5' },
          ],
        },
        originalStem: 'book',
        format: 'epub',
      });
      const pattern = '{series[0]} {seriesIndex[0]}/<{series[1]}>< {seriesIndex[1]}>/{series[2]} {seriesIndex[2]:fixed2}<{series[3]}>';
      expect(resolveUploadPath(pattern, tokens, 'epub')).toBe('First 15/Second/Third 02.50.epub');
    });

    describe('volume', () => {
      const pattern = '{series}/<{year} - Volume {volume}/>{series}< - Volume {volume}> - {seriesIndex}';
      const path = (membership: PatternSeriesMembership) =>
        resolveUploadPath(
          pattern,
          buildPatternTokens({
            metadata: {
              publishedYear: 2023,
              seriesName: membership.seriesName,
              seriesIndex: membership.seriesIndex,
              seriesMemberships: [membership],
            },
            originalStem: 'book',
            format: 'cbr',
          }),
          'cbr',
        );

      it.each([
        ['an issue with a volume', 'issue', '1', 'SuperHero/2023 - Volume 01/SuperHero - Volume 01 - 03.cbr'],
        ['a chapter with a volume', 'chapter', '2.5', 'SuperHero/2023 - Volume 02.5/SuperHero - Volume 02.5 - 03.cbr'],
        ['an issue with no volume', 'issue', null, 'SuperHero/SuperHero - 03.cbr'],
        ['a collected volume', 'volume', '1', 'SuperHero/SuperHero - 03.cbr'],
        ['an unclassified book', null, '1', 'SuperHero/SuperHero - 03.cbr'],
      ] as const)('files %s', (_case, unit, volumeIndex, expected) => {
        expect(path({ seriesName: 'SuperHero', seriesIndex: '3', unit, volumeIndex })).toBe(expected);
      });

      it('leaves the token out for a book in no series', () => {
        const tokens = buildPatternTokens({ metadata: { title: 'One Shot' }, originalStem: 'book', format: 'cbz' });
        expect(tokens).not.toHaveProperty('volume');
        expect(resolveUploadPath('<Volume {volume} - >{title}', tokens, 'cbz')).toBe('One Shot.cbz');
      });

      it('reads each series by position', () => {
        const tokens = buildPatternTokens({
          metadata: {
            seriesMemberships: [
              { seriesName: 'Doom Patrol', seriesIndex: '4', unit: 'issue', volumeIndex: '2' },
              { seriesName: 'Event', seriesIndex: '9', unit: 'issue', volumeIndex: '10' },
              { seriesName: 'Omnibus', seriesIndex: '1', unit: 'volume', volumeIndex: '3' },
            ],
          },
          originalStem: 'book',
          format: 'cbz',
        });
        expect(resolveUploadPath('{volume} {volume[0]} {volume[1]}< {volume[2]}>< {volume[3]}>', tokens, 'cbz')).toBe('02 02 10.cbz');
      });

      it('reads the volume of a file not saved yet from its own unit and volume', () => {
        const incoming = { seriesName: 'Batman', seriesIndex: '17', seriesUnit: 'issue', seriesVolumeIndex: '2' } as const;
        const tokens = buildPatternTokens({ metadata: incoming, originalStem: 'book', format: 'cbz' });
        expect(tokens.volume).toBe('02');
      });
    });

    it('keeps an additional series name within one folder with either sanitization setting', () => {
      const tokens = buildPatternTokens({
        metadata: { seriesMemberships: [{ seriesName: 'Primary' }, { seriesName: 'Science/Fantasy' }] },
        originalStem: 'book',
        format: 'epub',
      });
      for (const sanitizeForCrossPlatform of [false, true]) {
        expect(resolveUploadPath('{series[1]}/{originalFilename}', tokens, 'epub', { sanitizeForCrossPlatform })).toBe('Science_Fantasy/book.epub');
      }
    });

    it('resolves position zero for books with only legacy primary fields', () => {
      const tokens = buildPatternTokens({ metadata, originalStem: 'book', format: 'epub' });
      expect(resolveUploadPath('{series[0]} {seriesIndex[0]}<{series[1]}>', tokens, 'epub')).toBe('Dune Chronicles 01.epub');
    });

    it.each([
      [1965, 2019, 'Dune (1965).epub'],
      [null, 2019, 'Dune (2019).epub'],
      [1965, null, 'Dune (1965).epub'],
      [null, null, 'Dune.epub'],
    ] as const)('resolves first year %s and edition year %s using explicit fallback', (first, edition, expected) => {
      const tokens = buildPatternTokens({
        metadata: { title: 'Dune', originalPublishedYear: first, publishedYear: edition },
        originalStem: 'dune',
        format: 'epub',
      });
      expect(tokens.firstPublishedYear).toBe(first?.toString());
      expect(tokens.year).toBe(edition?.toString());
      expect(resolveUploadPath('{title}< ({firstPublishedYear})| ({year})|>', tokens, 'epub')).toBe(expected);
    });

    it('joins multiple authors with comma', () => {
      const tokens = buildPatternTokens({ metadata, authors: ['Author A', 'Author B'], originalStem: 'book', format: 'pdf' });
      expect(tokens['authors']).toBe('Author A, Author B');
    });

    it('joins multiple narrators with comma', () => {
      const tokens = buildPatternTokens({ metadata, narrators: ['Simon Vance', 'Scott Brick'], originalStem: 'dune', format: 'm4b' });
      expect(tokens['narrators']).toBe('Simon Vance, Scott Brick');
    });

    it('omits narrators when none are given', () => {
      expect(buildPatternTokens({ metadata, originalStem: 'dune', format: 'epub' })['narrators']).toBeUndefined();
      expect(buildPatternTokens({ metadata, narrators: [], originalStem: 'dune', format: 'epub' })['narrators']).toBeUndefined();
    });

    it('includes the library token when a library name is given', () => {
      const tokens = buildPatternTokens({ metadata, originalStem: 'dune', format: 'epub', libraryName: 'Science Fiction' });
      expect(tokens['library']).toBe('Science Fiction');
    });

    it('omits the library token when no library name is given', () => {
      expect(buildPatternTokens({ metadata, originalStem: 'dune', format: 'epub' })['library']).toBeUndefined();
      expect(buildPatternTokens({ metadata, originalStem: 'dune', format: 'epub', libraryName: '' })['library']).toBeUndefined();
    });

    it('omits tokens for null metadata fields', () => {
      const tokens = buildPatternTokens({
        metadata: {
          title: null,
          subtitle: null,
          publisher: null,
          language: null,
          isbn13: null,
          publishedYear: null,
          seriesName: null,
          seriesIndex: null,
        },
        originalStem: 'file',
        format: 'epub',
      });

      expect(tokens).toEqual({ originalFilename: 'file', extension: 'epub' });
    });

    it('includes only non-null fields', () => {
      const tokens = buildPatternTokens({
        metadata: { title: 'Test', publishedYear: 2023 },
        originalStem: 'test',
        format: 'pdf',
      });

      expect(Object.keys(tokens).sort()).toEqual(['extension', 'originalFilename', 'title', 'year'].sort());
    });

    it('formats decimal series index tokens without precision artifacts', () => {
      const tokens = buildPatternTokens({ metadata: { ...metadata, seriesIndex: '5.02' }, originalStem: 'book', format: 'epub' });

      expect(tokens['seriesIndex']).toBe('05.02');
    });

    it('normalizes legacy numeric series indexes and omits malformed runtime values', () => {
      const legacy = buildPatternTokens({
        metadata: { ...metadata, seriesIndex: 3 } as never,
        originalStem: 'book',
        format: 'epub',
      });
      const malformed = buildPatternTokens({
        metadata: { ...metadata, seriesIndex: 'volume-three' } as never,
        originalStem: 'book',
        format: 'epub',
      });

      expect(legacy['seriesIndex']).toBe('03');
      expect(malformed['seriesIndex']).toBeUndefined();
    });

    it('emits readaloud only for an EPUB with media overlays', () => {
      expect(buildPatternTokens({ metadata, originalStem: 'book', format: 'epub', mediaOverlayAvailable: true })['readaloud']).toBe('readaloud');
      expect(buildPatternTokens({ metadata, originalStem: 'book', format: 'EPUB', mediaOverlayAvailable: true })['readaloud']).toBe('readaloud');
      expect(buildPatternTokens({ metadata, originalStem: 'book', format: 'epub', mediaOverlayAvailable: false })['readaloud']).toBeUndefined();
      expect(buildPatternTokens({ metadata, originalStem: 'book', format: 'm4b', mediaOverlayAvailable: true })['readaloud']).toBeUndefined();
    });
  });

  describe('patternReferencesPrimaryVolume', () => {
    it.each([
      ['{series}/<Volume {volume}/>{title}', true],
      ['{volume[0]:upper}', true],
      ['{volume[1]}', false],
      ['Volume {seriesIndex}', false],
    ])('%s: %s', (pattern, expected) => {
      expect(patternReferencesPrimaryVolume(pattern)).toBe(expected);
    });
  });

  describe('patternReferencesToken', () => {
    it('matches a token with or without a modifier', () => {
      expect(patternReferencesToken('{title}< ({readaloud})>', 'readaloud')).toBe(true);
      expect(patternReferencesToken('{readaloud:upper}', 'readaloud')).toBe(true);
    });

    it('does not match a prefix, literal text, or another token', () => {
      expect(patternReferencesToken('{readaloudEdition}', 'readaloud')).toBe(false);
      expect(patternReferencesToken('readaloud {title}', 'readaloud')).toBe(false);
      expect(patternReferencesToken('{title}', 'readaloud')).toBe(false);
    });
  });
});
