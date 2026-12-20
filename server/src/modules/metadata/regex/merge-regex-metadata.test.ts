import { readIssuePath } from '@bookorbit/types';

import type { ParsedBookData } from '../extractors/format-extractor.interface';
import { decideRegexFields, mergeRegexMetadata, silentPathKeepsVolume } from './merge-regex-metadata';

const chapter = { seriesName: 'Berserk', seriesIndex: '12', seriesUnit: 'chapter' as const, seriesVolumeIndex: '3' };
const file = (seriesIndex: string | null) => ({ seriesName: 'Berserk', seriesIndex, authors: [], genres: [], cover: null });

describe('a path that names no volume', () => {
  const stored = { seriesName: 'Batman', seriesIndex: '17', seriesVolumeIndex: '2' };

  it.each([
    ['the same number', { seriesName: 'Batman', seriesIndex: '17' }],
    ['the same number written differently', { seriesName: 'batman', seriesIndex: '017' }],
    ['a series name nothing supplied', { seriesName: undefined, seriesIndex: '17' }],
  ])('keeps the stored one at %s', (_case, next) => {
    expect(silentPathKeepsVolume(stored, next)).toBe(true);
  });

  it.each([
    ['another number', stored, { seriesName: 'Batman', seriesIndex: '18' }],
    ['no number', stored, { seriesName: 'Batman', seriesIndex: null }],
    ['another series', stored, { seriesName: 'Detective Comics', seriesIndex: '17' }],
    ['no series', stored, { seriesName: null, seriesIndex: '17' }],
    ['a book with no volume', { ...stored, seriesVolumeIndex: null }, { seriesName: 'Batman', seriesIndex: '17' }],
    ['a book with no metadata', undefined, { seriesName: 'Batman', seriesIndex: '17' }],
  ])('keeps nothing at %s', (_case, current, next) => {
    expect(silentPathKeepsVolume(current, next)).toBe(false);
  });
});

describe('path rule units', () => {
  it('takes the unit with the number when the rule leads', () => {
    expect(decideRegexFields(file('5'), chapter, true, { units: true })).toMatchObject({
      seriesIndex: '12',
      seriesUnit: 'chapter',
      seriesVolumeIndex: '3',
    });
  });

  it('takes the unit when the file supplied the same number', () => {
    const decided = decideRegexFields(file('012'), chapter, false, { units: true });

    expect(decided).not.toHaveProperty('seriesIndex');
    expect(decided).toMatchObject({ seriesUnit: 'chapter', seriesVolumeIndex: '3' });
  });

  it('leaves the unit undecided when the file kept a different number', () => {
    expect(decideRegexFields(file('5'), chapter, false, { units: true })).not.toHaveProperty('seriesUnit');
  });

  it('clears a stored unit when the rule read a number with no marker', () => {
    expect(decideRegexFields(null, { seriesIndex: '7' }, true, { units: true })).toMatchObject({ seriesUnit: null, seriesVolumeIndex: null });
  });

  it('decides no unit outside comics', () => {
    expect(decideRegexFields(null, chapter, true, { units: false })).not.toHaveProperty('seriesUnit');
    expect(decideRegexFields(null, chapter, true)).not.toHaveProperty('seriesUnit');
  });

  it('carries the decided unit into the merged metadata', () => {
    expect(mergeRegexMetadata(file('12'), chapter, false, { units: true })).toMatchObject({
      seriesIndex: '12',
      seriesUnit: 'chapter',
      seriesVolumeIndex: '3',
    });
    expect(mergeRegexMetadata(file('5'), chapter, false, { units: true })).not.toHaveProperty('seriesUnit');
  });
});

