import { buildPathExcludeMatcher } from '../../common/fs-walk.utils';
import { FileEventProcessorService } from './file-event-processor.service';
import type { Mocked, MockedFunction } from 'vitest';
import { ScannerRepository } from './scanner.repository';
import { Logger } from '@nestjs/common';

vi.mock('fs/promises', () => ({
  stat: vi.fn(),
  readdir: vi.fn(),
}));
vi.mock('../../common/utils/path-identity.utils', () => ({ pathsReferToSameEntry: vi.fn() }));
vi.mock('./lib/hash', () => ({ computeFileHash: vi.fn() }));

import { stat, readdir } from 'fs/promises';
import { pathsReferToSameEntry } from '../../common/utils/path-identity.utils';
import { computeFileHash } from './lib/hash';

const mockStat = stat as MockedFunction<typeof stat>;
const mockFingerprint = computeFileHash as MockedFunction<typeof computeFileHash>;
const mockReaddir = readdir as MockedFunction<typeof readdir>;
const mockPathsReferToSameEntry = pathsReferToSameEntry as MockedFunction<typeof pathsReferToSameEntry>;

const mockRepo: Mocked<
  Pick<
    ScannerRepository,
    | 'findBookFileByAbsolutePath'
    | 'findBookFilesByBookId'
    | 'findBookFilesByBookIds'
    | 'deleteBookFile'
    | 'markBooksAsMissing'
    | 'findBooksByFolderPath'
    | 'findMissingBookByFolderPath'
    | 'findMissingBooksByFolderPath'
    | 'findMissingBooksForLibraries'
    | 'findPrimaryBookFilesByBookId'
    | 'createBookFile'
    | 'updateBookFile'
    | 'markBooksAsPresent'
    | 'findBookFileWithContextByIno'
    | 'updateBookFolderPath'
    | 'findLibraryFolderPath'
    | 'findLibrarySettings'
    | 'updateBookPrimaryFile'
    | 'findBookById'
    | 'findPresentDuplicateBookFilesByHash'
    | 'replaceDuplicateBookWithMovedBook'
  >
> = {
  findBookFileByAbsolutePath: vi.fn(),
  findBookFilesByBookId: vi.fn(),
  findBookFilesByBookIds: vi.fn(),
  deleteBookFile: vi.fn(),
  markBooksAsMissing: vi.fn(),
  findBooksByFolderPath: vi.fn(),
  findMissingBookByFolderPath: vi.fn(),
  findMissingBooksByFolderPath: vi.fn(),
  findMissingBooksForLibraries: vi.fn(),
  findPrimaryBookFilesByBookId: vi.fn(),
  createBookFile: vi.fn(),
  updateBookFile: vi.fn(),
  markBooksAsPresent: vi.fn(),
  findBookFileWithContextByIno: vi.fn(),
  updateBookFolderPath: vi.fn(),
  findLibraryFolderPath: vi.fn(),
  findLibrarySettings: vi.fn(),
  updateBookPrimaryFile: vi.fn(),
  findBookById: vi.fn(),
  findPresentDuplicateBookFilesByHash: vi.fn(),
  replaceDuplicateBookWithMovedBook: vi.fn(),
};

const coverStore = { removeCoverDirectory: vi.fn().mockResolvedValue(undefined) };
const coverReconciler = { enqueue: vi.fn().mockResolvedValue(undefined) };

function makeService() {
  return new FileEventProcessorService(
    mockRepo as unknown as ScannerRepository,
    coverStore as never,
    { absorbDuplicate: vi.fn().mockResolvedValue(false) } as never,
    coverReconciler as never,
  );
}

function makeFileStat(overrides: Partial<{ ino: bigint; size: number | bigint; mtime: Date; isDirectory: boolean; isFile: boolean }> = {}) {
  return {
    ino: overrides.ino ?? 1001n,
    size: overrides.size ?? 12345n,
    mtime: overrides.mtime ?? new Date('2024-01-01'),
    isDirectory: () => overrides.isDirectory ?? false,
    isFile: () => overrides.isFile ?? true,
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  mockRepo.markBooksAsMissing.mockResolvedValue(undefined);
  mockRepo.markBooksAsPresent.mockResolvedValue(undefined);
  mockRepo.createBookFile.mockResolvedValue({} as any);
  mockRepo.updateBookFile.mockResolvedValue({} as any);
  mockRepo.deleteBookFile.mockResolvedValue(undefined);
  mockRepo.findBookFilesByBookId.mockResolvedValue([]);
  mockRepo.findBookFilesByBookIds.mockResolvedValue([]);
  mockRepo.findBooksByFolderPath.mockResolvedValue([]);
  mockRepo.findLibrarySettings.mockResolvedValue(null);
  mockRepo.findBookFileWithContextByIno.mockResolvedValue(null);
  mockRepo.findBookById.mockResolvedValue(null);
  mockRepo.updateBookFolderPath.mockResolvedValue(undefined);
  mockRepo.findLibraryFolderPath.mockResolvedValue('/books');
  mockRepo.findPresentDuplicateBookFilesByHash.mockResolvedValue([]);
  mockRepo.replaceDuplicateBookWithMovedBook.mockResolvedValue(null);
  mockPathsReferToSameEntry.mockResolvedValue(false);
  mockFingerprint.mockResolvedValue('new-content');
  mockReaddir.mockResolvedValue([]);
  mockRepo.updateBookPrimaryFile.mockResolvedValue(undefined);
});

// ── handleUnlink ──────────────────────────────────────────────────────────────

