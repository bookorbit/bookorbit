import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestUser } from '../../common/types/request-user';
import type { BookFile } from '../../db/schema';
import type { BookReadService } from '../book/book-read.service';
import type { LibraryService } from '../library/library.service';
import { REMARKABLE_MAX_FILE_BYTES } from './remarkable.constants';
import type { RemarkableClientService } from './remarkable-client.service';
import type { RemarkableConverterService } from './remarkable-converter.service';
import type { RemarkableRepository } from './remarkable.repository';
import { RemarkableSendService } from './remarkable-send.service';
import type { RemarkableSettingsService } from './remarkable-settings.service';

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn().mockResolvedValue(Buffer.from('fake-book-bytes')),
}));

function makeFile(overrides: Partial<BookFile> = {}): BookFile {
  return {
    id: 10,
    bookId: 1,
    format: 'epub',
    role: 'content',
    absolutePath: '/books/dune.epub',
    sizeBytes: 1024,
    mediaOverlayAvailable: false,
    sortOrder: 0,
    ...overrides,
  } as BookFile;
}

describe('RemarkableSendService', () => {
  const user: RequestUser = {
    id: 7,
    username: 'alice',
    isSuperuser: false,
    permissions: [],
    contentFilters: {},
  } as unknown as RequestUser;

  const repo = {
    findBookBasic: vi.fn(),
    findFileForBook: vi.fn(),
    findFilesByBookId: vi.fn(),
    findLibraryFormatPriority: vi.fn(),
    upsertSettings: vi.fn(),
  } as unknown as RemarkableRepository;

  const settingsService = {
    getActiveConnection: vi.fn(),
  } as unknown as RemarkableSettingsService;

  const client = {
    uploadBook: vi.fn(),
  } as unknown as RemarkableClientService;

  const converter = {
    convertComicToPdf: vi.fn(),
  } as unknown as RemarkableConverterService;

  const bookReadService = {
    checkBookPassesContentFilters: vi.fn(),
  } as unknown as BookReadService;

  const libraryService = {
    verifyAccess: vi.fn(),
  } as unknown as LibraryService;

  let service: RemarkableSendService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new RemarkableSendService(repo, settingsService, client, converter, bookReadService, libraryService);
    vi.mocked(settingsService.getActiveConnection).mockResolvedValue({
      deviceToken: 'tok',
      targetFolder: 'Books',
    });
    vi.mocked(repo.findBookBasic).mockResolvedValue({
      id: 1,
      libraryId: 2,
      primaryFileId: 10,
      title: 'Dune',
    });
    vi.mocked(libraryService.verifyAccess).mockResolvedValue(undefined);
    vi.mocked(bookReadService.checkBookPassesContentFilters).mockResolvedValue(true);
    vi.mocked(repo.findLibraryFormatPriority).mockResolvedValue(['epub', 'pdf']);
    vi.mocked(client.uploadBook).mockResolvedValue({ remoteId: 'rem-1', targetFolder: 'Books' });
    vi.mocked(converter.convertComicToPdf).mockResolvedValue(Buffer.from('%PDF-converted'));
  });

  it('prefers plain EPUB over read-along overlay copy', async () => {
    const overlay = makeFile({ id: 10, mediaOverlayAvailable: true });
    const plain = makeFile({ id: 11, mediaOverlayAvailable: false });
    vi.mocked(repo.findFilesByBookId).mockResolvedValue([overlay, plain]);

    const result = await service.sendBook(user, { bookId: 1 });

    expect(result.fileId).toBe(11);
    expect(result.targetFolder).toBe('Books');
    expect(converter.convertComicToPdf).not.toHaveBeenCalled();
    expect(client.uploadBook).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        visibleName: 'Dune',
        format: 'epub',
        targetFolder: 'Books',
      }),
    );
    expect(repo.upsertSettings).toHaveBeenCalledWith(7, expect.objectContaining({ lastError: null }));
  });

  it('auto-converts CBZ comic files to PDF before uploading', async () => {
    vi.mocked(repo.findFilesByBookId).mockResolvedValue([makeFile({ id: 20, format: 'cbz', absolutePath: '/books/issue1.cbz' })]);

    const result = await service.sendBook(user, { bookId: 1 });

    expect(converter.convertComicToPdf).toHaveBeenCalledWith({
      userId: 7,
      bookId: 1,
      absolutePath: '/books/issue1.cbz',
      sourceFormat: 'cbz',
    });
    expect(client.uploadBook).toHaveBeenCalledWith(
      expect.objectContaining({
        format: 'pdf',
        buffer: Buffer.from('%PDF-converted'),
      }),
    );
    expect(result.format).toBe('pdf');
    expect(result.convertedFrom).toBe('cbz');
  });

  it('prefers native EPUB/PDF over convertible CBZ when both exist', async () => {
    vi.mocked(repo.findFilesByBookId).mockResolvedValue([
      makeFile({ id: 20, format: 'cbz', absolutePath: '/books/issue1.cbz' }),
      makeFile({ id: 21, format: 'pdf', absolutePath: '/books/issue1.pdf' }),
    ]);

    const result = await service.sendBook(user, { bookId: 1 });

    expect(result.fileId).toBe(21);
    expect(result.convertedFrom).toBeUndefined();
    expect(converter.convertComicToPdf).not.toHaveBeenCalled();
  });

  it('supports overriding destination to root mode at send time', async () => {
    vi.mocked(repo.findFilesByBookId).mockResolvedValue([makeFile({ id: 10, format: 'pdf', absolutePath: '/books/dune.pdf' })]);
    vi.mocked(client.uploadBook).mockResolvedValue({ remoteId: 'rem-2', targetFolder: '' });

    const result = await service.sendBook(user, { bookId: 1, targetFolder: '' });

    expect(client.uploadBook).toHaveBeenCalledWith(expect.objectContaining({ targetFolder: '', format: 'pdf' }));
    expect(result.targetFolder).toBe('');
  });

  it('throws NotFoundException when book has no supported or convertible file', async () => {
    vi.mocked(repo.findFilesByBookId).mockResolvedValue([makeFile({ format: 'mobi' })]);

    await expect(service.sendBook(user, { bookId: 1 })).rejects.toThrow(NotFoundException);
  });

  it('throws BadRequestException when native file exceeds 100 MB limit', async () => {
    vi.mocked(repo.findFilesByBookId).mockResolvedValue([makeFile({ sizeBytes: REMARKABLE_MAX_FILE_BYTES + 1 })]);

    await expect(service.sendBook(user, { bookId: 1 })).rejects.toThrow(BadRequestException);
  });

  it('blocks access when user content filters reject the book', async () => {
    vi.mocked(bookReadService.checkBookPassesContentFilters).mockResolvedValue(false);

    await expect(service.sendBook(user, { bookId: 1 })).rejects.toThrow(NotFoundException);
  });
});