describe('a path that names a magazine issue', () => {
  const fieldsOf = (path: string) => {
    const issue = readIssuePath(path);
    return { title: issue.title, seriesName: issue.seriesName!, issue };
  };
  const exported: ParsedBookData = {
    title: 'Layout 1',
    seriesName: 'InDesign exports',
    seriesIndex: '9',
    seriesUnit: 'chapter',
    seriesVolumeIndex: '2',
    seriesTotalBooks: 12,
    isbn10: '0306406152',
    isbn13: '9780306406157',
    publishedDate: '2011-02-03',
    publishedYear: 2011,
    publisher: 'Ziff-Davis',
    authors: [{ name: 'Prepress', sortName: null }],
    genres: ['Pulp'],
    cover: null,
  };

  it.each([true, false])('names the issue over what the file says, whether the path leads or not: %s', (preferRegex) => {
    const merged = mergeRegexMetadata(exported, fieldsOf('Amazing Stories/Amazing Stories July 1928 No. 4'), preferRegex);

    expect(merged).toMatchObject({
      title: 'Amazing Stories July 1928 No. 4',
      seriesName: 'Amazing Stories',
      seriesIndex: '4',
      publishedDate: '1928-07-01',
      publishedYear: 1928,
      issue: { number: '4', date: { date: '1928-07-01', precision: 'month', endDate: null } },
      publisher: 'Ziff-Davis',
      authors: [{ name: 'Prepress', sortName: null }],
      genres: ['Pulp'],
    });
  });

  it('drops what a file may only say of a book, and leaves out, not clears, what the name does not say', () => {
    const merged = mergeRegexMetadata(exported, fieldsOf('Amazing Stories/Scan'), false);

    expect(merged.seriesTotalBooks).toBeNull();
    for (const field of ['isbn10', 'isbn13', 'seriesIndex', 'seriesUnit', 'seriesVolumeIndex', 'publishedDate', 'publishedYear'] as const) {
      expect(merged[field], field).toBeUndefined();
    }
    expect(merged.issue!.date).toBeNull();
  });

  it('gives an issue known by its year a year and no date', () => {
    expect(decideRegexFields(null, fieldsOf('Edge/Edge 14-1993'), false)).toMatchObject({
      seriesIndex: '14',
      publishedYear: 1993,
      publishedDate: undefined,
      issue: { date: { date: '1993-01-01', precision: 'year', endDate: null } },
    });
  });

  describe('dated by ComicInfo', () => {
    const comic = (date: Partial<ParsedBookData>): ParsedBookData => ({
      authors: [],
      genres: [],
      cover: null,
      comicMetadata: {} as ParsedBookData['comicMetadata'],
      ...date,
    });
    const dateOf = (base: ParsedBookData | null, path = 'Edge/Scan') => decideRegexFields(base, fieldsOf(path), false).issue!.date;

    it('fills in for a name without a date, as exactly as it is known', () => {
      expect(dateOf(comic({ publishedDate: '1993-07-15', publishedYear: 1993 }))).toEqual({ date: '1993-07-15', precision: 'day', endDate: null });
      expect(dateOf(comic({ publishedYear: 1993, publishedMonth: 7 }))).toEqual({ date: '1993-07-01', precision: 'month', endDate: null });
    });

    it('does not fill in with a year alone, the file date of a PDF, or over the date in the name', () => {
      expect(dateOf(comic({ publishedYear: 1993 }))).toBeNull();
      expect(dateOf({ ...comic({ publishedDate: '2011-02-03', publishedYear: 2011 }), comicMetadata: null })).toBeNull();
      expect(dateOf(null)).toBeNull();
      expect(dateOf(comic({ publishedDate: '1993-07-15' }), 'Edge/Edge August 1993')).toMatchObject({ date: '1993-08-01' });
    });
  });
});

describe('a Sort Title carried by the file', () => {
  const withSortTitle: ParsedBookData = { title: 'The Hobbit', sortTitle: 'Hobbit, The', authors: [], genres: [], cover: null };

  it('stays when the rules leave the title alone', () => {
    expect(mergeRegexMetadata(withSortTitle, { seriesName: 'Middle-earth' }, true)).toMatchObject({ title: 'The Hobbit', sortTitle: 'Hobbit, The' });
    expect(mergeRegexMetadata(withSortTitle, { title: 'The Hobbit' }, true)).toMatchObject({ sortTitle: 'Hobbit, The' });
  });

  it('is dropped when the rules replace the title it described', () => {
    expect(mergeRegexMetadata(withSortTitle, { title: 'There and Back Again' }, true)).not.toHaveProperty('sortTitle');
  });

  it('stays when the file leads and the rules only fill what it lacks', () => {
    expect(mergeRegexMetadata(withSortTitle, { title: 'There and Back Again' }, false)).toMatchObject({
      title: 'The Hobbit',
      sortTitle: 'Hobbit, The',
    });
  });
});
