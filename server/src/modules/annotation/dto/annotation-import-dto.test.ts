import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { ANNOTATION_IMPORT_MAX_BOOK_ROWS } from '@bookorbit/types';

import { AnnotationImportCheckDto, AnnotationImportDto } from './annotation-import.dto';

async function errorsOf(type: new () => object, body: object): Promise<number> {
  return (await validate(plainToInstance(type, body), { whitelist: true, forbidNonWhitelisted: true })).length;
}

describe('annotation import DTOs', () => {
  it('accept the rows a read answers with, empty fields included', async () => {
    const row = { text: 'One', note: null, color: null, style: null, chapter: null, cfi: null, highlightedAt: null };
    expect(await errorsOf(AnnotationImportDto, { bookId: 1, rows: [row] })).toBe(0);
    expect(
      await errorsOf(AnnotationImportDto, {
        bookId: 1,
        restoreDeleted: true,
        rows: [{ ...row, color: '#FACC15', style: 'invert', highlightedAt: '2024-03-01T10:20:30.000Z' }],
      }),
    ).toBe(0);
    expect(await errorsOf(AnnotationImportCheckDto, { bookId: 1, rows: [{ text: 'One', cfi: null }] })).toBe(0);
  });

  it('refuse blank text, unknown values and more rows than one book may hold', async () => {
    for (const row of [{ text: ' ' }, { text: 'One', color: 'yellow' }, { text: 'One', style: 'bold' }, { text: 'One', highlightedAt: 'May' }]) {
      expect(await errorsOf(AnnotationImportDto, { bookId: 1, rows: [row] })).toBe(1);
    }
    expect(await errorsOf(AnnotationImportCheckDto, { bookId: 1, rows: [] })).toBe(1);
    expect(
      await errorsOf(AnnotationImportCheckDto, {
        bookId: 1,
        rows: Array.from({ length: ANNOTATION_IMPORT_MAX_BOOK_ROWS + 1 }, () => ({ text: 'One' })),
      }),
    ).toBe(1);
  });
});
