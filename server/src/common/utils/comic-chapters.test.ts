import { describe, expect, it } from 'vitest';
import { comicChapterCount, comicChapterFiles, comicChapters, comicVolumePercentage } from '@bookorbit/types';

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

  it('knows a group as one however its name is written', () => {
    const chapters = comicChapters(['[GroupA] Chapter 1.cbz', 'GroupA_Chapter 2.cbz', 'GroupB_Chapter 2.cbz'].map((name, id) => file(id, name)));
    const groupOf = (id: number) => chapters.find((chapter) => chapter.file.id === id)!.group;

    expect(groupOf(0)).toBe(groupOf(1));
    expect(groupOf(1)).not.toBe(groupOf(2));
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

  it('leaves a book of whole volumes alone, even with a year in their names', () => {
    expect(names('A Silent Voice v02 (2015) (Digital).cbz', 'A Silent Voice v01 (2015) (Digital).cbz')).toEqual([]);
    expect(names('Berserk Vol. 1.cbz', 'Berserk Vol. 2.cbz')).toEqual([]);
  });

  it('leaves a main file beside its extras alone', () => {
    expect(names('Berserk.cbz', 'Berserk Extras.cbz')).toEqual([]);
    expect(names('Chapter 1.cbz', 'Chapter 2.cbz', 'random scan.cbz')).toEqual([]);
  });

  it('needs every chapter named the same way, with a marker or by number alone', () => {
    expect(names('Chapter 1.cbz', '002.cbz')).toEqual([]);
  });

  it('needs at least two different chapters beside any extras', () => {
    expect(names('Chapter 1.cbz', 'Omake.cbz')).toEqual([]);
  });

  it('keeps a numbered bonus chapter with the extras', () => {
    expect(names('Chapter 2.cbz', 'Bonus Chapter 1.cbz', 'Chapter 1.cbz')).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'Bonus Chapter 1.cbz']);
  });

  it('takes the number written before a title over one inside it, and passes over digits in a series name', () => {
    expect(names('002 - Part 1.cbz', '001 - Part 2.cbz')).toEqual(['001 - Part 2.cbz', '002 - Part 1.cbz']);
    expect(names('002 - Part 1 - Dusk.cbz', '001 - Part 2 - Dawn.cbz')).toEqual(['001 - Part 2 - Dawn.cbz', '002 - Part 1 - Dusk.cbz']);
    expect(names('Fate 2 013.cbz', 'Fate 2 012.cbz')).toEqual(['Fate 2 012.cbz', 'Fate 2 013.cbz']);
  });

  it('reads the file name alone from a Windows path', () => {
    const windows = (id: number, name: string) => ({ id, absolutePath: `C:\\Manga\\Chapter 99\\Extras\\${name}`, format: 'cbz', role: 'content' });
    const chapters = comicChapters([windows(1, '002.cbz'), windows(2, '001.cbz'), windows(3, 'Omake.cbz')]);
    expect(chapters.map((chapter) => chapter.number)).toEqual(['1', '2', null]);
  });

  it('counts a chapter held by two groups once', () => {
    expect(
      comicChapterCount(['GroupA_Chapter 1.cbz', 'GroupB_Chapter 1.cbz', 'GroupA_Chapter 2.cbz', 'Omake.cbz'].map((name, id) => file(id, name))),
    ).toBe(3);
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

  it('counts a chapter once, at its furthest read copy', () => {
    const withCopy = [...volume, { ...file(4, 'Chapter 3.cbr'), percentage: 0 }];
    expect(comicVolumePercentage(withCopy, 3, 100)).toBe(100);
    expect(comicVolumePercentage(withCopy, 4, 40)).toBe(80);
  });
});