describe('handleUnlink', () => {
  it('returns noop when path is not tracked in DB', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);

    const result = await makeService().handleUnlink('/untracked/file.epub');

    expect(result).toEqual({ type: 'noop' });
    expect(mockRepo.markBooksAsMissing).not.toHaveBeenCalled();
    expect(mockRepo.deleteBookFile).not.toHaveBeenCalled();
  });

  it('deletes non-selected file record and returns noop without marking book missing', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 55, bookId: 12, role: 'supplement' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);

    const result = await makeService().handleUnlink('/books/Solo/solo.pdf');

    expect(mockRepo.deleteBookFile).toHaveBeenCalledWith(55);
    expect(mockRepo.markBooksAsMissing).not.toHaveBeenCalled();
    expect(mockRepo.findBookFilesByBookId).not.toHaveBeenCalled();
    expect(coverReconciler.enqueue).not.toHaveBeenCalled();
    expect(result).toEqual({ type: 'noop' });
  });

  it('reconciles cover slots when a non-selected content file goes away', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 56, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);

    await expect(makeService().handleUnlink('/books/Solo/solo.m4b')).resolves.toEqual({ type: 'noop' });

    expect(mockRepo.deleteBookFile).toHaveBeenCalledWith(56);
    expect(coverReconciler.enqueue).toHaveBeenCalledWith([12], { filesChanged: true });
  });

  it('marks book missing when primary file is deleted and no other files remain', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([{ id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000 }] as any);

    const result = await makeService().handleUnlink('/books/Solo/solo.epub');

    // File record is intentionally kept so inode-based rename detection still works.
    expect(mockRepo.deleteBookFile).not.toHaveBeenCalled();
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, null);
    expect(mockRepo.markBooksAsMissing).toHaveBeenCalledWith([12]);
    expect(result).toEqual({ type: 'book-missing', libraryId: 5, bookIds: [12] });
  });

  it('reconciles a delayed cross-library move when the destination duplicate already exists', async () => {
    const sourcePath = '/source/Author/Book/Book.epub';
    const destinationPath = '/dest/Author/Book/Book.epub';
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content', fileHash: 'abc123', relPath: 'Author/Book/Book.epub', absolutePath: sourcePath },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      {
        id: 99,
        bookId: 12,
        role: 'content',
        format: 'epub',
        sizeBytes: 1000,
        fileHash: 'abc123',
        relPath: 'Author/Book/Book.epub',
        absolutePath: sourcePath,
      },
    ] as any);
    mockRepo.findBookById.mockResolvedValue({ id: 12, libraryId: 5, status: 'missing', updatedAt: new Date('2024-01-01T00:01:00Z') } as any);
    mockRepo.findPresentDuplicateBookFilesByHash.mockResolvedValue([
      {
        bookId: 77,
        libraryId: 9,
        bookAddedAt: new Date('2024-01-01T00:00:30Z'),
        file: { id: 700, relPath: 'Author/Book/Book.epub', absolutePath: destinationPath },
      },
    ] as any);
    mockRepo.replaceDuplicateBookWithMovedBook.mockResolvedValue({ bookId: 12, libraryId: 9, duplicateBookId: 77 });
    mockStat.mockImplementation((path) => {
      if (path === destinationPath) return Promise.resolve(makeFileStat());
      return Promise.reject(new Error('ENOENT'));
    });

    const result = await makeService().handleUnlink(sourcePath);

    expect(mockRepo.markBooksAsMissing).toHaveBeenCalledWith([12]);
    expect(mockRepo.replaceDuplicateBookWithMovedBook).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceBookId: 12,
        sourceFileId: 99,
        duplicateBookId: 77,
        duplicateFileId: 700,
      }),
    );
    expect(result).toEqual({ type: 'book-transferred', fromLibraryId: 5, toLibraryId: 9, bookIds: [12] });
    expect(coverStore.removeCoverDirectory).toHaveBeenCalledWith(77);
  });

  it('keeps delayed duplicate repair as book-moved when source and destination are in the same library', async () => {
    const sourcePath = '/books/Author/Book/Book.epub';
    const destinationPath = '/books/Author/Renamed/Book.epub';
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 101, bookId: 14, role: 'content', fileHash: 'same-lib-hash', relPath: 'Author/Book/Book.epub', absolutePath: sourcePath },
      libraryId: 9,
      primaryFileId: 101,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      {
        id: 101,
        bookId: 14,
        role: 'content',
        format: 'epub',
        sizeBytes: 1000,
        fileHash: 'same-lib-hash',
        relPath: 'Author/Book/Book.epub',
        absolutePath: sourcePath,
      },
    ] as any);
    mockRepo.findBookById.mockResolvedValue({ id: 14, libraryId: 9, status: 'missing', updatedAt: new Date('2024-01-01T00:01:00Z') } as any);
    mockRepo.findPresentDuplicateBookFilesByHash.mockResolvedValue([
      {
        bookId: 88,
        libraryId: 9,
        bookAddedAt: new Date('2024-01-01T00:00:30Z'),
        file: { id: 701, relPath: 'Author/Book/Book.epub', absolutePath: destinationPath },
      },
    ] as any);
    mockRepo.replaceDuplicateBookWithMovedBook.mockResolvedValue({ bookId: 14, libraryId: 9, duplicateBookId: 88 });
    mockStat.mockImplementation((path) => {
      if (path === destinationPath) return Promise.resolve(makeFileStat());
      return Promise.reject(new Error('ENOENT'));
    });

    const result = await makeService().handleUnlink(sourcePath);

    expect(result).toEqual({ type: 'book-moved', libraryId: 9, bookIds: [14] });
  });

  it('promotes highest-priority remaining file when primary is deleted', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000 },
      { id: 100, bookId: 12, role: 'content', format: 'pdf', sizeBytes: 2000 },
      { id: 101, bookId: 12, role: 'content', format: 'mobi', sizeBytes: 1500 },
    ] as any);
    mockRepo.findLibrarySettings.mockResolvedValue({ formatPriority: ['epub', 'pdf', 'mobi'] } as any);

    const result = await makeService().handleUnlink('/books/Solo/solo.epub');

    expect(mockRepo.deleteBookFile).toHaveBeenCalledWith(99);
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, 100);
    expect(mockRepo.markBooksAsMissing).not.toHaveBeenCalled();
    expect(result).toEqual({ type: 'book-restored', libraryId: 5, bookIds: [12] });
  });

  it('prefers the remaining read-aloud EPUB when the selected file is deleted', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000, mediaOverlayAvailable: false },
      { id: 100, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000, mediaOverlayAvailable: false },
      { id: 101, bookId: 12, role: 'content', format: 'epub', sizeBytes: 2000, mediaOverlayAvailable: true },
    ] as any);
    mockRepo.findLibrarySettings.mockResolvedValue({ formatPriority: ['epub'] } as any);

    await makeService().handleUnlink('/books/Solo/selected.epub');

    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, 101);
  });

  it('falls back to DEFAULT_FORMAT_PRIORITY when library settings are null', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000 },
      { id: 100, bookId: 12, role: 'content', format: 'pdf', sizeBytes: 2000 },
    ] as any);
    mockRepo.findLibrarySettings.mockResolvedValue(null);

    await makeService().handleUnlink('/books/Solo/solo.epub');

    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, 100);
  });

  it('skips zero-byte files in format election, falls back to them only if all remaining are zero-byte', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000 },
      { id: 100, bookId: 12, role: 'content', format: 'pdf', sizeBytes: 0 },
      { id: 101, bookId: 12, role: 'content', format: 'mobi', sizeBytes: 1500 },
    ] as any);
    mockRepo.findLibrarySettings.mockResolvedValue({ formatPriority: ['epub', 'pdf', 'mobi'] } as any);

    await makeService().handleUnlink('/books/Solo/solo.epub');

    // pdf is zero-byte so mobi wins despite pdf being higher in priority
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, 101);
  });

  it('falls back to first remaining file when no format matches priority list', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000 },
      { id: 100, bookId: 12, role: 'content', format: 'unknown', sizeBytes: 500 },
    ] as any);
    mockRepo.findLibrarySettings.mockResolvedValue({ formatPriority: ['epub', 'pdf'] } as any);

    await makeService().handleUnlink('/books/Solo/solo.epub');

    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, 100);
  });

  it('falls back to zero-byte files when all remaining are zero-byte', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: 99,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000 },
      { id: 100, bookId: 12, role: 'content', format: 'pdf', sizeBytes: 0 },
    ] as any);
    mockRepo.findLibrarySettings.mockResolvedValue({ formatPriority: ['epub', 'pdf'] } as any);

    const result = await makeService().handleUnlink('/books/Solo/solo.epub');

    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, 100);
    expect(result).toEqual({ type: 'book-restored', libraryId: 5, bookIds: [12] });
  });

  it('re-elects and marks missing when primary_file_id is null and last content file is deleted', async () => {
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 99, bookId: 12, role: 'content' },
      libraryId: 5,
      primaryFileId: null,
    } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([{ id: 99, bookId: 12, role: 'content', format: 'epub', sizeBytes: 1000 }] as any);

    const result = await makeService().handleUnlink('/books/Solo/solo.epub');

    // File record is intentionally kept so inode-based rename detection still works.
    expect(mockRepo.deleteBookFile).not.toHaveBeenCalled();
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(12, null);
    expect(mockRepo.markBooksAsMissing).toHaveBeenCalledWith([12]);
    expect(result).toEqual({ type: 'book-missing', libraryId: 5, bookIds: [12] });
  });
});

