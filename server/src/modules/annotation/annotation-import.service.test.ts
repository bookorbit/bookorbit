import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ANNOTATION_IMPORT_ERROR_CODES } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { AnnotationImportService } from './annotation-import.service';

const user = { id: 7, isSuperuser: false, contentFilters: { includeTagIds: [1] } } as unknown as RequestUser;
const tx = { tx: true };
const epub = { bookId: 20, title: 'Walden', authors: ['Henry David Thoreau'], year: 1854, fileId: 90, format: 'epub' };
const place = { cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)', chapterIndex: 1, status: 'exact' as const };

describe('AnnotationImportService', () => {
  const importRepo = {
    findByIsbn: vi.fn(),
    findByTitle: vi.fn(),
    findCandidates: vi.fn(),
    findExisting: vi.fn(),
    search: vi.fn(),
    exclusively: vi.fn(),
    insert: vi.fn(),
  };
  const annotationRepo = { bulkRestore: vi.fn() };
  const bookService = { verifyBookAccess: vi.fn() };
  const libraryService = { findAccessibleLibraryIds: vi.fn() };
  const textLocator = { placeQuotes: vi.fn() };
  let service: AnnotationImportService;

  beforeEach(() => {
    vi.resetAllMocks();
    importRepo.findByIsbn.mockResolvedValue([]);
    importRepo.findByTitle.mockResolvedValue([]);
    importRepo.findCandidates.mockResolvedValue(new Map([[20, epub]]));
    importRepo.findExisting.mockResolvedValue([]);
    importRepo.exclusively.mockImplementation(async (_user: number, _book: number, work: (existing: unknown[], tx: unknown) => unknown) =>
      work((await importRepo.findExisting()) as unknown[], tx),
    );
    annotationRepo.bulkRestore.mockImplementation((_user: number, ids: number[]) => Promise.resolve(ids.length));
    libraryService.findAccessibleLibraryIds.mockResolvedValue([3]);
    textLocator.placeQuotes.mockImplementation((_file: number, quotes: unknown[]) => Promise.resolve(quotes.map(() => place)));
    service = new AnnotationImportService(
      importRepo as never,
      annotationRepo as never,
      bookService as never,
      libraryService as never,
      textLocator as never,
    );
  });

  describe('read', () => {
    it('names the book each group belongs to, looking only at books the account can open', async () => {
      importRepo.findByTitle.mockResolvedValue([{ at: 0, bookId: 20, tier: 2 }]);
      const file = await service.read(user, Buffer.from('book,author,text\nWalden,Henry David Thoreau,Simplify\nEmma,Jane Austen,Badly done\n,,x\n'));

      expect(importRepo.findByTitle).toHaveBeenCalledWith({ libraryIds: [3], contentFilters: user.contentFilters }, ['Walden', 'Emma']);
      expect(file.skippedRows).toBe(1);
      expect(file.books.map((book) => [book.title, book.match, book.candidates])).toEqual([
        ['Walden', 'title', [{ bookId: 20, title: 'Walden', author: 'Henry David Thoreau', year: 1854, format: 'epub' }]],
        ['Emma', 'none', []],
      ]);
    });

    it('answers a file it cannot read with a stable code', async () => {
      const refused = service.read(user, Buffer.from('nothing,useful\n1,2'));
      await expect(refused).rejects.toBeInstanceOf(BadRequestException);
      await expect(refused).rejects.toMatchObject({ response: { errorCode: ANNOTATION_IMPORT_ERROR_CODES.missingColumns } });
      expect(importRepo.findByTitle).not.toHaveBeenCalled();
    });
  });

  describe('check', () => {
    it('counts what is new, held and in the trash, and how much of it has a place', async () => {
      importRepo.findExisting.mockResolvedValue([
        { id: 1, text: 'Held', cfi: null, deleted: false },
        { id: 2, text: 'Trashed', cfi: 'epubcfi(/6/2)', deleted: true },
      ]);
      textLocator.placeQuotes.mockResolvedValue([place, null]);

      const check = await service.check(user, {
        bookId: 20,
        rows: [{ text: 'Held' }, { text: 'Trashed' }, { text: 'One' }, { text: 'Two' }],
      });
      expect(textLocator.placeQuotes).toHaveBeenCalledWith(90, [{ text: 'One' }, { text: 'Two' }]);
      expect(check).toEqual({
        bookId: 20,
        format: 'epub',
        searchable: true,
        added: 2,
        present: 1,
        deleted: 1,
        addedPlaced: 1,
        deletedPlaced: 1,
      });
    });

    it('does not search a book that has no EPUB', async () => {
      importRepo.findCandidates.mockResolvedValue(new Map([[20, { ...epub, format: 'pdf' }]]));
      expect(await service.check(user, { bookId: 20, rows: [{ text: 'One' }] })).toMatchObject({ format: 'pdf', searchable: false, addedPlaced: 0 });
      expect(textLocator.placeQuotes).not.toHaveBeenCalled();
    });

    it('looks at nothing for a book the account cannot open', async () => {
      bookService.verifyBookAccess.mockRejectedValue(new NotFoundException());
      await expect(service.check(user, { bookId: 20, rows: [{ text: 'One' }] })).rejects.toBeInstanceOf(NotFoundException);
      expect(importRepo.findExisting).not.toHaveBeenCalled();
    });
  });

  describe('importBook', () => {
    it('stores new highlights as imported, with their own date, and says when one has no place', async () => {
      textLocator.placeQuotes.mockResolvedValue([place, null]);
      const result = await service.importBook(user, {
        bookId: 20,
        rows: [
          { text: 'One', note: ' ', color: '#f472b6', style: 'underline', chapter: 'Economy', highlightedAt: '2024-03-01T10:20:30.000Z' },
          { text: 'Two' },
        ],
      });

      const [rows, usedTx] = importRepo.insert.mock.calls[0] as [{ annotation: object; position: object }[], unknown];
      expect(usedTx).toBe(tx);
      expect(rows[0]).toEqual({
        annotation: {
          userId: 7,
          bookId: 20,
          text: 'One',
          note: null,
          color: '#F472B6',
          style: 'underline',
          chapterTitle: 'Economy',
          origin: 'import',
          sourceCreatedAt: new Date('2024-03-01T10:20:30.000Z'),
        },
        position: { userId: 7, bookFileId: 90, format: 'cfi', pos0: place.cfi, status: 'exact', extras: { chapterIndex: 1 } },
      });
      expect(rows[1]).toMatchObject({
        annotation: { color: '#FACC15', style: 'highlight', sourceCreatedAt: null },
        position: { bookFileId: 90, pos0: null, status: 'failed', extras: null },
      });
      expect(result).toEqual({ bookId: 20, added: 2, restored: 0, unchanged: 0, unplaced: 1 });
    });

    it('leaves the trash alone unless asked, then brings back what the file holds', async () => {
      importRepo.findExisting.mockResolvedValue([
        { id: 1, text: 'Trashed', cfi: null, deleted: true },
        { id: 2, text: 'Other', cfi: null, deleted: true },
      ]);
      const rows = [{ text: 'Trashed' }];
      expect(await service.importBook(user, { bookId: 20, rows })).toEqual({ bookId: 20, added: 0, restored: 0, unchanged: 1, unplaced: 0 });
      expect(annotationRepo.bulkRestore).toHaveBeenLastCalledWith(7, [], undefined, tx);

      expect(await service.importBook(user, { bookId: 20, rows, restoreDeleted: true })).toEqual({
        bookId: 20,
        added: 0,
        restored: 1,
        unchanged: 0,
        unplaced: 1,
      });
      expect(annotationRepo.bulkRestore).toHaveBeenLastCalledWith(7, [1], undefined, tx);
    });

    it('adds nothing when another import added the same highlight first', async () => {
      importRepo.findExisting.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1, text: 'One', cfi: null, deleted: false }]);
      expect(await service.importBook(user, { bookId: 20, rows: [{ text: 'One' }] })).toMatchObject({ added: 0, unchanged: 1 });
      expect(importRepo.insert).toHaveBeenCalledWith([], tx);
    });
  });
});
