import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { bcryptHashMock, bcryptCompareMock, createHashMock } = vi.hoisted(() => ({
  bcryptHashMock: vi.fn(),
  bcryptCompareMock: vi.fn(),
  createHashMock: vi.fn(),
}));

vi.mock('bcryptjs', () => ({
  hash: bcryptHashMock,
  compare: bcryptCompareMock,
}));

vi.mock('crypto', () => ({
  createHash: createHashMock,
}));

import { AchievementEventsService, ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED } from '../achievement/achievement-events.service';
import { KoreaderChapterExtractorService } from './koreader-chapter-extractor.service';
import { KoreaderChapterService } from './koreader-chapter.service';
import type { KoreaderPackageService } from './koreader-package.service';
import { KoreaderPluginRepository } from './koreader-plugin.repository';
import { KoreaderRepository } from './koreader.repository';
import { KoreaderService } from './koreader.service';

function syncUser(id: number, timezone?: string) {
  return { id, settings: timezone ? { timezone } : {} } as never;
}

function md5Hex(value: string): string {
  return `md5:${value}:hex:0123456789abcdef0123456789abcdef`;
}

function defaultDeviceId(device: string, userId: number): string {
  return md5Hex(`${device}:${userId}`).slice(0, 16);
}

function makeKoreaderUserRow(overrides?: Record<string, unknown>) {
  return {
    userId: 7,
    username: 'reader',
    passwordHash: 'stored-bcrypt-hash',
    passwordMd5: md5Hex('secret'),
    syncEnabled: true,
    hideAudioOnlyBooks: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

let accessibleLibraryIds: ReturnType<typeof vi.fn>;
const libraryScopeStub = () => ({ visibleIdsOrAll: accessibleLibraryIds, visibleIdsOrAllForUserId: accessibleLibraryIds });

describe('KoreaderService', () => {
  let service: KoreaderService;
  let mockRepo: {
    findKoreaderUser: ReturnType<typeof vi.fn>;
    findKoreaderCatalogPreferences: ReturnType<typeof vi.fn>;
    findKoreaderUserByUsername: ReturnType<typeof vi.fn>;
    createKoreaderUser: ReturnType<typeof vi.fn>;
    updateKoreaderUser: ReturnType<typeof vi.fn>;
    deleteKoreaderUser: ReturnType<typeof vi.fn>;
    resolveBookFileByHash: ReturnType<typeof vi.fn>;
    upsertDeviceProgress: ReturnType<typeof vi.fn>;
    upsertDeviceProgressMany: ReturnType<typeof vi.fn>;
    upsertReadingProgress: ReturnType<typeof vi.fn>;
    getLatestDeviceProgress: ReturnType<typeof vi.fn>;
    getDeviceProgressForFiles: ReturnType<typeof vi.fn>;
    getReadingProgressUpdatedAtForFiles: ReturnType<typeof vi.fn>;
    getProgressReset: ReturnType<typeof vi.fn>;
    getProgressResetsForFiles: ReturnType<typeof vi.fn>;
    getConvergedResetDeviceIds: ReturnType<typeof vi.fn>;
    getConvergedResetDeviceIdsForFiles: ReturnType<typeof vi.fn>;
    recordResetConvergence: ReturnType<typeof vi.fn>;
    clearProgressReset: ReturnType<typeof vi.fn>;
    findProgressBookFileByBookId: ReturnType<typeof vi.fn>;
    getDeviceProgressForDevice: ReturnType<typeof vi.fn>;
    getReadingProgress: ReturnType<typeof vi.fn>;
    getTotalSyncedBooks: ReturnType<typeof vi.fn>;
    getDevicesList: ReturnType<typeof vi.fn>;
    getDeviceDeliverySettingsForDevices: ReturnType<typeof vi.fn>;
    getDeviceFileNamingPatterns: ReturnType<typeof vi.fn>;
    getDeviceFileNamingPattern: ReturnType<typeof vi.fn>;
    getKoreaderUserDefaultPattern: ReturnType<typeof vi.fn>;
    setKoreaderUserDefaultPattern: ReturnType<typeof vi.fn>;
    setDeviceFileNamingPattern: ReturnType<typeof vi.fn>;
    clearDeviceFileNamingPattern: ReturnType<typeof vi.fn>;
    getBookProgressForDashboard: ReturnType<typeof vi.fn>;
    getChapters: ReturnType<typeof vi.fn>;
    getLastFileWriteTime: ReturnType<typeof vi.fn>;
    removeDevice: ReturnType<typeof vi.fn>;
    getDeviceNames: ReturnType<typeof vi.fn>;
    setDeviceName: ReturnType<typeof vi.fn>;
    clearDeviceName: ReturnType<typeof vi.fn>;
  };
  let mockChapterService: {
    parseChapterIndexFromProgress: ReturnType<typeof vi.fn>;
    parseChapterIndexFromCfi: ReturnType<typeof vi.fn>;
  };
  let mockChapterExtractor: {
    extractAndStoreChapters: ReturnType<typeof vi.fn>;
  };
  let mockAchievementEvents: {
    emit: ReturnType<typeof vi.fn>;
  };
  let mockPluginRepo: {
    listSweeps: ReturnType<typeof vi.fn>;
    getPluginTotals: ReturnType<typeof vi.fn>;
  };
  let mockPositionConverter: {
    xpointerPointToCfi: ReturnType<typeof vi.fn>;
    cfiPointToXpointer: ReturnType<typeof vi.fn>;
    compareCfi: ReturnType<typeof vi.fn>;
  };
  let mockBookService: {
    syncKoboReadingStateForExternalProgress: ReturnType<typeof vi.fn>;
    syncAudioProgressForExternalEbookProgress: ReturnType<typeof vi.fn>;
    autoUpdateReadStatusForProgress: ReturnType<typeof vi.fn>;
  };
  let mockPackageService: {
    getVersionInfo: ReturnType<typeof vi.fn>;
  };
  beforeEach(() => {
    accessibleLibraryIds = vi.fn();
    vi.restoreAllMocks();
    vi.clearAllMocks();

    bcryptHashMock.mockResolvedValue('fresh-bcrypt-hash');
    bcryptCompareMock.mockResolvedValue(false);
    createHashMock.mockImplementation((algorithm: string) => {
      let value = '';
      const hash = {
        update: vi.fn((input: string) => {
          value += input;
          return hash;
        }),
        digest: vi.fn((encoding: string) => `${algorithm}:${value}:${encoding}:0123456789abcdef0123456789abcdef`),
      };
      return hash;
    });

    mockRepo = {
      findKoreaderUser: vi.fn(),
      findKoreaderCatalogPreferences: vi.fn(),
      findKoreaderUserByUsername: vi.fn(),
      createKoreaderUser: vi.fn(),
      updateKoreaderUser: vi.fn(),
      deleteKoreaderUser: vi.fn(),
      resolveBookFileByHash: vi.fn(),
      upsertDeviceProgress: vi.fn(),
      upsertDeviceProgressMany: vi.fn(),
      upsertReadingProgress: vi.fn(),
      getLatestDeviceProgress: vi.fn(),
      getDeviceProgressForFiles: vi.fn().mockResolvedValue(new Map()),
      getReadingProgressUpdatedAtForFiles: vi.fn().mockResolvedValue(new Map()),
      getProgressReset: vi.fn().mockResolvedValue(null),
      getProgressResetsForFiles: vi.fn().mockResolvedValue(new Map()),
      getConvergedResetDeviceIds: vi.fn().mockResolvedValue(new Set<string>()),
      getConvergedResetDeviceIdsForFiles: vi.fn().mockResolvedValue(new Map()),
      recordResetConvergence: vi.fn().mockResolvedValue(undefined),
      clearProgressReset: vi.fn().mockResolvedValue(undefined),
      findProgressBookFileByBookId: vi.fn().mockResolvedValue(null),
      getDeviceProgressForDevice: vi.fn().mockResolvedValue(null),
      getReadingProgress: vi.fn(),
      getTotalSyncedBooks: vi.fn(),
      getDevicesList: vi.fn().mockResolvedValue([]),
      getDeviceDeliverySettingsForDevices: vi.fn().mockResolvedValue([]),
      getDeviceFileNamingPatterns: vi.fn().mockResolvedValue([]),
      getDeviceFileNamingPattern: vi.fn().mockResolvedValue(null),
      getKoreaderUserDefaultPattern: vi.fn(),
      setKoreaderUserDefaultPattern: vi.fn().mockResolvedValue(undefined),
      setDeviceFileNamingPattern: vi.fn().mockResolvedValue(undefined),
      clearDeviceFileNamingPattern: vi.fn().mockResolvedValue(undefined),
      getBookProgressForDashboard: vi.fn(),
      getChapters: vi.fn(),
      getLastFileWriteTime: vi.fn(),
      removeDevice: vi.fn(),
      listRetiredDeviceIds: vi.fn().mockResolvedValue(new Map()),
      deviceExists: vi.fn().mockResolvedValue(true),
      retireDevice: vi.fn().mockResolvedValue(undefined),
      restoreDevice: vi.fn().mockResolvedValue(undefined),
      getDeviceNames: vi.fn().mockResolvedValue(new Map()),
      setDeviceName: vi.fn().mockResolvedValue(undefined),
      clearDeviceName: vi.fn().mockResolvedValue(undefined),
    };

    mockChapterService = {
      parseChapterIndexFromProgress: vi.fn(),
      parseChapterIndexFromCfi: vi.fn().mockReturnValue(null),
    };

    mockChapterExtractor = {
      extractAndStoreChapters: vi.fn(),
    };

    mockAchievementEvents = {
      emit: vi.fn(),
    };

    mockPositionConverter = {
      xpointerPointToCfi: vi.fn().mockResolvedValue({ status: 'failed', reason: 'chapter_unavailable' }),
      cfiPointToXpointer: vi.fn().mockResolvedValue({ status: 'failed', reason: 'chapter_unavailable' }),
      compareCfi: vi.fn().mockReturnValue(null),
    };

    mockBookService = {
      syncKoboReadingStateForExternalProgress: vi.fn().mockResolvedValue(undefined),
      syncAudioProgressForExternalEbookProgress: vi.fn().mockResolvedValue(undefined),
      autoUpdateReadStatusForProgress: vi.fn().mockResolvedValue(undefined),
    };
    mockPackageService = {
      getVersionInfo: vi.fn().mockResolvedValue({ pluginVersion: 'unknown', serverVersion: '1.0.0' }),
    };

    mockPluginRepo = {
      listSweeps: vi.fn().mockResolvedValue([]),
      getPluginTotals: vi.fn().mockResolvedValue({
        matchedBooks: 0,
        trashedAnnotations: 0,
        pendingDeletes: 0,
        failedPositions: 0,
        pageStatEvents: 0,
        annotations: 0,
        unmatchedBooks: 0,
      }),
    };

    mockRepo.deleteKoreaderUser.mockResolvedValue(undefined);
    mockRepo.updateKoreaderUser.mockResolvedValue(undefined);
    mockRepo.upsertDeviceProgress.mockResolvedValue(undefined);
    mockRepo.upsertDeviceProgressMany.mockResolvedValue(undefined);
    mockRepo.upsertReadingProgress.mockResolvedValue(true);
    accessibleLibraryIds.mockResolvedValue([1, 2]);
    mockChapterService.parseChapterIndexFromProgress.mockReturnValue(null);
    mockChapterExtractor.extractAndStoreChapters.mockResolvedValue([]);

    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    service = new KoreaderService(
      mockRepo as unknown as KoreaderRepository,
      mockPluginRepo as unknown as KoreaderPluginRepository,
      mockChapterService as unknown as KoreaderChapterService,
      mockChapterExtractor as unknown as KoreaderChapterExtractorService,
      mockAchievementEvents as unknown as AchievementEventsService,
      mockPositionConverter as never,
      mockBookService as never,
      mockPackageService as unknown as KoreaderPackageService,
      libraryScopeStub() as never,
    );
  });

  describe('createCredentials', () => {
    it('creates credentials when user and username are available', async () => {
      const created = makeKoreaderUserRow();
      mockRepo.findKoreaderUser.mockResolvedValue(null);
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(null);
      mockRepo.createKoreaderUser.mockResolvedValue(created);

      const result = await service.createCredentials(7, 'reader', 'secret');

      expect(bcryptHashMock).toHaveBeenCalledWith('secret', 12);
      expect(mockRepo.createKoreaderUser).toHaveBeenCalledWith({
        userId: 7,
        username: 'reader',
        passwordHash: 'fresh-bcrypt-hash',
        passwordMd5: md5Hex('secret'),
      });
      expect(result).toBe(created);
    });

    it('throws when credentials already exist for the user', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(makeKoreaderUserRow());

      await expect(service.createCredentials(7, 'reader', 'secret')).rejects.toThrow(ConflictException);

      expect(mockRepo.findKoreaderUserByUsername).not.toHaveBeenCalled();
      expect(mockRepo.createKoreaderUser).not.toHaveBeenCalled();
    });

    it('throws when the requested username is already taken', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(null);
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(makeKoreaderUserRow({ userId: 99 }));

      await expect(service.createCredentials(7, 'reader', 'secret')).rejects.toThrow(ConflictException);

      expect(mockRepo.createKoreaderUser).not.toHaveBeenCalled();
    });
  });

  describe('updateCredentials', () => {
    it('updates username, password, and syncEnabled together', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(makeKoreaderUserRow({ username: 'old-name' }));
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(null);

      await service.updateCredentials(7, {
        username: 'new-name',
        password: 'new-secret',
        syncEnabled: false,
      });

      expect(mockRepo.updateKoreaderUser).toHaveBeenCalledWith(7, {
        username: 'new-name',
        passwordHash: 'fresh-bcrypt-hash',
        passwordMd5: md5Hex('new-secret'),
        syncEnabled: false,
      });
    });

    it('stores the audiobook-only catalog setting either way', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(makeKoreaderUserRow());

      await service.updateCredentials(7, { hideAudioOnlyBooks: false });
      await service.updateCredentials(7, { hideAudioOnlyBooks: true });

      expect(mockRepo.updateKoreaderUser).toHaveBeenNthCalledWith(1, 7, { hideAudioOnlyBooks: false });
      expect(mockRepo.updateKoreaderUser).toHaveBeenNthCalledWith(2, 7, { hideAudioOnlyBooks: true });
    });

    it('throws when credentials do not exist', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(null);

      await expect(service.updateCredentials(7, { username: 'new-name' })).rejects.toThrow(NotFoundException);

      expect(mockRepo.updateKoreaderUser).not.toHaveBeenCalled();
    });

    it('throws when updating to a username that is already taken', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(makeKoreaderUserRow({ username: 'old-name' }));
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(makeKoreaderUserRow({ userId: 99, username: 'taken-name' }));

      await expect(service.updateCredentials(7, { username: 'taken-name' })).rejects.toThrow(ConflictException);

      expect(mockRepo.updateKoreaderUser).not.toHaveBeenCalled();
    });

    it('does nothing for an empty update payload', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(makeKoreaderUserRow());

      await service.updateCredentials(7, {});

      expect(mockRepo.findKoreaderUserByUsername).not.toHaveBeenCalled();
      expect(bcryptHashMock).not.toHaveBeenCalled();
      expect(mockRepo.updateKoreaderUser).not.toHaveBeenCalled();
    });
  });

  describe('deleteCredentials', () => {
    it('delegates deletion to the repository', async () => {
      await service.deleteCredentials(15);

      expect(mockRepo.deleteKoreaderUser).toHaveBeenCalledWith(15);
    });
  });

  describe('getCredentials', () => {
    it('returns formatted credentials when they exist', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(makeKoreaderUserRow());

      await expect(service.getCredentials(7)).resolves.toEqual({
        username: 'reader',
        syncEnabled: true,
        hideAudioOnlyBooks: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        readAloudDelivery: null,
      });
    });

    it('reports a reader who chose to see audiobook-only books', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(makeKoreaderUserRow({ hideAudioOnlyBooks: false }));

      await expect(service.getCredentials(7)).resolves.toMatchObject({ hideAudioOnlyBooks: false });
    });

    it('returns null when credentials do not exist', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(null);

      await expect(service.getCredentials(7)).resolves.toBeNull();
    });
  });

  describe('hidesAudioOnlyBooks', () => {
    it('follows the stored setting', async () => {
      mockRepo.findKoreaderCatalogPreferences.mockResolvedValueOnce({ hideAudioOnlyBooks: false });
      mockRepo.findKoreaderCatalogPreferences.mockResolvedValueOnce({ hideAudioOnlyBooks: true });

      await expect(service.hidesAudioOnlyBooks(7)).resolves.toBe(false);
      await expect(service.hidesAudioOnlyBooks(7)).resolves.toBe(true);
      expect(mockRepo.findKoreaderCatalogPreferences).toHaveBeenCalledWith(7);
    });

    it('hides them when the reader has no stored setting', async () => {
      mockRepo.findKoreaderCatalogPreferences.mockResolvedValue(undefined);

      await expect(service.hidesAudioOnlyBooks(7)).resolves.toBe(true);
    });
  });

  describe('testConnection', () => {
    it('returns true when bcrypt validation succeeds', async () => {
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(makeKoreaderUserRow({ userId: 7 }));
      bcryptCompareMock.mockResolvedValue(true);

      await expect(service.testConnection(7, 'reader', 'secret')).resolves.toBe(true);

      expect(bcryptCompareMock).toHaveBeenCalledWith('secret', 'stored-bcrypt-hash');
    });

    it('returns false when the password is wrong', async () => {
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(makeKoreaderUserRow({ userId: 7, passwordMd5: md5Hex('different') }));
      bcryptCompareMock.mockResolvedValue(false);

      await expect(service.testConnection(7, 'reader', 'wrong-password')).resolves.toBe(false);
    });

    it('returns false when the username belongs to a different user', async () => {
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(makeKoreaderUserRow({ userId: 9 }));

      await expect(service.testConnection(7, 'reader', 'secret')).resolves.toBe(false);

      expect(bcryptCompareMock).not.toHaveBeenCalled();
    });

    it('falls back to md5 for legacy password validation', async () => {
      mockRepo.findKoreaderUserByUsername.mockResolvedValue(makeKoreaderUserRow({ userId: 7, passwordMd5: md5Hex('legacy-secret') }));
      bcryptCompareMock.mockResolvedValue(false);

      await expect(service.testConnection(7, 'reader', 'legacy-secret')).resolves.toBe(true);
    });
  });

  describe('saveProgress', () => {
    it('does not let an older single push rewind newer web progress or become the latest device position', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 62, updatedAt: new Date('2026-10-10T18:00:00Z') });

      await service.saveProgress(syncUser(12), {
        document: 'abcdef1234567890fedcba',
        percentage: 0.05,
        progress: '/body/DocFragment[1]/body',
        timestamp: Math.floor(Date.parse('2026-10-10T17:00:00Z') / 1000),
      });

      expect(mockRepo.upsertDeviceProgress).not.toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
      expect(mockBookService.syncKoboReadingStateForExternalProgress).not.toHaveBeenCalled();
      expect(mockBookService.autoUpdateReadStatusForProgress).not.toHaveBeenCalled();
      expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
    });

    // A book closed offline is pushed on reconnection with the time it was closed; listening on a
    // phone meanwhile must not make that reading vanish.
    it('takes a late push that reaches further than the shared position, stamped as moved now', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 62, cfi: 'epubcfi(/6/14!/4/2/1:0)', updatedAt: new Date('2026-10-10T18:00:00Z') });
      mockPositionConverter.xpointerPointToCfi.mockResolvedValue({ status: 'exact', cfi: 'epubcfi(/6/14!/4/90/1:0)' });
      mockPositionConverter.compareCfi.mockReturnValue(1);
      const before = Date.now();

      await service.saveProgress(syncUser(12), {
        document: 'abcdef1234567890fedcba',
        percentage: 0.7,
        progress: '/body/DocFragment[7]/body/p[90]/text().0',
        timestamp: Math.floor(Date.parse('2026-10-10T17:00:00Z') / 1000),
      });

      expect(mockRepo.upsertDeviceProgress).toHaveBeenCalled();
      const written = mockRepo.upsertReadingProgress.mock.calls[0]![0] as { percentage: number; readAt: Date; lastReadAt: Date };
      expect(written.percentage).toBe(70);
      expect(written.readAt.getTime()).toBeGreaterThanOrEqual(before);
      // Still ranked by when it was read, so reconnecting does not lift it above books read since.
      expect(written.lastReadAt).toEqual(new Date('2026-10-10T17:00:00Z'));
      expect(mockBookService.syncAudioProgressForExternalEbookProgress).toHaveBeenCalledWith(
        12,
        55,
        44,
        70,
        expect.objectContaining({ sourceUpdatedAt: new Date('2026-10-10T17:00:00Z'), savedFrom: 'KOReader' }),
      );
    });

    it('still drops a late push whose place is behind the shared one', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 62, cfi: 'epubcfi(/6/14!/4/90/1:0)', updatedAt: new Date('2026-10-10T18:00:00Z') });
      mockPositionConverter.xpointerPointToCfi.mockResolvedValue({ status: 'exact', cfi: 'epubcfi(/6/14!/4/2/1:0)' });
      mockPositionConverter.compareCfi.mockReturnValue(-1);

      await service.saveProgress(syncUser(12), {
        document: 'abcdef1234567890fedcba',
        percentage: 0.7,
        progress: '/body/DocFragment[7]/body/p[2]/text().0',
        timestamp: Math.floor(Date.parse('2026-10-10T17:00:00Z') / 1000),
      });

      expect(mockRepo.upsertDeviceProgress).not.toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
    });

    it.each([1700000000, 0])('ignores a delayed push older than the most recent device position at %s', async (timestamp) => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue({ percentage: 0.75, syncTimestamp: 1700000010 });

      await service.saveProgress(syncUser(12), { document: 'doc-hash', percentage: 0.2, timestamp });

      expect(mockRepo.upsertDeviceProgress).not.toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
    });

    it.each([1700000000, 1700000001, undefined])('keeps deliberate backward single pushes compatible at timestamp %s', async (timestamp) => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue({ percentage: 0.75, syncTimestamp: 1700000000 });
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 75, updatedAt: new Date(1700000000500) });

      await service.saveProgress(syncUser(12), { document: 'doc-hash', percentage: 0.2, timestamp });

      expect(mockRepo.upsertDeviceProgress).toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledWith(expect.objectContaining({ percentage: 20 }));
    });

    it('bounds a future device clock and recovers a previously stored future timestamp', async () => {
      const before = Math.floor(Date.now() / 1000);
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue({
        percentage: 0.75,
        syncTimestamp: before + 86400,
        updatedAt: new Date((before - 10) * 1000),
      });

      await service.saveProgress(syncUser(12), { document: 'doc-hash', percentage: 0.2, timestamp: before + 86400 });

      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledWith(expect.objectContaining({ percentage: 20 }));
      const written = mockRepo.upsertDeviceProgress.mock.calls[0]![0] as { syncTimestamp: number };
      expect(written.syncTimestamp).toBeGreaterThanOrEqual(before);
      expect(written.syncTimestamp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    });

    it('resolves the book file, parses progress, extracts chapters, and updates synced progress', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockChapterService.parseChapterIndexFromProgress.mockReturnValue(6);
      mockChapterExtractor.extractAndStoreChapters.mockRejectedValueOnce(new Error('extract failed'));

      const result = await service.saveProgress(syncUser(12), {
        document: 'abcdef1234567890fedcba',
        percentage: 0.5,
        progress: '/body/DocFragment[7]',
        device: 'Kobo Sage',
        device_id: 'device-12',
        timestamp: 1700000000,
      });

      expect(mockRepo.resolveBookFileByHash).toHaveBeenCalledWith('abcdef1234567890fedcba', [1, 2], 12);
      expect(mockChapterService.parseChapterIndexFromProgress).toHaveBeenCalledWith('/body/DocFragment[7]');
      expect(mockChapterExtractor.extractAndStoreChapters).toHaveBeenCalledWith(44);
      expect(mockRepo.upsertDeviceProgress).toHaveBeenCalledWith(
        {
          bookFileId: 44,
          userId: 12,
          device: 'Kobo Sage',
          deviceId: 'device-12',
          percentage: 0.5,
          progress: '/body/DocFragment[7]',
          chapterIndex: 6,
          syncTimestamp: 1700000000,
        },
        expect.any(Date),
      );
      // Stamped as a text move, so a client can tell the device's page from narration saved before it.
      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledWith({
        bookFileId: 44,
        userId: 12,
        percentage: 50,
        cfi: null,
        xpointer: '/body/DocFragment[7]',
        pageNumber: null,
        receivedAt: expect.any(Date),
        readAt: new Date(1700000000 * 1000),
        lastReadAt: new Date(1700000000 * 1000),
      });
      expect(mockRepo.restoreDevice).toHaveBeenCalledWith(12, 'device-12');
      expect(mockBookService.syncKoboReadingStateForExternalProgress).toHaveBeenCalledWith(12, 44, 50);
      expect(mockBookService.autoUpdateReadStatusForProgress).toHaveBeenCalledWith(
        12,
        { id: 44, bookId: 55, libraryId: 3, format: 'epub' },
        50,
        expect.objectContaining({ origin: 'koreader', strongRereadEvidence: false }),
      );
      expect(mockAchievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, {
        userId: 12,
        bookId: 55,
        bookFileId: 44,
        progress: 50,
        source: 'koreader',
      });
      expect(mockAchievementEvents.emit.mock.invocationCallOrder[0]!).toBeGreaterThan(
        mockBookService.autoUpdateReadStatusForProgress.mock.invocationCallOrder[0]!,
      );
      expect(result).toEqual({
        document: 'abcdef1234567890fedcba',
        timestamp: 1700000000,
      });
    });

    it('throws when the book file cannot be resolved', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue(null);

      await expect(
        service.saveProgress(syncUser(12), {
          document: 'missing-document',
          percentage: 0.2,
        }),
      ).rejects.toThrow(NotFoundException);

      expect(mockRepo.upsertDeviceProgress).not.toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
      expect(mockBookService.autoUpdateReadStatusForProgress).not.toHaveBeenCalled();
      expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
    });

    it('passes empty accessible library lists to hash resolution', async () => {
      accessibleLibraryIds.mockResolvedValue([]);
      mockRepo.resolveBookFileByHash.mockResolvedValue(null);

      await expect(
        service.saveProgress(syncUser(12), {
          document: 'no-access-document',
          percentage: 0.2,
        }),
      ).rejects.toThrow(NotFoundException);

      expect(mockRepo.resolveBookFileByHash).toHaveBeenCalledWith('no-access-document', [], 12);
    });

    it('uses the default device and generated device id when the payload leaves them empty', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 88, bookId: 99, libraryId: 4, format: 'epub' });

      await service.saveProgress(syncUser(12), {
        document: 'default-device-document',
        percentage: 0.25,
        device: '',
        device_id: '',
      });

      expect(mockRepo.upsertDeviceProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          device: 'KOReader',
          deviceId: defaultDeviceId('KOReader', 12),
          progress: null,
          syncTimestamp: null,
        }),
        expect.any(Date),
      );
    });
  });

  describe('reading sessions from sync progress', () => {
    it('updates progress without consulting per-device history or creating a reading session', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format: 'epub' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue({
        percentage: 0.42,
        deviceId: 'device-12',
        updatedAt: new Date('2026-07-01T01:48:00.000Z'),
      });

      await service.saveProgress(syncUser(12), {
        document: 'abcdef1234567890fedcba',
        percentage: 0.5,
        progress: '/body/DocFragment[7]',
        device: 'Kobo Sage',
        device_id: 'device-12',
      });

      expect(mockRepo.upsertDeviceProgress).toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).toHaveBeenCalled();
      expect(mockRepo.getDeviceProgressForDevice).not.toHaveBeenCalled();
    });
  });

  describe('shared progress position routing', () => {
    async function syncFormat(format: string | null, progress?: string) {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 44, bookId: 55, libraryId: 3, format });
      await service.saveProgress(syncUser(12), { document: 'abcdef1234567890fedcba', percentage: 0.5, progress });
      return mockRepo.upsertReadingProgress.mock.calls[0]![0] as { cfi: string | null; pageNumber: number | null; xpointer: string | null };
    }

    it.each(['pdf', 'cbz', 'cbr', 'cb7', 'PDF'])('stores the KOReader page as pageNumber for %s', async (format) => {
      const written = await syncFormat(format, '117');

      expect(written.pageNumber).toBe(117);
      expect(written.cfi).toBeNull();
      expect(mockPositionConverter.xpointerPointToCfi).not.toHaveBeenCalled();
    });

    it('keeps the raw device position alongside the parsed page', async () => {
      const written = await syncFormat('pdf', '117');

      expect(written.xpointer).toBe('117');
    });

    it('converts the xpointer to a cfi and writes no page for a reflowable format', async () => {
      mockPositionConverter.xpointerPointToCfi.mockResolvedValue({ status: 'exact', cfi: 'epubcfi(/6/14!/4/2/6)' });

      const written = await syncFormat('epub', '/body/DocFragment[7]/body/p[3]/text().0');

      expect(written.cfi).toBe('epubcfi(/6/14!/4/2/6)');
      expect(written.pageNumber).toBeNull();
      expect(mockPositionConverter.xpointerPointToCfi).toHaveBeenCalledWith({ bookFileId: 44, pos: '/body/DocFragment[7]/body/p[3]/text().0' });
    });

    it('treats an unknown format as reflowable', async () => {
      const written = await syncFormat(null, '/body/DocFragment[7]');

      expect(written.pageNumber).toBeNull();
      expect(mockPositionConverter.xpointerPointToCfi).toHaveBeenCalled();
    });

    it('clears the stored page when a paged sync carries no position', async () => {
      const written = await syncFormat('pdf', undefined);

      expect(written.pageNumber).toBeNull();
      expect(written.cfi).toBeNull();
      expect(written.xpointer).toBeNull();
    });

    it('clears the stored page rather than storing an xpointer that reached a paged file', async () => {
      const written = await syncFormat('pdf', '/body/DocFragment[7]/body/p[3]/text().0');

      expect(written.pageNumber).toBeNull();
      expect(written.cfi).toBeNull();
    });

    it('still records the percentage when the page cannot be parsed', async () => {
      const written = (await syncFormat('pdf', 'not-a-page')) as unknown as { percentage: number };

      expect(written.percentage).toBe(50);
    });
  });

  describe('applyBulkProgress', () => {
    const device = { device: 'Kobo Libra 2', deviceId: 'device-a' };

    function bookFile(id: number, bookId = id * 10, format: string | null = 'epub') {
      return { id, bookId, libraryId: 1, format };
    }

    it('reads state once, writes one device statement, and applies shared progress per entry', async () => {
      const result = await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10), percentage: 0.5, progress: '/body/DocFragment[3]', timestamp: 1700000000 },
          { bookFile: bookFile(11), percentage: 0.2 },
        ],
        device,
      );

      expect(mockRepo.getDeviceProgressForFiles).toHaveBeenCalledTimes(1);
      expect(mockRepo.getDeviceProgressForFiles).toHaveBeenCalledWith([10, 11], 7);
      expect(mockRepo.getReadingProgressUpdatedAtForFiles).toHaveBeenCalledTimes(1);
      expect(mockRepo.getLatestDeviceProgress).not.toHaveBeenCalled();
      expect(mockRepo.upsertDeviceProgressMany).toHaveBeenCalledTimes(1);
      expect(mockRepo.upsertDeviceProgressMany.mock.calls[0]![0]).toEqual([
        expect.objectContaining({ bookFileId: 10, userId: 7, device: 'Kobo Libra 2', deviceId: 'device-a', syncTimestamp: 1700000000 }),
        expect.objectContaining({ bookFileId: 11, syncTimestamp: null }),
      ]);
      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ shared: 2, stale: 0, held: 0 });
    });

    it('routes each entry by its own format within a single sweep', async () => {
      mockPositionConverter.xpointerPointToCfi.mockResolvedValue({ status: 'exact', cfi: 'epubcfi(/6/14!/4/2/6)' });

      await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10, 100, 'pdf'), percentage: 0.5, progress: '84' },
          { bookFile: bookFile(11, 110, 'epub'), percentage: 0.2, progress: '/body/DocFragment[3]' },
          { bookFile: bookFile(12, 120, 'cbz'), percentage: 0.9, progress: '31' },
        ],
        device,
      );

      const written = new Map(
        mockRepo.upsertReadingProgress.mock.calls.map((call) => {
          const entry = call[0] as { bookFileId: number };
          return [entry.bookFileId, entry];
        }),
      );

      expect(written.get(10)).toEqual(expect.objectContaining({ pageNumber: 84, cfi: null }));
      expect(written.get(11)).toEqual(expect.objectContaining({ pageNumber: null, cfi: 'epubcfi(/6/14!/4/2/6)' }));
      expect(written.get(12)).toEqual(expect.objectContaining({ pageNumber: 31, cfi: null }));
    });

    // Regression: a first sweep pushes every book on the device, and each one was ranked as read
    // the moment the sweep arrived, so sorting by last read came out in processing order.
    it("stamps each swept book's last read with when the device last opened it", async () => {
      const appliedAt = Math.floor(Date.now() / 1000);

      await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10, 100), percentage: 0.5, timestamp: 1700000000 },
          { bookFile: bookFile(11, 110), percentage: 0.2, timestamp: 1750000000 },
          { bookFile: bookFile(12, 120), percentage: 0.9 },
        ],
        device,
      );

      const written = new Map(
        mockRepo.upsertReadingProgress.mock.calls.map((call) => {
          const entry = call[0] as { bookFileId: number; lastReadAt: Date };
          return [entry.bookFileId, entry.lastReadAt];
        }),
      );

      expect(written.get(10)).toEqual(new Date(1700000000 * 1000));
      expect(written.get(11)).toEqual(new Date(1750000000 * 1000));
      expect(written.get(12)!.getTime()).toBeGreaterThanOrEqual(appliedAt * 1000);
    });

    it('issues no query for an empty entry list', async () => {
      await expect(service.applyBulkProgress(7, [], device)).resolves.toEqual({ shared: 0, stale: 0, held: 0 });

      expect(mockRepo.getDeviceProgressForFiles).not.toHaveBeenCalled();
      expect(mockRepo.upsertDeviceProgressMany).not.toHaveBeenCalled();
    });

    it('preserves device and shared progress when another device knows something newer', async () => {
      mockRepo.getDeviceProgressForFiles.mockResolvedValue(
        new Map([[10, [{ device: 'Kindle', deviceId: 'device-b', percentage: 0.9, syncTimestamp: 1800000000, updatedAt: new Date() }]]]),
      );

      const result = await service.applyBulkProgress(7, [{ bookFile: bookFile(10), percentage: 0.2, timestamp: 1700000000 }], device);

      expect(mockRepo.upsertDeviceProgressMany).not.toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
      expect(mockChapterExtractor.extractAndStoreChapters).not.toHaveBeenCalled();
      expect(result).toEqual({ shared: 0, stale: 1, held: 0 });
    });

    it('treats the web reader position as newer known state', async () => {
      mockRepo.getReadingProgressUpdatedAtForFiles.mockResolvedValue(new Map([[10, new Date(1800000000 * 1000)]]));

      const result = await service.applyBulkProgress(7, [{ bookFile: bookFile(10), percentage: 0.2, timestamp: 1700000000 }], device);

      expect(result).toEqual({ shared: 0, stale: 1, held: 0 });
    });

    it('never treats an entry without a device timestamp as stale', async () => {
      mockRepo.getDeviceProgressForFiles.mockResolvedValue(
        new Map([[10, [{ device: 'Kindle', deviceId: 'device-b', percentage: 0.9, syncTimestamp: 1800000000, updatedAt: new Date() }]]]),
      );

      const result = await service.applyBulkProgress(7, [{ bookFile: bookFile(10), percentage: 0.2 }], device);

      expect(result).toEqual({ shared: 1, stale: 0, held: 0 });
    });

    it('lets a later entry for the same file observe the position this batch already applied', async () => {
      const result = await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10), percentage: 0.6, timestamp: 1700000000 },
          { bookFile: bookFile(10), percentage: 0.3, timestamp: 1600000000 },
        ],
        device,
      );

      expect(result).toEqual({ shared: 1, stale: 1, held: 0 });
      // Stale entries cannot replace the device position that future pulls will serve.
      expect(mockRepo.upsertDeviceProgressMany.mock.calls[0]![0]).toEqual([expect.objectContaining({ bookFileId: 10, percentage: 0.6 })]);
    });

    it('bounds future batch clocks and preserves the newest entry across several delayed entries', async () => {
      const before = Math.floor(Date.now() / 1000);
      const result = await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10), percentage: 0.8, timestamp: before + 86400 },
          { bookFile: bookFile(10), percentage: 0.2, timestamp: before - 60 },
          { bookFile: bookFile(10), percentage: 0.3, timestamp: before - 30 },
        ],
        device,
      );

      expect(result).toEqual({ shared: 1, stale: 2, held: 0 });
      const rows = mockRepo.upsertDeviceProgressMany.mock.calls[0]![0] as { percentage: number; syncTimestamp: number }[];
      expect(rows).toHaveLength(1);
      expect(rows[0]!.percentage).toBe(0.8);
      expect(rows[0]!.syncTimestamp).toBeGreaterThanOrEqual(before);
      expect(rows[0]!.syncTimestamp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    });

    it('carries the previous percentage of the same file into the reread heuristic', async () => {
      mockRepo.getDeviceProgressForFiles.mockResolvedValue(
        new Map([[10, [{ device: 'Kobo Libra 2', deviceId: 'device-a', percentage: 0.8, syncTimestamp: 1600000000, updatedAt: new Date() }]]]),
      );

      await service.applyBulkProgress(7, [{ bookFile: bookFile(10), percentage: 0.05, timestamp: 1700000000 }], device);

      expect(mockBookService.autoUpdateReadStatusForProgress).toHaveBeenCalledWith(
        7,
        { id: 10, bookId: 100, libraryId: 1, format: 'epub' },
        5,
        expect.objectContaining({ origin: 'koreader', strongRereadEvidence: true }),
      );
    });

    it.each([
      [0.45, true],
      [0.46, false],
    ])('reports whether a position of %s moved on from the one already known', async (percentage, positionUnchanged) => {
      mockRepo.getDeviceProgressForFiles.mockResolvedValue(
        new Map([[10, [{ device: 'Kobo Libra 2', deviceId: 'device-a', percentage: 0.45, syncTimestamp: 1600000000, updatedAt: new Date() }]]]),
      );

      await service.applyBulkProgress(7, [{ bookFile: bookFile(10), percentage, timestamp: 1700000000 }], device);

      expect(mockBookService.autoUpdateReadStatusForProgress).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ id: 10 }),
        expect.any(Number),
        expect.objectContaining({ positionUnchanged }),
      );
    });

    it('extracts chapters once per non-stale file', async () => {
      await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10), percentage: 0.1 },
          { bookFile: bookFile(10), percentage: 0.2 },
          { bookFile: bookFile(11), percentage: 0.3 },
        ],
        device,
      );

      expect(mockChapterExtractor.extractAndStoreChapters).toHaveBeenCalledTimes(2);
      expect(mockChapterExtractor.extractAndStoreChapters).toHaveBeenCalledWith(10);
      expect(mockChapterExtractor.extractAndStoreChapters).toHaveBeenCalledWith(11);
    });
  });

  describe('progress resets', () => {
    const resetAt = new Date('2026-02-02T12:00:00.000Z');
    const device = { device: 'Kobo Libra 2', deviceId: 'device-a' };

    function bookFile(id: number, bookId = id * 10, format: string | null = 'epub') {
      return { id, bookId, libraryId: 1, format };
    }

    it('answers a pending reset with a real start position, not an empty one', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      const pulled = await service.getProgress(7, 'doc-hash');

      // Stock kosync feeds progress straight to GotoXPointer with no percentage fallback, so an
      // empty string leaves the reader exactly where it was.
      expect(pulled).toEqual(expect.objectContaining({ percentage: 0, progress: '/body/DocFragment[1]/body', device: 'web' }));
      expect(mockRepo.getLatestDeviceProgress).not.toHaveBeenCalled();
    });

    it('sends the page form of the start position for a paged document', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'cbz' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      expect((await service.getProgress(7, 'doc-hash'))?.progress).toBe('1');
    });

    it('stamps each delivery as current so the client reads it as a forward sync', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      const pulled = await service.getProgress(7, 'doc-hash');

      // Both clients compare this against their last page turn and default backward syncs to
      // disabled, so the original reset time would be dropped without ever prompting.
      expect(pulled!.timestamp).toBeGreaterThan(Math.floor(resetAt.getTime() / 1000));
    });

    it('keeps the reset after serving it, because delivery is not application', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      await service.getProgress(7, 'doc-hash');

      expect(mockRepo.clearProgressReset).not.toHaveBeenCalled();
      expect(mockRepo.recordResetConvergence).not.toHaveBeenCalled();
    });

    it('records a stale push while a reset is pending but holds it out of shared progress', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      await service.saveProgress(syncUser(7), {
        document: 'doc-hash',
        percentage: 0.42,
        progress: '/body/DocFragment[6]/body',
        device_id: 'device-1',
      });

      expect(mockRepo.upsertDeviceProgress).toHaveBeenCalledTimes(1);
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
      expect(mockBookService.autoUpdateReadStatusForProgress).not.toHaveBeenCalled();
    });

    it.each([
      { progress: '/body/DocFragment[1]/body', percentage: 0.004 },
      { progress: '/body[1]/DocFragment[1]/body/p[1]/text().0', percentage: 0.01 },
    ])('accepts a push at $progress and marks the device converged', async ({ progress, percentage }) => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      await service.saveProgress(syncUser(7), {
        document: 'doc-hash',
        percentage,
        progress,
        device_id: 'device-1',
      });

      expect(mockRepo.recordResetConvergence).toHaveBeenCalledWith(10, 7, 'device-1');
      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledTimes(1);
    });

    it('judges convergence on the position, so page one of a short book still counts', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'cbz' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      // Page 1 of a hundred-page comic reports 1%, which no threshold meaning "the start of a
      // long book" could accept, and that device would be held forever.
      await service.saveProgress(syncUser(7), { document: 'doc-hash', percentage: 0.01, progress: '1', device_id: 'device-1' });

      expect(mockRepo.recordResetConvergence).toHaveBeenCalledWith(10, 7, 'device-1');
    });

    it('does not accept an early position that is not the start', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'cbz' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      await service.saveProgress(syncUser(7), { document: 'doc-hash', percentage: 0.008, progress: '9', device_id: 'device-1' });

      expect(mockRepo.recordResetConvergence).not.toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
    });

    it('retires the reset once a converged device reads on, so the pull stops serving it', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);
      mockRepo.getConvergedResetDeviceIds.mockResolvedValue(new Set(['device-1']));

      await service.saveProgress(syncUser(7), {
        document: 'doc-hash',
        percentage: 0.5,
        progress: '/body/DocFragment[9]/body',
        device_id: 'device-1',
      });

      // The pull is anonymous, so a marker left alive past its purpose is answered to this
      // device too, and it would be sent back to the start on every sync.
      expect(mockRepo.clearProgressReset).toHaveBeenCalledWith(10, 7);
    });

    it('does not retire the reset while a converged device is still sitting at the start', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);
      mockRepo.getConvergedResetDeviceIds.mockResolvedValue(new Set(['device-1']));

      await service.saveProgress(syncUser(7), { document: 'doc-hash', percentage: 0, progress: '/body/DocFragment[1]/body', device_id: 'device-1' });

      expect(mockRepo.clearProgressReset).not.toHaveBeenCalled();
    });

    it('does not treat a single-fragment EPUB position as the start on percentage alone', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      // Every position in a one-spine EPUB is inside DocFragment[1], so the fragment alone
      // would call this device converged wherever it happens to be sitting.
      await service.saveProgress(syncUser(7), {
        document: 'doc-hash',
        percentage: 0.5,
        progress: '/body/DocFragment[1]/body/p[80]',
        device_id: 'device-1',
      });

      expect(mockRepo.recordResetConvergence).not.toHaveBeenCalled();
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
    });

    it('keeps holding a second device after the first one has converged', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);
      mockRepo.getConvergedResetDeviceIds.mockResolvedValue(new Set(['device-1']));

      await service.saveProgress(syncUser(7), {
        document: 'doc-hash',
        percentage: 0.42,
        progress: '/body/DocFragment[6]/body',
        device_id: 'device-2',
      });

      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
    });

    it('lets a device that already converged push freely', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);
      mockRepo.getConvergedResetDeviceIds.mockResolvedValue(new Set(['device-1']));

      await service.saveProgress(syncUser(7), {
        document: 'doc-hash',
        percentage: 0.55,
        progress: '/body/DocFragment[9]/body',
        device_id: 'device-1',
      });

      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledTimes(1);
    });

    it('requires the first body, first fragment and low progress for indexed XPointers in bulk sync', async () => {
      mockRepo.getProgressResetsForFiles.mockResolvedValue(new Map([10, 11, 12, 13].map((id) => [id, resetAt])));

      const result = await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10), percentage: 0, progress: '/body[1]/DocFragment[1]/body' },
          { bookFile: bookFile(11), percentage: 0.0101, progress: '/body[1]/DocFragment[1]/body' },
          { bookFile: bookFile(12), percentage: 0, progress: '/body[1]/DocFragment[2]/body' },
          { bookFile: bookFile(13), percentage: 0, progress: '/body[2]/DocFragment[1]/body' },
        ],
        device,
      );

      expect(result).toEqual({ shared: 1, stale: 0, held: 3 });
      expect(mockRepo.recordResetConvergence).toHaveBeenCalledExactlyOnceWith(10, 7, device.deviceId);
      expect(mockRepo.clearProgressReset).not.toHaveBeenCalled();
    });

    it('holds swept positions behind a pending reset and reports them separately from stale ones', async () => {
      mockRepo.getProgressResetsForFiles.mockResolvedValue(new Map([[10, resetAt]]));

      const result = await service.applyBulkProgress(
        7,
        [
          { bookFile: bookFile(10), percentage: 0.42, progress: '/body/DocFragment[6]/body' },
          { bookFile: bookFile(11), percentage: 0.3 },
        ],
        device,
      );

      expect(result).toEqual({ shared: 1, stale: 0, held: 1 });
      // The device row is still written for the held file: nothing the device reported is lost,
      // it just does not move the book.
      expect(mockRepo.upsertDeviceProgressMany.mock.calls[0]![0]).toHaveLength(2);
      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledTimes(1);
    });

    it('does not report a held device as KOReader-latest', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [
          { device: 'Kobo Libra', deviceId: 'device-1', percentage: 0.42, chapterIndex: 3, updatedAt: new Date('2026-02-02T13:00:00.000Z') },
        ],
        readingProgress: null,
      });
      mockRepo.getChapters.mockResolvedValue([]);
      mockRepo.getLastFileWriteTime.mockResolvedValue(null);

      const info = await service.getBookProgress({ id: 7, isSuperuser: false }, 20);

      expect(info?.canonicalSource).toBe('web_reader');
      expect(info?.canonicalPercentage).toBe(0);
      // Reported rather than hidden, so the hold is legible instead of looking like a lost sync.
      expect(info?.heldByReset).toEqual([expect.objectContaining({ deviceId: 'device-1', percentage: 42 })]);
    });

    it('counts a converged device as canonical again even while the marker is still live', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);
      mockRepo.getConvergedResetDeviceIds.mockResolvedValue(new Set(['device-1']));
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [
          { device: 'Kobo Libra', deviceId: 'device-1', percentage: 0.2, chapterIndex: 1, updatedAt: new Date('2026-02-02T13:00:00.000Z') },
        ],
        readingProgress: null,
      });
      mockRepo.getChapters.mockResolvedValue([]);
      mockRepo.getLastFileWriteTime.mockResolvedValue(null);

      const info = await service.getBookProgress({ id: 7, isSuperuser: false }, 20);

      expect(info?.canonicalSource).toBe('koreader');
      expect(info?.heldByReset).toEqual([]);
    });

    it('releasing a hold accepts that device position and retires the reset', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getDeviceProgressForDevice.mockResolvedValue({ percentage: 0.42, progress: '/body/DocFragment[6]/body', syncTimestamp: null });
      mockRepo.getProgressReset.mockResolvedValue(resetAt);

      await service.releaseResetHold({ id: 7, isSuperuser: false }, 20, 'device-1');

      // Recording convergence instead would leave the marker live, and the next pull would ask
      // this same device to go back to the start.
      expect(mockRepo.clearProgressReset).toHaveBeenCalledWith(10, 7);
      expect(mockRepo.upsertReadingProgress).toHaveBeenCalledTimes(1);
    });

    it('refuses to release a hold for a device with no recorded position', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getDeviceProgressForDevice.mockResolvedValue(null);

      await expect(service.releaseResetHold({ id: 7, isSuperuser: false }, 20, 'device-1')).rejects.toThrow(NotFoundException);
    });

    it('answers a release with no pending reset as not found rather than a database error', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getDeviceProgressForDevice.mockResolvedValue({ percentage: 0.42, progress: '/body/DocFragment[6]/body', syncTimestamp: null });
      mockRepo.getProgressReset.mockResolvedValue(null);

      await expect(service.releaseResetHold({ id: 7, isSuperuser: false }, 20, 'device-1')).rejects.toThrow(NotFoundException);
      expect(mockRepo.upsertReadingProgress).not.toHaveBeenCalled();
    });

    it('resolves the release target only within libraries the user can still reach', async () => {
      accessibleLibraryIds.mockResolvedValue([3]);
      mockRepo.findProgressBookFileByBookId.mockResolvedValue(null);

      // A device progress row outlives the library grant that created it, so holding a row is
      // not proof of access to the book it points at.
      await expect(service.releaseResetHold({ id: 7, isSuperuser: false }, 20, 'device-1')).rejects.toThrow(NotFoundException);
      expect(mockRepo.findProgressBookFileByBookId).toHaveBeenCalledWith(20, 7, [3]);
    });
  });

  describe('getProgress', () => {
    it('returns device progress when the device sync is latest', async () => {
      const latestDeviceTime = new Date('2026-02-01T10:00:00.000Z');
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue({
        percentage: 0.66,
        progress: '/body/DocFragment[8]/body',
        device: 'Kobo Libra',
        deviceId: 'device-1',
        syncTimestamp: null,
        updatedAt: latestDeviceTime,
      });
      mockRepo.getReadingProgress.mockResolvedValue({
        percentage: 80,
        updatedAt: new Date('2026-02-01T09:00:00.000Z'),
      });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual({
        document: 'doc-hash',
        percentage: 0.66,
        progress: '/body/DocFragment[8]/body',
        device: 'Kobo Libra',
        device_id: 'device-1',
        timestamp: Math.floor(latestDeviceTime.getTime() / 1000),
      });
    });

    it('adds the name the user gave the device without changing the reported model', async () => {
      const latestDeviceTime = new Date('2026-02-01T10:00:00.000Z');
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue({
        percentage: 0.66,
        progress: '/body/DocFragment[8]/body',
        device: 'blazer',
        deviceId: 'device-1',
        syncTimestamp: null,
        updatedAt: latestDeviceTime,
      });
      mockRepo.getReadingProgress.mockResolvedValue(null);
      mockRepo.getDeviceNames.mockResolvedValue(new Map([['device-1', 'Pixel 8']]));

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual({
        document: 'doc-hash',
        percentage: 0.66,
        progress: '/body/DocFragment[8]/body',
        device: 'blazer',
        device_id: 'device-1',
        device_name: 'Pixel 8',
        timestamp: Math.floor(latestDeviceTime.getTime() / 1000),
      });
      expect(mockRepo.getDeviceNames).toHaveBeenCalledWith(7, ['device-1']);
    });

    it('returns web reader progress with null XPointer when no CFI is stored', async () => {
      const readerTime = new Date('2026-02-01T11:00:00.000Z');
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue({
        percentage: 0.2,
        progress: '/body/DocFragment[5]/body',
        device: 'Kobo Libra',
        deviceId: 'device-1',
        syncTimestamp: 100,
        updatedAt: new Date('2026-02-01T09:00:00.000Z'),
      });
      mockRepo.getReadingProgress.mockResolvedValue({
        percentage: 73.21,
        cfi: null,
        updatedAt: readerTime,
      });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual({
        document: 'doc-hash',
        percentage: 0.7321,
        progress: null,
        device: 'web',
        device_id: 'bookorbit-web',
        timestamp: Math.floor(readerTime.getTime() / 1000),
      });
    });

    it('names the client a BookOrbit position came from, beside the identity the plugin knows a reset by', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 50, cfi: null, savedFrom: 'iPhone', updatedAt: new Date('2026-02-01T11:00:00Z') });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toMatchObject({
        device: 'web',
        device_id: 'bookorbit-web',
        device_name: 'iPhone',
      });
    });

    it('converts the complete reader CFI rather than returning the chapter start', async () => {
      const readerTime = new Date('2026-02-01T11:00:00.000Z');
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({
        percentage: 50,
        cfi: 'epubcfi(/6/4!/4/2/1:10)',
        updatedAt: readerTime,
      });
      mockPositionConverter.cfiPointToXpointer.mockResolvedValue({ status: 'exact', pos0: '/body/DocFragment[2]/body/p/text().10' });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual({
        document: 'doc-hash',
        percentage: 0.5,
        progress: '/body/DocFragment[2]/body/p/text().10',
        device: 'web',
        device_id: 'bookorbit-web',
        timestamp: Math.floor(readerTime.getTime() / 1000),
      });
      expect(mockPositionConverter.cfiPointToXpointer).toHaveBeenCalledWith({ bookFileId: 10, cfi: 'epubcfi(/6/4!/4/2/1:10)' });
      expect(mockChapterService.parseChapterIndexFromCfi).not.toHaveBeenCalled();
    });

    it('returns exact web reader KOReader XPointer when it is stored', async () => {
      const readerTime = new Date('2026-02-01T11:00:00.000Z');
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({
        percentage: 50,
        cfi: 'epubcfi(/6/4!/4/2/2:10)',
        koreaderProgress: '/body/DocFragment[2]/body/p[137]/text()[1].0',
        updatedAt: readerTime,
      });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual({
        document: 'doc-hash',
        percentage: 0.5,
        progress: '/body/DocFragment[2]/body/p[137]/text()[1].0',
        device: 'web',
        device_id: 'bookorbit-web',
        timestamp: Math.floor(readerTime.getTime() / 1000),
      });
      expect(mockPositionConverter.cfiPointToXpointer).not.toHaveBeenCalled();
    });

    it('returns percentage fallback when the converter cannot resolve a CFI', async () => {
      const readerTime = new Date('2026-02-01T11:00:00.000Z');
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({
        percentage: 30,
        cfi: 'some-unparseable-format',
        updatedAt: readerTime,
      });
      mockPositionConverter.cfiPointToXpointer.mockResolvedValue({ status: 'failed', reason: 'unparsable_cfi' });

      const result = await service.getProgress(7, 'doc-hash');
      expect(result).toEqual(expect.objectContaining({ progress: null, percentage: 0.3, device: 'web' }));
    });

    it.each([
      { status: 'failed', reason: 'chapter_unavailable', pos0: '/body/DocFragment[1]/body' },
      { status: 'exact' },
      { status: 'exact', pos0: '' },
    ])('never serves a guessed or missing position: %j', async (outcome) => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format: 'epub' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 10.53, cfi: 'epubcfi(/6/2!/4/82/1:50)', updatedAt: new Date() });
      mockPositionConverter.cfiPointToXpointer.mockResolvedValue(outcome);

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual(expect.objectContaining({ progress: null, percentage: 0.1053 }));
    });

    it('keeps percentage fallback available when chapter loading throws', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format: 'epub' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 10.53, cfi: 'epubcfi(/6/2!/4/82/1:50)', updatedAt: new Date() });
      mockPositionConverter.cfiPointToXpointer.mockRejectedValue(new Error('chapter unavailable'));

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual(expect.objectContaining({ progress: null, percentage: 0.1053 }));
      expect(Logger.prototype.warn).toHaveBeenCalled();
    });

    it.each(['pdf', 'cbz'])('does not send an EPUB pointer to a paged %s reader', async (format) => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 25, cfi: 'epubcfi(/6/2!/4/2/1:5)', updatedAt: new Date() });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual(expect.objectContaining({ progress: null, percentage: 0.25 }));
      expect(mockPositionConverter.cfiPointToXpointer).not.toHaveBeenCalled();
    });

    it.each(['pdf', 'cbz', 'cbr', 'cb7'])('serves the stored page to KOReader for a %s written by a BookOrbit client', async (format) => {
      const readerTime = new Date('2026-02-01T11:00:00.000Z');
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 42, cfi: null, pageNumber: 37, koreaderProgress: null, updatedAt: readerTime });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual({
        document: 'doc-hash',
        percentage: 0.42,
        progress: '37',
        device: 'web',
        device_id: 'bookorbit-web',
        timestamp: Math.floor(readerTime.getTime() / 1000),
      });
      expect(mockPositionConverter.cfiPointToXpointer).not.toHaveBeenCalled();
    });

    it('keeps the page KOReader itself stored for a paged file', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format: 'pdf' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 12, pageNumber: 12, koreaderProgress: '12', updatedAt: new Date() });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual(expect.objectContaining({ progress: '12' }));
    });

    it('prefers the stored page over a non-page pointer on a paged file', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format: 'cbz' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({
        percentage: 12,
        pageNumber: 9,
        koreaderProgress: '/body/DocFragment[2]/body',
        updatedAt: new Date(),
      });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual(expect.objectContaining({ progress: '9' }));
    });

    it.each([null, 0])('serves no position for a paged file whose stored page is %s', async (pageNumber) => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format: 'pdf' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 5, pageNumber, koreaderProgress: null, updatedAt: new Date() });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual(expect.objectContaining({ progress: null, percentage: 0.05 }));
    });

    it('never turns a stored page into a position for a reflowable file', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, format: 'epub' });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue({ percentage: 5, cfi: null, pageNumber: 4, koreaderProgress: null, updatedAt: new Date() });

      await expect(service.getProgress(7, 'doc-hash')).resolves.toEqual(expect.objectContaining({ progress: null }));
    });

    it('returns null when neither device nor web reader progress exists', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue({ id: 10, bookId: 20, libraryId: 1 });
      mockRepo.getLatestDeviceProgress.mockResolvedValue(null);
      mockRepo.getReadingProgress.mockResolvedValue(null);

      await expect(service.getProgress(7, 'doc-hash')).resolves.toBeNull();
    });

    it('returns null when the document hash does not resolve to a book file', async () => {
      mockRepo.resolveBookFileByHash.mockResolvedValue(null);

      await expect(service.getProgress(7, 'doc-hash')).resolves.toBeNull();
    });
  });

  describe('getSyncStatus', () => {
    it('aggregates credentials, devices, totals, and last sync time', async () => {
      const credentials = {
        username: 'reader',
        syncEnabled: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      const deviceRows = [
        {
          device: 'Kobo Libra',
          deviceId: 'device-1',
          lastSyncAt: new Date('2026-02-01T10:00:00.000Z'),
          lastBookTitle: null,
        },
      ];
      const devices = [
        {
          device: 'Kobo Libra',
          deviceName: null,
          deviceId: 'device-1',
          lastSyncAt: '2026-02-01T10:00:00.000Z',
          lastBookTitle: null,
          retiredAt: null,
          readAloudDelivery: null,
          fileNamingPattern: null,
          seriesFileNamingPattern: null,
          standaloneFileNamingPattern: null,
        },
      ];
      const getCredentialsSpy = vi.spyOn(service, 'getCredentials').mockResolvedValue(credentials);
      mockRepo.getDevicesList.mockResolvedValue(deviceRows);
      mockRepo.getTotalSyncedBooks.mockResolvedValue(14);

      await expect(service.getSyncStatus(7)).resolves.toEqual({
        credentials,
        devices,
        totalSyncedBooks: 14,
        lastSyncAt: '2026-02-01T10:00:00.000Z',
        latestPluginVersion: null,
        pluginUpdateAvailable: false,
        sweeps: [],
        pluginTotals: {
          matchedBooks: 0,
          trashedAnnotations: 0,
          pendingDeletes: 0,
          failedPositions: 0,
          pageStatEvents: 0,
          annotations: 0,
          unmatchedBooks: 0,
        },
      });

      expect(getCredentialsSpy).toHaveBeenCalledWith(7);
      expect(mockRepo.getDevicesList).toHaveBeenCalledWith(7);
      expect(mockRepo.getDeviceFileNamingPatterns).toHaveBeenCalledWith(7);
      expect(mockRepo.getTotalSyncedBooks).toHaveBeenCalledWith(7);
      expect(mockPluginRepo.listSweeps).toHaveBeenCalledWith(7);
      expect(mockPluginRepo.getPluginTotals).toHaveBeenCalledWith(7);
      expect(mockPackageService.getVersionInfo).toHaveBeenCalledTimes(1);
    });

    it('marks only devices with older comparable plugin versions as updateable', async () => {
      vi.spyOn(service, 'getCredentials').mockResolvedValue(null);
      mockRepo.getTotalSyncedBooks.mockResolvedValue(0);
      mockPackageService.getVersionInfo.mockResolvedValue({ pluginVersion: '0.5.0', serverVersion: '1.0.0' });
      mockPluginRepo.listSweeps.mockResolvedValue([
        {
          deviceId: 'old-device',
          deviceModel: 'Kobo Libra 2',
          pluginVersion: '0.4.0',
          lastSweepAt: new Date('2026-02-01T10:00:00.000Z'),
          lastSweepBooksMatched: 12,
          lastSweepPageStats: 30,
          lastSweepAnnotations: 8,
        },
        {
          deviceId: 'current-device',
          deviceModel: 'Kobo Clara',
          pluginVersion: '0.5.0',
          lastSweepAt: new Date('2026-02-01T11:00:00.000Z'),
          lastSweepBooksMatched: 3,
          lastSweepPageStats: 4,
          lastSweepAnnotations: 5,
        },
        {
          deviceId: 'unknown-device',
          deviceModel: 'Kobo Sage',
          pluginVersion: null,
          lastSweepAt: new Date('2026-02-01T12:00:00.000Z'),
          lastSweepBooksMatched: 0,
          lastSweepPageStats: 0,
          lastSweepAnnotations: 0,
        },
      ]);

      const result = await service.getSyncStatus(7);

      expect(result.latestPluginVersion).toBe('0.5.0');
      expect(result.pluginUpdateAvailable).toBe(true);
      expect(result.sweeps).toEqual([
        expect.objectContaining({
          deviceId: 'old-device',
          latestPluginVersion: '0.5.0',
          updateAvailable: true,
        }),
        expect.objectContaining({
          deviceId: 'current-device',
          latestPluginVersion: '0.5.0',
          updateAvailable: false,
        }),
        expect.objectContaining({
          deviceId: 'unknown-device',
          latestPluginVersion: '0.5.0',
          updateAvailable: null,
        }),
      ]);
    });

    it('flags devices whose plugin cannot install its own updates', async () => {
      vi.spyOn(service, 'getCredentials').mockResolvedValue(null);
      mockRepo.getTotalSyncedBooks.mockResolvedValue(0);
      mockPackageService.getVersionInfo.mockResolvedValue({ pluginVersion: '1.5.0', serverVersion: '1.0.0' });
      mockPluginRepo.listSweeps.mockResolvedValue([
        {
          deviceId: 'stuck-device',
          deviceModel: 'Kobo Libra 2',
          pluginVersion: '1.3.0',
          lastSweepAt: new Date('2026-02-01T10:00:00.000Z'),
          lastSweepBooksMatched: 0,
          lastSweepPageStats: 0,
          lastSweepAnnotations: 0,
        },
        {
          deviceId: 'healthy-device',
          deviceModel: 'Kobo Clara',
          pluginVersion: '1.4.0',
          lastSweepAt: new Date('2026-02-01T11:00:00.000Z'),
          lastSweepBooksMatched: 0,
          lastSweepPageStats: 0,
          lastSweepAnnotations: 0,
        },
        {
          deviceId: 'silent-device',
          deviceModel: 'Kobo Sage',
          pluginVersion: null,
          lastSweepAt: new Date('2026-02-01T12:00:00.000Z'),
          lastSweepBooksMatched: 0,
          lastSweepPageStats: 0,
          lastSweepAnnotations: 0,
        },
      ]);

      const result = await service.getSyncStatus(7);

      expect(result.sweeps).toEqual([
        expect.objectContaining({ deviceId: 'stuck-device', requiresManualUpdate: true }),
        expect.objectContaining({ deviceId: 'healthy-device', requiresManualUpdate: false }),
        expect.objectContaining({ deviceId: 'silent-device', requiresManualUpdate: true }),
      ]);
    });

    it('keeps plugin update state unknown when the server cannot report a plugin version', async () => {
      vi.spyOn(service, 'getCredentials').mockResolvedValue(null);
      mockRepo.getTotalSyncedBooks.mockResolvedValue(0);
      mockPackageService.getVersionInfo.mockResolvedValue({ pluginVersion: 'unknown', serverVersion: '1.0.0' });
      mockPluginRepo.listSweeps.mockResolvedValue([
        {
          deviceId: 'device-1',
          deviceModel: 'Kobo Libra 2',
          pluginVersion: '0.4.0',
          lastSweepAt: new Date('2026-02-01T10:00:00.000Z'),
          lastSweepBooksMatched: 12,
          lastSweepPageStats: 30,
          lastSweepAnnotations: 8,
        },
      ]);

      const result = await service.getSyncStatus(7);

      expect(result.latestPluginVersion).toBeNull();
      expect(result.pluginUpdateAvailable).toBe(false);
      expect(result.sweeps[0]).toEqual(
        expect.objectContaining({
          latestPluginVersion: null,
          updateAvailable: null,
        }),
      );
    });

    it('preserves settings for a swept device without progress rows', async () => {
      vi.spyOn(service, 'getCredentials').mockResolvedValue(null);
      mockRepo.getDeviceFileNamingPatterns.mockResolvedValue([
        {
          deviceId: 'sweep-only',
          fileNamingPattern: 'Device/{title}',
          seriesFileNamingPattern: 'Series/{series}/{title}',
          standaloneFileNamingPattern: null,
        },
      ]);
      mockRepo.getTotalSyncedBooks.mockResolvedValue(0);
      mockPluginRepo.listSweeps.mockResolvedValue([
        {
          deviceId: 'sweep-only',
          deviceModel: 'Kobo Libra 2',
          pluginVersion: '1.3.0',
          lastSweepAt: new Date('2026-02-01T10:00:00.000Z'),
          lastSweepBooksMatched: 0,
          lastSweepPageStats: 0,
          lastSweepAnnotations: 0,
        },
      ]);

      const result = await service.getSyncStatus(7);

      expect(result.devices).toEqual([]);
      expect(result.sweeps[0]).toEqual(
        expect.objectContaining({
          deviceId: 'sweep-only',
          fileNamingPattern: 'Device/{title}',
          seriesFileNamingPattern: 'Series/{series}/{title}',
          standaloneFileNamingPattern: null,
        }),
      );
    });

    it('gives each device and sweep the name the user chose, keeping the reported model', async () => {
      vi.spyOn(service, 'getCredentials').mockResolvedValue(null);
      mockRepo.getTotalSyncedBooks.mockResolvedValue(0);
      mockRepo.getDevicesList.mockResolvedValue([
        { device: 'blazer', deviceId: 'phone', lastSyncAt: new Date('2026-02-01T10:00:00.000Z'), lastBookTitle: null, retiredAt: null },
      ]);
      mockPluginRepo.listSweeps.mockResolvedValue([
        {
          deviceId: 'phone',
          deviceModel: 'blazer',
          pluginVersion: '2.3.0',
          lastSweepAt: new Date('2026-02-01T10:00:00.000Z'),
          lastSweepBooksMatched: 0,
          lastSweepPageStats: 0,
          lastSweepAnnotations: 0,
        },
        {
          deviceId: 'kobo',
          deviceModel: 'Kobo_monza',
          pluginVersion: '2.3.0',
          lastSweepAt: new Date('2026-02-01T09:00:00.000Z'),
          lastSweepBooksMatched: 0,
          lastSweepPageStats: 0,
          lastSweepAnnotations: 0,
        },
      ]);
      mockRepo.getDeviceNames.mockResolvedValue(new Map([['phone', 'Pixel 8']]));

      const result = await service.getSyncStatus(7);

      expect(mockRepo.getDeviceNames).toHaveBeenCalledWith(7);
      expect(result.devices[0]).toEqual(expect.objectContaining({ device: 'blazer', deviceName: 'Pixel 8' }));
      expect(result.sweeps).toEqual([
        expect.objectContaining({ deviceId: 'phone', deviceModel: 'blazer', deviceName: 'Pixel 8' }),
        expect.objectContaining({ deviceId: 'kobo', deviceModel: 'Kobo_monza', deviceName: null }),
      ]);
    });
  });

  describe('KOReader user default file pattern', () => {
    it('returns the saved pattern for the requested user', async () => {
      mockRepo.getKoreaderUserDefaultPattern.mockResolvedValue('{authors}/{title}');

      await expect(service.getKoreaderUserDefaultPattern(7)).resolves.toBe('{authors}/{title}');
      expect(mockRepo.getKoreaderUserDefaultPattern).toHaveBeenCalledWith(7);
    });

    it('caches repeated reads and invalidates the cache after an update', async () => {
      mockRepo.getKoreaderUserDefaultPattern.mockResolvedValueOnce('{authors}/{title}').mockResolvedValueOnce('Books/{title}');

      await expect(service.getKoreaderUserDefaultPattern(7)).resolves.toBe('{authors}/{title}');
      await expect(service.getKoreaderUserDefaultPattern(7)).resolves.toBe('{authors}/{title}');
      expect(mockRepo.getKoreaderUserDefaultPattern).toHaveBeenCalledTimes(1);

      await service.setKoreaderUserDefaultPattern(7, 'Books/{title}');

      await expect(service.getKoreaderUserDefaultPattern(7)).resolves.toBe('Books/{title}');
      expect(mockRepo.getKoreaderUserDefaultPattern).toHaveBeenCalledTimes(2);
    });

    it('falls back independently for users without a saved pattern', async () => {
      mockRepo.getKoreaderUserDefaultPattern.mockResolvedValue(null);

      const userSevenPattern = await service.getKoreaderUserDefaultPattern(7);
      const userEightPattern = await service.getKoreaderUserDefaultPattern(8);

      expect(userSevenPattern).toBeDefined();
      expect(userEightPattern).toBe(userSevenPattern);
      expect(mockRepo.getKoreaderUserDefaultPattern).toHaveBeenNthCalledWith(1, 7);
      expect(mockRepo.getKoreaderUserDefaultPattern).toHaveBeenNthCalledWith(2, 8);
    });

    it('stores each authenticated user pattern using that user id', async () => {
      await service.setKoreaderUserDefaultPattern(7, '{title}');
      await service.setKoreaderUserDefaultPattern(8, '{authors}/{title}');

      expect(mockRepo.setKoreaderUserDefaultPattern).toHaveBeenNthCalledWith(1, 7, '{title}');
      expect(mockRepo.setKoreaderUserDefaultPattern).toHaveBeenNthCalledWith(2, 8, '{authors}/{title}');
    });
    it('logs start and end for user-default pattern mutations without logging the pattern', async () => {
      const logSpy = vi.spyOn(Logger.prototype, 'log');

      await service.setKoreaderUserDefaultPattern(7, '{title}');

      expect(logSpy).toHaveBeenNthCalledWith(1, '[koreader.file_naming] [start] userId=7 scope=user-default - file naming pattern update started');
      expect(logSpy).toHaveBeenNthCalledWith(
        2,
        expect.stringMatching(/^\[koreader\.file_naming\] \[end\] userId=7 scope=user-default durationMs=\d+ - file naming pattern updated$/),
      );
      expect(logSpy.mock.calls.flat().join(' ')).not.toContain('{title}');
    });

    it('logs failures and rethrows the original user-default mutation error', async () => {
      const error = new Error('database unavailable');
      mockRepo.setKoreaderUserDefaultPattern.mockRejectedValueOnce(error);
      const logSpy = vi.spyOn(Logger.prototype, 'log');
      const errorSpy = vi.spyOn(Logger.prototype, 'error');

      await expect(service.setKoreaderUserDefaultPattern(7, '{authors}/{title}')).rejects.toBe(error);

      expect(logSpy).toHaveBeenCalledWith('[koreader.file_naming] [start] userId=7 scope=user-default - file naming pattern update started');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\[koreader\.file_naming\] \[fail\] userId=7 scope=user-default durationMs=\d+ errorClass=Error - file naming pattern update failed$/,
        ),
      );
      expect([...logSpy.mock.calls, ...errorSpy.mock.calls].flat().join(' ')).not.toContain('{authors}/{title}');
    });
  });

  describe('getDevices', () => {
    it('maps repository rows to device DTOs', async () => {
      mockRepo.getDevicesList.mockResolvedValue([
        {
          device: 'Kobo Libra',
          deviceId: 'device-1',
          lastSyncAt: new Date('2026-02-01T10:00:00.000Z'),
          lastBookTitle: 'Project Hail Mary',
          fileNamingPattern: null,
          seriesFileNamingPattern: null,
          standaloneFileNamingPattern: null,
        },
        {
          device: 'KOReader',
          deviceId: 'device-2',
          lastSyncAt: new Date('2026-02-01T11:00:00.000Z'),
          lastBookTitle: null,
        },
      ]);
      mockRepo.getDeviceFileNamingPatterns.mockResolvedValue([
        {
          deviceId: 'device-1',
          fileNamingPattern: 'Device/{title}',
          seriesFileNamingPattern: 'Series/{title}',
          standaloneFileNamingPattern: null,
        },
      ]);
      mockRepo.getDeviceNames.mockResolvedValue(new Map([['device-2', 'Pixel 8']]));

      await expect(service.getDevices(7)).resolves.toEqual([
        {
          device: 'Kobo Libra',
          deviceName: null,
          deviceId: 'device-1',
          lastSyncAt: '2026-02-01T10:00:00.000Z',
          lastBookTitle: 'Project Hail Mary',
          retiredAt: null,
          fileNamingPattern: 'Device/{title}',
          seriesFileNamingPattern: 'Series/{title}',
          standaloneFileNamingPattern: null,
        },
        {
          device: 'KOReader',
          deviceName: 'Pixel 8',
          deviceId: 'device-2',
          lastSyncAt: '2026-02-01T11:00:00.000Z',
          lastBookTitle: null,
          retiredAt: null,
          fileNamingPattern: null,
          seriesFileNamingPattern: null,
          standaloneFileNamingPattern: null,
        },
      ]);
    });
  });

  describe('device file naming patterns', () => {
    const config = {
      fileNamingPattern: '{title}',
      seriesFileNamingPattern: '{series}/{title}',
      standaloneFileNamingPattern: 'Standalone/{title}',
    };

    it('delegates device pattern reads to the repository', async () => {
      const setting = { deviceId: 'device-1', fileNamingPattern: '{title}' };
      mockRepo.getDeviceFileNamingPattern.mockResolvedValueOnce(setting);

      await expect(service.getDeviceFileNamingPattern(7, 'device-1')).resolves.toBe(setting);
      await expect(service.getDeviceFileNamingPattern(7, 'device-1')).resolves.toBe(setting);
      expect(mockRepo.getDeviceFileNamingPattern).toHaveBeenCalledWith(7, 'device-1');
      expect(mockRepo.getDeviceFileNamingPattern).toHaveBeenCalledTimes(1);
    });

    it('logs start and end for device pattern updates without logging pattern contents', async () => {
      const logSpy = vi.spyOn(Logger.prototype, 'log');

      await service.setDeviceFileNamingPattern(7, 'device-1', config);

      expect(mockRepo.setDeviceFileNamingPattern).toHaveBeenCalledWith(7, 'device-1', config);
      expect(logSpy).toHaveBeenNthCalledWith(
        1,
        '[koreader.file_naming] [start] userId=7 deviceId="device-1" scope=device - file naming pattern update started',
      );
      expect(logSpy).toHaveBeenNthCalledWith(
        2,
        expect.stringMatching(
          /^\[koreader\.file_naming\] \[end\] userId=7 deviceId="device-1" scope=device durationMs=\d+ - file naming pattern updated$/,
        ),
      );
      expect(logSpy.mock.calls.flat().join(' ')).not.toContain(config.fileNamingPattern);
      expect(logSpy.mock.calls.flat().join(' ')).not.toContain(config.seriesFileNamingPattern);
      expect(logSpy.mock.calls.flat().join(' ')).not.toContain(config.standaloneFileNamingPattern);
    });

    it('logs failures and rethrows the original device pattern update error', async () => {
      const error = new TypeError('invalid update');
      mockRepo.setDeviceFileNamingPattern.mockRejectedValueOnce(error);
      const logSpy = vi.spyOn(Logger.prototype, 'log');
      const errorSpy = vi.spyOn(Logger.prototype, 'error');

      await expect(service.setDeviceFileNamingPattern(7, 'device-1', config)).rejects.toBe(error);

      expect(logSpy).toHaveBeenCalledWith(
        '[koreader.file_naming] [start] userId=7 deviceId="device-1" scope=device - file naming pattern update started',
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\[koreader\.file_naming\] \[fail\] userId=7 deviceId="device-1" scope=device durationMs=\d+ errorClass=TypeError - file naming pattern update failed$/,
        ),
      );
      expect([...logSpy.mock.calls, ...errorSpy.mock.calls].flat().join(' ')).not.toContain(config.fileNamingPattern);
      expect([...logSpy.mock.calls, ...errorSpy.mock.calls].flat().join(' ')).not.toContain(config.seriesFileNamingPattern);
      expect([...logSpy.mock.calls, ...errorSpy.mock.calls].flat().join(' ')).not.toContain(config.standaloneFileNamingPattern);
    });

    it('logs start and end for device pattern clears', async () => {
      const logSpy = vi.spyOn(Logger.prototype, 'log');

      await service.clearDeviceFileNamingPattern(7, 'device-1');

      expect(mockRepo.clearDeviceFileNamingPattern).toHaveBeenCalledWith(7, 'device-1');
      expect(logSpy).toHaveBeenNthCalledWith(
        1,
        '[koreader.file_naming] [start] userId=7 deviceId="device-1" scope=device - file naming pattern clear started',
      );
      expect(logSpy).toHaveBeenNthCalledWith(
        2,
        expect.stringMatching(
          /^\[koreader\.file_naming\] \[end\] userId=7 deviceId="device-1" scope=device durationMs=\d+ - file naming pattern cleared$/,
        ),
      );
    });

    it('logs failures and rethrows the original device pattern clear error', async () => {
      const error = new Error('delete failed');
      mockRepo.clearDeviceFileNamingPattern.mockRejectedValueOnce(error);
      const logSpy = vi.spyOn(Logger.prototype, 'log');
      const errorSpy = vi.spyOn(Logger.prototype, 'error');

      await expect(service.clearDeviceFileNamingPattern(7, 'device-1')).rejects.toBe(error);

      expect(logSpy).toHaveBeenCalledWith(
        '[koreader.file_naming] [start] userId=7 deviceId="device-1" scope=device - file naming pattern clear started',
      );
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\[koreader\.file_naming\] \[fail\] userId=7 deviceId="device-1" scope=device durationMs=\d+ errorClass=Error - file naming pattern clear failed$/,
        ),
      );
    });
  });
  describe('removeDevice', () => {
    it('delegates deletion to the repository when rows were removed', async () => {
      mockRepo.removeDevice.mockResolvedValue(3);

      await service.removeDevice(7, 'device-1');

      expect(mockRepo.removeDevice).toHaveBeenCalledWith(7, 'device-1');
    });

    it('throws NotFoundException when no rows matched the given device', async () => {
      mockRepo.removeDevice.mockResolvedValue(0);

      await expect(service.removeDevice(7, 'missing-device')).rejects.toThrow(NotFoundException);
      expect(mockRepo.removeDevice).toHaveBeenCalledWith(7, 'missing-device');
    });
  });

  describe('setDeviceRetired', () => {
    it('retires a known device without deleting any of its data', async () => {
      await service.setDeviceRetired(7, 'device-1', true);

      expect(mockRepo.retireDevice).toHaveBeenCalledWith(7, 'device-1');
      expect(mockRepo.restoreDevice).not.toHaveBeenCalled();
      expect(mockRepo.removeDevice).not.toHaveBeenCalled();
    });

    it('restores a retired device', async () => {
      await service.setDeviceRetired(7, 'device-1', false);

      expect(mockRepo.restoreDevice).toHaveBeenCalledWith(7, 'device-1');
      expect(mockRepo.retireDevice).not.toHaveBeenCalled();
    });

    it('throws NotFoundException for a device no table knows about', async () => {
      mockRepo.deviceExists.mockResolvedValue(false);

      await expect(service.setDeviceRetired(7, 'missing-device', true)).rejects.toThrow(NotFoundException);
      expect(mockRepo.retireDevice).not.toHaveBeenCalled();
    });
  });

  describe('setDeviceName', () => {
    it('names a known device', async () => {
      await service.setDeviceName(7, 'device-1', 'Pixel 8');

      expect(mockRepo.deviceExists).toHaveBeenCalledWith(7, 'device-1');
      expect(mockRepo.setDeviceName).toHaveBeenCalledWith(7, 'device-1', 'Pixel 8');
      expect(mockRepo.clearDeviceName).not.toHaveBeenCalled();
    });

    it('clears the name when given null', async () => {
      await service.setDeviceName(7, 'device-1', null);

      expect(mockRepo.clearDeviceName).toHaveBeenCalledWith(7, 'device-1');
      expect(mockRepo.setDeviceName).not.toHaveBeenCalled();
    });

    it('throws NotFoundException for a device the user does not have', async () => {
      mockRepo.deviceExists.mockResolvedValue(false);

      await expect(service.setDeviceName(7, 'someone-elses-device', 'Pixel 8')).rejects.toThrow(NotFoundException);
      await expect(service.setDeviceName(7, 'someone-elses-device', null)).rejects.toThrow(NotFoundException);
      expect(mockRepo.setDeviceName).not.toHaveBeenCalled();
      expect(mockRepo.clearDeviceName).not.toHaveBeenCalled();
    });
  });

  describe('getBookProgress', () => {
    it('returns full sync info with chapters when KOReader is the canonical source', async () => {
      const latestDeviceTime = new Date('2026-03-01T10:00:00.000Z');
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 31, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [
          {
            device: 'Kobo Libra',
            deviceId: 'device-1',
            percentage: 0.75,
            chapterIndex: 2,
            updatedAt: latestDeviceTime,
          },
          {
            device: 'Kobo Sage',
            deviceId: 'device-2',
            percentage: 0.25,
            chapterIndex: 1,
            updatedAt: new Date('2026-03-01T08:00:00.000Z'),
          },
        ],
        readingProgress: {
          percentage: 49,
          updatedAt: new Date('2026-03-01T09:00:00.000Z'),
        },
      });
      mockRepo.getChapters.mockResolvedValue([
        { chapterIndex: 1, title: 'Chapter 2' },
        { chapterIndex: 2, title: 'Chapter 3' },
      ]);
      mockRepo.getLastFileWriteTime.mockResolvedValue(new Date('2026-03-01T12:00:00.000Z'));
      mockRepo.getDeviceNames.mockResolvedValue(new Map([['device-1', 'Living room Kobo']]));

      await expect(service.getBookProgress({ id: 7, isSuperuser: false }, 99)).resolves.toEqual({
        bookId: 99,
        bookFileId: 31,
        canonicalPercentage: 75,
        canonicalChapterIndex: 2,
        canonicalChapterTitle: 'Chapter 3',
        canonicalSource: 'koreader',
        canonicalUpdatedAt: '2026-03-01T10:00:00.000Z',
        devices: [
          {
            device: 'Kobo Libra',
            deviceName: 'Living room Kobo',
            deviceId: 'device-1',
            percentage: 75,
            chapterIndex: 2,
            chapterTitle: 'Chapter 3',
            updatedAt: '2026-03-01T10:00:00.000Z',
          },
          {
            device: 'Kobo Sage',
            deviceName: null,
            deviceId: 'device-2',
            percentage: 25,
            chapterIndex: 1,
            chapterTitle: 'Chapter 2',
            updatedAt: '2026-03-01T08:00:00.000Z',
          },
        ],
        fileModifiedSinceLastSync: true,
        heldByReset: [],
      });
      expect(mockRepo.getDeviceNames).toHaveBeenCalledWith(7, ['device-1', 'device-2']);
    });

    it('returns null when the book has no file to report on', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue(null);

      await expect(service.getBookProgress({ id: 7, isSuperuser: false }, 99)).resolves.toBeNull();
    });

    it('reports the file the user devices sync, resolved within libraries the user can reach', async () => {
      accessibleLibraryIds.mockResolvedValue([3]);
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 44, bookId: 99, libraryId: 3, format: 'epub' });
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [
          { device: 'Kindle', deviceId: 'device-1', percentage: 0.69, chapterIndex: 6, updatedAt: new Date('2026-03-01T10:00:00.000Z') },
        ],
        readingProgress: null,
      });
      mockRepo.getChapters.mockResolvedValue([]);
      mockRepo.getLastFileWriteTime.mockResolvedValue(null);

      const info = await service.getBookProgress({ id: 7, isSuperuser: false }, 99);

      // The same resolver the release action uses, so a hold shown here is one it can release.
      expect(mockRepo.findProgressBookFileByBookId).toHaveBeenCalledWith(99, 7, [3]);
      expect(mockRepo.getBookProgressForDashboard).toHaveBeenCalledWith(44, 7);
      expect(info).toEqual(expect.objectContaining({ bookFileId: 44, canonicalSource: 'koreader', canonicalPercentage: 69 }));
    });

    it('returns null when no progress data exists for the book', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 31, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [],
        readingProgress: null,
      });

      await expect(service.getBookProgress({ id: 7, isSuperuser: false }, 99)).resolves.toBeNull();
    });

    it('uses web reader as the canonical source when its progress is newer', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 31, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [
          {
            device: 'Kobo Libra',
            deviceId: 'device-1',
            percentage: 0.2,
            chapterIndex: 1,
            updatedAt: new Date('2026-03-01T08:00:00.000Z'),
          },
        ],
        readingProgress: {
          percentage: 64.3,
          updatedAt: new Date('2026-03-01T11:00:00.000Z'),
        },
      });
      mockRepo.getChapters.mockResolvedValue([{ chapterIndex: 1, title: 'Chapter 2' }]);
      mockRepo.getLastFileWriteTime.mockResolvedValue(new Date('2026-03-01T07:00:00.000Z'));

      await expect(service.getBookProgress({ id: 7, isSuperuser: false }, 99)).resolves.toEqual({
        bookId: 99,
        bookFileId: 31,
        canonicalPercentage: 64.3,
        canonicalChapterIndex: null,
        canonicalChapterTitle: null,
        canonicalSource: 'web_reader',
        canonicalUpdatedAt: '2026-03-01T11:00:00.000Z',
        devices: [
          {
            device: 'Kobo Libra',
            deviceName: null,
            deviceId: 'device-1',
            percentage: 20,
            chapterIndex: 1,
            chapterTitle: 'Chapter 2',
            updatedAt: '2026-03-01T08:00:00.000Z',
          },
        ],
        fileModifiedSinceLastSync: false,
        heldByReset: [],
      });
    });

    it('marks the file stale when any device synced before the last file write', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 31, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [
          {
            device: 'Kobo Libra',
            deviceId: 'device-1',
            percentage: 0.8,
            chapterIndex: 2,
            updatedAt: new Date('2026-03-01T13:00:00.000Z'),
          },
          {
            device: 'Kobo Sage',
            deviceId: 'device-2',
            percentage: 0.45,
            chapterIndex: 1,
            updatedAt: new Date('2026-03-01T10:00:00.000Z'),
          },
        ],
        readingProgress: {
          percentage: 60,
          updatedAt: new Date('2026-03-01T09:00:00.000Z'),
        },
      });
      mockRepo.getChapters.mockResolvedValue([
        { chapterIndex: 1, title: 'Chapter 2' },
        { chapterIndex: 2, title: 'Chapter 3' },
      ]);
      mockRepo.getLastFileWriteTime.mockResolvedValue(new Date('2026-03-01T12:00:00.000Z'));

      const result = await service.getBookProgress({ id: 7, isSuperuser: false }, 99);

      expect(result?.canonicalSource).toBe('koreader');
      expect(result?.fileModifiedSinceLastSync).toBe(true);
    });

    it('keeps the file fresh when every device synced after the last file write', async () => {
      mockRepo.findProgressBookFileByBookId.mockResolvedValue({ id: 31, bookId: 20, libraryId: 1, format: 'epub' });
      mockRepo.getBookProgressForDashboard.mockResolvedValue({
        deviceProgress: [
          {
            device: 'Kobo Libra',
            deviceId: 'device-1',
            percentage: 0.8,
            chapterIndex: 2,
            updatedAt: new Date('2026-03-01T13:00:00.000Z'),
          },
          {
            device: 'Kobo Sage',
            deviceId: 'device-2',
            percentage: 0.45,
            chapterIndex: 1,
            updatedAt: new Date('2026-03-01T12:30:00.000Z'),
          },
        ],
        readingProgress: {
          percentage: 60,
          updatedAt: new Date('2026-03-01T09:00:00.000Z'),
        },
      });
      mockRepo.getChapters.mockResolvedValue([
        { chapterIndex: 1, title: 'Chapter 2' },
        { chapterIndex: 2, title: 'Chapter 3' },
      ]);
      mockRepo.getLastFileWriteTime.mockResolvedValue(new Date('2026-03-01T12:00:00.000Z'));

      const result = await service.getBookProgress({ id: 7, isSuperuser: false }, 99);

      expect(result?.canonicalSource).toBe('koreader');
      expect(result?.fileModifiedSinceLastSync).toBe(false);
    });
  });
});
