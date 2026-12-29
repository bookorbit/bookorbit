import { describe, expect, it } from 'vitest';

import { AnnotationExportService } from './annotation-export.service';
import type { HubAnnotationRow } from './annotation.repository';

function makeRow(overrides: Partial<HubAnnotationRow> = {}): HubAnnotationRow {
  return {
    id: 1,
    userId: 7,
    bookId: 20,
    text: 'The quick brown fox',
    color: '#FACC15',
    style: 'highlight',
    note: null,
    chapterTitle: 'Chapter 1',
    origin: 'web',
    version: 1,
    deletedAt: null,
    deviceCreatedAt: null,
    deviceUpdatedAt: null,
    sourceCreatedAt: null,
    createdAt: new Date('2026-06-01T10:00:00Z'),
    updatedAt: new Date('2026-06-01T10:00:00Z'),
    cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
    cfiStatus: 'exact',
    cfiExtras: null,
    bookTitle: 'Test Book',
    author: null,
    isbn: null,
    jumpFileId: 10,
    pageno: null,
    xpointer: null,
    ...overrides,
  } as HubAnnotationRow;
}

describe('AnnotationExportService', () => {
  const service = new AnnotationExportService();

  it('renders markdown grouped by book and chapter with quotes and notes', () => {
    const rows = [
      makeRow(),
      makeRow({ id: 2, text: 'Second highlight', note: 'my note', chapterTitle: 'Chapter 2' }),
      makeRow({ id: 3, bookId: 21, bookTitle: 'Another Book', chapterTitle: null, text: 'Other book text', origin: 'koreader' }),
    ];

    const result = service.export(rows, 'md', 'library');

    expect(result.contentType).toContain('markdown');
    expect(result.filename).toMatch(/^library-annotations-\d{4}-\d{2}-\d{2}\.md$/);
    expect(result.content).toContain('## Test Book');
    expect(result.content).toContain('### Chapter 1');
    expect(result.content).toContain('> The quick brown fox');
    expect(result.content).toContain('Note: my note');
    expect(result.content).toContain('## Another Book');
    expect(result.content).toContain('koreader');
  });

  it('renders one escaped author byline per book, including books with the same title', () => {
    const author = 'Ada *Parker*,\nJo Reed';
    const rows = [makeRow({ author }), makeRow({ id: 2, author }), makeRow({ id: 3, bookId: 21, author: 'Sam Lane' })];

    const { content } = service.export(rows, 'md', 'library');

    expect(content.split('\n').filter((line) => line.startsWith('*by '))).toEqual(['*by Ada \\*Parker\\*, Jo Reed*', '*by Sam Lane*']);
    expect(content).toContain('## Test Book\n\n*by Ada \\*Parker\\*, Jo Reed*\n\n### Chapter 1');
    expect(content).toContain('## Test Book\n\n*by Sam Lane*\n\n### Chapter 1');
  });

  it('quotes each paragraph of a multi-paragraph highlight without the source indentation', () => {
    const rows = [makeRow({ text: 'Oh, the laundry.\n\t\t\tOh, the laundry.\r\n                  Again.', note: '\tfirst\n\n   second' })];

    const result = service.export(rows, 'md', 'book-20');

    expect(result.content).toContain('> Oh, the laundry.\n>\n> Oh, the laundry.\n>\n> Again.');
    expect(result.content).toContain('Note: first\n\nsecond');
    expect(result.content).not.toMatch(/\t|> {2}/);
  });

  it('writes the page in place of the quote for a note on a comic page', () => {
    const rows = [makeRow({ text: '', note: 'The splash mirrors issue 1.', cfi: null, cfiStatus: null, pageno: 7, chapterTitle: null })];

    const result = service.export(rows, 'md', 'book-20');

    expect(result.content).toContain('## Test Book\n\nPage 7\n\nNote: The splash mirrors issue 1.');
    expect(result.content).not.toMatch(/^>/m);
  });

  it('escapes CSV fields containing quotes, commas and newlines', () => {
    const rows = [
      makeRow({ text: 'He said "hi", twice\nand left', note: 'plain', author: 'Ada "A.J." Parker, Jo Reed', isbn: '9780141439587' }),
      makeRow({ id: 2 }),
    ];

    const result = service.export(rows, 'csv', 'book-20');

    expect(result.contentType).toContain('csv');
    expect(result.content).toContain('"He said ""hi"", twice\nand left"');
    const [header, authoredRow, anonymousRow] = result.content.split('\r\n');
    expect(header).toBe('book,chapter,text,note,color,style,origin,page,cfi,xpointer,highlightedAt,createdAt,author,isbn');
    expect(authoredRow).toMatch(/,"Ada ""A\.J\."" Parker, Jo Reed",9780141439587$/);
    expect(anonymousRow).toMatch(/,,$/);
  });

  it('renders JSON with stable fields', () => {
    const result = service.export([makeRow({ author: 'Ada Parker, Jo Reed' }), makeRow({ id: 2 })], 'json', 'library');

    const parsed = JSON.parse(result.content) as Array<Record<string, unknown>>;
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      id: 1,
      bookTitle: 'Test Book',
      author: 'Ada Parker, Jo Reed',
      text: 'The quick brown fox',
      origin: 'web',
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
    });
    expect(parsed[1]).toHaveProperty('author', null);
    expect(parsed[1]).toHaveProperty('isbn', null);
  });

  it('exports source time and KOReader position while preserving ingestion time', () => {
    const result = service.export(
      [
        makeRow({
          origin: 'koreader',
          sourceCreatedAt: new Date('2026-01-15T16:30:00.000Z'),
          createdAt: new Date('2026-09-06T17:10:19.332Z'),
          cfi: null,
          pageno: 123,
          xpointer: '/body/DocFragment[5]/body/p[2]/text().0',
        }),
      ],
      'json',
      'library',
    );

    expect(JSON.parse(result.content)).toEqual([
      expect.objectContaining({
        page: 123,
        cfi: null,
        xpointer: '/body/DocFragment[5]/body/p[2]/text().0',
        highlightedAt: '2026-01-15T16:30:00.000Z',
        createdAt: '2026-09-06T17:10:19.332Z',
      }),
    ]);
  });
});