// ── handleUnlinkDir ───────────────────────────────────────────────────────────

describe('handleUnlinkDir', () => {
  it('leaves excluded descendants alone when an ancestor disappears', async () => {
    mockRepo.findBooksByFolderPath.mockResolvedValue([
      { id: 1, libraryId: 2, folderPath: '/books/Author/Current' },
      { id: 2, libraryId: 2, folderPath: '/books/Author/#SyncVersion/Old' },
    ] as never);

    await makeService().handleUnlinkDir('/books/Author', 2, buildPathExcludeMatcher('/books', ['#SyncVersion']));
    expect(mockRepo.markBooksAsMissing).toHaveBeenCalledExactlyOnceWith([1]);
  });

  it('returns noop when no books are under the deleted folder', async () => {
    mockRepo.findBooksByFolderPath.mockResolvedValue([]);

    const result = await makeService().handleUnlinkDir('/empty/folder');

    expect(result).toEqual({ type: 'noop' });
    expect(mockRepo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('marks books missing without deleting file rows', async () => {
    mockRepo.findBooksByFolderPath.mockResolvedValue([
      { id: 20, libraryId: 1 },
      { id: 21, libraryId: 1 },
    ] as any);

    const result = await makeService().handleUnlinkDir('/books/Author');

    expect(mockRepo.markBooksAsMissing).toHaveBeenCalledWith([20, 21]);
    expect(result).toEqual({ type: 'book-missing', libraryId: 1, bookIds: [20, 21] });
  });
});

// ── handleCreate (file) ───────────────────────────────────────────────────────

describe('handleCreate — file', () => {
  it('returns noop when stat fails (path no longer exists)', async () => {
    mockStat.mockRejectedValue(new Error('ENOENT'));

    const result = await makeService().handleCreate('/books/Author/ghost.epub');

    expect(result).toEqual({ type: 'noop' });
  });

  it('returns noop for non-content file formats', async () => {
    mockStat.mockResolvedValue(makeFileStat());
    mockRepo.findBooksByFolderPath.mockResolvedValue([]);
    await expect(makeService().handleCreate('/books/Author/cover.jpg')).resolves.toEqual({ type: 'noop' });
    await expect(makeService().handleCreate('/books/Author/Book/metadata.opf')).resolves.toEqual({ type: 'noop' });
  });

  it('rescans a book folder when a folder image appears or changes in it', async () => {
    mockStat.mockResolvedValue(makeFileStat());
    mockRepo.findBooksByFolderPath.mockResolvedValue([
      { id: 3, folderPath: '/books/Author/Book/Nested', status: 'present' },
      { id: 4, folderPath: '/books/Author/Book', status: 'present' },
    ] as any);

    await expect(makeService().handleCreate('/books/Author/Book/folder.jpg')).resolves.toEqual({ type: 'scan-required', scope: 'file' });
    expect(mockRepo.findBooksByFolderPath).toHaveBeenCalledWith('/books/Author/Book', undefined);
  });

  it('ignores a folder image beside a missing book', async () => {
    mockStat.mockResolvedValue(makeFileStat());
    mockRepo.findBooksByFolderPath.mockResolvedValue([{ id: 4, folderPath: '/books/Author/Book', status: 'missing' }] as any);

    await expect(makeService().handleCreate('/books/Author/Book/cover.jpg')).resolves.toEqual({ type: 'noop' });
  });

  it('returns noop when a tracked file matches its persisted post-write state', async () => {
    const fileStat = makeFileStat();
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 1, bookId: 5, relPath: 'Author/book.epub', ino: fileStat.ino, sizeBytes: Number(fileStat.size), mtime: fileStat.mtime },
      libraryId: 1,
      libraryFolderPath: '/books',
    } as any);
    mockRepo.findBookById.mockResolvedValue({ id: 5, status: 'present' } as any);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(result).toEqual({ type: 'noop' });
    expect(mockRepo.updateBookFile).not.toHaveBeenCalled();
  });

  it('repairs stale relPath when a watcher event matches the current file state', async () => {
    const fileStat = makeFileStat();
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 1, bookId: 5, relPath: 'Author/old.epub', ino: fileStat.ino, sizeBytes: Number(fileStat.size), mtime: fileStat.mtime },
      libraryId: 1,
      libraryFolderPath: '/books',
    } as any);
    mockRepo.findBookById.mockResolvedValue({ id: 5, status: 'present' } as any);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(result).toEqual({ type: 'noop' });
    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(1, { relPath: 'Author/book.epub' });
  });

  it.each([
    ['inode', { ino: 9999n }],
    ['size', { sizeBytes: 99999 }],
    ['mtime', { mtime: new Date('2023-12-31') }],
  ])('requires a scan when a tracked file has a different %s', async (_field, persistedOverrides) => {
    const fileStat = makeFileStat();
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: {
        id: 1,
        bookId: 5,
        ino: fileStat.ino,
        sizeBytes: Number(fileStat.size),
        mtime: fileStat.mtime,
        ...persistedOverrides,
      },
      libraryId: 1,
      libraryFolderPath: '/books',
    } as any);
    mockRepo.findBookById.mockResolvedValue({ id: 5, status: 'present' } as any);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(result).toEqual({ type: 'scan-required', scope: 'file' });
  });

  it('restores book by updating existing file row when own book is missing', async () => {
    const fileStat = makeFileStat({ ino: 2000n, size: 50000 });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 42, bookId: 10 },
      libraryId: 3,
      libraryFolderPath: '/books',
    } as any);
    mockRepo.findBookById.mockResolvedValue({ id: 10, status: 'missing', libraryId: 3 } as any);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(42, expect.objectContaining({ ino: 2000n, sizeBytes: 50000 }));
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalled();
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([10]);
    expect(mockRepo.createBookFile).not.toHaveBeenCalled();
    expect(result).toEqual({ type: 'book-restored', libraryId: 3, bookIds: [10] });
  });

  it('preserves oversized MergerFS inode values when restoring existing file rows', async () => {
    const fileStat = makeFileStat({ ino: 14351917807348929000n, size: 50000n });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 42, bookId: 10 },
      libraryId: 3,
      libraryFolderPath: '/books',
    } as any);
    mockRepo.findBookById.mockResolvedValue({ id: 10, status: 'missing', libraryId: 3 } as any);

    await makeService().handleCreate('/books/Author/book.epub');

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(42, expect.objectContaining({ ino: 14351917807348929000n }));
  });

  it('preserves precision-unsafe inodes when restoring existing file rows', async () => {
    const fileStat = makeFileStat({ ino: 651896050678335552n, size: 50000n });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 42, bookId: 10 },
      libraryId: 3,
      libraryFolderPath: '/books',
    } as any);
    mockRepo.findBookById.mockResolvedValue({ id: 10, status: 'missing', libraryId: 3 } as any);

    await makeService().handleCreate('/books/Author/book.epub');

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(42, expect.objectContaining({ ino: 651896050678335552n }));
  });

  it('restores own book before searching for folder-level missing books (Issue 25)', async () => {
    const fileStat = makeFileStat({ ino: 2000n, size: 50000 });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 42, bookId: 10 },
      libraryId: 3,
      libraryFolderPath: '/books',
    } as any);
    // Own book is missing - should be restored directly
    mockRepo.findBookById.mockResolvedValue({ id: 10, status: 'missing', libraryId: 3 } as any);
    // Different missing book also exists at folder - should NOT be used
    mockRepo.findMissingBookByFolderPath.mockResolvedValue({ id: 20, libraryId: 3, libraryFolderId: 5 } as any);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    // Should restore own book (10), not the folder-level book (20)
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([10]);
    expect(mockRepo.findMissingBookByFolderPath).not.toHaveBeenCalled();
    expect(result).toEqual({ type: 'book-restored', libraryId: 3, bookIds: [10] });
  });

  it('falls through to folder-level missing book when own book is present (Issue 25)', async () => {
    const fileStat = makeFileStat({ ino: 2000n, size: 50000 });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue({
      file: { id: 42, bookId: 10 },
      libraryId: 3,
      libraryFolderPath: '/books',
    } as any);
    // Own book is present - not missing
    mockRepo.findBookById.mockResolvedValue({ id: 10, status: 'present', libraryId: 3 } as any);
    // Different missing book at the folder
    mockRepo.findMissingBookByFolderPath.mockResolvedValue({ id: 20, libraryId: 3, libraryFolderId: 5 } as any);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    // Should fall through and restore book 20 via folder-level search
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([20]);
    expect(result).toEqual({ type: 'book-restored', libraryId: 3, bookIds: [20] });
  });

  it('requires a scan when an untracked content file has no missing book match', async () => {
    mockStat.mockResolvedValue(makeFileStat());
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(result).toEqual({ type: 'scan-required', scope: 'file' });
    expect(mockRepo.createBookFile).not.toHaveBeenCalled();
  });

  it('creates new file row when no existing row but missing book found via dirname', async () => {
    const fileStat = makeFileStat({ ino: 2000n, size: 50000 });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue({
      id: 55,
      libraryId: 4,
      libraryFolderId: 10,
    } as any);
    mockFingerprint.mockResolvedValue('restored-hash');

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(mockRepo.createBookFile).toHaveBeenCalledWith(
      expect.objectContaining({
        bookId: 55,
        absolutePath: '/books/Author/book.epub',
        format: 'epub',
        role: 'content',
        fileHash: 'restored-hash',
      }),
    );
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalled();
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([55]);
    expect(result).toEqual({ type: 'book-restored', libraryId: 4, bookIds: [55] });
  });

  it('creates new file row for root-level book where folderPath equals file path', async () => {
    const fileStat = makeFileStat({ ino: 3000n, size: 60000 });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 60, libraryId: 5, libraryFolderId: 15 } as any);

    const result = await makeService().handleCreate('/books/Audiobooks/book.pdf');

    expect(mockRepo.findMissingBookByFolderPath).toHaveBeenCalledWith('/books/Audiobooks', undefined);
    expect(mockRepo.findMissingBookByFolderPath).toHaveBeenCalledWith('/books/Audiobooks/book.pdf', undefined);
    expect(mockRepo.createBookFile).toHaveBeenCalledWith(
      expect.objectContaining({ bookId: 60, absolutePath: '/books/Audiobooks/book.pdf', format: 'pdf', role: 'content' }),
    );
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalled();
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([60]);
    expect(result).toEqual({ type: 'book-restored', libraryId: 5, bookIds: [60] });
  });
});

