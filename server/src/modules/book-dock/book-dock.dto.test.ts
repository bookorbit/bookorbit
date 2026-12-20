import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ValidationPipe } from '@nestjs/common';

import { BulkEditBookDockDto, BulkSetTargetDto, FinalizeBookDockDto, UpdateBookDockFileDto } from './dto';
import { toBookDockFilter } from './dto/book-dock-filter';
import { ListBookDockFilesDto } from './dto/list-book-dock-files.dto';
import { normalizeBookDockMetadata } from './book-dock-metadata.utils';

async function errorsFor<T extends object>(dtoClass: new () => T, value: Record<string, unknown>) {
  return validate(plainToInstance(dtoClass, value));
}

describe('BookDock DTO validation', () => {
  it('ListBookDockFilesDto validates enums and transforms pagination numbers', async () => {
    const dto = plainToInstance(ListBookDockFilesDto, {
      status: 'ready',
      page: '2',
      limit: '30',
      sort: 'fileName',
      order: 'asc',
      search: 'dune',
      readyToFile: '1',
    });

    expect(dto.page).toBe(2);
    expect(dto.limit).toBe(30);
    expect(dto.readyToFile).toBe(true);
    expect((await validate(dto)).length).toBe(0);
    expect((await errorsFor(ListBookDockFilesDto, { status: 'unknown' })).length).toBeGreaterThan(0);
    expect((await errorsFor(ListBookDockFilesDto, { limit: 200 })).length).toBeGreaterThan(0);
  });

  it('takes a dock filter of unsorted or a dock id, on the list and on bulk actions', async () => {
    for (const dock of ['unsorted', '7', '999999999']) {
      expect(await errorsFor(ListBookDockFilesDto, { dock })).toEqual([]);
      expect(await errorsFor(BulkSetTargetDto, { dock, selectAll: true })).toEqual([]);
    }
    for (const dock of ['Unsorted', '0', '07', '-1', '1234567890', 'all', 7]) {
      expect((await errorsFor(ListBookDockFilesDto, { dock })).length).toBeGreaterThan(0);
      expect((await errorsFor(FinalizeBookDockDto, { dock })).length).toBeGreaterThan(0);
    }
    expect(toBookDockFilter({ dock: 'unsorted' })).toEqual({ dock: 'unsorted' });
    expect(toBookDockFilter({ dock: '7' })).toEqual({ dock: 7 });
    expect(toBookDockFilter({})).toBeUndefined();
  });

  it('takes a hold filter of held, clear or one hold reason, on the list and on bulk actions', async () => {
    for (const hold of ['held', 'clear', 'duplicate', 'waiting_for_manager']) {
      expect(await errorsFor(ListBookDockFilesDto, { hold })).toEqual([]);
      expect(await errorsFor(FinalizeBookDockDto, { hold, selectAll: true })).toEqual([]);
    }
    for (const hold of ['Held', 'any', 'unknown_reason', 1]) {
      expect((await errorsFor(ListBookDockFilesDto, { hold })).length).toBeGreaterThan(0);
      expect((await errorsFor(BulkSetTargetDto, { hold })).length).toBeGreaterThan(0);
    }
    expect(toBookDockFilter({ hold: 'held' })).toEqual({ hold: 'held' });
    expect(toBookDockFilter({ dock: '7', hold: 'duplicate' })).toEqual({ dock: 7, hold: 'duplicate' });
  });

  it('FinalizeBookDockDto requires default destination values to be complete pair', async () => {
    expect((await errorsFor(FinalizeBookDockDto, { defaultLibraryId: 1 })).length).toBeGreaterThan(0);
    expect((await errorsFor(FinalizeBookDockDto, { defaultFolderId: 2 })).length).toBeGreaterThan(0);
    expect((await errorsFor(FinalizeBookDockDto, { defaultLibraryId: 1, defaultFolderId: 2, fileIds: [1, 2] })).length).toBe(0);
  });

  it('FinalizeBookDockDto rejects a request that selects nothing to finalize', async () => {
    for (const body of [{}, { fileIds: [] }, { selectAll: false, fileIds: [] }, { readyToFile: true }, { status: 'ready' }]) {
      expect((await errorsFor(FinalizeBookDockDto, body)).length).toBeGreaterThan(0);
    }
    const [error] = await errorsFor(FinalizeBookDockDto, {});
    expect(error?.constraints?.hasFinalizeSelection).toContain('selectAll');

    expect(await errorsFor(FinalizeBookDockDto, { fileIds: [996, 997] })).toEqual([]);
    expect(await errorsFor(FinalizeBookDockDto, { selectAll: true, readyToFile: true })).toEqual([]);
  });

  it('FinalizeBookDockDto accepts an optional existing book to join per override and nothing else in it', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const check = (overrides: unknown[]) => pipe.transform({ fileIds: [1], overrides }, { type: 'body', metatype: FinalizeBookDockDto });

    await expect(check([{ fileId: 1 }])).resolves.toBeDefined();
    await expect(check([{ fileId: 1, joinBook: { bookId: 42 } }])).resolves.toMatchObject({ overrides: [{ fileId: 1, joinBook: { bookId: 42 } }] });
    await expect(check([{ fileId: 1, joinBook: { bookId: 0 } }])).rejects.toThrow();
    await expect(check([{ fileId: 1, joinBook: { bookId: '42x' } }])).rejects.toThrow();
    await expect(check([{ fileId: 1, joinBook: 42 }])).rejects.toThrow();
    await expect(check([{ fileId: 1, joinBook: { bookId: 42, folderPath: '/elsewhere' } }])).rejects.toThrow();
  });

  it('UpdateBookDockFileDto allows null destination values but rejects non-integers', async () => {
    expect((await errorsFor(UpdateBookDockFileDto, { targetLibraryId: null, targetFolderId: null })).length).toBe(0);
    expect((await errorsFor(UpdateBookDockFileDto, { targetLibraryId: 'x' })).length).toBeGreaterThan(0);
    expect((await errorsFor(UpdateBookDockFileDto, { targetFolderId: 2.5 })).length).toBeGreaterThan(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { publishedYear: 1984 } })).length).toBe(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { publishedYear: 101 } })).length).toBeGreaterThan(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { publishedYear: 2201 } })).length).toBeGreaterThan(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { publishedYear: 1984.5 } })).length).toBeGreaterThan(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { seriesIndex: '5.10' } })).length).toBe(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { seriesIndex: 5.1 } })).length).toBeGreaterThan(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { seriesIndex: '5.1.0' } })).length).toBeGreaterThan(0);
  });

  it('UpdateBookDockFileDto accepts every metadata field emitted by metadata search through the production validation path', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const selectedMetadata = {
      title: 'Dune',
      pageCount: 688,
      narrators: ['Simon Vance'],
      durationSeconds: 1200,
      abridged: false,
      chapters: [{ title: 'Chapter 1', startMs: 0 }],
      seriesMemberships: [{ seriesName: 'Dune', seriesIndex: '5.10' }],
      communityRatings: [{ provider: 'hardcover', rating: 4.5, ratingCount: 1000 }],
      googleBooksId: 'google-id',
      goodreadsId: 'goodreads-id',
      amazonId: 'B00X47ZVXM',
      hardcoverId: 'hardcover-id',
      hardcoverEditionId: 'hardcover-edition-id',
      openLibraryId: 'OL1W',
      itunesId: 'itunes-id',
      audibleId: 'B002V0QK4C',
      librofmId: 'librofm-id',
      koboId: 'kobo-id',
      comicvineId: 'comicvine-id',
      ranobedbId: 'ranobedb-id',
      lubimyczytacId: 'lubimyczytac-id',
      aladinId: 'aladin-id',
      externalProviderIds: { douban: '2567698' },
      externalProviderLinks: { douban: 'https://book.douban.com/subject/2567698/' },
      comicMetadata: { issueNumber: '1', pencillers: ['Artist'] },
    };

    await expect(pipe.transform({ selectedMetadata }, { type: 'body', metatype: UpdateBookDockFileDto, data: undefined })).resolves.toMatchObject({
      selectedMetadata,
    });
  });

  it('limits provider links to bounded external keys and values and still rejects unknown fields', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const check = (selectedMetadata: object) => pipe.transform({ selectedMetadata }, { type: 'body', metatype: UpdateBookDockFileDto });
    for (const externalProviderLinks of [
      { google: 'https://example.test/' },
      { douban: 42 },
      { douban: 'x'.repeat(2049) },
      Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`provider${i}`, 'https://example.test/'])),
    ]) {
      await expect(check({ externalProviderLinks })).rejects.toThrow();
    }
    await expect(check({ unknownField: true })).rejects.toThrow();
  });

  it('normalizes legacy fetched metadata into a payload accepted by the production validation path', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const selectedMetadata = normalizeBookDockMetadata({
      title: "Harry Potter and the Sorcerer's Stone",
      duration: 31260,
      communityRatings: [
        {
          provider: 'audible',
          rating: 4.78,
          ratingCount: 16077,
          updatedAt: '2026-07-22T05:10:27.373Z',
        },
      ],
    });

    await expect(pipe.transform({ selectedMetadata }, { type: 'body', metatype: UpdateBookDockFileDto, data: undefined })).resolves.toMatchObject({
      selectedMetadata: {
        title: "Harry Potter and the Sorcerer's Stone",
        durationSeconds: 31260,
        communityRatings: [{ provider: 'audible', rating: 4.78, ratingCount: 16077 }],
      },
    });
  });

  it('BulkSetTargetDto validates ids, filters, and nullable target fields', async () => {
    expect(
      (
        await errorsFor(BulkSetTargetDto, {
          fileIds: [1, 2],
          excludedIds: [3],
          selectAll: true,
          status: 'error',
          search: 'abc',
          readyToFile: true,
          targetLibraryId: null,
          targetFolderId: null,
        })
      ).length,
    ).toBe(0);
    expect((await errorsFor(BulkSetTargetDto, { fileIds: ['bad'] as never })).length).toBeGreaterThan(0);
    expect((await errorsFor(BulkSetTargetDto, { targetLibraryId: 'bad' })).length).toBeGreaterThan(0);
  });

  it('takes tags in a single edit and a bulk edit through the production validation path', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

    await expect(
      pipe.transform({ selectedMetadata: { tags: ['type:manga'] } }, { type: 'body', metatype: UpdateBookDockFileDto, data: undefined }),
    ).resolves.toMatchObject({ selectedMetadata: { tags: ['type:manga'] } });
    await expect(
      pipe.transform(
        { fields: { tags: ['type:manga'] }, enabledFields: ['tags'], mergeArrays: true },
        { type: 'body', metatype: BulkEditBookDockDto, data: undefined },
      ),
    ).resolves.toMatchObject({ fields: { tags: ['type:manga'] } });
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { tags: 'type:manga' } })).length).toBeGreaterThan(0);
    expect((await errorsFor(UpdateBookDockFileDto, { selectedMetadata: { tags: [7] } })).length).toBeGreaterThan(0);
  });

  it('BulkEditBookDockDto requires nested fields and explicit edit controls', async () => {
    expect(
      (
        await errorsFor(BulkEditBookDockDto, {
          fields: { title: 'Edited Title', authors: ['A'] },
          enabledFields: ['title', 'authors'],
          mergeArrays: false,
        })
      ).length,
    ).toBe(0);

    expect((await errorsFor(BulkEditBookDockDto, { enabledFields: ['title'], mergeArrays: false })).length).toBeGreaterThan(0);
    expect((await errorsFor(BulkEditBookDockDto, { fields: {}, mergeArrays: false })).length).toBeGreaterThan(0);
    expect((await errorsFor(BulkEditBookDockDto, { fields: {}, enabledFields: ['title'] })).length).toBeGreaterThan(0);
    expect(
      (await errorsFor(BulkEditBookDockDto, { fields: { publishedYear: 101 }, enabledFields: ['publishedYear'], mergeArrays: false })).length,
    ).toBeGreaterThan(0);
    expect(
      (await errorsFor(BulkEditBookDockDto, { fields: { publishedYear: 1984 }, enabledFields: ['publishedYear'], mergeArrays: false })).length,
    ).toBe(0);
    expect(
      (await errorsFor(BulkEditBookDockDto, { fields: { seriesIndex: '5.10' }, enabledFields: ['seriesIndex'], mergeArrays: false })).length,
    ).toBe(0);
    expect(
      (await errorsFor(BulkEditBookDockDto, { fields: { seriesIndex: 5.1 }, enabledFields: ['seriesIndex'], mergeArrays: false })).length,
    ).toBeGreaterThan(0);
  });

  // Issue #1624: a hyphenated ISBN used to fail @MaxLength(13) instead of being saved.
  it('UpdateBookDockFileDto cleans pasted identifiers through the production validation path', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

    await expect(
      pipe.transform(
        {
          selectedMetadata: {
            isbn13: 'ISBN-13 : 978-3426226223',
            isbn10: '0 8044 2957 x',
            amazonId: '\u200BB00X47ZVXM',
            goodreadsId: ' 12345.The_Book\u200E',
          },
        },
        { type: 'body', metatype: UpdateBookDockFileDto, data: undefined },
      ),
    ).resolves.toMatchObject({
      selectedMetadata: { isbn13: '9783426226223', isbn10: '080442957X', amazonId: 'B00X47ZVXM', goodreadsId: '12345.The_Book' },
    });
  });

  it('BulkEditBookDockDto cleans pasted ISBNs and still rejects ones too long to be an ISBN', async () => {
    const valid = plainToInstance(BulkEditBookDockDto, {
      fields: { isbn13: '978-3-426-22622-3', isbn10: '\uFEFF0-306-40615-2' },
      enabledFields: ['isbn13', 'isbn10'],
      mergeArrays: false,
    });
    expect(await validate(valid)).toHaveLength(0);
    expect(valid.fields).toMatchObject({ isbn13: '9783426226223', isbn10: '0306406152' });

    const tooLong = plainToInstance(BulkEditBookDockDto, { fields: { isbn13: '978-3426226223-9' }, enabledFields: ['isbn13'], mergeArrays: false });
    expect(tooLong.fields.isbn13).toBe('97834262262239');
    expect(await validate(tooLong)).toHaveLength(1);
  });
});
