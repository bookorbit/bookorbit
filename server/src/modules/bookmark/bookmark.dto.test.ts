import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { BookmarkQueryDto } from './dto/bookmark-query.dto';
import { CreateBookmarkDto } from './dto/create-bookmark.dto';
import { UpdateBookmarkDto } from './dto/update-bookmark.dto';

async function errorsFor(value: Record<string, unknown>) {
  const dto = plainToInstance(CreateBookmarkDto, value);
  return validate(dto, { whitelist: true, forbidNonWhitelisted: true });
}

describe('Bookmark DTO validation', () => {
  it('requires a location: a title alone is rejected', async () => {
    const errors = await errorsFor({ title: 'Chapter 1' });

    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          constraints: expect.objectContaining({
            exactlyOneBookmarkLocation: 'Provide exactly one of cfi or page',
          }),
        }),
      ]),
    );
  });

  it('accepts valid CFI bookmarks and rejects the deleted audio shape', async () => {
    expect((await errorsFor({ title: 'Chapter 1', cfi: 'epubcfi(/6/2)' })).length).toBe(0);
    expect((await errorsFor({ title: '00:01:40', positionSeconds: 100 })).length).toBeGreaterThan(0);
  });

  it('rejects empty title and empty CFI', async () => {
    expect((await errorsFor({ title: '', cfi: 'epubcfi(/6/2)' })).length).toBeGreaterThan(0);
    expect((await errorsFor({ title: 'x', cfi: '' })).length).toBeGreaterThan(0);
  });

  it('enforces CFI and title max lengths', async () => {
    expect((await errorsFor({ title: 'x', cfi: 'a'.repeat(2001) })).length).toBeGreaterThan(0);
    expect((await errorsFor({ title: 'a'.repeat(501), cfi: 'epubcfi(/6/2)' })).length).toBeGreaterThan(0);
  });

  describe('page bookmarks', () => {
    it('accepts a zero-based page with the file it belongs to', async () => {
      expect(await errorsFor({ title: 'Page 1', page: 0, bookFileId: 12 })).toHaveLength(0);
      expect(await errorsFor({ title: 'Page 43', page: 42, bookFileId: 12 })).toHaveLength(0);
      expect(await errorsFor({ title: 'Last', page: 2_147_483_647, bookFileId: 12 })).toHaveLength(0);
    });

    it('rejects a negative, fractional, non-numeric or out-of-range page', async () => {
      expect((await errorsFor({ title: 'x', page: -1, bookFileId: 12 })).map((error) => error.property)).toEqual(['page']);
      expect((await errorsFor({ title: 'x', page: 1.5, bookFileId: 12 })).map((error) => error.property)).toEqual(['page']);
      expect((await errorsFor({ title: 'x', page: '3', bookFileId: 12 })).map((error) => error.property)).toEqual(['page']);
      expect((await errorsFor({ title: 'x', page: 2_147_483_648, bookFileId: 12 })).map((error) => error.property)).toEqual(['page']);
    });

    it('needs the file the page belongs to', async () => {
      const errors = await errorsFor({ title: 'Page 1', page: 0 });

      expect(errors).toEqual([
        expect.objectContaining({ property: 'title', constraints: { pageRequiresBookFile: 'bookFileId is required for page bookmarks' } }),
      ]);
    });

    it('takes exactly one of cfi and page', async () => {
      const both = await errorsFor({ title: 'x', cfi: 'epubcfi(/6/2)', page: 1, bookFileId: 12 });

      expect(both).toEqual([
        expect.objectContaining({ property: 'title', constraints: { exactlyOneBookmarkLocation: 'Provide exactly one of cfi or page' } }),
      ]);
      expect((await errorsFor({ title: 'x', bookFileId: 12 })).length).toBeGreaterThan(0);
    });

    it('reads a null location as absent', async () => {
      expect(await errorsFor({ title: 'x', cfi: null, page: 4, bookFileId: 12 })).toHaveLength(0);
      expect(await errorsFor({ title: 'x', cfi: 'epubcfi(/6/2)', page: null })).toHaveLength(0);
      expect((await errorsFor({ title: 'x', cfi: null, page: null })).length).toBeGreaterThan(0);
    });

    it('still requires a title and rejects fields it does not know, a note among them', async () => {
      expect((await errorsFor({ page: 1, bookFileId: 12 })).map((error) => error.property)).toEqual(['title']);
      expect((await errorsFor({ title: '', page: 1, bookFileId: 12 })).map((error) => error.property)).toEqual(['title']);
      expect((await errorsFor({ title: 'x', page: 1, bookFileId: 12, note: 'later' })).map((error) => error.property)).toEqual(['note']);
      expect((await errorsFor({ title: 'x', page: 1, bookFileId: 12, pageIndex: 1 })).map((error) => error.property)).toEqual(['pageIndex']);
    });

    it('keeps every request that was valid before valid', async () => {
      expect(await errorsFor({ title: 'Chapter 1', cfi: 'epubcfi(/6/2)' })).toHaveLength(0);
      expect(await errorsFor({ title: 'Chapter 1', cfi: 'epubcfi(/6/2)', bookFileId: 3 })).toHaveLength(0);
    });
  });

  describe('BookmarkQueryDto', () => {
    async function queryErrors(value: Record<string, unknown>) {
      return validate(plainToInstance(BookmarkQueryDto, value), { whitelist: true, forbidNonWhitelisted: true });
    }

    it('takes no filter, readerFileId, kind=page, or both', async () => {
      expect(await queryErrors({})).toHaveLength(0);
      expect(await queryErrors({ readerFileId: '9' })).toHaveLength(0);
      expect(await queryErrors({ kind: 'page' })).toHaveLength(0);
      expect(await queryErrors({ kind: 'page', readerFileId: '9' })).toHaveLength(0);
      expect(plainToInstance(BookmarkQueryDto, { kind: 'page', readerFileId: '9' })).toMatchObject({ kind: 'page', readerFileId: 9 });
    });

    it('rejects any other kind and unknown parameters', async () => {
      expect((await queryErrors({ kind: 'cfi' })).map((error) => error.property)).toEqual(['kind']);
      expect((await queryErrors({ kind: '' })).map((error) => error.property)).toEqual(['kind']);
      expect((await queryErrors({ kind: 'page', page: '3' })).map((error) => error.property)).toEqual(['page']);
    });
  });

  describe('UpdateBookmarkDto', () => {
    async function updateErrors(value: Record<string, unknown>) {
      return validate(plainToInstance(UpdateBookmarkDto, value), { whitelist: true, forbidNonWhitelisted: true });
    }

    it('accepts an empty patch, a title, a note and a null note', async () => {
      expect(await updateErrors({})).toHaveLength(0);
      expect(await updateErrors({ title: 'Renamed' })).toHaveLength(0);
      expect(await updateErrors({ note: 'Why I marked this' })).toHaveLength(0);
      expect(await updateErrors({ note: null })).toHaveLength(0);
    });

    it('trims the title and turns a blank note into null', () => {
      const dto = plainToInstance(UpdateBookmarkDto, { title: '  Renamed  ', note: '   ' });
      expect(dto.title).toBe('Renamed');
      expect(dto.note).toBeNull();
      expect(plainToInstance(UpdateBookmarkDto, { note: '  kept  ' }).note).toBe('kept');
    });

    it('rejects a blank or null title, and over-long fields', async () => {
      expect((await updateErrors({ title: '   ' })).map((error) => error.property)).toEqual(['title']);
      expect((await updateErrors({ title: null })).map((error) => error.property)).toEqual(['title']);
      expect((await updateErrors({ title: 'a'.repeat(501) })).map((error) => error.property)).toEqual(['title']);
      expect(await updateErrors({ title: 'a'.repeat(500) })).toHaveLength(0);
      expect((await updateErrors({ note: 'a'.repeat(4001) })).map((error) => error.property)).toEqual(['note']);
      expect(await updateErrors({ note: 'a'.repeat(4000) })).toHaveLength(0);
    });

    it('rejects fields it does not know, including a location change', async () => {
      expect((await updateErrors({ cfi: 'epubcfi(/6/4)' })).map((error) => error.property)).toEqual(['cfi']);
    });
  });
});