// ── handleCreate (directory / folder restoration) ────────────────────────────

describe('handleCreate — directory (folder restoration)', () => {
  it('requires a directory scan when no missing books match an empty folder event', async () => {
    mockStat.mockResolvedValue(makeFileStat({ isDirectory: true, isFile: false }));
    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([]);

    const result = await makeService().handleCreate('/books/Author');

    expect(result).toEqual({ type: 'scan-required', scope: 'directory' });
  });

  it('restores books by updating existing file rows when files exist on disk', async () => {
    mockStat
      .mockResolvedValueOnce(makeFileStat({ isDirectory: true, isFile: false }))
      .mockResolvedValueOnce(makeFileStat({ ino: 3000n, size: 80000, isFile: true }));

    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([
      { id: 70, libraryId: 6, libraryFolderId: 20, folderPath: '/books/Author/Title' } as any,
    ]);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 100, absolutePath: '/books/Author/Title/book.epub', bookId: 70, role: 'content', format: 'epub', sizeBytes: 80000 } as any,
    ]);

    const result = await makeService().handleCreate('/books/Author/Title');

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(100, expect.objectContaining({ ino: 3000n }));
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([70]);
    expect(result).toEqual({ type: 'book-restored', libraryId: 6, bookIds: [70] });
  });

  it('requires a directory scan when files for missing books no longer exist on disk', async () => {
    mockStat.mockResolvedValueOnce(makeFileStat({ isDirectory: true, isFile: false })).mockRejectedValueOnce(new Error('ENOENT'));

    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([{ id: 80, libraryId: 7, libraryFolderId: 30, folderPath: '/books/gone' } as any]);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 200, absolutePath: '/books/gone/book.epub', bookId: 80, role: 'content', format: 'epub', sizeBytes: 1000 } as any,
    ]);

    const result = await makeService().handleCreate('/books/gone');

    expect(mockRepo.markBooksAsPresent).not.toHaveBeenCalled();
    expect(result).toEqual({ type: 'scan-required', scope: 'directory' });
  });
});

