import { describe, expect, it } from 'vitest';
import { comicChapterFiles, comicChapters, comicVolumePercentage } from '@bookorbit/types';

const file = (id: number, name: string, role = 'content') => ({
  id,
  absolutePath: `/manga/Series/Volume 01/${name}`,
  format: name.split('.').pop()!,
  role,
});

const names = (...files: string[]) =>
  comicChapterFiles(files.map((name, id) => file(id, name))).map((chapter) => chapter.absolutePath.split('/').pop());

describe('comicChapters', () => {
  it('orders chapters by number, not by name', () => {
    expect(names('Chapter 10.cbz', 'Chapter 2.cbr', 'Chapter 1.cbz')).toEqual(['Chapter 1.cbz', 'Chapter 2.cbr', 'Chapter 10.cbz']);
  });

  it('puts decimal chapters between their neighbours', () => {
    expect(names('c010.5.cbz', 'c011.cbz', 'c010.cbz', 'Chapter 9.1.cbz')).toEqual(['Chapter 9.1.cbz', 'c010.cbz', 'c010.5.cbz', 'c011.cbz']);
  });

  it('puts lettered chapters after the plain one', () => {
    expect(names('Chapter 1B.cbz', 'Chapter 2.cbz', 'Chapter 1A.cbz', 'Chapter 1.cbz')).toEqual([
      'Chapter 1.cbz',
      'Chapter 1A.cbz',
      'Chapter 1B.cbz',
      'Chapter 2.cbz',
    ]);
  });

  it('starts with chapter 0 and ends with unnumbered specials by name', () => {
    expect(names('Omake.cbz', 'Chapter 01.cbz', 'Bonus Chapter.cbz', 'Extra 2 - After Story.cbz', 'Chapter 00.cbz')).toEqual([
      'Chapter 00.cbz',
      'Chapter 01.cbz',
      'Bonus Chapter.cbz',
      'Extra 2 - After Story.cbz',
      'Omake.cbz',
    ]);
  });

  it('reads files named by number alone', () => {
    expect(names('010.cbz', '001.cbz', '002.cbz')).toEqual(['001.cbz', '002.cbz', '010.cbz']);
  });

  it('keeps the copy of every group side by side, the group with the most chapters first', () => {
    const chapters = comicChapters(
      [
        'GroupB_Chapter 10.cbz',
        'GroupA_Chapter 10.cbz',
        'GroupA_Chapter 11.cbz',
        'GroupB_Chapter 9.cbz',
        'GroupA_Chapter 9.cbz',
        '[Solo] Series c011.cbz',
      ].map((name, id) => file(id, name)),
    );

    expect(chapters.map((chapter) => [chapter.number, chapter.release])).toEqual([
      ['9', 'GroupA'],
      ['9', 'GroupB'],
      ['10', 'GroupA'],
      ['10', 'GroupB'],
      ['11', 'GroupA'],
      ['11', 'Solo'],
    ]);
  });

  it('keeps both formats of a chapter stored twice, told apart by format', () => {
    const chapters = comicChapters(['Chapter 1.cbr', 'Chapter 1.cbz', 'Chapter 2.cbz'].map((name, id) => file(id, name)));

    expect(chapters.map((chapter) => [chapter.number, chapter.release])).toEqual([
      ['1', 'CBZ'],
      ['1', 'CBR'],
      ['2', null],
    ]);
  });

  it('leaves a copy without a group name unlabelled beside named groups', () => {
    const chapters = comicChapters(['Art Lapsa_Chapter 3.cbz', 'Chapter 3.cbz', 'Art Lapsa_Chapter 4.cbz'].map((name, id) => file(id, name)));

    expect(chapters.map((chapter) => chapter.release)).toEqual(['Art Lapsa', null, null]);
  });

  it('labels numbered chapters and leaves specials unlabelled', () => {
    const chapters = comicChapters(['Vinland Saga v01 c003.cbz', 'Ch. 1A.cbz', 'Omake.cbz'].map((name, id) => file(id, name)));
    expect(chapters.map((chapter) => chapter.number)).toEqual(['1A', '3', null]);
  });

  it('takes a chapter title from what follows its number, leaving out tags', () => {
    const chapters = comicChapters(
      ['Chapter 225.5_ Afterword.cbz', 'Series c002 - The Long Road [GroupA].cbz', 'Vinland Saga v01 c001.cbz', 'Extra - After Story.cbz'].map(
        (name, id) => file(id, name),
      ),
    );
    expect(chapters.map((chapter) => [chapter.number, chapter.title])).toEqual([
      ['1', null],
      ['2', 'The Long Road'],
      ['225.5', 'Afterword'],
      [null, 'Extra - After Story'],
    ]);
  });

  it('does not read a volume number or a year as a chapter', () => {
    expect(names('A Silent Voice v02 (2015) (Digital).cbz', 'A Silent Voice v01 (2015) (Digital).cbz')).toEqual([
      'A Silent Voice v01 (2015) (Digital).cbz',
      'A Silent Voice v02 (2015) (Digital).cbz',
    ]);
  });

  it('finds no chapters in copies of one issue', () => {
    expect(names('Issue 1.cbz', 'Issue 1.cbr')).toEqual([]);
  });

  it('leaves out covers and other formats', () => {
    const chapters = comicChapterFiles([file(1, 'cover.jpg', 'cover'), file(2, 'Chapter 1.cbz'), file(3, 'notes.pdf')]);
    expect(chapters).toEqual([]);
  });
});

describe('comicVolumePercentage', () => {
  const volume = [
    { ...file(1, 'Chapter 1.cbz'), percentage: 100 },
    { ...file(2, 'Chapter 2.cbz'), percentage: 100 },
    { ...file(3, 'Chapter 3.cbz'), percentage: null },
  ];

  it('is the mean of the chapters with the new progress in place', () => {
    expect(comicVolumePercentage(volume, 3, 40)).toBe(80);
  });

  it('reaches 100 only when the last chapter is finished too', () => {
    expect(comicVolumePercentage(volume, 2, 100)).toBeCloseTo(66.67, 1);
    expect(comicVolumePercentage(volume, 3, 100)).toBe(100);
  });

  it('passes the percentage through for a file outside the chapters', () => {
    expect(comicVolumePercentage(volume, 99, 30)).toBe(30);
    expect(comicVolumePercentage([{ ...file(1, 'Issue.cbz'), percentage: 0 }], 1, 100)).toBe(100);
  });

  it('counts every copy of a chapter, since each is listed to read', () => {
    const withCopy = [...volume, { ...file(4, 'Chapter 3.cbr'), percentage: 0 }];
    expect(comicVolumePercentage(withCopy, 3, 100)).toBe(75);
  });
});
