import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import { BookmarkService } from './bookmark.service';
import { BookmarkResponseDto } from './dto/bookmark-response.dto';
import type { CreateBookmarkDto } from './dto/create-bookmark.dto';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

function makeUser(overrides?: Partial<RequestUser>): RequestUser {
  return {
    id: 1,
    username: 'bookmarker',
    name: 'Book Marker',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    ...overrides,

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function makeBookmarkRow(overrides?: Record<string, unknown>) {
  return {
    id: 10,
    userId: 1,
    bookId: 5,
    cfi: 'epubcfi(/6/4!/4/2/1:0)',
    title: 'Chapter 1',
    positionSeconds: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeService() {
  const bookmarkRepo = {
    findByBookId: vi.fn(),
    findLiveByLocation: vi.fn(),
    create: vi.fn(),
    restoreAtLocation: vi.fn().mockResolvedValue(null),
    softDelete: vi.fn(),
    findLive: vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue(null),
    findLikelySourceFileId: vi.fn().mockResolvedValue(null),
    captureSourceFile: vi.fn().mockResolvedValue(undefined),
    findPageBookmarks: vi.fn().mockResolvedValue([]),
    findLivePage: vi.fn().mockResolvedValue(null),
    createPage: vi.fn(),
  };
  const bookService = {
    verifyBookAccess: vi.fn().mockResolvedValue(undefined),
    verifyFileAccess: vi.fn().mockResolvedValue({ bookId: 5, format: 'epub' }),
  };
  const positionConverter = { cfiPointToXpointer: vi.fn(), xpointerPointToCfi: vi.fn() };
  const service = new BookmarkService(bookmarkRepo as never, bookService as never, positionConverter as never);
  return { service, bookmarkRepo, bookService, positionConverter };
}

describe('BookmarkService', () => {
  describe('getBookmarks', () => {
    it('projects a bookmark for its selected reader without changing its canonical CFI', async () => {
      const { service, bookmarkRepo, positionConverter } = makeService();
      const row = makeBookmarkRow({ bookFileId: 11 });
      bookmarkRepo.findByBookId.mockResolvedValue([row]);
      positionConverter.cfiPointToXpointer.mockResolvedValue({ status: 'repaired', pos0: '/body/DocFragment[1]/body/p/span/text().2' });
      positionConverter.xpointerPointToCfi.mockResolvedValue({ status: 'exact', cfi: 'epubcfi(/6/2!/4/2/2/1:2)' });

      const result = await service.getBookmarks(5, makeUser(), 12);

      expect(result[0]!.cfi).toBe('epubcfi(/6/2!/4/2/2/1:2)');
      expect(positionConverter.cfiPointToXpointer).toHaveBeenCalledWith({ bookFileId: 12, sourceBookFileId: 11, cfi: row.cfi });
      expect(row.cfi).toBe('epubcfi(/6/4!/4/2/1:0)');
    });

    it('preserves an unknown-source legacy bookmark without guessing its reader position', async () => {
      const { service, bookmarkRepo, positionConverter } = makeService();
      bookmarkRepo.findByBookId.mockResolvedValue([makeBookmarkRow({ bookFileId: null })]);

      expect((await service.getBookmarks(5, makeUser(), 12))[0]!.cfi).toBeNull();
      expect((await service.getBookmarks(5, makeUser()))[0]!.cfi).toBe('epubcfi(/6/4!/4/2/1:0)');
      expect(positionConverter.cfiPointToXpointer).not.toHaveBeenCalled();
    });

    it('verifies access and returns mapped response DTOs', async () => {
      const { service, bookmarkRepo, bookService } = makeService();
      const user = makeUser();
      bookmarkRepo.findByBookId.mockResolvedValue([makeBookmarkRow()]);

      const result = await service.getBookmarks(5, user);

      expect(bookService.verifyBookAccess).toHaveBeenCalledWith(5, user);
      expect(bookmarkRepo.findByBookId).toHaveBeenCalledWith(5, user.id);
      expect(result).toHaveLength(1);
      expect(result[0]).toBeInstanceOf(BookmarkResponseDto);
      expect(result[0]).not.toHaveProperty('userId');
    });

    it('propagates access errors', async () => {
      const { service, bookService, bookmarkRepo } = makeService();
      bookService.verifyBookAccess.mockRejectedValue(new ForbiddenException());

      await expect(service.getBookmarks(5, makeUser())).rejects.toThrow(ForbiddenException);
      expect(bookmarkRepo.findByBookId).not.toHaveBeenCalled();
    });

    it('reads only the CFI list and never asks for page rows', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.findByBookId.mockResolvedValue([makeBookmarkRow()]);

      await service.getBookmarks(5, makeUser());
      await service.getBookmarks(5, makeUser(), 11);

      expect(bookmarkRepo.findPageBookmarks).not.toHaveBeenCalled();
    });

    it('adds the source file and a null page to a CFI bookmark', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.findByBookId.mockResolvedValue([makeBookmarkRow({ bookFileId: 11 })]);

      expect(await service.getBookmarks(5, makeUser())).toMatchObject([{ bookFileId: 11, pageIndex: null }]);
    });
  });

  describe('getPageBookmarks', () => {
    const pageRow = (overrides?: Record<string, unknown>) =>
      makeBookmarkRow({ id: 21, cfi: null, bookFileId: 31, pageIndex: 4, title: 'Page 5', ...overrides });

    it('verifies access and returns the page rows as response DTOs', async () => {
      const { service, bookmarkRepo, bookService } = makeService();
      const user = makeUser();
      bookmarkRepo.findPageBookmarks.mockResolvedValue([pageRow(), pageRow({ id: 22, pageIndex: 9, title: 'Page 10' })]);

      const result = await service.getPageBookmarks(5, user);

      expect(bookService.verifyBookAccess).toHaveBeenCalledWith(5, user);
      expect(bookService.verifyFileAccess).not.toHaveBeenCalled();
      expect(bookmarkRepo.findPageBookmarks).toHaveBeenCalledWith(5, user.id, undefined);
      expect(result).toHaveLength(2);
      expect(result[0]).toBeInstanceOf(BookmarkResponseDto);
      expect(result.map((item) => [item.id, item.cfi, item.bookFileId, item.pageIndex])).toEqual([
        [21, null, 31, 4],
        [22, null, 31, 9],
      ]);
      expect(result[0]).not.toHaveProperty('userId');
    });

    it('never touches the CFI projection, even with a reader file', async () => {
      const { service, bookmarkRepo, positionConverter } = makeService();
      bookmarkRepo.findPageBookmarks.mockResolvedValue([pageRow()]);

      await service.getPageBookmarks(5, makeUser(), 31);

      expect(bookmarkRepo.findByBookId).not.toHaveBeenCalled();
      expect(positionConverter.cfiPointToXpointer).not.toHaveBeenCalled();
      expect(positionConverter.xpointerPointToCfi).not.toHaveBeenCalled();
    });

    it('narrows to the reader file once it belongs to the book', async () => {
      const { service, bookmarkRepo, bookService } = makeService();
      const user = makeUser();
      bookService.verifyFileAccess.mockResolvedValue({ bookId: 5, format: 'pdf' });

      await service.getPageBookmarks(5, user, 31);

      expect(bookService.verifyFileAccess).toHaveBeenCalledWith(31, user);
      expect(bookmarkRepo.findPageBookmarks).toHaveBeenCalledWith(5, user.id, 31);
    });

    it('rejects a reader file of another book before reading anything', async () => {
      const { service, bookmarkRepo, bookService } = makeService();
      bookService.verifyFileAccess.mockResolvedValue({ bookId: 6, format: 'pdf' });

      await expect(service.getPageBookmarks(5, makeUser(), 31)).rejects.toThrow(BadRequestException);
      expect(bookmarkRepo.findPageBookmarks).not.toHaveBeenCalled();
    });

    it('propagates access errors', async () => {
      const { service, bookService, bookmarkRepo } = makeService();
      bookService.verifyBookAccess.mockRejectedValue(new NotFoundException('Book 5 not found'));

      await expect(service.getPageBookmarks(5, makeUser())).rejects.toThrow(NotFoundException);
      expect(bookmarkRepo.findPageBookmarks).not.toHaveBeenCalled();
    });
  });

  describe('createBookmark', () => {
    it('returns an existing bookmark for duplicate CFI requests', async () => {
      const { service, bookmarkRepo, bookService } = makeService();
      const user = makeUser();
      const existing = makeBookmarkRow();
      bookmarkRepo.findLiveByLocation.mockResolvedValue(existing);

      const dto: CreateBookmarkDto = { cfi: 'epubcfi(/6/4!/4/2/1:0)', title: 'Chapter 1' };
      const result = await service.createBookmark(5, user, dto);

      expect(bookService.verifyBookAccess).toHaveBeenCalledWith(5, user);
      expect(bookmarkRepo.findLiveByLocation).toHaveBeenCalledWith(1, 5, {
        cfi: 'epubcfi(/6/4!/4/2/1:0)',
        positionSeconds: null,
      });
      expect(bookmarkRepo.create).not.toHaveBeenCalled();
      expect(result.id).toBe(existing.id);
    });

    it('ties a bookmark saved without its file to the EPUB the reader is on', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.findLiveByLocation.mockResolvedValue(null);
      bookmarkRepo.findLikelySourceFileId.mockResolvedValue(31);
      bookmarkRepo.create.mockResolvedValue(makeBookmarkRow({ id: 13, bookFileId: 31 }));

      await service.createBookmark(5, makeUser(), { title: 'Chapter 16', cfi: 'epubcfi(/6/46!/4,/2,/4/14/3:37)' });

      expect(bookmarkRepo.findLikelySourceFileId).toHaveBeenCalledWith(1, 5);
      expect(bookmarkRepo.create).toHaveBeenCalledWith(1, 5, expect.objectContaining({ bookFileId: 31 }));
    });

    it('keeps the file a client names instead of inferring one', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.findLiveByLocation.mockResolvedValue(null);
      bookmarkRepo.create.mockResolvedValue(makeBookmarkRow({ id: 14, bookFileId: 11 }));

      await service.createBookmark(5, makeUser(), { title: 'Chapter 2', cfi: 'epubcfi(/6/8)', bookFileId: 11 });

      expect(bookmarkRepo.findLikelySourceFileId).not.toHaveBeenCalled();
      expect(bookmarkRepo.create).toHaveBeenCalledWith(1, 5, expect.objectContaining({ bookFileId: 11 }));
    });

    it('creates and maps a bookmark when no duplicate exists', async () => {
      const { service, bookmarkRepo } = makeService();
      const createdRow = makeBookmarkRow({ id: 12, title: 'Chapter 2' });
      bookmarkRepo.findLiveByLocation.mockResolvedValue(null);
      bookmarkRepo.create.mockResolvedValue(createdRow);

      const result = await service.createBookmark(5, makeUser(), { title: 'Chapter 2', cfi: 'epubcfi(/6/8)' });

      expect(bookmarkRepo.create).toHaveBeenCalledWith(1, 5, { cfi: 'epubcfi(/6/8)', title: 'Chapter 2', positionSeconds: null, bookFileId: null });
      expect(result).toBeInstanceOf(BookmarkResponseDto);
      expect(result.id).toBe(12);
      expect(result.cfi).toBe('epubcfi(/6/4!/4/2/1:0)');
      expect(result.positionSeconds).toBeNull();
    });

    it('re-reads and returns the existing bookmark when a concurrent duplicate insert is ignored', async () => {
      const { service, bookmarkRepo } = makeService();
      const existing = makeBookmarkRow({ id: 13, title: 'Chapter 2' });
      bookmarkRepo.findLiveByLocation.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
      bookmarkRepo.create.mockResolvedValue(null);

      const result = await service.createBookmark(5, makeUser(), { title: 'Chapter 2', cfi: 'epubcfi(/6/8)' });

      expect(bookmarkRepo.findLiveByLocation).toHaveBeenNthCalledWith(2, 1, 5, { cfi: 'epubcfi(/6/8)', positionSeconds: null });
      expect(result.id).toBe(13);
    });

    it('restores the tombstone that still owns the location instead of failing the insert', async () => {
      const { service, bookmarkRepo } = makeService();
      const restored = makeBookmarkRow({ id: 14, deletedAt: null });
      bookmarkRepo.findLiveByLocation.mockResolvedValue(null);
      bookmarkRepo.create.mockResolvedValue(null);
      bookmarkRepo.restoreAtLocation.mockResolvedValue(restored);

      const result = await service.createBookmark(5, makeUser(), { title: 'Chapter 1', cfi: 'epubcfi(/6/4!/4/2/1:0)' });

      expect(bookmarkRepo.restoreAtLocation).toHaveBeenCalledWith(
        1,
        5,
        { cfi: 'epubcfi(/6/4!/4/2/1:0)', positionSeconds: null },
        { title: 'Chapter 1', origin: 'web', devicePos: null, pageno: null, bookFileId: null },
      );
      expect(result.id).toBe(14);
    });

    it('propagates access errors and does not query repository', async () => {
      const { service, bookService, bookmarkRepo } = makeService();
      bookService.verifyBookAccess.mockRejectedValue(new NotFoundException('Book 5 not found'));

      await expect(service.createBookmark(5, makeUser(), { title: 'x', cfi: 'epubcfi(/6/2)' })).rejects.toThrow(NotFoundException);
      expect(bookmarkRepo.findLiveByLocation).not.toHaveBeenCalled();
      expect(bookmarkRepo.create).not.toHaveBeenCalled();
    });
  });

  describe('createBookmark for a PDF page', () => {
    const pageDto: CreateBookmarkDto = { page: 4, bookFileId: 31, title: 'Page 5' };
    const pageRow = (overrides?: Record<string, unknown>) =>
      makeBookmarkRow({ id: 21, cfi: null, bookFileId: 31, pageIndex: 4, title: 'Page 5', origin: 'web', ...overrides });

    function makePdfService() {
      const made = makeService();
      made.bookService.verifyFileAccess.mockResolvedValue({ bookId: 5, format: 'pdf' });
      made.bookmarkRepo.findLivePage.mockResolvedValue(null);
      made.bookmarkRepo.createPage.mockResolvedValue(pageRow());
      return made;
    }

    it('inserts the page of a PDF in this book and returns it', async () => {
      const { service, bookmarkRepo, bookService } = makePdfService();
      const user = makeUser();

      const result = await service.createBookmark(5, user, pageDto);

      expect(bookService.verifyFileAccess).toHaveBeenCalledWith(31, user);
      expect(bookmarkRepo.findLivePage).toHaveBeenCalledWith(1, 5, { bookFileId: 31, pageIndex: 4 });
      expect(bookmarkRepo.createPage).toHaveBeenCalledWith(1, 5, { bookFileId: 31, pageIndex: 4, title: 'Page 5' });
      expect(result).toBeInstanceOf(BookmarkResponseDto);
      expect(result).toMatchObject({ id: 21, cfi: null, positionSeconds: null, bookFileId: 31, pageIndex: 4, title: 'Page 5', origin: 'web' });
    });

    it('anchors page zero', async () => {
      const { service, bookmarkRepo } = makePdfService();
      bookmarkRepo.createPage.mockResolvedValue(pageRow({ pageIndex: 0 }));

      const result = await service.createBookmark(5, makeUser(), { ...pageDto, page: 0 });

      expect(bookmarkRepo.createPage).toHaveBeenCalledWith(1, 5, expect.objectContaining({ pageIndex: 0 }));
      expect(result.pageIndex).toBe(0);
    });

    it('reads the format without regard to case', async () => {
      const { service, bookService } = makePdfService();
      bookService.verifyFileAccess.mockResolvedValue({ bookId: 5, format: 'PDF' });

      await expect(service.createBookmark(5, makeUser(), pageDto)).resolves.toMatchObject({ pageIndex: 4 });
    });

    it('returns the live bookmark already on the page without a second insert', async () => {
      const { service, bookmarkRepo } = makePdfService();
      bookmarkRepo.findLivePage.mockResolvedValue(pageRow({ id: 17, title: 'Earlier title', note: 'kept' }));

      const result = await service.createBookmark(5, makeUser(), pageDto);

      expect(result).toMatchObject({ id: 17, title: 'Earlier title', note: 'kept' });
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });

    it('returns the winner when a concurrent insert takes the page first', async () => {
      const { service, bookmarkRepo } = makePdfService();
      bookmarkRepo.createPage.mockResolvedValue(null);
      bookmarkRepo.findLivePage.mockResolvedValueOnce(null).mockResolvedValueOnce(pageRow({ id: 18 }));

      const result = await service.createBookmark(5, makeUser(), pageDto);

      expect(result.id).toBe(18);
      expect(bookmarkRepo.findLivePage).toHaveBeenCalledTimes(2);
      expect(bookmarkRepo.findLivePage).toHaveBeenNthCalledWith(2, 1, 5, { bookFileId: 31, pageIndex: 4 });
    });

    it('conflicts when the insert is ignored and nothing live holds the page', async () => {
      const { service, bookmarkRepo } = makePdfService();
      bookmarkRepo.createPage.mockResolvedValue(null);

      await expect(service.createBookmark(5, makeUser(), pageDto)).rejects.toThrow(ConflictException);
    });

    it('rejects a file that is not a PDF', async () => {
      const { service, bookmarkRepo, bookService } = makePdfService();
      bookService.verifyFileAccess.mockResolvedValue({ bookId: 5, format: 'epub' });

      await expect(service.createBookmark(5, makeUser(), pageDto)).rejects.toThrow(new BadRequestException('Page bookmarks require a PDF book file'));
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });

    it('rejects a file with no format', async () => {
      const { service, bookService } = makePdfService();
      bookService.verifyFileAccess.mockResolvedValue({ bookId: 5, format: null });

      await expect(service.createBookmark(5, makeUser(), pageDto)).rejects.toThrow(BadRequestException);
    });

    it('rejects a PDF of another book', async () => {
      const { service, bookmarkRepo, bookService } = makePdfService();
      bookService.verifyFileAccess.mockResolvedValue({ bookId: 6, format: 'pdf' });

      await expect(service.createBookmark(5, makeUser(), pageDto)).rejects.toThrow(
        new BadRequestException('The selected file does not belong to this book'),
      );
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });

    it('rejects a page without a file even when called past validation', async () => {
      const { service, bookmarkRepo } = makePdfService();

      await expect(service.createBookmark(5, makeUser(), { page: 4, title: 'Page 5' })).rejects.toThrow(BadRequestException);
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });

    it('propagates a file the reader cannot see', async () => {
      const { service, bookmarkRepo, bookService } = makePdfService();
      bookService.verifyFileAccess.mockRejectedValue(new NotFoundException('No file with id 31'));

      await expect(service.createBookmark(5, makeUser(), pageDto)).rejects.toThrow(NotFoundException);
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });

    it('never guesses a source file, looks up a CFI location or restores a tombstone', async () => {
      const { service, bookmarkRepo } = makePdfService();
      bookmarkRepo.createPage.mockResolvedValue(null);
      bookmarkRepo.findLivePage.mockResolvedValue(null);

      await service.createBookmark(5, makeUser(), pageDto).catch(() => undefined);

      expect(bookmarkRepo.findLikelySourceFileId).not.toHaveBeenCalled();
      expect(bookmarkRepo.findLiveByLocation).not.toHaveBeenCalled();
      expect(bookmarkRepo.restoreAtLocation).not.toHaveBeenCalled();
      expect(bookmarkRepo.create).not.toHaveBeenCalled();
    });

    it('propagates book access errors before touching the file or the table', async () => {
      const { service, bookmarkRepo, bookService } = makePdfService();
      bookService.verifyBookAccess.mockRejectedValue(new NotFoundException('Book 5 not found'));

      await expect(service.createBookmark(5, makeUser(), pageDto)).rejects.toThrow(NotFoundException);
      expect(bookService.verifyFileAccess).not.toHaveBeenCalled();
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });

    it('leaves the CFI create untouched: no page lookup and no page insert', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.findLiveByLocation.mockResolvedValue(null);
      bookmarkRepo.create.mockResolvedValue(makeBookmarkRow({ id: 30 }));

      await service.createBookmark(5, makeUser(), { cfi: 'epubcfi(/6/8)', title: 'Chapter 2' });

      expect(bookmarkRepo.findLivePage).not.toHaveBeenCalled();
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });

    it('refuses a request with neither a CFI nor a page when called past validation', async () => {
      const { service, bookmarkRepo } = makeService();

      await expect(service.createBookmark(5, makeUser(), { title: 'x' })).rejects.toThrow(BadRequestException);
      expect(bookmarkRepo.create).not.toHaveBeenCalled();
      expect(bookmarkRepo.createPage).not.toHaveBeenCalled();
    });
  });

  describe('updateBookmark', () => {
    it('verifies access, patches only the sent fields and returns the mapped bookmark', async () => {
      const { service, bookmarkRepo, bookService } = makeService();
      const user = makeUser();
      bookmarkRepo.update.mockResolvedValue(makeBookmarkRow({ title: 'Renamed', note: 'Why', updatedAt: new Date('2026-02-01T00:00:00Z') }));

      const result = await service.updateBookmark(5, 10, user, { title: 'Renamed', note: 'Why' });

      expect(bookService.verifyBookAccess).toHaveBeenCalledWith(5, user);
      expect(bookmarkRepo.update).toHaveBeenCalledWith(5, 10, 1, { title: 'Renamed', note: 'Why' });
      expect(result).toBeInstanceOf(BookmarkResponseDto);
      expect(result).toMatchObject({ title: 'Renamed', note: 'Why' });
    });

    it('clears the note with null and leaves the title alone', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.update.mockResolvedValue(makeBookmarkRow({ note: null }));

      await service.updateBookmark(5, 10, makeUser(), { note: null });

      expect(bookmarkRepo.update).toHaveBeenCalledWith(5, 10, 1, { note: null });
    });

    it('reads the live bookmark instead of writing when nothing was sent', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.findLive.mockResolvedValue(makeBookmarkRow());

      await service.updateBookmark(5, 10, makeUser(), {});

      expect(bookmarkRepo.update).not.toHaveBeenCalled();
      expect(bookmarkRepo.findLive).toHaveBeenCalledWith(5, 10, 1);
    });

    it('throws NotFoundException for a missing, tombstoned or foreign bookmark', async () => {
      const { service } = makeService();

      await expect(service.updateBookmark(5, 99, makeUser(), { title: 'x' })).rejects.toThrow('Bookmark 99 not found for book 5');
      await expect(service.updateBookmark(5, 99, makeUser(), {})).rejects.toThrow(NotFoundException);
    });

    it('propagates access errors and skips the update', async () => {
      const { service, bookService, bookmarkRepo } = makeService();
      bookService.verifyBookAccess.mockRejectedValue(new ForbiddenException());

      await expect(service.updateBookmark(5, 10, makeUser(), { title: 'x' })).rejects.toThrow(ForbiddenException);
      expect(bookmarkRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteBookmark', () => {
    it('verifies access and soft deletes the bookmark', async () => {
      const { service, bookmarkRepo, bookService } = makeService();
      const user = makeUser();
      bookmarkRepo.softDelete.mockResolvedValue(true);

      await expect(service.deleteBookmark(5, 10, user)).resolves.toBeUndefined();

      expect(bookService.verifyBookAccess).toHaveBeenCalledWith(5, user);
      expect(bookmarkRepo.softDelete).toHaveBeenCalledWith(5, 10, 1);
    });

    it('throws NotFoundException with stable message when bookmark is missing', async () => {
      const { service, bookmarkRepo } = makeService();
      bookmarkRepo.softDelete.mockResolvedValue(false);

      await expect(service.deleteBookmark(5, 99, makeUser())).rejects.toThrow(NotFoundException);
      await expect(service.deleteBookmark(5, 99, makeUser())).rejects.toThrow('Bookmark 99 not found for book 5');
    });

    it('propagates access errors and skips delete query', async () => {
      const { service, bookService, bookmarkRepo } = makeService();
      bookService.verifyBookAccess.mockRejectedValue(new ForbiddenException());

      await expect(service.deleteBookmark(5, 10, makeUser())).rejects.toThrow(ForbiddenException);
      expect(bookmarkRepo.softDelete).not.toHaveBeenCalled();
    });
  });
});