// ── handleCreate — move detection (inode-based) ─────────────────────────────

describe('handleCreate — move detection', () => {
  it('detects a moved file via inode match and updates paths', async () => {
    const fileStat = makeFileStat({ ino: 4000n, size: 70000 });
    // First call: stat for the new path; second call: stat for the old path (should not exist)
    mockStat.mockResolvedValueOnce(fileStat).mockRejectedValueOnce(new Error('ENOENT'));
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);
    mockRepo.findBookFileWithContextByIno.mockResolvedValue({
      file: { id: 50, bookId: 30, sizeBytes: 70000, mtime: new Date('2024-01-01'), absolutePath: '/books/OldAuthor/book.epub' },
      libraryId: 2,
      folderPath: '/books/OldAuthor',
      libraryFolderPath: '/books',
      bookStatus: 'missing',
    } as any);

    const result = await makeService().handleCreate('/books/NewAuthor/book.epub');

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(
      50,
      expect.objectContaining({ absolutePath: '/books/NewAuthor/book.epub', relPath: 'NewAuthor/book.epub' }),
    );
    expect(mockRepo.updateBookFolderPath).toHaveBeenCalledWith(30, '/books/NewAuthor');
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([30]);
    expect(result).toMatchObject({ type: 'book-moved', libraryId: 2, bookIds: [30] });
  });

  it('requires a scan when the path lookup misses even if inode lookup reports the same path', async () => {
    const fileStat = makeFileStat({ ino: 4000n });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);
    mockRepo.findBookFileWithContextByIno.mockResolvedValue({
      file: { id: 50, bookId: 30, absolutePath: '/books/Author/book.epub' },
      libraryId: 2,
      folderPath: '/books/Author',
      libraryFolderPath: '/books',
      bookStatus: 'present',
    } as any);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(result).toEqual({ type: 'scan-required', scope: 'file' });
    expect(mockRepo.updateBookFile).not.toHaveBeenCalled();
  });

  it('does not update folderPath when folder did not change', async () => {
    const fileStat = makeFileStat({ ino: 4000n, size: 70000 });
    // First call: stat for the new path; second call: stat for the old path (should not exist)
    mockStat.mockResolvedValueOnce(fileStat).mockRejectedValueOnce(new Error('ENOENT'));
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);
    mockRepo.findBookFileWithContextByIno.mockResolvedValue({
      file: { id: 50, bookId: 30, absolutePath: '/books/Author/old.epub', relPath: 'Author/old.epub' },
      libraryId: 2,
      folderPath: '/books/Author',
      libraryFolderPath: '/books',
      bookStatus: 'missing',
    } as any);

    const result = await makeService().handleCreate('/books/Author/renamed.epub');

    expect(mockRepo.updateBookFolderPath).not.toHaveBeenCalled();
    expect(result).toEqual({ type: 'book-moved', libraryId: 2, bookIds: [30], previousRelPaths: new Map([[30, 'Author/old.epub']]) });
  });

  it('updates the tracked path for a case-only rename on a case-insensitive filesystem', async () => {
    const oldPath = '/books/Author/Book.epub';
    const newPath = '/books/Author/book.epub';
    const fileStat = makeFileStat({ ino: 4001n, size: 70000 });
    mockStat.mockResolvedValue(fileStat);
    mockPathsReferToSameEntry.mockResolvedValue(true);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);
    mockRepo.findBookFileWithContextByIno.mockResolvedValue({
      file: { id: 51, bookId: 31, absolutePath: oldPath },
      libraryId: 2,
      folderPath: '/books/Author',
      libraryFolderPath: '/books',
      bookStatus: 'present',
    } as any);

    const result = await makeService().handleCreate(newPath);

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(51, expect.objectContaining({ absolutePath: newPath, relPath: 'Author/book.epub' }));
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([31]);
    expect(result).toMatchObject({ type: 'book-moved', libraryId: 2, bookIds: [31] });
  });

  it('handles root-level file rename (folderPath equals old absolutePath)', async () => {
    const fileStat = makeFileStat({ ino: 5000n });
    // First call: stat for the new path; second call: stat for the old path (should not exist)
    mockStat.mockResolvedValueOnce(fileStat).mockRejectedValueOnce(new Error('ENOENT'));
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);
    mockRepo.findBookFileWithContextByIno.mockResolvedValue({
      file: { id: 60, bookId: 40, sizeBytes: 12345, mtime: new Date('2024-01-01'), absolutePath: '/books/old.epub' },
      libraryId: 3,
      folderPath: '/books/old.epub',
      libraryFolderPath: '/books',
      bookStatus: 'missing',
    } as any);

    const result = await makeService().handleCreate('/books/renamed.epub');

    expect(mockRepo.updateBookFolderPath).toHaveBeenCalledWith(40, '/books/renamed.epub');
    expect(result).toMatchObject({ type: 'book-moved', libraryId: 3, bookIds: [40] });
  });

  it('keeps folderPath equal to the moved file path in book_per_file mode', async () => {
    const fileStat = makeFileStat({ ino: 5001n });
    mockStat.mockResolvedValueOnce(fileStat).mockRejectedValueOnce(new Error('ENOENT'));
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);
    mockRepo.findLibrarySettings.mockResolvedValue({ organizationMode: 'book_per_file', formatPriority: ['epub'] } as any);
    mockRepo.findBookFileWithContextByIno.mockResolvedValue({
      file: { id: 61, bookId: 41, sizeBytes: 12345, mtime: new Date('2024-01-01'), absolutePath: '/books/old.epub' },
      libraryId: 3,
      folderPath: '/books/old.epub',
      libraryFolderPath: '/books',
      bookStatus: 'missing',
    } as any);

    const result = await makeService().handleCreate('/books/Moved/renamed.epub');

    expect(mockRepo.updateBookFolderPath).toHaveBeenCalledWith(41, '/books/Moved/renamed.epub');
    expect(result).toMatchObject({ type: 'book-moved', libraryId: 3, bookIds: [41] });
  });

  it('uses exact inode-based move detection when inode is precision-unsafe in JavaScript', async () => {
    const fileStat = makeFileStat({ ino: 651896050678335552n });
    mockStat.mockResolvedValue(fileStat);
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);

    const result = await makeService().handleCreate('/books/Author/book.epub');

    expect(mockRepo.findBookFileWithContextByIno).toHaveBeenCalledWith(651896050678335552n, undefined);
    expect(result).toEqual({ type: 'scan-required', scope: 'file' });
  });
});

