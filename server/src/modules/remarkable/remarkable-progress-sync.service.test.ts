import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestUser } from '../../common/types/request-user';
import type { BookService } from '../book/book.service';
import type { RemarkableClientService } from './remarkable-client.service';
import { RemarkableProgressSyncService } from './remarkable-progress-sync.service';
import type { RemarkableRepository } from './remarkable.repository';
import type { RemarkableSettingsService } from './remarkable-settings.service';
import type { RemarkableSshService } from './remarkable-ssh.service';

describe('RemarkableProgressSyncService', () => {
  const user: RequestUser = { id: 1, username: 'claudio', isSuperuser: true } as unknown as RequestUser;

  const repo = {
    findSyncedBooksByUser: vi.fn(),
    findCandidateBooksForMatching: vi.fn(),
    upsertSyncedBook: vi.fn(),
    updateSyncedBookProgress: vi.fn(),
    upsertSettings: vi.fn(),
  } as unknown as RemarkableRepository;

  const settingsService = {
    getActiveConnection: vi.fn(),
  } as unknown as RemarkableSettingsService;

  const client = {
    readDocumentProgress: vi.fn(),
  } as unknown as RemarkableClientService;

  const ssh = {
    readDocumentProgress: vi.fn(),
  } as unknown as RemarkableSshService;

  const bookService = {
    saveProgress: vi.fn(),
  } as unknown as BookService;

  let service: RemarkableProgressSyncService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new RemarkableProgressSyncService(repo, settingsService, client, ssh, bookService);
    vi.mocked(settingsService.getActiveConnection).mockResolvedValue({
      mode: 'ssh',
      sshConfig: { host: '192.168.1.50', port: 22, username: 'root', password: 'pw' },
      targetFolder: '',
    });
    vi.mocked(bookService.saveProgress).mockResolvedValue(true);
  });

  it('syncs progress for linked document by remoteId', async () => {
    const opened = new Date('2026-12-19T20:00:00Z');
    vi.mocked(ssh.readDocumentProgress).mockResolvedValue([
      {
        remoteId: 'uuid-1',
        visibleName: 'Topolino #1735',
        lastOpenedPage: 49,
        totalPages: 100,
        lastOpenedAt: opened,
        fileType: 'pdf',
      },
    ]);
    vi.mocked(repo.findSyncedBooksByUser).mockResolvedValue([
      {
        id: 10,
        userId: 1,
        bookId: 95,
        fileId: 120,
        remoteId: 'uuid-1',
        visibleName: 'Topolino #1735',
        transportMode: 'ssh',
        lastSyncedPage: null,
        lastSyncedPercentage: null,
        lastSyncedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const result = await service.syncFromDevice(user);

    expect(bookService.saveProgress).toHaveBeenCalledWith(1, 120, { source: 'text', pageNumber: 50, percentage: 50 }, user, opened);
    expect(repo.updateSyncedBookProgress).toHaveBeenCalledWith(10, 50, 50, expect.any(Date));
    expect(result.matchedDocuments).toBe(1);
    expect(result.updatedCount).toBe(1);
  });

  it('matches unlinked document by unique visibleName and links it', async () => {
    vi.mocked(ssh.readDocumentProgress).mockResolvedValue([
      {
        remoteId: 'uuid-new',
        visibleName: 'Dune',
        lastOpenedPage: 9,
        totalPages: 40,
        lastOpenedAt: new Date('2026-12-19T20:10:00Z'),
        fileType: 'epub',
      },
    ]);
    vi.mocked(repo.findSyncedBooksByUser).mockResolvedValue([]);
    vi.mocked(repo.findCandidateBooksForMatching).mockResolvedValue([
      { bookId: 5, fileId: 15, title: 'Dune', absolutePath: '/books/dune.epub', format: 'epub' },
    ]);
    vi.mocked(repo.upsertSyncedBook).mockResolvedValue({
      id: 11,
      userId: 1,
      bookId: 5,
      fileId: 15,
      remoteId: 'uuid-new',
      visibleName: 'Dune',
      transportMode: 'ssh',
      lastSyncedPage: null,
      lastSyncedPercentage: null,
      lastSyncedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.syncFromDevice(user);

    expect(repo.upsertSyncedBook).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 1, bookId: 5, fileId: 15, remoteId: 'uuid-new', visibleName: 'Dune' }),
    );
    expect(bookService.saveProgress).toHaveBeenCalledWith(1, 15, { source: 'text', pageNumber: 10, percentage: 25 }, user, expect.any(Date));
    expect(result.updatedCount).toBe(1);
  });

  it('does not update synced book progress record when saveProgress returns false (superseded)', async () => {
    vi.mocked(bookService.saveProgress).mockResolvedValue(false);
    vi.mocked(ssh.readDocumentProgress).mockResolvedValue([
      {
        remoteId: 'uuid-1',
        visibleName: 'Topolino #1735',
        lastOpenedPage: 10,
        totalPages: 100,
        lastOpenedAt: new Date('2026-12-19T18:00:00Z'),
        fileType: 'pdf',
      },
    ]);
    vi.mocked(repo.findSyncedBooksByUser).mockResolvedValue([
      {
        id: 10,
        userId: 1,
        bookId: 95,
        fileId: 120,
        remoteId: 'uuid-1',
        visibleName: 'Topolino #1735',
        transportMode: 'ssh',
        lastSyncedPage: 50,
        lastSyncedPercentage: 50,
        lastSyncedAt: new Date('2026-12-19T20:00:00Z'),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const result = await service.syncFromDevice(user);

    expect(repo.updateSyncedBookProgress).not.toHaveBeenCalled();
    expect(result.updatedCount).toBe(0);
    expect(result.skippedCount).toBe(1);
    expect(result.items[0]?.status).toBe('superseded');
  });
});
