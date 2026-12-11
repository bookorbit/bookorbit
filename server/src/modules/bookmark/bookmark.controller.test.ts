import type { RequestUser } from '../../common/types/request-user';
import { BookmarkController } from './bookmark.controller';
import type { CreateBookmarkDto } from './dto/create-bookmark.dto';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

describe('BookmarkController', () => {
  const user: RequestUser = {
    id: 8,
    username: 'bookmark-user',
    name: 'Bookmark User',
    email: null,
    active: true,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    isSuperuser: false,
    permissions: [],

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };

  const service = {
    getBookmarks: vi.fn(),
    getPageBookmarks: vi.fn(),
    createBookmark: vi.fn(),
    updateBookmark: vi.fn(),
    deleteBookmark: vi.fn(),
  };

  const controller = new BookmarkController(service as never);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('delegates getBookmarks with book id and current user', async () => {
    service.getBookmarks.mockResolvedValue([]);

    await controller.getBookmarks(5, user);

    expect(service.getBookmarks).toHaveBeenCalledWith(5, user);
  });

  it('passes the reader file to the CFI list', async () => {
    service.getBookmarks.mockResolvedValue([]);

    await controller.getBookmarks(5, user, { readerFileId: 12 });

    expect(service.getBookmarks).toHaveBeenCalledWith(5, user, 12);
    expect(service.getPageBookmarks).not.toHaveBeenCalled();
  });

  it('lists PDF page bookmarks for kind=page without touching the CFI list', async () => {
    service.getPageBookmarks.mockResolvedValue([]);

    await controller.getBookmarks(5, user, { kind: 'page' });

    expect(service.getPageBookmarks).toHaveBeenCalledWith(5, user, undefined);
    expect(service.getBookmarks).not.toHaveBeenCalled();
  });

  it('narrows the page list to the reader file', async () => {
    service.getPageBookmarks.mockResolvedValue([]);

    await controller.getBookmarks(5, user, { kind: 'page', readerFileId: 12 });

    expect(service.getPageBookmarks).toHaveBeenCalledWith(5, user, 12);
    expect(service.getBookmarks).not.toHaveBeenCalled();
  });

  it('delegates createBookmark with payload and user', async () => {
    const dto: CreateBookmarkDto = { cfi: 'epubcfi(/6/2)', title: 'Chapter 1' };
    service.createBookmark.mockResolvedValue({ id: 1 });

    await controller.createBookmark(5, dto, user);

    expect(service.createBookmark).toHaveBeenCalledWith(5, user, dto);
  });

  it('delegates a page createBookmark unchanged', async () => {
    const dto: CreateBookmarkDto = { page: 4, bookFileId: 12, title: 'Page 5' };
    service.createBookmark.mockResolvedValue({ id: 2 });

    await controller.createBookmark(5, dto, user);

    expect(service.createBookmark).toHaveBeenCalledWith(5, user, dto);
  });

  it('delegates updateBookmark with book, bookmark, payload and user', async () => {
    service.updateBookmark.mockResolvedValue({ id: 15 });

    await controller.updateBookmark(5, 15, { title: 'Renamed', note: null }, user);

    expect(service.updateBookmark).toHaveBeenCalledWith(5, 15, user, { title: 'Renamed', note: null });
  });

  it('delegates deleteBookmark with book, bookmark, and user', async () => {
    service.deleteBookmark.mockResolvedValue(undefined);

    await controller.deleteBookmark(5, 15, user);

    expect(service.deleteBookmark).toHaveBeenCalledWith(5, 15, user);
  });
});