// ── handleCreate — directory move detection ─────────────────────────────────

describe('handleCreate — directory move detection', () => {
  it('skips archived subtrees before looking up moved files or restoring a missing book', async () => {
    const exclude = buildPathExcludeMatcher('/books', ['Author/#SyncVersion/**']);
    mockStat.mockResolvedValue(makeFileStat({ isDirectory: true, isFile: false }));
    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([{ id: 1, libraryId: 2, folderPath: '/books/Author/#SyncVersion/Old' }] as never);
    mockRepo.findBookFilesByBookId.mockResolvedValue([{ role: 'content', absolutePath: '/books/Author/#SyncVersion/Old/book.epub' }] as never);
    mockReaddir.mockResolvedValueOnce([{ name: '#SyncVersion', isDirectory: () => true, isSymbolicLink: () => false }] as never);

    await makeService().handleCreate('/books/Author', 2, exclude);

    expect(mockReaddir).toHaveBeenCalledTimes(1);
    expect(mockStat).toHaveBeenCalledTimes(1);
    expect(mockRepo.findBookFileWithContextByIno).not.toHaveBeenCalled();
    expect(mockRepo.markBooksAsPresent).not.toHaveBeenCalled();
  });

  it('detects moved books in a renamed directory via inode matching', async () => {
    mockStat
      .mockResolvedValueOnce(makeFileStat({ isDirectory: true, isFile: false }))
      .mockResolvedValueOnce(makeFileStat({ ino: 6000n, size: 90000 }))
      .mockRejectedValueOnce(new Error('ENOENT')); // old path no longer exists

    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([]);
    mockReaddir.mockResolvedValue([
      { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, name: 'book.epub', parentPath: '/books/NewAuthor' },
    ] as any);
    mockRepo.findBookFileWithContextByIno.mockResolvedValue({
      file: { id: 70, bookId: 50, sizeBytes: 90000, mtime: new Date('2024-01-01'), absolutePath: '/books/OldAuthor/book.epub' },
      libraryId: 4,
      folderPath: '/books/OldAuthor',
      libraryFolderPath: '/books',
      bookStatus: 'missing',
    } as any);

    const result = await makeService().handleCreate('/books/NewAuthor');

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(70, expect.objectContaining({ absolutePath: '/books/NewAuthor/book.epub' }));
    expect(mockRepo.updateBookFolderPath).toHaveBeenCalledWith(50, '/books/NewAuthor');
    expect(result).toMatchObject({ type: 'book-moved', libraryId: 4, bookIds: [50] });
  });

  it('requires a scan when a new directory has no matching inodes', async () => {
    mockStat.mockResolvedValueOnce(makeFileStat({ isDirectory: true, isFile: false }));
    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([]);
    mockReaddir.mockResolvedValue([]);

    const result = await makeService().handleCreate('/books/EmptyDir');

    expect(result).toEqual({ type: 'scan-required', scope: 'directory' });
  });

  it('returns noop for a delayed app rename event when every file already matches persisted state', async () => {
    const fileStat = makeFileStat({ ino: 7000n, size: 91000 });
    mockStat.mockResolvedValueOnce(makeFileStat({ isDirectory: true, isFile: false })).mockResolvedValueOnce(fileStat);
    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([]);
    mockReaddir.mockResolvedValue([
      { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, name: 'book.epub', parentPath: '/books/Renamed' },
    ] as any);
    mockRepo.findBooksByFolderPath.mockResolvedValue([{ id: 60 }] as any);
    mockRepo.findBookFilesByBookIds.mockResolvedValue([
      { id: 80, bookId: 60, absolutePath: '/books/Renamed/book.epub', ino: fileStat.ino, sizeBytes: Number(fileStat.size), mtime: fileStat.mtime },
    ] as any);

    const result = await makeService().handleCreate('/books/Renamed');

    expect(result).toEqual({ type: 'noop' });
    expect(mockRepo.findBookFileWithContextByIno).not.toHaveBeenCalled();
  });

  it('requires a scan when a tracked file inside a directory has changed externally', async () => {
    const fileStat = makeFileStat({ ino: 7000n, size: 92000 });
    mockStat.mockResolvedValueOnce(makeFileStat({ isDirectory: true, isFile: false })).mockResolvedValueOnce(fileStat);
    mockRepo.findMissingBooksByFolderPath.mockResolvedValue([]);
    mockReaddir.mockResolvedValue([
      { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, name: 'book.epub', parentPath: '/books/Changed' },
    ] as any);
    mockRepo.findBooksByFolderPath.mockResolvedValue([{ id: 61 }] as any);
    mockRepo.findBookFilesByBookIds.mockResolvedValue([
      { id: 81, bookId: 61, absolutePath: '/books/Changed/book.epub', ino: fileStat.ino, sizeBytes: 91000, mtime: fileStat.mtime },
    ] as any);

    const result = await makeService().handleCreate('/books/Changed');

    expect(result).toEqual({ type: 'scan-required', scope: 'directory' });
  });
});

