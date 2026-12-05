import { describe, expect, it } from 'vitest';
import { ANNOTATION_IMPORT_ERROR_CODES, ANNOTATION_IMPORT_MAX_BOOK_ROWS, ANNOTATION_IMPORT_MAX_ROWS } from '@bookorbit/types';

import { AnnotationExportService } from './annotation-export.service';
import { AnnotationImportFileError, importedColor, importedDate, parseAnnotationImportFile } from './annotation-import-file';

function parse(content: string) {
  return parseAnnotationImportFile(Buffer.from(content, 'utf-8'));
}

function codeOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof AnnotationImportFileError ? error.code : 'other';
  }
}

describe('parseAnnotationImportFile', () => {
  it('reads a file with only a book and a text column', () => {
    expect(parse('book,text\nWalden,Simplify\n')).toEqual({
      skippedRows: 0,
      books: [
        {
          title: 'Walden',
          author: null,
          isbn: null,
          rows: [{ text: 'Simplify', note: null, color: null, style: null, chapter: null, cfi: null, highlightedAt: null }],
        },
      ],
    });
  });

  it('keeps commas, doubled quotes and line breaks inside quoted values', () => {
    const file = parse('book,text,note\r\n"Walden, or Life in the Woods","He said ""simplify"",\r\ntwice.",  \r\n');
    expect(file.books[0]).toMatchObject({ title: 'Walden, or Life in the Woods', rows: [{ text: 'He said "simplify",\ntwice.', note: null }] });
  });

  it('reads semicolon and tab files, a byte order mark, and headers in any case or spacing', () => {
    expect(parse('﻿Book;Text\nEmma;Seldom').books[0].title).toBe('Emma');
    expect(parse('Book Title\tHighlight\tHighlighted at\nEmma\tSeldom\t2024-03-01 10:20:30').books[0].rows[0]).toMatchObject({
      text: 'Seldom',
      highlightedAt: '2024-03-01T10:20:30.000Z',
    });
  });

  it('reads a file saved in the Windows code page', () => {
    const buffer = Buffer.concat([Buffer.from('book,text\nJane Eyre,caf'), Buffer.from([0xe9])]);
    expect(parseAnnotationImportFile(buffer).books[0].rows[0].text).toBe('café');
  });

  it('gathers rows by book and counts those with no book or no text', () => {
    const file = parse('book,author,text\nEmma,Jane Austen,One\nWalden,,Two\nEMMA,jane austen,Three\n,Nobody,Four\nEmma,Jane Austen,\n');
    expect(file.skippedRows).toBe(2);
    expect(file.books.map((book) => [book.title, book.rows.map((row) => row.text)])).toEqual([
      ['Emma', ['One', 'Three']],
      ['Walden', ['Two']],
    ]);
  });

  it('keeps one of two copies of a highlight, with its note, and keeps the same words at two places apart', () => {
    const file = parse('book,text,note,cfi\nEmma,Badly done!,,\nEmma,badly done,The turn,\nEmma,Badly done!,,epubcfi(/6/2!/4/2)\n');
    expect(file.books[0].rows.map((row) => [row.text, row.note, row.cfi])).toEqual([
      ['Badly done!', 'The turn', null],
      ['Badly done!', null, 'epubcfi(/6/2!/4/2)'],
    ]);
  });

  it('keeps two books apart when their ISBN differs and ignores an ISBN that is not one', () => {
    const file = parse('book,isbn,text\nEmma,978-0-14-143958-7,One\nEmma,not an isbn,Two\n');
    expect(file.books.map((book) => book.isbn)).toEqual(['9780141439587', null]);
  });

  it('reads back what the CSV and JSON exports write', () => {
    const at = new Date('2024-03-01T10:20:30.000Z');
    const exported = {
      id: 1,
      bookId: 2,
      bookTitle: 'Emma, a novel',
      author: 'Jane Austen',
      isbn: '9780141439587',
      chapterTitle: 'Chapter 43',
      text: 'It was "badly done"',
      note: 'Line one\nLine two',
      color: '#FACC15',
      style: 'underline',
      origin: 'kobo',
      pageno: 12,
      cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
      xpointer: null,
      sourceCreatedAt: at,
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
    };
    const service = new AnnotationExportService();
    for (const format of ['csv', 'json'] as const) {
      const file = parse(service.export([exported as never], format, 'library').content);
      expect(file).toEqual({
        skippedRows: 0,
        books: [
          {
            title: 'Emma, a novel',
            author: 'Jane Austen',
            isbn: '9780141439587',
            rows: [
              {
                text: 'It was "badly done"',
                note: 'Line one\nLine two',
                color: '#FACC15',
                style: 'underline',
                chapter: 'Chapter 43',
                cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)',
                highlightedAt: at.toISOString(),
              },
            ],
          },
        ],
      });
    }
  });

  it('says why a file cannot be read', () => {
    expect(codeOf(() => parse('title only\nEmma'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.missingColumns);
    expect(codeOf(() => parse('[{"foo":1}]'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.missingColumns);
    expect(codeOf(() => parse('[{"book":'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.unreadable);
    expect(codeOf(() => parse('{"book":"Emma","text":"One"}'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.unreadable);
    expect(codeOf(() => parse('book,text\nEmma,"never closed'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.unreadable);
    expect(codeOf(() => parse('  \n'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.empty);
    expect(codeOf(() => parse('book,text\n'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.empty);
    expect(codeOf(() => parse('[]'))).toBe(ANNOTATION_IMPORT_ERROR_CODES.empty);
  });

  it('refuses more highlights than it takes, in the file or in one book', () => {
    const rows = (count: number, book: (i: number) => string) => Array.from({ length: count }, (_, i) => `${book(i)},quote ${i}`).join('\n');
    expect(codeOf(() => parse(`book,text\n${rows(ANNOTATION_IMPORT_MAX_ROWS + 1, (i) => `Book ${i % 50}`)}`))).toBe(
      ANNOTATION_IMPORT_ERROR_CODES.tooManyRows,
    );
    expect(codeOf(() => parse(`book,text\n${rows(ANNOTATION_IMPORT_MAX_BOOK_ROWS + 1, () => 'Emma')}`))).toBe(
      ANNOTATION_IMPORT_ERROR_CODES.tooManyRows,
    );
  });
});

describe('importedColor', () => {
  it('takes a hex color or the name of one the app has', () => {
    expect(importedColor(' #facc15 ')).toBe('#FACC15');
    expect(importedColor('Pink')).toBe('#F472B6');
    expect(importedColor('chartreuse')).toBeNull();
  });
});

describe('importedDate', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');

  it('reads ISO dates, as UTC when they name no zone', () => {
    expect(importedDate('2024-03-01', now)).toBe('2024-03-01T00:00:00.000Z');
    expect(importedDate('2024-03-01T10:20+02:00', now)).toBe('2024-03-01T08:20:00.000Z');
  });

  it('leaves out a date it would have to guess, and one still to come', () => {
    for (const value of ['', '03/04/2024', '2024-13-01', '2027-01-01']) expect(importedDate(value, now)).toBeNull();
  });
});