// ── reconcileMissingBooks ────────────────────────────────────────────────────

describe('reconcileMissingBooks', () => {
  it('returns empty when no missing books', async () => {
    mockRepo.findMissingBooksForLibraries.mockResolvedValue([]);

    const results = await makeService().reconcileMissingBooks([1]);

    expect(results).toEqual([]);
  });

  it('keeps excluded books missing and checks each library folder relative to its own root', async () => {
    mockRepo.findMissingBooksForLibraries.mockResolvedValue([
      { id: 50, libraryId: 2, libraryFolderId: 10, libraryFolderPath: '/books', folderPath: '/books/Archive' },
      { id: 51, libraryId: 2, libraryFolderId: 11, libraryFolderPath: '/other', folderPath: '/other/Visible' },
    ]);
    mockRepo.findLibrarySettings.mockResolvedValue({ excludePatterns: ['Archive/**', 'Visible/skip.epub'] } as never);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 2, role: 'content', absolutePath: '/other/Visible/skip.epub' },
      { id: 3, role: 'content', absolutePath: '/other/Visible/keep.pdf' },
    ] as never);
    mockStat.mockResolvedValue(makeFileStat());

    expect(await makeService().reconcileMissingBooks([2])).toEqual([{ type: 'book-restored', libraryId: 2, bookIds: [51] }]);
    expect(mockRepo.findBookFilesByBookId).toHaveBeenCalledExactlyOnceWith(51);
    expect(mockStat).toHaveBeenCalledExactlyOnceWith('/other/Visible/keep.pdf', { bigint: true });
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledExactlyOnceWith(51, 3);
    expect(mockRepo.findLibrarySettings).toHaveBeenCalledTimes(1);
  });

  it('restores books whose files reappear on disk', async () => {
    mockRepo.findMissingBooksForLibraries.mockResolvedValue([{ id: 50, libraryId: 2, libraryFolderId: 10, folderPath: '/books/restored' } as any]);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 300, absolutePath: '/books/restored/book.epub', bookId: 50, role: 'content', format: 'epub', sizeBytes: 99000 } as any,
    ]);
    mockStat.mockResolvedValue(makeFileStat({ ino: 5000n, size: 99000 }));

    const results = await makeService().reconcileMissingBooks([2]);

    expect(mockRepo.updateBookFile).toHaveBeenCalledWith(300, expect.objectContaining({ ino: 5000n }));
    expect(mockRepo.updateBookPrimaryFile).toHaveBeenCalledWith(50, 300);
    expect(mockRepo.markBooksAsPresent).toHaveBeenCalledWith([50]);
    expect(results).toEqual([{ type: 'book-restored', libraryId: 2, bookIds: [50] }]);
  });

  it('skips books whose files are still gone', async () => {
    mockRepo.findMissingBooksForLibraries.mockResolvedValue([{ id: 51, libraryId: 2, libraryFolderId: 10, folderPath: '/books/still-gone' } as any]);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      { id: 301, absolutePath: '/books/still-gone/book.epub', bookId: 51, role: 'content', format: 'epub', sizeBytes: 1000 } as any,
    ]);
    mockStat.mockRejectedValue(new Error('ENOENT'));

    const results = await makeService().reconcileMissingBooks([2]);

    expect(mockRepo.markBooksAsPresent).not.toHaveBeenCalled();
    expect(results).toEqual([]);
  });

  it('repairs missing books that already have a recent destination duplicate', async () => {
    const sourcePath = '/source/Author/Book/Book.epub';
    const destinationPath = '/dest/Author/Book/Book.epub';
    mockRepo.findMissingBooksForLibraries.mockResolvedValue([
      { id: 52, libraryId: 2, libraryFolderId: 10, folderPath: '/source/Author/Book' } as any,
    ]);
    mockRepo.findBookById.mockResolvedValue({ id: 52, libraryId: 2, status: 'missing', updatedAt: new Date('2024-01-01T00:02:00Z') } as any);
    mockRepo.findBookFilesByBookId.mockResolvedValue([
      {
        id: 302,
        bookId: 52,
        role: 'content',
        absolutePath: sourcePath,
        relPath: 'Author/Book/Book.epub',
        fileHash: 'abc123',
      },
    ] as any);
    mockRepo.findPresentDuplicateBookFilesByHash.mockResolvedValue([
      {
        bookId: 80,
        libraryId: 7,
        bookAddedAt: new Date('2024-01-01T00:01:30Z'),
        file: { id: 801, relPath: 'Author/Book/Book.epub', absolutePath: destinationPath },
      },
    ] as any);
    mockRepo.replaceDuplicateBookWithMovedBook.mockResolvedValue({ bookId: 52, libraryId: 7, duplicateBookId: 80 });
    mockStat.mockImplementation((path) => {
      if (path === destinationPath) return Promise.resolve(makeFileStat());
      return Promise.reject(new Error('ENOENT'));
    });

    const results = await makeService().reconcileMissingBooks([2]);

    expect(mockRepo.replaceDuplicateBookWithMovedBook).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceBookId: 52,
        sourceFileId: 302,
        duplicateBookId: 80,
        duplicateFileId: 801,
      }),
    );
    expect(mockRepo.markBooksAsPresent).not.toHaveBeenCalled();
    expect(results).toEqual([{ type: 'book-transferred', fromLibraryId: 2, toLibraryId: 7, bookIds: [52] }]);
  });
});

// ── A reused inode ──────────────────────────────────────────────────────────
// Linux gives a deleted file's inode to the next file created, so an inode match alone proves no move.

describe('a new file that only reuses a deleted inode', () => {
  const recordedMtime = new Date('2024-01-01');
  const match = (file: Record<string, unknown> = {}, folderPath = '/books/Deleted') =>
    ({
      file: {
        id: 50,
        bookId: 30,
        absolutePath: `${folderPath}/old.epub`,
        relPath: 'old.epub',
        ino: 4000n,
        sizeBytes: 70000,
        mtime: recordedMtime,
        fileHash: 'old-content',
        ...file,
      },
      libraryId: 2,
      folderPath,
      libraryFolderPath: '/books',
      bookStatus: 'missing',
    }) as any;

  const createFile = async (stats: { size?: number; mtime?: Date }, path = '/books/Added/new.epub') => {
    mockStat.mockResolvedValueOnce(makeFileStat({ ino: 4000n, size: 70000, ...stats })).mockRejectedValue(new Error('ENOENT'));
    mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue(null);
    return makeService().handleCreate(path);
  };

  it('leaves the record with its book when the new file differs in size', async () => {
    mockRepo.findBookFileWithContextByIno.mockResolvedValue(match());

    const result = await createFile({ size: 90000 });

    expect(result).toEqual({ type: 'scan-required', scope: 'file' });
    expect(mockRepo.updateBookFile).not.toHaveBeenCalled();
    expect(mockRepo.updateBookFolderPath).not.toHaveBeenCalled();
  });

  it('leaves the record when the size agrees but neither the time nor the content does', async () => {
    mockRepo.findBookFileWithContextByIno.mockResolvedValue(match());

    const result = await createFile({ mtime: new Date('2025-06-01') });

    expect(result).toEqual({ type: 'scan-required', scope: 'file' });
    expect(mockRepo.updateBookFile).not.toHaveBeenCalled();
  });

  it('follows a moved file whose time changed but whose content did not', async () => {
    mockRepo.findBookFileWithContextByIno.mockResolvedValue(match());
    mockFingerprint.mockResolvedValue('old-content');

    const result = await createFile({ mtime: new Date('2025-06-01') });

    expect(result).toMatchObject({ type: 'book-moved', bookIds: [30] });
  });

  it('follows a file edited and renamed inside its own book folder', async () => {
    mockRepo.findBookFileWithContextByIno.mockResolvedValue(match({}, '/books/Author'));

    const result = await createFile({ size: 90000, mtime: new Date('2025-06-01') }, '/books/Author/new.epub');

    expect(result).toMatchObject({ type: 'book-moved', bookIds: [30] });
  });

  describe("when the file's own event records the path first", () => {
    const createDirectory = () => {
      mockStat
        .mockResolvedValueOnce(makeFileStat({ isDirectory: true, isFile: false }))
        .mockResolvedValueOnce(makeFileStat({ ino: 4000n, size: 90000 }))
        .mockRejectedValue(new Error('ENOENT'));
      mockRepo.findMissingBooksByFolderPath.mockResolvedValue([]);
      mockReaddir.mockResolvedValue([
        { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, name: 'new.epub', parentPath: '/books/Author' },
      ] as any);
      mockRepo.findBookFileWithContextByIno.mockResolvedValue(match({}, '/books/Author'));
      mockRepo.updateBookFile.mockRejectedValue(new Error('duplicate key value violates unique constraint'));
      return makeService().handleCreate('/books/Author');
    };

    it('leaves the folder to a scan instead of failing', async () => {
      mockRepo.findBookFileByAbsolutePath.mockResolvedValue({ file: { id: 51 } } as any);

      await expect(createDirectory()).resolves.toEqual({ type: 'scan-required', scope: 'directory' });
      expect(mockRepo.updateBookFolderPath).not.toHaveBeenCalled();
    });

    it('still fails when the path is not recorded, so the error is another one', async () => {
      mockRepo.findBookFileByAbsolutePath.mockResolvedValue(null);

      await expect(createDirectory()).rejects.toThrow('duplicate key');
    });
  });

  it('does not fail when the folder event records a new file in a missing book first', async () => {
    mockStat.mockResolvedValue(makeFileStat({ ino: 4000n }));
    mockRepo.findBookFileByAbsolutePath.mockResolvedValueOnce(null).mockResolvedValue({ file: { id: 50 } } as any);
    mockRepo.findMissingBookByFolderPath.mockResolvedValue({ id: 30, libraryId: 2, libraryFolderId: 1 } as any);
    mockRepo.createBookFile.mockRejectedValue(new Error('duplicate key value violates unique constraint'));

    await expect(makeService().handleCreate('/books/Author/new.epub')).resolves.toEqual({ type: 'scan-required', scope: 'file' });
  });
});
