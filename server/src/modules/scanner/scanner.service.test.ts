vi.mock('./lib/walk');
vi.mock('./lib/hash');
vi.mock('../../common/utils/fs-stability.utils', () => ({ waitForStability: vi.fn().mockResolvedValue(true) }));
vi.mock('../../common/utils/path-identity.utils', () => ({ pathsReferToSameEntry: vi.fn() }));
vi.mock('../reader/epub/epub-media-overlay-capability', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../reader/epub/epub-media-overlay-capability')>();
  return { ...actual, inspectEpubMediaOverlayFields: vi.fn(actual.inspectEpubMediaOverlayFields) };
});
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn().mockResolvedValue([]),
    stat: vi.fn().mockResolvedValue({ isFile: () => true, ino: 2001n, size: 1024, mtime: new Date('2024-01-01') }),
  };
});

import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { NotificationType } from '@bookorbit/types';
import type { MockedFunction } from 'vitest';
import type { Dirent } from 'fs';
import { readdir, stat } from 'fs/promises';

import { LibraryOperationGate } from '../../common/services/library-operation-gate.service';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED } from '../achievement/achievement-events.service';
import { ScannerService } from './scanner.service';
import { ScanJobStore } from './scan-job-store.service';
import { DEFAULT_FORMAT_PRIORITY } from './lib/classify';
import type { BookCandidate, FileStat } from './lib/walk';
import { findBookCandidates, findLooseFileCandidates, buildSingleBookCandidate } from './lib/walk';
import { computeFileHash } from './lib/hash';
import { pathsReferToSameEntry } from '../../common/utils/path-identity.utils';
import { inspectEpubMediaOverlayFields } from '../reader/epub/epub-media-overlay-capability';
import * as assembleBookCardsModule from '../book/utils/assemble-book-cards';

const mockFindCandidates = findBookCandidates as MockedFunction<typeof findBookCandidates>;
const mockFindLooseCandidates = findLooseFileCandidates as MockedFunction<typeof findLooseFileCandidates>;
const mockBuildSingleCandidate = buildSingleBookCandidate as MockedFunction<typeof buildSingleBookCandidate>;
const mockFingerprint = computeFileHash as MockedFunction<typeof computeFileHash>;
const mockPathsReferToSameEntry = pathsReferToSameEntry as MockedFunction<typeof pathsReferToSameEntry>;
const mockInspectMediaOverlayFields = vi.mocked(inspectEpubMediaOverlayFields);
const mockReaddir = readdir as MockedFunction<typeof readdir>;
const mockStat = stat as MockedFunction<typeof stat>;

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeFileStat(overrides: Partial<FileStat> = {}): FileStat {
  return {
    absolutePath: '/library/Author/Book/book.epub',
    relPath: 'Author/Book/book.epub',
    ino: 1001n,
    sizeBytes: 1024,
    mtime: new Date('2024-01-01'),
    ...overrides,
  };
}

function makeCandidate(folderPath: string, files: FileStat[]): BookCandidate {
  return { folderPath, files };
}

function makeBookFile(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    bookId: 1,
    libraryFolderId: 1,
    absolutePath: '/library/Author/Book/book.epub',
    relPath: 'Author/Book/book.epub',
    ino: 1001n,
    sizeBytes: 1024,
    mtime: new Date('2024-01-01'),
    fileHash: 'abc123',
    format: 'epub',
    role: 'content',
    sortOrder: 0,
    durationSeconds: 600,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeRepo(overrides: Record<string, unknown> = {}) {
  const repo: Record<string, unknown> = {
    failAllRunningJobs: vi.fn().mockResolvedValue(undefined),
    findRecentScanJobs: vi.fn().mockResolvedValue([]),
    findLatestScanJobs: vi.fn().mockResolvedValue([]),
    findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    findLibrarySettings: vi.fn().mockResolvedValue({
      allowedFormats: [],
      formatPriority: DEFAULT_FORMAT_PRIORITY,
      metadataPrecedence: ['embedded', 'opfFile'],
      excludePatterns: [],
      organizationMode: 'book_per_folder',
    }),
    findLibraryAccessibleUserIds: vi.fn().mockResolvedValue([]),
    findLibraryName: vi.fn().mockResolvedValue('Fiction'),
    createScanJob: vi.fn().mockResolvedValue({ id: 100 }),
    completeScanJob: vi.fn().mockResolvedValue(undefined),
    failScanJob: vi.fn().mockResolvedValue(undefined),
    findBooksByLibraryFolder: vi.fn().mockResolvedValue([]),
    findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([]),
    createBook: vi.fn().mockResolvedValue({ id: 1, status: 'present', libraryFolderId: 1, folderPath: '/library/Author/Book', libraryId: 1 }),
    promoteProcessingBookToPresent: vi.fn().mockResolvedValue(true),
    updateBookStatus: vi.fn().mockResolvedValue(undefined),
    updateBookPrimaryFile: vi.fn().mockResolvedValue(undefined),
    markBooksAsMissing: vi.fn().mockResolvedValue(undefined),
    createBookFile: vi.fn().mockResolvedValue(makeBookFile()),
    updateBookFile: vi.fn().mockResolvedValue(makeBookFile()),
    findBookFileByAbsolutePath: vi.fn().mockResolvedValue(null),
    findBookFileByHash: vi.fn().mockResolvedValue(null),
    // Says a file might be known elsewhere, so the per-file transfer lookups below decide.
    hasBookFileWithAnyIno: vi.fn().mockResolvedValue(true),
    hasBookFileWithAnyHash: vi.fn().mockResolvedValue(true),
    findBookFileWithContextByIno: vi.fn().mockResolvedValue(null),
    findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue(null),
    findBookFileWithContextByHash: vi.fn().mockResolvedValue(null),
    findMissingBookFileWithContextByHash: vi.fn().mockResolvedValue(null),
    moveBookToLibrary: vi.fn().mockImplementation((bookId: number, libraryId: number, libraryFolderId: number, folderPath: string) =>
      Promise.resolve({
        id: bookId,
        libraryId,
        libraryFolderId,
        folderPath,
        status: 'present',
      }),
    ),
    findPrimaryBookFilesByLibrary: vi.fn().mockResolvedValue([]),
    findBooksByFolderPath: vi.fn().mockResolvedValue([]),
    findBookFilesByBookId: vi.fn().mockResolvedValue([]),
    findBookFilesByBookIds: vi.fn().mockResolvedValue([]),
    findBookFileFormats: vi.fn().mockResolvedValue([]),
    remapAudioPositions: vi.fn().mockResolvedValue({ bookmarks: 0, progress: 0 }),
    realignAudioTrackOrder: vi.fn().mockResolvedValue(0),
    findBookById: vi.fn().mockResolvedValue(null),
    findBooksByIds: vi.fn().mockResolvedValue([]),
    findBookCardData: vi.fn().mockResolvedValue({ rows: [], authorRows: [], fileRows: [], genreRows: [] }),
    deleteBookFile: vi.fn().mockResolvedValue(undefined),
    updateBookFolderPath: vi.fn().mockResolvedValue(undefined),
    findDirScanStateSnapshot: vi.fn().mockResolvedValue({ version: 0, mtimes: new Map() }),
    persistDirScanState: vi.fn().mockResolvedValue(true),
    clearDirScanState: vi.fn().mockResolvedValue(1),
    ...overrides,
  };
  // Every library's folders, which a test sets up through the one library it scans.
  repo.findAllLibraryRoots ??= vi.fn(async () => (await (repo.findLibraryFolders as () => Promise<unknown[]>)()) ?? []);
  repo.findBooksToClaim ??= vi.fn().mockResolvedValue([]);
  return repo;
}

const mockGateway = {
  emitProgress: vi.fn(),
  emitBookMissing: vi.fn(),
  emitBookRestored: vi.fn(),
  emitBookMoved: vi.fn(),
  emitBookTransferred: vi.fn(),
  emitBooksAdded: vi.fn(),
  emitCoverRefreshed: vi.fn(),
  emitCoverRefreshProgress: vi.fn(),
  hasLibraryListeners: vi.fn(() => true),
};

const mockMetadata = {
  extractAndSave: vi.fn().mockResolvedValue(undefined),
  extractAndSaveWithRegex: vi.fn().mockResolvedValue(undefined),
  applyRegexMetadataRules: vi.fn().mockResolvedValue('unchanged'),
  refreshCoverForBook: vi.fn().mockResolvedValue(false),
  extractAudioFileDuration: vi.fn().mockResolvedValue(undefined),
  measureAudioFile: vi.fn().mockResolvedValue(null),
  aggregateAudioDuration: vi.fn().mockResolvedValue(undefined),
  extractAudioChaptersAndNarrators: vi.fn().mockResolvedValue(undefined),
  extractMergedAudioChapters: vi.fn().mockResolvedValue(undefined),
};

function makeService(
  repo: ReturnType<typeof makeRepo>,
  autoFetchOrchestrator?: { scheduleImportedBooksIfEligible: (...args: unknown[]) => Promise<number> },
  coverStore: { enrichCardFaces: (cards: unknown[]) => Promise<void> } = { enrichCardFaces: vi.fn().mockResolvedValue(undefined) },
  coverReconciler?: { enqueue: (...args: unknown[]) => Promise<void>; enqueueExpiredDormant?: (libraryId: number) => Promise<void> },
  newBooks = { record: vi.fn(), scanStarted: vi.fn(), scanEnded: vi.fn() },
) {
  const jobStore = new ScanJobStore();
  const notificationService = { notify: vi.fn().mockResolvedValue(undefined) };
  const achievementEvents = { emit: vi.fn() };
  const selfWriteRegistry = new SelfWriteRegistry();
  const regexMetadata = { evaluate: vi.fn() };
  const libraryGate = new LibraryOperationGate();
  const jobChanges = { notify: vi.fn() };
  const service = new ScannerService(
    repo as any,
    mockMetadata as any,
    jobStore,
    mockGateway as any,
    notificationService as any,
    selfWriteRegistry,
    coverStore as any,
    regexMetadata as any,
    libraryGate,
    jobChanges as any,
    autoFetchOrchestrator as any,
    achievementEvents as any,
    coverReconciler as any,
    newBooks as any,
  );
  return { service, newBooks, jobStore, notificationService, achievementEvents, selfWriteRegistry, regexMetadata, libraryGate, jobChanges };
}

/**
 * Await the async scan by hooking into completeScanJob/failScanJob.
 * Must be called before startScan so the mock is set up in time.
 */
function awaitScan(repo: ReturnType<typeof makeRepo>): Promise<void> {
  return new Promise<void>((resolve) => {
    repo.completeScanJob.mockImplementationOnce(() => {
      resolve();
      return Promise.resolve(undefined);
    });
    repo.failScanJob.mockImplementationOnce(() => {
      resolve();
      return Promise.resolve(undefined);
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  mockFindCandidates.mockResolvedValue({ candidates: [], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
  mockFindLooseCandidates.mockResolvedValue({ candidates: [], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
  mockBuildSingleCandidate.mockResolvedValue(null);
  mockFingerprint.mockResolvedValue('hash-abc');
  mockPathsReferToSameEntry.mockResolvedValue(false);
  mockReaddir.mockResolvedValue([]);
  mockStat.mockResolvedValue({ isFile: () => true, ino: 2001n, size: 1024, mtime: new Date('2024-01-01') } as any);
  mockMetadata.measureAudioFile.mockResolvedValue(null);
  delete (mockMetadata as Record<string, unknown>).extractAndSaveIfAvailable;
});

// ── startScan — precondition checks ──────────────────────────────────────────

describe('scan history', () => {
  const row = {
    id: 3,
    status: 'completed',
    triggeredBy: 'watcher',
    startedAt: new Date('2026-08-23T10:00:00.000Z'),
    completedAt: new Date('2026-08-23T10:00:12.000Z'),
    addedCount: 4,
    updatedCount: 1,
    missingCount: 0,
    errorMessage: null,
  };

  it('serialises timestamps and passes the requested limit through', async () => {
    const repo = makeRepo({ findRecentScanJobs: vi.fn().mockResolvedValue([row]) });
    const { service } = makeService(repo);

    await expect(service.getScanHistory(7, 5)).resolves.toEqual([
      {
        id: 3,
        status: 'completed',
        triggeredBy: 'watcher',
        startedAt: '2026-08-23T10:00:00.000Z',
        completedAt: '2026-08-23T10:00:12.000Z',
        addedCount: 4,
        updatedCount: 1,
        missingCount: 0,
        errorMessage: null,
      },
    ]);
    expect(repo.findRecentScanJobs).toHaveBeenCalledWith(7, 5);
  });

  it('caps an oversized limit so a caller cannot request an unbounded page', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);

    await service.getScanHistory(7, 5000);

    expect(repo.findRecentScanJobs).toHaveBeenCalledWith(7, 10);
  });

  it('floors a zero or negative limit so it never reaches SQL', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);

    await service.getScanHistory(7, -5);
    await service.getScanHistory(7, 0);

    expect(repo.findRecentScanJobs).toHaveBeenNthCalledWith(1, 7, 1);
    expect(repo.findRecentScanJobs).toHaveBeenNthCalledWith(2, 7, 1);
  });

  it('leaves a never-scanned library with an empty history', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);

    await expect(service.getScanHistory(7)).resolves.toEqual([]);
  });
});

describe('Jobs area changes', () => {
  const stateChange = { type: 'library-scan', ownerId: null, state: true };
  const progressChange = { type: 'library-scan', ownerId: null, state: false };

  it('tells the Jobs area when a scan starts and when it completes', async () => {
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, jobChanges } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    await vi.waitFor(() => expect(jobChanges.notify).toHaveBeenCalledTimes(3));
    expect(jobChanges.notify.mock.calls.map(([change]) => change)).toEqual([stateChange, stateChange, stateChange]);
  });

  it('reports a scan moving along as progress only, through the store throttle', async () => {
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [makeFileStat()])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, jobChanges } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    await vi.waitFor(() => expect(jobChanges.notify).toHaveBeenLastCalledWith(stateChange));
    expect(jobChanges.notify).toHaveBeenCalledWith(progressChange);
  });

  it('tells the Jobs area when a scan fails', async () => {
    const repo = makeRepo({ findAllLibraryRoots: vi.fn().mockRejectedValue(new Error('roots unavailable')) });
    const done = awaitScan(repo);
    const { service, jobChanges } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    await vi.waitFor(() =>
      expect(mockGateway.emitProgress).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorMessage: 'roots unavailable' })),
    );
    expect(jobChanges.notify).toHaveBeenLastCalledWith(stateChange);
    expect(jobChanges.notify).not.toHaveBeenCalledWith(progressChange);
  });
});

describe('startScan — preconditions', () => {
  it('throws ConflictException when a scan is already running for the library', async () => {
    const repo = makeRepo();
    const { service, jobStore } = makeService(repo);
    jobStore.create(99, 1, 0, 'manual'); // simulate running scan for library 1

    await expect(service.startScan(1, 'manual')).rejects.toThrow(ConflictException);
  });

  it('throws NotFoundException when library has no configured folders', async () => {
    const repo = makeRepo({ findLibraryFolders: vi.fn().mockResolvedValue([]) });
    const { service } = makeService(repo);

    await expect(service.startScan(1, 'manual')).rejects.toThrow(NotFoundException);
  });

  it('returns a jobId immediately without waiting for scan to finish', async () => {
    const repo = makeRepo();
    void awaitScan(repo); // set up so it doesn't hang
    const { service } = makeService(repo);

    const result = await service.startScan(1, 'manual');
    expect(result).toHaveProperty('jobId', 100);
  });

  it('refuses to start while another operation holds the library, and leaves that holder in place', async () => {
    const repo = makeRepo();
    const { service, libraryGate } = makeService(repo);
    const releaseMove = libraryGate.tryAcquire(1, 'book_move')!;

    await expect(service.startScan(1, 'manual')).rejects.toThrow(ConflictException);
    expect(libraryGate.current(1)).toBe('book_move');
    expect(repo.createScanJob).not.toHaveBeenCalled();

    releaseMove();
  });

  it('holds the library for the whole scan and frees it when the scan finishes', async () => {
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, libraryGate } = makeService(repo);

    await service.startScan(1, 'manual');
    expect(libraryGate.current(1)).toBe('scan');

    await done;
    await vi.waitFor(() => expect(libraryGate.isHeld(1)).toBe(false));
  });

  it('frees the library when the scan fails to start after taking it', async () => {
    const repo = makeRepo({ findLibraryFolders: vi.fn().mockResolvedValue([]) });
    const { service, libraryGate } = makeService(repo);

    await expect(service.startScan(1, 'manual')).rejects.toThrow(NotFoundException);
    expect(libraryGate.isHeld(1)).toBe(false);
  });
});

describe('library operation gate: deferred scans', () => {
  it('defers a watcher full scan until the operation releases the library', async () => {
    const repo = makeRepo();
    const { service, libraryGate } = makeService(repo);
    const startScanSpy = vi.spyOn(service, 'startScan').mockResolvedValue({ jobId: 1 });
    const release = libraryGate.tryAcquire(1, 'book_merge')!;

    service.startScanAsync(1);
    service.startScanAsync(1);
    expect(startScanSpy).not.toHaveBeenCalled();

    release();
    await vi.waitFor(() => expect(startScanSpy).toHaveBeenCalledTimes(1));
  });

  it('runs a targeted directory scan after a move, exactly once, instead of dropping it', async () => {
    const repo = makeRepo();
    const { service, libraryGate } = makeService(repo);
    const scanDirectory = vi.spyOn(service as any, 'scanBookDirectory').mockResolvedValue(undefined);
    const release = libraryGate.tryAcquire(1, 'book_move')!;

    service.scanBookDirectoryAsync('/library/Book', 1);
    service.scanBookDirectoryAsync('/library/Book', 1);
    service.scanBookDirectoryAsync('/library/Other', 2);
    await vi.waitFor(() => expect(scanDirectory).toHaveBeenCalledWith('/library/Other', 2));
    expect(scanDirectory).not.toHaveBeenCalledWith('/library/Book', 1);

    release();
    await vi.waitFor(() => expect(scanDirectory).toHaveBeenCalledWith('/library/Book', 1));
    expect(scanDirectory.mock.calls.filter(([path]) => path === '/library/Book')).toHaveLength(1);
  });

  it('does not defer targeted scans behind a full scan, which keeps its own skip rule', async () => {
    const repo = makeRepo();
    const { service, libraryGate } = makeService(repo);
    const scanDirectory = vi.spyOn(service as any, 'scanBookDirectory').mockResolvedValue(undefined);
    const release = libraryGate.tryAcquire(1, 'scan')!;

    service.scanBookDirectoryAsync('/library/Book', 1);
    await vi.waitFor(() => expect(scanDirectory).toHaveBeenCalledWith('/library/Book', 1));

    release();
  });
});

// ── Missing book detection ────────────────────────────────────────────────────

describe('missing book detection', () => {
  it.each([
    ['book_per_folder', 'EIO'],
    ['book_per_file', 'ETIMEDOUT'],
  ])('skips reconciliation for a failed %s walk (%s) and scans the next folder', async (organizationMode, code) => {
    const walk = await vi.importActual<typeof import('./lib/walk')>('./lib/walk');
    mockFindCandidates.mockImplementation(walk.findBookCandidates);
    mockFindLooseCandidates.mockImplementation(walk.findLooseFileCandidates);
    const entry = { name: 'book.epub', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false } as Dirent;
    mockReaddir.mockResolvedValueOnce([entry]);
    const file = makeBookFile({ absolutePath: '/library/book.epub', relPath: 'book.epub' });
    const book = { id: file.bookId, folderPath: file.absolutePath, status: 'present' };
    mockStat.mockRejectedValue(Object.assign(new Error(code), { code }));
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({ organizationMode, readOnly: true }),
      findLibraryFolders: vi.fn().mockResolvedValue([
        { id: 1, libraryId: 1, path: '/library' },
        { id: 2, libraryId: 1, path: '/other' },
      ]),
      findBooksByLibraryFolder: vi.fn((id: number) => Promise.resolve(id === 1 ? [book] : [])),
      findBookFilesByLibraryFolder: vi.fn((id: number) => Promise.resolve(id === 1 ? [file] : [])),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([file]),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockStat).toHaveBeenCalledWith(file.absolutePath, { bigint: true });
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
    expect(repo.findBooksByLibraryFolder).toHaveBeenCalledExactlyOnceWith(2);
    expect(mockGateway.emitBookMissing).not.toHaveBeenCalled();
    expect(repo.completeScanJob).toHaveBeenCalledWith(100, expect.objectContaining({ missingCount: 0 }));
  });

  it.each(['EIO', 'ETIMEDOUT', 'EACCES'])('keeps a book when one content file returns %s while marking confirmed losses', async (code) => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        { id: 5, folderPath: '/library/Book', status: 'present' },
        { id: 6, folderPath: '/library/Gone', status: 'present' },
      ]),
      findBookFilesByBookIds: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 10, bookId: 5, absolutePath: '/library/Book/book.epub' }),
          makeBookFile({ id: 11, bookId: 5, absolutePath: '/library/Book/book.pdf' }),
          makeBookFile({ id: 12, bookId: 6, absolutePath: '/library/Gone/book.epub' }),
        ]),
    });
    mockStat.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    mockStat.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
    mockStat.mockRejectedValueOnce(Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).toHaveBeenCalledExactlyOnceWith([6]);
    expect(mockGateway.emitBookMissing).toHaveBeenCalledExactlyOnceWith({ libraryId: 1, bookIds: [6] });
    expect(repo.completeScanJob).toHaveBeenCalledWith(100, expect.objectContaining({ missingCount: 1 }));
  });

  it('marks books as missing when they are in the DB but not found in candidates', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        { id: 5, libraryId: 1, libraryFolderId: 1, folderPath: '/library/old/book', status: 'present' },
        { id: 6, libraryId: 1, libraryFolderId: 1, folderPath: '/library/old/other', status: 'present' },
      ]),
    });
    mockFindCandidates.mockResolvedValue({ candidates: [], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() }); // nothing found on disk

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).toHaveBeenCalledWith([5, 6]);
  });

  it('does not mark books as missing when they appear in candidates', async () => {
    const folderPath = '/library/Author/Book';
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 5, libraryId: 1, libraryFolderId: 1, folderPath, status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(folderPath, [makeFileStat()])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    repo.createBook.mockResolvedValue({ id: 5, status: 'present', libraryFolderId: 1, folderPath, libraryId: 1 });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('does not mark books as missing when their tracked content files still exist on disk', async () => {
    const folderPath = '/library/Author/Book';
    const file = makeBookFile({ id: 10, bookId: 5, absolutePath: `${folderPath}/book.epub`, relPath: 'Author/Book/book.epub' });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 5, libraryId: 1, libraryFolderId: 1, folderPath, status: 'present' }]),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([file]),
    });
    mockFindCandidates.mockResolvedValue({ candidates: [], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.findBookFilesByBookIds).toHaveBeenCalledWith([5]);
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('marks books as missing when their tracked content files no longer exist on disk', async () => {
    const folderPath = '/library/Author/Book';
    const file = makeBookFile({ id: 10, bookId: 5, absolutePath: `${folderPath}/book.epub`, relPath: 'Author/Book/book.epub' });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 5, libraryId: 1, libraryFolderId: 1, folderPath, status: 'present' }]),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([file]),
    });
    mockFindCandidates.mockResolvedValue({ candidates: [], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    mockStat.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).toHaveBeenCalledWith([5]);
  });

  it('does not let existing non-content files keep a book present when content is gone', async () => {
    const folderPath = '/library/Author/Book';
    const cover = makeBookFile({
      id: 10,
      bookId: 5,
      absolutePath: `${folderPath}/cover.jpg`,
      relPath: 'Author/Book/cover.jpg',
      format: 'jpg',
      role: 'cover',
    });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 5, libraryId: 1, libraryFolderId: 1, folderPath, status: 'present' }]),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([cover]),
    });
    mockFindCandidates.mockResolvedValue({ candidates: [], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).toHaveBeenCalledWith([5]);
  });
});

describe('folders the walk could not read', () => {
  const bookPath = '/library/Author/Audiobook';
  const book = { id: 5, libraryId: 1, libraryFolderId: 1, folderPath: bookPath, status: 'present' };
  const discOneTrack = makeBookFile({
    id: 10,
    bookId: 5,
    absolutePath: `${bookPath}/CD 1/01.mp3`,
    relPath: 'Author/Audiobook/CD 1/01.mp3',
    ino: 5010n,
    format: 'mp3',
  });
  const discTwoTrack = makeBookFile({
    id: 11,
    bookId: 5,
    absolutePath: `${bookPath}/CD 2/01.mp3`,
    relPath: 'Author/Audiobook/CD 2/01.mp3',
    ino: 5011n,
    format: 'mp3',
  });
  const discTwoTrackGone = makeBookFile({
    id: 12,
    bookId: 5,
    absolutePath: `${bookPath}/CD 2/02.mp3`,
    relPath: 'Author/Audiobook/CD 2/02.mp3',
    ino: 5012n,
    format: 'mp3',
  });
  const discTwoTrackOnDisk = makeFileStat({
    absolutePath: discTwoTrack.absolutePath,
    relPath: discTwoTrack.relPath,
    ino: discTwoTrack.ino,
    format: 'mp3',
    role: 'content',
  });

  it('preserves registered files and progress under a newly excluded disc while pruning genuinely removed tracks', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({ excludePatterns: ['**/CD 1/**'] }),
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([book]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([discOneTrack, discTwoTrack, discTwoTrackGone]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(bookPath, [discTwoTrackOnDisk])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.deleteBookFile).toHaveBeenCalledExactlyOnceWith(discTwoTrackGone.id);
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('keeps the files of a partly read book that sit under an unreadable folder', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([book]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([discOneTrack, discTwoTrack, discTwoTrackGone]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(bookPath, [discTwoTrackOnDisk])],
      skippedDirs: new Set([`${bookPath}/CD 1`]),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.deleteBookFile).toHaveBeenCalledTimes(1);
    expect(repo.deleteBookFile).toHaveBeenCalledWith(discTwoTrackGone.id);
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('does not mark a book missing when every folder holding its files could not be read', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([book]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([discOneTrack, discTwoTrack]),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([discOneTrack, discTwoTrack]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [],
      skippedDirs: new Set([`${bookPath}/CD 1`, `${bookPath}/CD 2`]),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('keeps those files when a targeted directory scan reads the book only in part', async () => {
    mockBuildSingleCandidate.mockResolvedValue(null);
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(bookPath, [discTwoTrackOnDisk])],
      skippedDirs: new Set([`${bookPath}/CD 1`]),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = makeRepo({
      findBooksByFolderPath: vi.fn().mockResolvedValue([book]),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([discOneTrack, discTwoTrack]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookDirectory('/library/Author', 1);

    expect(repo.deleteBookFile).not.toHaveBeenCalled();
  });
});

describe('books unavailable notifications', () => {
  it('buffers and deduplicates missing book notifications', async () => {
    const repo = makeRepo();
    const { service, notificationService } = makeService(repo);

    service.bufferBooksUnavailableNotification(9, [1, 2, 2]);
    service.bufferBooksUnavailableNotification(9, [3]);
    (service as any).flushBooksUnavailableNotification(9);

    await vi.waitFor(() => expect(notificationService.notify).toHaveBeenCalled());
    expect(notificationService.notify).toHaveBeenCalledWith({
      type: NotificationType.BooksUnavailable,
      title: 'Books unavailable',
      message: '3 books are no longer available on disk.',
      actionUrl: '/library/9',
      scope: { kind: 'library', libraryId: 9 },
      meta: { libraryId: 9, count: 3 },
      facts: { library: { id: 9, name: 'Fiction' }, count: 3 },
    });
  });

  it('uses singular copy for one unavailable book', async () => {
    const repo = makeRepo();
    const { service, notificationService } = makeService(repo);

    service.bufferBooksUnavailableNotification(4, [12]);
    (service as any).flushBooksUnavailableNotification(4);

    await vi.waitFor(() => expect(notificationService.notify).toHaveBeenCalled());
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Book unavailable',
        message: '1 book is no longer available on disk.',
        meta: { libraryId: 4, count: 1 },
      }),
    );
  });

  it('buffers and deduplicates restored book notifications', async () => {
    const repo = makeRepo();
    const { service, notificationService } = makeService(repo);

    service.bufferBooksRestoredNotification(9, [1, 2, 2]);
    service.bufferBooksRestoredNotification(9, [3]);
    (service as any).flushBooksRestoredNotification(9);

    await vi.waitFor(() => expect(notificationService.notify).toHaveBeenCalled());
    expect(notificationService.notify).toHaveBeenCalledWith({
      type: NotificationType.BooksRestored,
      title: 'Books restored',
      message: '3 books were restored on disk.',
      actionUrl: '/library/9',
      scope: { kind: 'library', libraryId: 9 },
      meta: { libraryId: 9, count: 3 },
      facts: { library: { id: 9, name: 'Fiction' }, count: 3 },
    });
  });

  it('cancels pending unavailable notifications when the same books are restored', async () => {
    const repo = makeRepo();
    const { service, notificationService } = makeService(repo);

    service.bufferBooksUnavailableNotification(9, [2]);
    service.bufferBooksRestoredNotification(9, [2]);
    (service as any).flushBooksUnavailableNotification(9);

    expect(notificationService.notify).toHaveBeenCalledTimes(0);

    (service as any).flushBooksRestoredNotification(9);
    await vi.waitFor(() => expect(notificationService.notify).toHaveBeenCalled());
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.BooksRestored,
        meta: { libraryId: 9, count: 1 },
      }),
    );
  });

  it('leaves only the name out for channels when it cannot be read', async () => {
    const repo = makeRepo({ findLibraryName: vi.fn().mockRejectedValue(new Error('database away')) });
    const { service, notificationService } = makeService(repo);

    service.bufferBooksUnavailableNotification(4, [12]);
    (service as any).flushBooksUnavailableNotification(4);

    await vi.waitFor(() => expect(notificationService.notify).toHaveBeenCalled());
    expect(notificationService.notify.mock.calls[0][0].facts).toEqual({ library: { id: 4, name: null }, count: 1 });
  });

  it('buffers missing websocket events and emits only books still missing in that library', async () => {
    const repo = makeRepo({
      findBooksByIds: vi.fn().mockResolvedValue([
        { id: 1, libraryId: 9, status: 'missing' },
        { id: 2, libraryId: 9, status: 'present' },
        { id: 3, libraryId: 8, status: 'missing' },
      ]),
    });
    const { service } = makeService(repo);

    service.bufferBookMissingEvent(9, [1, 2, 3]);
    await (service as any).flushBookMissingEvent(9);

    expect(repo.findBooksByIds).toHaveBeenCalledWith([1, 2, 3]);
    expect(mockGateway.emitBookMissing).toHaveBeenCalledWith({ libraryId: 9, bookIds: [1] });
  });

  it('cancels pending missing websocket events when unavailable notifications are canceled', async () => {
    const repo = makeRepo({
      findBooksByIds: vi.fn().mockResolvedValue([{ id: 2, libraryId: 9, status: 'missing' }]),
    });
    const { service } = makeService(repo);

    service.bufferBookMissingEvent(9, [2]);
    service.cancelBooksUnavailableNotification(9, [2]);
    await (service as any).flushBookMissingEvent(9);

    expect(mockGateway.emitBookMissing).not.toHaveBeenCalled();
    expect(repo.findBooksByIds).not.toHaveBeenCalled();
  });

  it('uses singular copy for one restored book', async () => {
    const repo = makeRepo();
    const { service, notificationService } = makeService(repo);

    service.bufferBooksRestoredNotification(4, [12]);
    (service as any).flushBooksRestoredNotification(4);

    await vi.waitFor(() => expect(notificationService.notify).toHaveBeenCalled());
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.BooksRestored,
        title: 'Book restored',
        message: '1 book was restored on disk.',
        meta: { libraryId: 4, count: 1 },
      }),
    );
  });
});

describe('achievement event emission', () => {
  it('emits library catalog changed for accessible users when unavailable notification flushes', async () => {
    const repo = makeRepo({
      findLibraryAccessibleUserIds: vi.fn().mockResolvedValue([7, 11]),
    });
    const { service, achievementEvents } = makeService(repo);

    service.bufferBooksUnavailableNotification(9, [1, 2]);
    (service as any).flushBooksUnavailableNotification(9);

    await vi.waitFor(() => {
      expect(achievementEvents.emit).toHaveBeenCalledTimes(2);
    });
    expect(repo.findLibraryAccessibleUserIds).toHaveBeenCalledWith(9);
    expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId: 7, libraryId: 9 });
    expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId: 11, libraryId: 9 });
  });

  it('emits library catalog changed when a scan changes library contents', async () => {
    const repo = makeRepo({
      findLibraryAccessibleUserIds: vi.fn().mockResolvedValue([3]),
      findBookCardData: vi.fn().mockResolvedValue({ rows: [], authorRows: [], fileRows: [], genreRows: [] }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/New Book', [makeFileStat({ absolutePath: '/library/Author/New Book/book.epub' })])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service, achievementEvents } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    await vi.waitFor(() => {
      expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId: 3, libraryId: 1 });
    });
  });
});

// ── scan completion significance gate ────────────────────────────────────────

describe('scan completed notification significance', () => {
  function emptyScan() {
    mockFindCandidates.mockResolvedValue({
      candidates: [],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
  }

  function scanCompletedCalls(notificationService: { notify: ReturnType<typeof vi.fn> }) {
    return notificationService.notify.mock.calls.filter((call) => call[0]?.type === NotificationType.ScanCompleted);
  }

  // completeScanJob (what awaitScan hooks) resolves before the notify decision runs, so settle on
  // the job store entry being cleared in the finally block instead.
  async function settle(jobStore: { isRunning: (libraryId: number) => boolean }) {
    await vi.waitFor(() => {
      expect(jobStore.isRunning(1)).toBe(false);
    });
  }

  it('stays silent when a scheduled scan changes nothing', async () => {
    emptyScan();
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, notificationService, jobStore } = makeService(repo);

    await service.startScan(1, 'schedule');
    await done;
    await settle(jobStore);

    expect(scanCompletedCalls(notificationService)).toHaveLength(0);
  });

  it('stays silent when a watcher-triggered scan changes nothing', async () => {
    emptyScan();
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, notificationService, jobStore } = makeService(repo);

    await service.startScan(1, 'watcher');
    await done;
    await settle(jobStore);

    expect(scanCompletedCalls(notificationService)).toHaveLength(0);
  });

  it('still confirms a manual scan that changed nothing, because the user asked', async () => {
    emptyScan();
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, notificationService, jobStore } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;
    await settle(jobStore);

    await vi.waitFor(() => expect(scanCompletedCalls(notificationService)).toHaveLength(1));
    const [[sent]] = scanCompletedCalls(notificationService);
    expect(sent.meta).toMatchObject({ triggeredBy: 'manual' });
    expect(sent.facts).toEqual({ library: { id: 1, name: 'Fiction' }, added: 0, updated: 0, missing: 0 });
  });

  it('notifies a scheduled scan that actually found books', async () => {
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/New Book', [makeFileStat({ absolutePath: '/library/Author/New Book/book.epub' })])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = makeRepo({ findBookCardData: vi.fn().mockResolvedValue({ rows: [], authorRows: [], fileRows: [], genreRows: [] }) });
    const done = awaitScan(repo);
    const { service, notificationService, jobStore } = makeService(repo);

    await service.startScan(1, 'schedule');
    await done;
    await settle(jobStore);

    await vi.waitFor(() => expect(scanCompletedCalls(notificationService)).toHaveLength(1));
    expect(scanCompletedCalls(notificationService)[0][0].meta).toMatchObject({ triggeredBy: 'schedule' });
  });
});

// ── excludePatterns wiring ────────────────────────────────────────────────────

describe('excludePatterns', () => {
  it.each(['book_per_folder', 'book_per_file'])(
    'rechecks pending %s events against current exclusions before reading files',
    async (organizationMode) => {
      const repo = makeRepo({
        findLibrarySettings: vi.fn().mockResolvedValue({ organizationMode, excludePatterns: ['**/#SyncVersion/**', '*.bak.epub'] }),
      });
      const { service } = makeService(repo);
      await (service as any).scanBookFolder('/library/A/#SyncVersion/Book/old.epub', 1);
      await (service as any).scanBookFolder('/library/old.bak.epub', 1);
      await (service as any).scanBookDirectory('/library/A/#SyncVersion/Book', 1);
      expect(mockFindCandidates).not.toHaveBeenCalled();
      expect(mockFindLooseCandidates).not.toHaveBeenCalled();
      expect(mockBuildSingleCandidate).not.toHaveBeenCalled();
      expect(mockStat).not.toHaveBeenCalled();
      expect(repo.createBook).not.toHaveBeenCalled();
    },
  );

  it('passes excludePatterns from library settings to findBookCandidates', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: ['#recycle', '*.bak'],
        organizationMode: 'book_per_folder',
      }),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockFindCandidates).toHaveBeenCalledWith('/library', ['#recycle', '*.bak'], expect.any(Function), undefined, new Set());
  });
});

// ── New file — happy path ─────────────────────────────────────────────────────

describe('genuinely new primary file', () => {
  it('creates a book record and a book file record', async () => {
    const candidate = makeCandidate('/library/Author/Book', [makeFileStat()]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.createBook).toHaveBeenCalled();
    expect(repo.createBookFile).toHaveBeenCalledWith(
      expect.objectContaining({ absolutePath: '/library/Author/Book/book.epub', format: 'epub', role: 'content' }),
    );
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(expect.any(Number), expect.any(Number));
  });

  it('keeps the primary file when a concurrent scan already inserted the file row', async () => {
    const candidate = makeCandidate('/library/Author/Book', [makeFileStat()]);
    const existingFile = makeBookFile({ id: 42, bookId: 1 });
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo({
      createBookFile: vi.fn().mockRejectedValue(new Error('duplicate absolute path')),
      findBookFileByAbsolutePath: vi.fn().mockResolvedValue({
        file: existingFile,
        libraryId: 1,
        primaryFileId: 42,
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.findBookFileByAbsolutePath).toHaveBeenCalledWith('/library/Author/Book/book.epub');
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(1, 42);
    expect(repo.updateBookPrimaryFile).not.toHaveBeenCalledWith(1, null);
  });

  it('extracts metadata when an existing book had no primary file selected', async () => {
    const file = makeFileStat();
    const candidate = makeCandidate('/library/Author/Book', [file]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        {
          id: 1,
          status: 'present',
          folderPath: '/library/Author/Book',
          primaryFileId: null,
        },
      ]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ id: 42, bookId: 1 })]),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.createBookFile).not.toHaveBeenCalled();
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(1, 42);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(1, '/library/Author/Book/book.epub', 'epub');
  });

  it('extracts metadata for new primary files in supported formats', async () => {
    const candidate = makeCandidate('/library/Author/Book', [makeFileStat()]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Author/Book/book.epub', 'epub');
  });

  it('queues import metadata fetch only after local metadata extraction and book promotion', async () => {
    const candidate = makeCandidate('/library/Author/Book', [makeFileStat()]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const order: string[] = [];
    mockMetadata.extractAndSave.mockImplementation(() => {
      order.push('extract');
      return Promise.resolve();
    });
    const repo = makeRepo({
      promoteProcessingBookToPresent: vi.fn().mockImplementation(() => {
        order.push('promote');
        return Promise.resolve(true);
      }),
    });
    const autoFetchOrchestrator = {
      scheduleImportedBooksIfEligible: vi.fn().mockImplementation(() => {
        order.push('schedule');
        return Promise.resolve(1);
      }),
    };
    const done = awaitScan(repo);
    const { service } = makeService(repo, autoFetchOrchestrator);

    await service.startScan(1, 'manual');
    await done;

    expect(order).toEqual(['extract', 'promote', 'schedule']);
    expect(autoFetchOrchestrator.scheduleImportedBooksIfEligible).toHaveBeenCalledWith(1, [1]);
  });

  it('registers books one at a time in discovery order but reads several at once', async () => {
    const folders = Array.from({ length: 6 }, (_, index) => `/library/Author/Book ${index + 1}`);
    const candidates = folders.map((folderPath, index) =>
      makeCandidate(folderPath, [
        makeFileStat({ absolutePath: `${folderPath}/book.epub`, relPath: `Author/Book ${index + 1}/book.epub`, ino: BigInt(2001 + index) }),
      ]),
    );
    mockFindCandidates.mockResolvedValue({ candidates, skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const registered: number[] = [];
    let registering = 0;
    let reading = 0;
    let peakReading = 0;
    let nextFileId = 500;
    const repo = makeRepo({
      createBook: vi.fn().mockImplementation(async ({ folderPath }: { folderPath: string }) => {
        registering++;
        expect(registering).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 1));
        registering--;
        const id = folders.indexOf(folderPath) + 1;
        registered.push(id);
        return { id, status: 'processing', libraryFolderId: 1, folderPath, libraryId: 1 };
      }),
      createBookFile: vi.fn().mockImplementation((data: Record<string, unknown>) => Promise.resolve(makeBookFile({ ...data, id: nextFileId++ }))),
    });
    // Earlier books read slower, so reads finish in the reverse of discovery order.
    mockMetadata.extractAndSave.mockImplementation(async (bookId: number) => {
      reading++;
      peakReading = Math.max(peakReading, reading);
      await new Promise((resolve) => setTimeout(resolve, (7 - bookId) * 5));
      reading--;
    });
    const autoFetchOrchestrator = { scheduleImportedBooksIfEligible: vi.fn().mockResolvedValue(6) };
    const done = awaitScan(repo);
    const { service } = makeService(repo, autoFetchOrchestrator);

    await service.startScan(1, 'manual');
    await done;

    expect(registered).toEqual([1, 2, 3, 4, 5, 6]);
    expect(peakReading).toBe(4);
    expect(repo.promoteProcessingBookToPresent).toHaveBeenCalledTimes(6);
    expect(autoFetchOrchestrator.scheduleImportedBooksIfEligible).toHaveBeenCalledWith(1, [1, 2, 3, 4, 5, 6]);
  });

  it('does not extract metadata for non-primary files', async () => {
    const primary = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub' });
    const cover = makeFileStat({ absolutePath: '/library/Book/cover.jpg', relPath: 'Book/cover.jpg', sizeBytes: 512 });
    const candidate = makeCandidate('/library/Book', [primary, cover]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // extractAndSave called once for epub, not for cover.jpg
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Book/book.epub', 'epub');
  });

  it('extracts sidecar OPF metadata when opfFile precedes embedded metadata', async () => {
    const primary = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', format: 'epub', role: 'content' });
    const opf = makeFileStat({
      absolutePath: '/library/Book/metadata.opf',
      relPath: 'Book/metadata.opf',
      ino: 1002n,
      format: 'opf',
      role: 'metadata',
    });
    const candidate = makeCandidate('/library/Book', [primary, opf]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['opfFile', 'embedded'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Book/metadata.opf', 'opf');
  });

  it('still reads audio chapters and narrators when a sidecar OPF outranks the audio winner', async () => {
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', format: 'm4b', role: 'content' });
    const opf = makeFileStat({
      absolutePath: '/library/Book/book.opf',
      relPath: 'Book/book.opf',
      ino: 1002n,
      format: 'opf',
      role: 'metadata',
    });
    const candidate = makeCandidate('/library/Book', [m4b, opf]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const calls: string[] = [];
    mockMetadata.extractAudioChaptersAndNarrators.mockImplementation(() => {
      calls.push('audio');
      return Promise.resolve(undefined);
    });
    mockMetadata.extractAndSave.mockImplementation(() => {
      calls.push('shared');
      return Promise.resolve(undefined);
    });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['opfFile', 'embedded'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAudioChaptersAndNarrators).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath, 'm4b');
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), opf.absolutePath, 'opf');
    // Audio first, so an OPF that names narrators overwrites the composer tag rather than losing to it.
    expect(calls).toEqual(['audio', 'shared']);
  });

  it('does not read metadata back out of a book whose files this instance is writing', async () => {
    const first = makeFileStat({ absolutePath: '/library/Book/01.mp3', relPath: 'Book/01.mp3', format: 'mp3', role: 'content' });
    const second = makeFileStat({ absolutePath: '/library/Book/02.mp3', relPath: 'Book/02.mp3', ino: 1002n, format: 'mp3', role: 'content' });
    const candidate = makeCandidate('/library/Book', [first, second]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, selfWriteRegistry } = makeService(repo);
    // The write is partway through: 02.mp3 still carries whatever it said before the edit.
    selfWriteRegistry.begin([first.absolutePath, second.absolutePath]);

    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
    expect(mockMetadata.extractAudioChaptersAndNarrators).not.toHaveBeenCalled();

    selfWriteRegistry.end([first.absolutePath, second.absolutePath]);
  });

  it('does not re-read the audio winner when embedded metadata already leads', async () => {
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', format: 'm4b', role: 'content' });
    const opf = makeFileStat({
      absolutePath: '/library/Book/book.opf',
      relPath: 'Book/book.opf',
      ino: 1002n,
      format: 'opf',
      role: 'metadata',
    });
    const candidate = makeCandidate('/library/Book', [m4b, opf]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['embedded', 'opfFile'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath, 'm4b');
    expect(mockMetadata.extractAudioChaptersAndNarrators).not.toHaveBeenCalled();
  });

  it('keeps embedded metadata ahead of sidecar OPF when embedded precedes opfFile', async () => {
    const primary = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', format: 'epub', role: 'content' });
    const opf = makeFileStat({
      absolutePath: '/library/Book/metadata.opf',
      relPath: 'Book/metadata.opf',
      ino: 1002n,
      format: 'opf',
      role: 'metadata',
    });
    const candidate = makeCandidate('/library/Book', [primary, opf]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Book/book.epub', 'epub');
  });

  it('falls back to embedded metadata when preferred OPF has no usable metadata', async () => {
    const extractAndSaveIfAvailable = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    (mockMetadata as Record<string, unknown>).extractAndSaveIfAvailable = extractAndSaveIfAvailable;
    const primary = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', format: 'epub', role: 'content' });
    const opf = makeFileStat({
      absolutePath: '/library/Book/metadata.opf',
      relPath: 'Book/metadata.opf',
      ino: 1002n,
      format: 'opf',
      role: 'metadata',
    });
    const candidate = makeCandidate('/library/Book', [primary, opf]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['opfFile', 'embedded'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(extractAndSaveIfAvailable).toHaveBeenNthCalledWith(1, expect.any(Number), '/library/Book/metadata.opf', 'opf');
    expect(extractAndSaveIfAvailable).toHaveBeenNthCalledWith(2, expect.any(Number), '/library/Book/book.epub', 'epub');
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });

  it('does not fall back to embedded metadata when preferred OPF extraction throws', async () => {
    const extractAndSaveIfAvailable = vi.fn().mockRejectedValueOnce(new Error('persist failed'));
    (mockMetadata as Record<string, unknown>).extractAndSaveIfAvailable = extractAndSaveIfAvailable;
    const primary = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', format: 'epub', role: 'content' });
    const opf = makeFileStat({
      absolutePath: '/library/Book/metadata.opf',
      relPath: 'Book/metadata.opf',
      ino: 1002n,
      format: 'opf',
      role: 'metadata',
    });
    const candidate = makeCandidate('/library/Book', [primary, opf]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['opfFile', 'embedded'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(extractAndSaveIfAvailable).toHaveBeenCalledTimes(1);
    expect(extractAndSaveIfAvailable).toHaveBeenCalledWith(expect.any(Number), '/library/Book/metadata.opf', 'opf');
    expect(repo.completeScanJob).toHaveBeenCalled();
    expect(repo.failScanJob).not.toHaveBeenCalled();
  });

  it('extracts sidecar OPF metadata when the OPF file changes and content is unchanged', async () => {
    const primary = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', format: 'epub', role: 'content' });
    const opf = makeFileStat({
      absolutePath: '/library/Book/metadata.opf',
      relPath: 'Book/metadata.opf',
      ino: 1002n,
      sizeBytes: 128,
      mtime: new Date('2024-01-02'),
      format: 'opf',
      role: 'metadata',
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [primary, opf])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['opfFile', 'embedded'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([
        makeBookFile({ id: 10, bookId: 1, absolutePath: primary.absolutePath, relPath: primary.relPath, ino: primary.ino }),
        makeBookFile({
          id: 11,
          bookId: 1,
          absolutePath: opf.absolutePath,
          relPath: opf.relPath,
          ino: opf.ino,
          sizeBytes: 128,
          mtime: new Date('2024-01-01'),
          format: 'opf',
          role: 'metadata',
          sortOrder: 1,
        }),
      ]),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Book/metadata.opf', 'opf');
  });

  it('continues scanning when metadata extraction fails', async () => {
    mockMetadata.extractAndSave.mockRejectedValueOnce(new Error('parse error'));
    const candidate = makeCandidate('/library/Book', [makeFileStat()]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.completeScanJob).toHaveBeenCalled();
    expect(repo.failScanJob).not.toHaveBeenCalled();
  });
});

// ── Zero-byte file handling ───────────────────────────────────────────────────

describe('zero-byte primary files', () => {
  it('skips zero-byte primary files — no book file created, no metadata extracted', async () => {
    const zeroByte = makeFileStat({ sizeBytes: 0 });
    const candidate = makeCandidate('/library/Book', [zeroByte]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.createBookFile).not.toHaveBeenCalled();
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });

  it('zero-byte primary does not win format election — valid sibling format gets primary role', async () => {
    // epub is first in formatPriority but is zero-byte → should NOT win
    // pdf is second and valid → should get primary role
    const zeroByte = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', sizeBytes: 0 });
    const valid = makeFileStat({ absolutePath: '/library/Book/book.pdf', relPath: 'Book/book.pdf', format: 'pdf' } as any);
    const candidate = makeCandidate('/library/Book', [zeroByte, valid]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.createBookFile).toHaveBeenCalledWith(expect.objectContaining({ absolutePath: '/library/Book/book.pdf', role: 'content' }));
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(expect.any(Number), expect.any(Number));
  });
});

// ── File identity resolution ──────────────────────────────────────────────────

describe('file identity resolution', () => {
  it('updates the book file record when path matches but mtime changed', async () => {
    const oldMtime = new Date('2023-01-01');
    const newMtime = new Date('2024-06-01');
    const fileStat = makeFileStat({ mtime: newMtime });

    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ absolutePath: fileStat.absolutePath, mtime: oldMtime })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(1, expect.objectContaining({ mtime: newMtime }));
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it.each([
    { stored: 'hash-abc', reads: 0, outcome: 'does not read the file again when only its modification time changed' },
    { stored: 'hash-old', reads: 1, outcome: 'reads the file again when the same size holds other contents' },
    { stored: null, reads: 1, outcome: 'reads the file again when no fingerprint was recorded to compare' },
  ])('$outcome', async ({ stored, reads }) => {
    const newMtime = new Date('2024-06-01');
    const fileStat = makeFileStat({ mtime: newMtime });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ fileHash: stored, mediaOverlayCheckedAt: newMtime })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present', primaryFileId: 1 }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(1, expect.objectContaining({ mtime: newMtime, fileHash: 'hash-abc' }));
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(reads);
  });

  it('does not update when path matches and file is unchanged', async () => {
    const mtime = new Date('2024-01-01');
    const fileStat = makeFileStat({ mtime });

    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ mtime, sizeBytes: fileStat.sizeBytes, mediaOverlayCheckedAt: new Date('2024-01-01') })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).not.toHaveBeenCalled();
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('promotes an unchanged file whose format became a content format, such as DjVu stored as a supplement', async () => {
    const mtime = new Date('2024-01-01');
    const epub = makeFileStat({ mtime });
    const djvu = makeFileStat({ absolutePath: '/library/Author/Book/scan.djvu', relPath: 'Author/Book/scan.djvu', ino: 1002n, mtime });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([
        makeBookFile({ mtime, sizeBytes: epub.sizeBytes, mediaOverlayCheckedAt: mtime }),
        makeBookFile({
          id: 2,
          absolutePath: djvu.absolutePath,
          relPath: djvu.relPath,
          ino: djvu.ino,
          mtime,
          sizeBytes: djvu.sizeBytes,
          format: 'djvu',
          role: 'supplement',
          sortOrder: 1,
        }),
      ]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [epub, djvu])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(2, expect.objectContaining({ format: 'djvu', role: 'content' }));
    expect(repo.updateBookFile).not.toHaveBeenCalledWith(1, expect.objectContaining({ role: expect.anything() }));
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('repairs a stale relPath when the absolute path and file state are unchanged', async () => {
    const mtime = new Date('2024-01-01');
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/new.epub', relPath: 'Author/Book/new.epub', mtime });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([
        makeBookFile({
          absolutePath: fileStat.absolutePath,
          relPath: 'Author/Book/old.epub',
          mtime,
          sizeBytes: fileStat.sizeBytes,
        }),
      ]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(1, expect.objectContaining({ relPath: 'Author/Book/new.epub' }));
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('repairs a previously clamped inode even when the file size and mtime are unchanged', async () => {
    const mtime = new Date('2024-01-01');
    const exactIno = 14351917807348929000n;
    const fileStat = makeFileStat({ ino: exactIno, mtime });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ ino: 0n, mtime, sizeBytes: fileStat.sizeBytes })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(1, expect.objectContaining({ ino: exactIno }));
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('backfills media-overlay capability when an unchanged EPUB has not been checked', async () => {
    mockInspectMediaOverlayFields.mockResolvedValueOnce({
      mediaOverlayAvailable: false,
      mediaOverlayDurationSeconds: null,
      mediaOverlayCheckedAt: new Date(),
    });
    const mtime = new Date('2024-01-01T00:00:00Z');
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/book.epub', sizeBytes: 1024, mtime });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ mtime, sizeBytes: fileStat.sizeBytes, mediaOverlayCheckedAt: null })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        mediaOverlayAvailable: false,
        mediaOverlayDurationSeconds: null,
        mediaOverlayCheckedAt: expect.any(Date),
      }),
    );
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('updates path when inode matches a known file at a different path (renamed file)', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/renamed.epub', relPath: 'Author/Book/renamed.epub', ino: 9999n });

    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ absolutePath: '/library/Author/Book/old-name.epub', ino: 9999n })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(1, expect.objectContaining({ absolutePath: '/library/Author/Book/renamed.epub' }));
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('reuses the existing book and file for a case-only path change on a case-insensitive filesystem', async () => {
    const candidateFile = makeFileStat({
      absolutePath: '/library/bell hooks/Book/book.epub',
      relPath: 'bell hooks/Book/book.epub',
      ino: 9999n,
    });
    const existingFile = makeBookFile({
      id: 21,
      bookId: 10,
      absolutePath: '/library/Bell Hooks/Book/book.epub',
      relPath: 'Bell Hooks/Book/book.epub',
      ino: 9999n,
    });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 10, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Bell Hooks/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([existingFile]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/bell hooks/Book', [candidateFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockPathsReferToSameEntry.mockResolvedValue(true);

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).toHaveBeenCalledWith(10, '/library/bell hooks/Book');
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      21,
      expect.objectContaining({
        bookId: 10,
        absolutePath: '/library/bell hooks/Book/book.epub',
        relPath: 'bell hooks/Book/book.epub',
      }),
    );
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('reuses an existing book id when a MergerFS folder is renamed via an exact oversized inode match', async () => {
    const renamedFile = makeFileStat({
      absolutePath: '/library/Author/NewName/book.epub',
      relPath: 'Author/NewName/book.epub',
      ino: 14351917807348929000n,
    });
    const existingFile = makeBookFile({
      id: 21,
      bookId: 10,
      absolutePath: '/library/Author/OldName/book.epub',
      relPath: 'Author/OldName/book.epub',
      ino: 14351917807348929000n,
      fileHash: 'rename-hash',
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 10, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/OldName', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([existingFile]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/NewName', [renamedFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).toHaveBeenCalledWith(10, '/library/Author/NewName');
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      21,
      expect.objectContaining({
        bookId: 10,
        absolutePath: '/library/Author/NewName/book.epub',
        relPath: 'Author/NewName/book.epub',
      }),
    );
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('reuses existing book id for renamed folders when inode is 0 using hash fallback', async () => {
    const renamedFile = makeFileStat({
      absolutePath: '/library/Author/NewName/book.epub',
      relPath: 'Author/NewName/book.epub',
      ino: 0n,
    });
    const existingFile = makeBookFile({
      id: 31,
      bookId: 11,
      absolutePath: '/library/Author/OldName/book.epub',
      relPath: 'Author/OldName/book.epub',
      ino: 0n,
      fileHash: 'rename-hash',
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 11, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/OldName', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([existingFile]),
      findBookFileByHash: vi.fn().mockResolvedValue(existingFile),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/NewName', [renamedFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockFingerprint.mockResolvedValue('rename-hash');
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).toHaveBeenCalledWith(11, '/library/Author/NewName');
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      31,
      expect.objectContaining({
        bookId: 11,
        absolutePath: '/library/Author/NewName/book.epub',
        relPath: 'Author/NewName/book.epub',
      }),
    );
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });

  it('does not reuse a book when a hash matches but the original folder still exists', async () => {
    const newFile = makeFileStat({
      absolutePath: '/library/Author/NewBook/book.epub',
      relPath: 'Author/NewBook/book.epub',
      ino: 14351917807348929000n,
    });
    const existingFile = makeBookFile({
      id: 41,
      bookId: 12,
      absolutePath: '/library/Author/ExistingBook/book.epub',
      relPath: 'Author/ExistingBook/book.epub',
      ino: 15101917807348929000n,
      fileHash: 'shared-partial-hash',
    });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 12, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/ExistingBook', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([existingFile]),
      findBookFileByHash: vi.fn().mockResolvedValue(existingFile),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/NewBook', [newFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockFingerprint.mockResolvedValue('shared-partial-hash');
    mockStat.mockResolvedValue({ isFile: () => true } as any);

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).not.toHaveBeenCalled();
    expect(repo.createBook).toHaveBeenCalledWith(
      expect.objectContaining({ libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/NewBook' }),
    );
    expect(repo.createBookFile).toHaveBeenCalledWith(expect.objectContaining({ absolutePath: newFile.absolutePath, ino: newFile.ino }));
  });

  describe('a file renamed in place whose book kept its old key', () => {
    const perFileSettings = {
      allowedFormats: [],
      formatPriority: DEFAULT_FORMAT_PRIORITY,
      metadataPrecedence: ['embedded'],
      excludePatterns: [],
      organizationMode: 'book_per_file',
    };

    function staleKeyRepo(oldKey: string, newPath: string, settings?: typeof perFileSettings) {
      const recorded = makeBookFile({ id: 21, bookId: 10, absolutePath: newPath, relPath: newPath.slice('/library/'.length), ino: 5001n });
      return makeRepo({
        ...(settings ? { findLibrarySettings: vi.fn().mockResolvedValue(settings) } : {}),
        findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 10, libraryId: 1, libraryFolderId: 1, folderPath: oldKey, status: 'present' }]),
        findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([recorded]),
      });
    }

    it('re-keys the book in a book-per-file library instead of importing the file again', async () => {
      const newPath = '/library/Author/New Name.epub';
      const repo = staleKeyRepo('/library/Author/Old Name.epub', newPath, perFileSettings);
      mockFindLooseCandidates.mockResolvedValue({
        candidates: [makeCandidate(newPath, [makeFileStat({ absolutePath: newPath, relPath: 'Author/New Name.epub', ino: 5001n })])],
        skippedDirs: new Set(),
        unchangedDirs: new Set(),
        dirMtimes: new Map(),
      });
      mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

      const done = awaitScan(repo);
      const { service } = makeService(repo);
      await service.startScan(1, 'manual');
      await done;

      expect(repo.updateBookFolderPath).toHaveBeenCalledWith(10, newPath);
      expect(repo.createBook).not.toHaveBeenCalled();
      expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
    });

    it('re-keys a loose book at the root of a book-per-folder library', async () => {
      const newPath = '/library/New Name.epub';
      const repo = staleKeyRepo('/library/Old Name.epub', newPath);
      mockFindCandidates.mockResolvedValue({
        candidates: [makeCandidate(newPath, [makeFileStat({ absolutePath: newPath, relPath: 'New Name.epub', ino: 5001n })])],
        skippedDirs: new Set(),
        unchangedDirs: new Set(),
        dirMtimes: new Map(),
      });
      mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

      const done = awaitScan(repo);
      const { service } = makeService(repo);
      await service.startScan(1, 'manual');
      await done;

      expect(repo.updateBookFolderPath).toHaveBeenCalledWith(10, newPath);
      expect(repo.createBook).not.toHaveBeenCalled();
      expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
    });

    it('leaves the book alone while its key still exists on disk', async () => {
      const newPath = '/library/Author/New Name.epub';
      const repo = staleKeyRepo('/library/Author/Old Name.epub', newPath, perFileSettings);
      mockFindLooseCandidates.mockResolvedValue({
        candidates: [makeCandidate(newPath, [makeFileStat({ absolutePath: newPath, relPath: 'Author/New Name.epub', ino: 5001n })])],
        skippedDirs: new Set(),
        unchangedDirs: new Set(),
        dirMtimes: new Map(),
      });
      mockStat.mockResolvedValue({ isFile: () => true } as any);

      const done = awaitScan(repo);
      const { service } = makeService(repo);
      await service.startScan(1, 'manual');
      await done;

      expect(repo.updateBookFolderPath).not.toHaveBeenCalled();
      expect(repo.createBook).toHaveBeenCalledWith(expect.objectContaining({ folderPath: newPath }));
    });
  });

  it('gracefully skips a file that disappears during fingerprinting (ENOENT) — scan still completes', async () => {
    const fileStat = makeFileStat({ ino: 7777n }); // different ino so inode match fails
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockFingerprint.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.createBookFile).not.toHaveBeenCalled();
    expect(repo.completeScanJob).toHaveBeenCalled();
    expect(repo.failScanJob).not.toHaveBeenCalled();
  });

  it('updates path when hash matches a known file from a different filesystem (cross-fs move)', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/moved.epub', relPath: 'moved.epub', ino: 8888n });
    const existingFile = makeBookFile({ absolutePath: '/old-library/book.epub', ino: 1111n, fileHash: 'fixed-hash' });

    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([existingFile]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
      findBookFileByHash: vi.fn().mockResolvedValue(existingFile),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockFingerprint.mockResolvedValue('fixed-hash');
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFile).toHaveBeenCalledWith(existingFile.id, expect.objectContaining({ absolutePath: '/library/moved.epub' }));
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });
});

// ── Format priority ───────────────────────────────────────────────────────────

describe('format priority', () => {
  it('assigns primary file id to the highest-priority format when multiple content files exist', async () => {
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub' });
    const mobi = makeFileStat({ absolutePath: '/library/Book/book.mobi', relPath: 'Book/book.mobi' });
    const candidate = makeCandidate('/library/Book', [epub, mobi]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    repo.createBookFile
      .mockResolvedValueOnce(makeBookFile({ id: 11, absolutePath: epub.absolutePath, format: 'epub', role: 'content' }))
      .mockResolvedValueOnce(makeBookFile({ id: 12, absolutePath: mobi.absolutePath, format: 'mobi', role: 'content' }));
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // epub comes before mobi in DEFAULT_FORMAT_PRIORITY
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(expect.any(Number), 11);
  });

  it('prefers a detected read-aloud EPUB over a plain EPUB on a full rescan', async () => {
    const plain = makeFileStat({ absolutePath: '/library/Book/plain.epub', relPath: 'Book/plain.epub', ino: 11n });
    const readAlong = makeFileStat({ absolutePath: '/library/Book/read-along.epub', relPath: 'Book/read-along.epub', ino: 12n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [plain, readAlong])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        {
          id: 1,
          status: 'present',
          folderPath: '/library/Book',
          primaryFileId: 11,
        },
      ]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([
        makeBookFile({
          id: 11,
          absolutePath: plain.absolutePath,
          relPath: plain.relPath,
          ino: plain.ino,
          mediaOverlayAvailable: false,
          mediaOverlayCheckedAt: new Date('2024-01-01'),
        }),
        makeBookFile({
          id: 12,
          absolutePath: readAlong.absolutePath,
          relPath: readAlong.relPath,
          ino: readAlong.ino,
          sortOrder: 1,
          mediaOverlayAvailable: true,
          mediaOverlayCheckedAt: new Date('2024-01-01'),
        }),
      ]),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(1, 12);
  });

  it('keeps the current primary when another file of the same format is listed first', async () => {
    const merged = makeFileStat({ absolutePath: '/library/Book/a-merged-copy.epub', relPath: 'Book/a-merged-copy.epub', ino: 21n });
    const current = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 22n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [merged, current])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 1, status: 'present', folderPath: '/library/Book', primaryFileId: 22 }]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 21, absolutePath: merged.absolutePath, relPath: merged.relPath, ino: merged.ino }),
          makeBookFile({ id: 22, absolutePath: current.absolutePath, relPath: current.relPath, ino: current.ino, sortOrder: 1 }),
        ]),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(1, 22);
  });
});

// ── allowedFormats filtering ──────────────────────────────────────────────────

describe('allowedFormats filtering', () => {
  it('excludes primary files whose format is not in allowedFormats', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: ['epub'],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });

    // findBookCandidates returns both, but the service filters before processing
    mockFindCandidates.mockResolvedValue({
      candidates: [
        makeCandidate('/library/Book', [
          makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub' }),
          makeFileStat({ absolutePath: '/library/Book/book.cbz', relPath: 'Book/book.cbz' }),
        ]),
      ],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    const createdPaths = repo.createBookFile.mock.calls.map((c: any) => c[0].absolutePath);
    expect(createdPaths.some((p: string) => p.endsWith('.cbz'))).toBe(false);
  });
});

// ── Audio multi-file handling ─────────────────────────────────────────────────

describe('audio multi-file audiobook', () => {
  it('calls extractAndSave on the winner (first natural-sorted) audio file only', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/chapter-01.mp3', relPath: 'Book/chapter-01.mp3' });
    const file2 = makeFileStat({ absolutePath: '/library/Book/chapter-02.mp3', relPath: 'Book/chapter-02.mp3', ino: 1002n });
    const candidate = makeCandidate('/library/Book', [file1, file2]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Book/chapter-01.mp3', 'mp3');
  });

  it('calls measureAudioFile for ALL new audio files including the winner', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/chapter-01.mp3', relPath: 'Book/chapter-01.mp3' });
    const file2 = makeFileStat({ absolutePath: '/library/Book/chapter-02.mp3', relPath: 'Book/chapter-02.mp3', ino: 1002n });
    const file3 = makeFileStat({ absolutePath: '/library/Book/chapter-03.mp3', relPath: 'Book/chapter-03.mp3', ino: 1003n });
    const candidate = makeCandidate('/library/Book', [file1, file2, file3]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // All 3 files including the first (winner) must get per-file duration so
    // aggregateAudioDuration can sum them all correctly.
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledTimes(3);
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), '/library/Book/chapter-01.mp3');
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), '/library/Book/chapter-02.mp3');
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), '/library/Book/chapter-03.mp3');
  });

  it('calls aggregateAudioDuration after processing audio files', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/chapter-01.mp3', relPath: 'Book/chapter-01.mp3' });
    const file2 = makeFileStat({ absolutePath: '/library/Book/chapter-02.mp3', relPath: 'Book/chapter-02.mp3', ino: 1002n });
    const candidate = makeCandidate('/library/Book', [file1, file2]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('calls measureAudioFile once and aggregates for a single-file m4b', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b' });
    const candidate = makeCandidate('/library/Book', [file1]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Book/book.m4b', 'm4b');
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledTimes(1);
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), '/library/Book/book.m4b');
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('merges chapters across every audio file of a multi-file audiobook, in playback order', async () => {
    const file2 = makeFileStat({ absolutePath: '/library/Book/Book - 02.m4b', relPath: 'Book/Book - 02.m4b', format: 'm4b', role: 'content' });
    const file10 = makeFileStat({
      absolutePath: '/library/Book/Book - 10.m4b',
      relPath: 'Book/Book - 10.m4b',
      ino: 1010n,
      format: 'm4b',
      role: 'content',
    });
    const file1 = makeFileStat({
      absolutePath: '/library/Book/Book - 01.m4b',
      relPath: 'Book/Book - 01.m4b',
      ino: 1001n,
      format: 'm4b',
      role: 'content',
    });
    const candidate = makeCandidate('/library/Book', [file2, file10, file1]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // Natural order, not lexicographic: file 10 plays after file 2, so its chapters offset last.
    expect(mockMetadata.extractMergedAudioChapters).toHaveBeenCalledWith(
      expect.any(Number),
      ['/library/Book/Book - 01.m4b', '/library/Book/Book - 02.m4b', '/library/Book/Book - 10.m4b'],
      { filesChanged: true, probes: expect.any(Map) },
    );
  });

  it('hands the chapter merge what each duration probe read, so no file is probed twice', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/01.mp3', relPath: 'Book/01.mp3', format: 'mp3', role: 'content' });
    const file2 = makeFileStat({ absolutePath: '/library/Book/02.mp3', relPath: 'Book/02.mp3', ino: 1002n, format: 'mp3', role: 'content' });
    const unreadable = makeFileStat({ absolutePath: '/library/Book/03.mp3', relPath: 'Book/03.mp3', ino: 1003n, format: 'mp3', role: 'content' });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [file1, file2, unreadable])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const probeFor = (absolutePath: string) => ({ durationSeconds: 60, durationMs: 60_000, chapters: [{ title: absolutePath, startMs: 0 }] });
    mockMetadata.measureAudioFile.mockImplementation((_bookId: number, absolutePath: string) =>
      Promise.resolve(absolutePath === unreadable.absolutePath ? null : probeFor(absolutePath)),
    );

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    const [, , options] = mockMetadata.extractMergedAudioChapters.mock.calls[0]!;
    expect(options.probes).toEqual(
      new Map([
        [file1.absolutePath, probeFor(file1.absolutePath)],
        [file2.absolutePath, probeFor(file2.absolutePath)],
      ]),
    );
  });

  it('merges chapters for a multi-file audiobook whose files are the leading metadata source', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/01.mp3', relPath: 'Book/01.mp3', format: 'mp3', role: 'content' });
    const file2 = makeFileStat({ absolutePath: '/library/Book/02.mp3', relPath: 'Book/02.mp3', ino: 1002n, format: 'mp3', role: 'content' });
    const candidate = makeCandidate('/library/Book', [file1, file2]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['embedded', 'opfFile'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // Shared extraction reads only the winner, so the merge has to run for this path too.
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), '/library/Book/01.mp3', 'mp3');
    expect(mockMetadata.extractMergedAudioChapters).toHaveBeenCalledWith(expect.any(Number), ['/library/Book/01.mp3', '/library/Book/02.mp3'], {
      filesChanged: true,
      probes: expect.any(Map),
    });
  });

  it('still checks chapters for an unchanged multi-file audiobook, so older scans get repaired', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/01.m4b', relPath: 'Book/01.m4b', ino: 9001n, format: 'm4b', role: 'content' });
    const file2 = makeFileStat({ absolutePath: '/library/Book/02.m4b', relPath: 'Book/02.m4b', ino: 9002n, format: 'm4b', role: 'content' });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 10, bookId: 1, absolutePath: file1.absolutePath, ino: file1.ino }),
          makeBookFile({ id: 11, bookId: 1, absolutePath: file2.absolutePath, ino: file2.ino }),
        ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [file1, file2])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
    expect(mockMetadata.extractMergedAudioChapters).toHaveBeenCalledWith(expect.any(Number), ['/library/Book/01.m4b', '/library/Book/02.m4b'], {
      filesChanged: false,
      probes: expect.any(Map),
    });
  });

  describe('stored track order', () => {
    const tracks = [
      makeFileStat({ absolutePath: '/library/Book/Part 01.mp3', relPath: 'Book/Part 01.mp3', ino: 1001n }),
      makeFileStat({ absolutePath: '/library/Book/Part 02.mp3', relPath: 'Book/Part 02.mp3', ino: 1002n }),
    ];

    async function scan(repo: ReturnType<typeof makeRepo>, files: FileStat[]) {
      mockFindCandidates.mockResolvedValue({
        candidates: [makeCandidate('/library/Book', files)],
        skippedDirs: new Set(),
        unchangedDirs: new Set(),
        dirMtimes: new Map(),
      });
      const done = awaitScan(repo);
      const { service } = makeService(repo);
      await service.startScan(1, 'manual');
      await done;
    }

    it('realigns the stored track order once every file of the book is registered', async () => {
      const repo = makeRepo();

      await scan(repo, tracks);

      expect(repo.realignAudioTrackOrder).toHaveBeenCalledTimes(1);
      expect(repo.realignAudioTrackOrder).toHaveBeenCalledWith(1);
      // Numbering written by another scan in the meantime is only seen after this one is done writing.
      const realignedAt = repo.realignAudioTrackOrder.mock.invocationCallOrder[0]!;
      expect(Math.max(...repo.createBookFile.mock.invocationCallOrder)).toBeLessThan(realignedAt);
      expect(realignedAt).toBeLessThan(repo.updateBookPrimaryFile.mock.invocationCallOrder[0]!);
    });

    it('realigns after a rescan that renumbered existing tracks, without disturbing the bookmark remap', async () => {
      const repo = makeRepo({
        findBooksByLibraryFolder: vi
          .fn()
          .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
        findBookFilesByLibraryFolder: vi.fn().mockResolvedValue(
          tracks.map((track, index) =>
            makeBookFile({
              id: 11 + index,
              bookId: 1,
              absolutePath: track.absolutePath,
              relPath: track.relPath,
              ino: track.ino,
              format: 'mp3',
              sortOrder: 1 - index,
              durationSeconds: 60,
            }),
          ),
        ),
        findBookFileFormats: vi.fn().mockResolvedValue([
          { id: 11, format: 'mp3' },
          { id: 12, format: 'mp3' },
        ]),
      });

      await scan(repo, tracks);

      expect(repo.updateBookFile).toHaveBeenCalledWith(11, { sortOrder: 0 });
      expect(repo.updateBookFile).toHaveBeenCalledWith(12, { sortOrder: 1 });
      expect(repo.realignAudioTrackOrder).toHaveBeenCalledWith(1);
      expect(repo.remapAudioPositions).toHaveBeenCalledTimes(1);
    });

    it('leaves a book alone when the scan did not renumber any of its tracks', async () => {
      const repo = makeRepo({
        findBooksByLibraryFolder: vi
          .fn()
          .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
        findBookFilesByLibraryFolder: vi.fn().mockResolvedValue(
          tracks.map((track, index) =>
            makeBookFile({
              id: 11 + index,
              bookId: 1,
              absolutePath: track.absolutePath,
              relPath: track.relPath,
              ino: track.ino,
              format: 'mp3',
              sortOrder: index,
              durationSeconds: 60,
            }),
          ),
        ),
      });

      await scan(repo, tracks);

      expect(repo.updateBookFile).not.toHaveBeenCalled();
      expect(repo.realignAudioTrackOrder).not.toHaveBeenCalled();
    });

    it('leaves the order of a book without audio alone', async () => {
      const repo = makeRepo();

      await scan(repo, [makeFileStat(), makeFileStat({ absolutePath: '/library/Book/book.pdf', relPath: 'Book/book.pdf', ino: 1003n })]);

      expect(repo.realignAudioTrackOrder).not.toHaveBeenCalled();
    });

    it('logs how many tracks it renumbered', async () => {
      const repo = makeRepo({ realignAudioTrackOrder: vi.fn().mockResolvedValue(2) });

      await scan(repo, tracks);

      expect(Logger.prototype.log).toHaveBeenCalledWith(
        expect.stringMatching(/^\[scanner\.realign_track_order\] \[end\] bookId=1 durationMs=\d+ renumbered=2 - /),
      );
    });

    it('still finishes the scan when the realignment fails', async () => {
      const repo = makeRepo({ realignAudioTrackOrder: vi.fn().mockRejectedValue(new Error('deadlock detected')) });

      await scan(repo, tracks);

      expect(repo.updateBookPrimaryFile).toHaveBeenCalled();
      expect(repo.completeScanJob).toHaveBeenCalled();
      expect(repo.failScanJob).not.toHaveBeenCalled();
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringMatching(/^\[scanner\.realign_track_order\] \[fail\] bookId=1 durationMs=\d+ errorClass=Error error="deadlock detected" - /),
      );
    });

    it('realigns after a targeted scan of a book folder, the scan the watcher runs for each new file', async () => {
      mockBuildSingleCandidate.mockResolvedValue(makeCandidate('/library/Book', tracks));
      const repo = makeRepo();
      const { service } = makeService(repo);

      await (service as any).scanBookFolder('/library/Book/Part 02.mp3', 1);

      expect(repo.realignAudioTrackOrder).toHaveBeenCalledWith(1);
    });
  });

  describe('disc folders reordered by a rescan', () => {
    // Stored under the old file-name order, which interleaved the discs.
    const tracks = [
      { id: 20, path: '/library/Book/CD 1/01.mp3', ino: 9101n, oldOrder: 0, duration: 100 },
      { id: 21, path: '/library/Book/CD 2/01.mp3', ino: 9102n, oldOrder: 1, duration: 200 },
      { id: 22, path: '/library/Book/CD 1/02.mp3', ino: 9103n, oldOrder: 2, duration: 300 },
      { id: 23, path: '/library/Book/CD 2/02.mp3', ino: 9104n, oldOrder: 3, duration: 400 },
    ];
    const pathOrder = ['/library/Book/CD 1/01.mp3', '/library/Book/CD 1/02.mp3', '/library/Book/CD 2/01.mp3', '/library/Book/CD 2/02.mp3'];

    function stat(track: (typeof tracks)[number]) {
      return makeFileStat({
        absolutePath: track.path,
        relPath: track.path.slice('/library/'.length),
        ino: track.ino,
        format: 'mp3',
        role: 'content',
      });
    }

    function reorderRepo(overrides: Record<string, unknown> = {}) {
      return makeRepo({
        findBooksByLibraryFolder: vi
          .fn()
          .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
        findBookFilesByLibraryFolder: vi.fn().mockResolvedValue(
          tracks.map((track) =>
            makeBookFile({
              id: track.id,
              bookId: 1,
              absolutePath: track.path,
              relPath: track.path.slice('/library/'.length),
              ino: track.ino,
              format: 'mp3',
              sortOrder: track.oldOrder,
              durationSeconds: track.duration,
            }),
          ),
        ),
        findBookFileFormats: vi.fn().mockResolvedValue(tracks.map((track) => ({ id: track.id, format: 'mp3' }))),
        ...overrides,
      });
    }

    async function scan(repo: ReturnType<typeof makeRepo>, files = pathOrder.map((path) => stat(tracks.find((track) => track.path === path)!))) {
      mockFindCandidates.mockResolvedValue({
        candidates: [makeCandidate('/library/Book', files)],
        skippedDirs: new Set(),
        unchangedDirs: new Set(),
        dirMtimes: new Map(),
      });
      const done = awaitScan(repo);
      const { service } = makeService(repo);
      await service.startScan(1, 'manual');
      await done;
    }

    it('moves bookmarks to the same moment of the same track and rebuilds chapters in disc order', async () => {
      const repo = reorderRepo();
      await scan(repo);

      expect(repo.remapAudioPositions).toHaveBeenCalledTimes(1);
      const [bookId, remap, percentageAt] = repo.remapAudioPositions.mock.calls[0] as [
        number,
        (seconds: number) => number | null,
        (fileId: number, offset: number) => number | null,
      ];
      expect(bookId).toBe(1);
      // 350 s was 50 s into CD 1/02, which followed CD 1/01 and CD 2/01; it now follows CD 1/01 only.
      expect(remap(350)).toBe(150);
      // 120 s was 20 s into CD 2/01, which now follows both CD 1 tracks.
      expect(remap(120)).toBe(420);
      expect(percentageAt(21, 20)).toBe(42);
      expect(mockMetadata.extractMergedAudioChapters).toHaveBeenCalledWith(1, pathOrder, { filesChanged: true, probes: expect.any(Map) });
    });

    it('leaves positions alone when the order did not change', async () => {
      const repo = reorderRepo({
        findBookFilesByLibraryFolder: vi.fn().mockResolvedValue(
          pathOrder.map((path, index) => {
            const track = tracks.find((candidate) => candidate.path === path)!;
            return makeBookFile({
              id: track.id,
              bookId: 1,
              absolutePath: path,
              relPath: path.slice('/library/'.length),
              ino: track.ino,
              format: 'mp3',
              sortOrder: index,
            });
          }),
        ),
      });
      await scan(repo);

      expect(repo.remapAudioPositions).not.toHaveBeenCalled();
      expect(mockMetadata.extractMergedAudioChapters).toHaveBeenCalledWith(1, pathOrder, { filesChanged: false, probes: expect.any(Map) });
    });

    it('leaves positions alone when a track is new, because they cannot be placed', async () => {
      const repo = reorderRepo();
      const added = makeFileStat({
        absolutePath: '/library/Book/CD 1/03.mp3',
        relPath: 'Book/CD 1/03.mp3',
        ino: 9105n,
        format: 'mp3',
        role: 'content',
      });
      await scan(repo, [
        ...pathOrder.slice(0, 2).map((path) => stat(tracks.find((track) => track.path === path)!)),
        added,
        ...pathOrder.slice(2).map((path) => stat(tracks.find((track) => track.path === path)!)),
      ]);

      expect(repo.findBookFileFormats).not.toHaveBeenCalled();
      expect(repo.remapAudioPositions).not.toHaveBeenCalled();
    });

    it('leaves positions alone when a stored track is no longer in the folder, but still rebuilds chapters', async () => {
      const repo = reorderRepo({
        findBookFileFormats: vi.fn().mockResolvedValue([...tracks.map((track) => ({ id: track.id, format: 'mp3' })), { id: 29, format: 'mp3' }]),
      });
      await scan(repo);

      expect(repo.remapAudioPositions).not.toHaveBeenCalled();
      expect(mockMetadata.extractMergedAudioChapters).toHaveBeenCalledWith(1, pathOrder, { filesChanged: true, probes: expect.any(Map) });
    });

    it('still rebuilds chapters when remapping positions fails', async () => {
      const repo = reorderRepo({ remapAudioPositions: vi.fn().mockRejectedValue(new Error('deadlock detected')) });
      await scan(repo);

      expect(mockMetadata.extractMergedAudioChapters).toHaveBeenCalledWith(1, pathOrder, { filesChanged: true, probes: expect.any(Map) });
    });
  });

  it('leaves non-content audio files out of the merged chapter list', async () => {
    const content = makeFileStat({ absolutePath: '/library/Book/01.m4b', relPath: 'Book/01.m4b', format: 'm4b', role: 'content' });
    const other = makeFileStat({
      absolutePath: '/library/Book/sample.mp3',
      relPath: 'Book/sample.mp3',
      ino: 1002n,
      format: 'mp3',
      role: 'metadata',
    });
    const candidate = makeCandidate('/library/Book', [content, other]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractMergedAudioChapters).not.toHaveBeenCalled();
  });

  it('does not merge chapters for a single-file audiobook', async () => {
    const candidate = makeCandidate('/library/Book', [makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b' })]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractMergedAudioChapters).not.toHaveBeenCalled();
  });

  it('does not merge chapters for books without audio files', async () => {
    const epub1 = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', format: 'epub', role: 'content' });
    const epub2 = makeFileStat({
      absolutePath: '/library/Book/book.pdf',
      relPath: 'Book/book.pdf',
      ino: 1002n,
      format: 'pdf',
      role: 'content',
    });
    const candidate = makeCandidate('/library/Book', [epub1, epub2]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractMergedAudioChapters).not.toHaveBeenCalled();
  });

  it('completes the scan when merging chapters fails', async () => {
    const file1 = makeFileStat({ absolutePath: '/library/Book/01.m4b', relPath: 'Book/01.m4b', format: 'm4b', role: 'content' });
    const file2 = makeFileStat({ absolutePath: '/library/Book/02.m4b', relPath: 'Book/02.m4b', ino: 1002n, format: 'm4b', role: 'content' });
    const candidate = makeCandidate('/library/Book', [file1, file2]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    mockMetadata.extractMergedAudioChapters.mockRejectedValueOnce(new Error('ffprobe missing'));

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.completeScanJob).toHaveBeenCalled();
    expect(repo.failScanJob).not.toHaveBeenCalled();
  });

  it('does not call aggregateAudioDuration for epub books', async () => {
    const candidate = makeCandidate('/library/Author/Book', [makeFileStat()]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.aggregateAudioDuration).not.toHaveBeenCalled();
  });

  it('uses epub metadata (not audio) when a book has both epub and mp3 files', async () => {
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 2001n });
    const mp3a = makeFileStat({ absolutePath: '/library/Book/book/01.mp3', relPath: 'Book/book/01.mp3', ino: 2002n });
    const mp3b = makeFileStat({ absolutePath: '/library/Book/book/02.mp3', relPath: 'Book/book/02.mp3', ino: 2003n });
    const candidate = makeCandidate('/library/Book', [epub, mp3a, mp3b]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // epub extractAndSave called once, audio extractAndSave NOT called
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), epub.absolutePath, 'epub');
  });

  it('extracts duration from ALL new audio files when ebook is the winner', async () => {
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 2001n });
    const mp3a = makeFileStat({ absolutePath: '/library/Book/book/01.mp3', relPath: 'Book/book/01.mp3', ino: 2002n });
    const mp3b = makeFileStat({ absolutePath: '/library/Book/book/02.mp3', relPath: 'Book/book/02.mp3', ino: 2003n });
    const candidate = makeCandidate('/library/Book', [epub, mp3a, mp3b]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.measureAudioFile).toHaveBeenCalledTimes(2);
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), mp3a.absolutePath);
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), mp3b.absolutePath);
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('falls back to audio metadata when no non-audio metadata format is in the candidate', async () => {
    const mp3a = makeFileStat({ absolutePath: '/library/Book/01.mp3', relPath: 'Book/01.mp3' });
    const mp3b = makeFileStat({ absolutePath: '/library/Book/02.mp3', relPath: 'Book/02.mp3', ino: 1002n });
    const candidate = makeCandidate('/library/Book', [mp3a, mp3b]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), mp3a.absolutePath, 'mp3');
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), mp3a.absolutePath);
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), mp3b.absolutePath);
  });
});

// -- Multi-format metadata source routing --------------------------------------
//
// These tests verify metadata source routing:
//   - Embedded text metadata comes from the winner content format when embedded is
//     the active source.
//   - Audio-specific fields (chapters, narrators, duration) always come from audio
//     via extractAudioChaptersAndNarrators when audio is present and not the winner.
//   - Non-winning content formats do not contribute embedded metadata.

describe('multi-format metadata source routing', () => {
  it('m4b primary + epub secondary: extracts metadata from m4b only, not epub', async () => {
    // formatPriority has m4b before epub — m4b wins.
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: ['m4b', 'epub', 'pdf'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 3001n });
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 3002n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [m4b, epub])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath, 'm4b');
    // epub must not contribute metadata since audio owns everything
    expect(mockMetadata.extractAudioChaptersAndNarrators).not.toHaveBeenCalled();
  });

  it('m4b primary + epub secondary: per-file duration and aggregate run for m4b', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: ['m4b', 'epub', 'pdf'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 3001n });
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 3002n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [m4b, epub])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath);
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('epub primary + m4b secondary: epub owns text/cover, m4b provides chapters/narrators', async () => {
    // Default formatPriority has epub before m4b — epub wins.
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 4001n });
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 4002n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [epub, m4b])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // epub wins — full metadata from epub
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), epub.absolutePath, 'epub');
    // audio-specific fields from m4b
    expect(mockMetadata.extractAudioChaptersAndNarrators).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAudioChaptersAndNarrators).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath, 'm4b');
    // per-file duration + aggregate
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath);
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('epub primary + multi-track m4b: chapters/narrators from first m4b, duration from all m4b files', async () => {
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 5001n });
    const m4b1 = makeFileStat({ absolutePath: '/library/Book/disc-1.m4b', relPath: 'Book/disc-1.m4b', ino: 5002n });
    const m4b2 = makeFileStat({ absolutePath: '/library/Book/disc-2.m4b', relPath: 'Book/disc-2.m4b', ino: 5003n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [epub, m4b1, m4b2])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // epub wins — full metadata from epub only
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), epub.absolutePath, 'epub');
    // chapters/narrators from the first m4b (natural sort: disc-1 before disc-2)
    expect(mockMetadata.extractAudioChaptersAndNarrators).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAudioChaptersAndNarrators).toHaveBeenCalledWith(expect.any(Number), m4b1.absolutePath, 'm4b');
    // per-file duration for both m4b files
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledTimes(2);
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), m4b1.absolutePath);
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), m4b2.absolutePath);
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('epub + pdf + mobi all new: only epub metadata extracted, pdf and mobi are ignored', async () => {
    // epub comes first in DEFAULT_FORMAT_PRIORITY
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 6001n });
    const pdf = makeFileStat({ absolutePath: '/library/Book/book.pdf', relPath: 'Book/book.pdf', ino: 6002n });
    const mobi = makeFileStat({ absolutePath: '/library/Book/book.mobi', relPath: 'Book/book.mobi', ino: 6003n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [epub, pdf, mobi])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), epub.absolutePath, 'epub');
  });

  it('m4b wins + epub also present: epub never triggers extractAndSave', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: ['m4b', 'epub', 'pdf'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
    });
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 7001n });
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 7002n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [m4b, epub])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    const epubCall = mockMetadata.extractAndSave.mock.calls.find(([, path]) => path === epub.absolutePath);
    expect(epubCall).toBeUndefined();
  });
});

// ── Incremental scan — no re-extraction when source file is unchanged ─────────
//
// Metadata extraction should only fire when the relevant source file is new or
// reassigned, not merely because some other file in the same book changed.

describe('incremental scan — no re-extraction on unchanged winner', () => {
  it('does not call extractAndSave when winner m4b was already scanned and a new epub is added', async () => {
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 8001n });
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 8002n });

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: ['m4b', 'epub', 'pdf'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
      // m4b already exists in DB — not new; epub is genuinely new
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ id: 10, bookId: 1, absolutePath: m4b.absolutePath, ino: m4b.ino })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [m4b, epub])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // m4b is winner but not new — no metadata extraction
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
    // epub is not audio — no audio extraction either
    expect(mockMetadata.extractAudioChaptersAndNarrators).not.toHaveBeenCalled();
    expect(mockMetadata.measureAudioFile).not.toHaveBeenCalled();
    expect(mockMetadata.aggregateAudioDuration).not.toHaveBeenCalled();
  });

  it('extracts chapters/narrators/duration from new m4b even when winner epub was already scanned', async () => {
    const epub = makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub', ino: 9001n });
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 9002n });

    const repo = makeRepo({
      // epub already exists in DB — not new; m4b is genuinely new
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ id: 10, bookId: 1, absolutePath: epub.absolutePath, ino: epub.ino })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [epub, m4b])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // epub is winner but not new — no extractAndSave
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
    // m4b is new audio and winner is not audio — extract audio-specific fields
    expect(mockMetadata.extractAudioChaptersAndNarrators).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath, 'm4b');
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(expect.any(Number), m4b.absolutePath);
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('does not call aggregateAudioDuration when existing audio book has no new files', async () => {
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 10001n });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile({ id: 10, bookId: 1, absolutePath: m4b.absolutePath, ino: m4b.ino })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [m4b])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
    expect(mockMetadata.aggregateAudioDuration).not.toHaveBeenCalled();
  });

  it('repairs a missing duration when an otherwise unchanged audio candidate is processed', async () => {
    const m4b = makeFileStat({ absolutePath: '/library/Book/book.m4b', relPath: 'Book/book.m4b', ino: 10001n });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ id: 10, bookId: 1, absolutePath: m4b.absolutePath, ino: m4b.ino, format: 'm4b', durationSeconds: null })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Book', [m4b])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.measureAudioFile).toHaveBeenCalledOnce();
    expect(mockMetadata.measureAudioFile).toHaveBeenCalledWith(1, m4b.absolutePath);
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(1);
  });

  it('repairs every missing track duration when an incremental scan skips an unchanged audiobook directory', async () => {
    const files = Array.from({ length: 16 }, (_, index) =>
      makeBookFile({
        id: index + 10,
        bookId: 1,
        absolutePath: `/library/Book/chapter-${String(index + 1).padStart(2, '0')}.mp3`,
        relPath: `Book/chapter-${String(index + 1).padStart(2, '0')}.mp3`,
        ino: BigInt(10001 + index),
        format: 'mp3',
        durationSeconds: null,
      }),
    );
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue(files),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [],
      skippedDirs: new Set(),
      unchangedDirs: new Set(['/library/Book']),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAudioFileDuration).toHaveBeenCalledTimes(16);
    for (const file of files) {
      expect(mockMetadata.extractAudioFileDuration).toHaveBeenCalledWith(1, file.absolutePath);
    }
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledOnce();
    expect(mockMetadata.aggregateAudioDuration).toHaveBeenCalledWith(1);
  });
});

describe('unchecked read-along EPUBs in unchanged folders', () => {
  const READ_ALONG = '/library/Author/Book/readaloud.epub';
  const MEASURED = {
    mediaOverlayAvailable: true,
    mediaOverlayDurationSeconds: 21103.35,
    mediaOverlayCheckedAt: new Date('2026-10-01T00:00:00.000Z'),
  };

  async function scanUnchangedFolder(files: ReturnType<typeof makeBookFile>[], repoOverrides: Record<string, unknown> = {}) {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue(files),
      ...repoOverrides,
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [],
      skippedDirs: new Set(),
      unchangedDirs: new Set(['/library/Author/Book']),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;
    return repo;
  }

  function readAlongFile(overrides: Record<string, unknown> = {}) {
    return makeBookFile({
      id: 7,
      absolutePath: READ_ALONG,
      relPath: 'Author/Book/readaloud.epub',
      durationSeconds: null,
      mediaOverlayAvailable: true,
      mediaOverlayDurationSeconds: null,
      mediaOverlayCheckedAt: null,
      ...overrides,
    });
  }

  it('measures a read-along EPUB whose check was cleared, even though the incremental scan skips its folder', async () => {
    mockInspectMediaOverlayFields.mockResolvedValueOnce(MEASURED);

    const repo = await scanUnchangedFolder([readAlongFile()]);

    expect(mockInspectMediaOverlayFields).toHaveBeenCalledOnce();
    expect(mockInspectMediaOverlayFields).toHaveBeenCalledWith(READ_ALONG, 'epub', expect.any(Function));
    expect(repo.updateBookFile).toHaveBeenCalledWith(7, MEASURED);
    expect(repo.completeScanJob).toHaveBeenCalled();
  });

  it('leaves checked read-along EPUBs, never-checked plain EPUBs and other formats unopened', async () => {
    await scanUnchangedFolder([
      readAlongFile({ mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') }),
      makeBookFile({ id: 8, absolutePath: '/library/Author/Book/plain.epub', mediaOverlayAvailable: false, mediaOverlayCheckedAt: null }),
      makeBookFile({ id: 9, absolutePath: '/library/Author/Book/book.m4b', format: 'm4b', mediaOverlayAvailable: true, mediaOverlayCheckedAt: null }),
    ]);

    expect(mockInspectMediaOverlayFields).not.toHaveBeenCalled();
  });

  it('leaves a read-along EPUB outside the unchanged folders to the regular scan', async () => {
    await scanUnchangedFolder([readAlongFile({ bookId: 2, absolutePath: '/library/Other/Book/readaloud.epub' })]);

    expect(mockInspectMediaOverlayFields).not.toHaveBeenCalled();
  });

  it('does not demote a read-along EPUB the repair cannot read', async () => {
    mockInspectMediaOverlayFields.mockResolvedValueOnce({
      mediaOverlayAvailable: false,
      mediaOverlayDurationSeconds: null,
      mediaOverlayCheckedAt: new Date('2026-10-01T00:00:00.000Z'),
    });

    const repo = await scanUnchangedFolder([readAlongFile()]);

    expect(mockInspectMediaOverlayFields).toHaveBeenCalledOnce();
    expect(repo.updateBookFile).not.toHaveBeenCalled();
  });

  it('finishes the scan when storing a repaired capability fails', async () => {
    mockInspectMediaOverlayFields.mockResolvedValueOnce(MEASURED);

    const repo = await scanUnchangedFolder([readAlongFile()], { updateBookFile: vi.fn().mockRejectedValue(new Error('connection reset')) });

    expect(repo.completeScanJob).toHaveBeenCalled();
    expect(repo.failScanJob).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('[scanner.media_overlay_repair] [fail] fileId=7'));
  });
});

describe('missing book restoration', () => {
  it('restores a missing book to present when its folder is found again', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 10, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'missing' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [makeFileStat()])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookStatus).toHaveBeenCalledWith(10, 'present');
    expect(mockGateway.emitBookRestored).toHaveBeenCalledWith({ libraryId: 1, bookIds: [10] });
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('does not call updateBookStatus when existing book is already present', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 10, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [makeFileStat()])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookStatus).not.toHaveBeenCalled();
    expect(mockGateway.emitBookRestored).not.toHaveBeenCalled();
  });
});

describe('cross-library transfer', () => {
  it('creates a destination book when only some tracks moved out of an existing source book', async () => {
    const movedTrack = makeFileStat({
      absolutePath: '/library/Topic/moved.mp3',
      relPath: 'Topic/moved.mp3',
      ino: 4242n,
      format: 'mp3',
    });
    const remainingTrack = makeFileStat({
      absolutePath: '/library/Source/remaining.mp3',
      relPath: 'Source/remaining.mp3',
      ino: 4343n,
      format: 'mp3',
    });
    const oldMovedTrack = makeBookFile({
      id: 500,
      bookId: 42,
      absolutePath: '/library/Source/moved.mp3',
      relPath: 'Source/moved.mp3',
      ino: 4242n,
      format: 'mp3',
    });
    const oldRemainingTrack = makeBookFile({
      id: 501,
      bookId: 42,
      absolutePath: remainingTrack.absolutePath,
      relPath: remainingTrack.relPath,
      ino: remainingTrack.ino,
      format: 'mp3',
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 42, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Source', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([oldMovedTrack, oldRemainingTrack]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([oldMovedTrack, oldRemainingTrack]),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: oldMovedTrack,
        libraryId: 1,
        bookStatus: 'present',
        folderPath: '/library/Source',
        libraryFolderPath: '/library',
      }),
      createBook: vi.fn().mockResolvedValue({
        id: 99,
        libraryId: 1,
        libraryFolderId: 1,
        folderPath: '/library/Topic',
        status: 'processing',
      }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Topic', [movedTrack]), makeCandidate('/library/Source', [remainingTrack])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockImplementation((path) => {
      if (String(path) === oldMovedTrack.absolutePath) {
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      }
      return Promise.resolve({ isFile: () => true, ino: 4343n, size: 1024, mtime: new Date('2024-01-01') } as any);
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.moveBookToLibrary).not.toHaveBeenCalled();
    expect(repo.createBook).toHaveBeenCalledWith(expect.objectContaining({ folderPath: '/library/Topic' }));
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      500,
      expect.objectContaining({
        bookId: 99,
        absolutePath: '/library/Topic/moved.mp3',
        relPath: 'Topic/moved.mp3',
      }),
    );
  });

  it('does not transfer a partially moved source book through the hash fallback', async () => {
    const movedTrack = makeFileStat({
      absolutePath: '/library/Topic/moved.mp3',
      relPath: 'Topic/moved.mp3',
      ino: 9999n,
      format: 'mp3',
    });
    const oldMovedTrack = makeBookFile({
      id: 500,
      bookId: 42,
      absolutePath: '/library/Source/moved.mp3',
      relPath: 'Source/moved.mp3',
      ino: 4242n,
      fileHash: 'transfer-hash',
      format: 'mp3',
    });
    const remainingTrack = makeBookFile({
      id: 501,
      bookId: 42,
      absolutePath: '/library/Source/remaining.mp3',
      relPath: 'Source/remaining.mp3',
      ino: 4343n,
      format: 'mp3',
    });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 42, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Source', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([oldMovedTrack, remainingTrack]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([oldMovedTrack, remainingTrack]),
      findBookFileWithContextByHash: vi.fn().mockResolvedValue({
        file: oldMovedTrack,
        libraryId: 1,
        bookStatus: 'present',
        folderPath: '/library/Source',
        libraryFolderPath: '/library',
      }),
      findBookFileByHash: vi.fn().mockResolvedValue(oldMovedTrack),
      createBook: vi.fn().mockResolvedValue({
        id: 99,
        libraryId: 1,
        libraryFolderId: 1,
        folderPath: '/library/Topic',
        status: 'processing',
      }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [
        makeCandidate('/library/Topic', [movedTrack]),
        makeCandidate('/library/Source', [
          makeFileStat({
            absolutePath: remainingTrack.absolutePath,
            relPath: remainingTrack.relPath,
            ino: remainingTrack.ino,
            format: 'mp3',
          }),
        ]),
      ],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockFingerprint.mockResolvedValue('transfer-hash');
    mockStat.mockImplementation((path) => {
      if (String(path) === oldMovedTrack.absolutePath) {
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      }
      return Promise.resolve({ isFile: () => true, ino: 4343n, size: 1024, mtime: new Date('2024-01-01') } as any);
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.moveBookToLibrary).not.toHaveBeenCalled();
    expect(repo.createBook).toHaveBeenCalledWith(expect.objectContaining({ folderPath: '/library/Topic' }));
  });

  it('does not transfer a source book when its old content cannot be checked', async () => {
    const destinationFile = makeFileStat({
      absolutePath: '/dest/Inbox/book.epub',
      relPath: 'Inbox/book.epub',
      ino: 4343n,
    });
    const sourceFile = makeBookFile({
      id: 510,
      bookId: 55,
      libraryFolderId: 10,
      absolutePath: '/source/Book/book.epub',
      relPath: 'Book/book.epub',
      ino: 4343n,
    });
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 22, path: '/dest', libraryId: 2 }]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([sourceFile]),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'present',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/dest/Inbox', [destinationFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(2, 'manual');
    await done;

    expect(repo.moveBookToLibrary).not.toHaveBeenCalled();
  });

  it('transfers a missing source book into the destination library via inode match', async () => {
    const destinationFile = makeFileStat({
      absolutePath: '/dest/Inbox/book.epub',
      relPath: 'Inbox/book.epub',
      ino: 4242n,
    });
    const sourceFile = makeBookFile({
      id: 500,
      bookId: 42,
      libraryFolderId: 10,
      absolutePath: '/source/Book/book.epub',
      relPath: 'Book/book.epub',
      ino: 4242n,
      fileHash: 'transfer-hash',
    });

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 20, path: '/dest', libraryId: 2 }]),
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([sourceFile]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'missing',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 2,
        bookStatus: 'present',
        folderPath: '/dest/Inbox',
        libraryFolderPath: '/source',
      }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/dest/Inbox', [destinationFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service, notificationService } = makeService(repo);
    service.bufferBooksUnavailableNotification(1, [42]);
    await service.startScan(2, 'manual');
    await done;

    expect(repo.moveBookToLibrary).toHaveBeenCalledWith(42, 2, 20, '/dest/Inbox');
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      500,
      expect.objectContaining({
        bookId: 42,
        libraryFolderId: 20,
        absolutePath: '/dest/Inbox/book.epub',
        relPath: 'Inbox/book.epub',
      }),
    );
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(42, 500);
    expect(mockGateway.emitBookTransferred).toHaveBeenCalledWith({ fromLibraryId: 1, toLibraryId: 2, bookIds: [42] });
    (service as any).flushBooksUnavailableNotification(1);
    expect(notificationService.notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: NotificationType.BooksUnavailable }));
  });

  it('transfers a source book when inode matches and the previous path no longer exists', async () => {
    const destinationFile = makeFileStat({
      absolutePath: '/dest/Inbox/book.epub',
      relPath: 'Inbox/book.epub',
      ino: 4343n,
    });
    const sourceFile = makeBookFile({
      id: 510,
      bookId: 55,
      libraryFolderId: 10,
      absolutePath: '/source/Book/book.epub',
      relPath: 'Book/book.epub',
      ino: 4343n,
      fileHash: 'transfer-hash',
    });

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 22, path: '/dest', libraryId: 2 }]),
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([sourceFile]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue(null),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'present',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
      findMissingBookFileWithContextByHash: vi.fn().mockResolvedValue(null),
      findBookFileWithContextByHash: vi.fn().mockResolvedValue(null),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/dest/Inbox', [destinationFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(2, 'manual');
    await done;

    expect(repo.moveBookToLibrary).toHaveBeenCalledWith(55, 2, 22, '/dest/Inbox');
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      510,
      expect.objectContaining({
        bookId: 55,
        libraryFolderId: 22,
        absolutePath: '/dest/Inbox/book.epub',
        relPath: 'Inbox/book.epub',
      }),
    );
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(55, 510);
    expect(mockGateway.emitBookTransferred).toHaveBeenCalledWith({ fromLibraryId: 1, toLibraryId: 2, bookIds: [55] });
  });

  it('transfers a source book when the previous file path is now a directory', async () => {
    const destinationFile = makeFileStat({
      absolutePath: '/dest/Inbox/book.epub',
      relPath: 'Inbox/book.epub',
      ino: 4343n,
    });
    const sourceFile = makeBookFile({
      id: 510,
      bookId: 55,
      libraryFolderId: 10,
      absolutePath: '/source/Book/book.epub',
      relPath: 'Book/book.epub',
      ino: 4343n,
      fileHash: 'transfer-hash',
    });

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 22, path: '/dest', libraryId: 2 }]),
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([sourceFile]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue(null),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'present',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
      findMissingBookFileWithContextByHash: vi.fn().mockResolvedValue(null),
      findBookFileWithContextByHash: vi.fn().mockResolvedValue(null),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/dest/Inbox', [destinationFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockImplementation((path) => {
      if (String(path) === '/source/Book/book.epub') return Promise.resolve({ isFile: () => false, isDirectory: () => true } as any);
      return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(2, 'manual');
    await done;

    expect(repo.moveBookToLibrary).toHaveBeenCalledWith(55, 2, 22, '/dest/Inbox');
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('transfers a missing source book via hash fallback when inode differs', async () => {
    const destinationFile = makeFileStat({
      absolutePath: '/dest/Inbox/book.epub',
      relPath: 'Inbox/book.epub',
      ino: 9999n,
    });
    const sourceFile = makeBookFile({
      id: 600,
      bookId: 77,
      libraryFolderId: 11,
      absolutePath: '/source/Book/book.epub',
      relPath: 'Book/book.epub',
      ino: 2222n,
      fileHash: 'transfer-hash',
    });

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 21, path: '/dest', libraryId: 3 }]),
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([sourceFile]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue(null),
      findMissingBookFileWithContextByHash: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'missing',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue(null),
      findBookFileWithContextByHash: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 3,
        bookStatus: 'present',
        folderPath: '/dest/Inbox',
        libraryFolderPath: '/source',
      }),
      findBookFileByHash: vi.fn().mockResolvedValue(null),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/dest/Inbox', [destinationFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockFingerprint.mockResolvedValue('transfer-hash');
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(3, 'manual');
    await done;

    expect(repo.moveBookToLibrary).toHaveBeenCalledWith(77, 3, 21, '/dest/Inbox');
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      600,
      expect.objectContaining({
        bookId: 77,
        libraryFolderId: 21,
        absolutePath: '/dest/Inbox/book.epub',
      }),
    );
    expect(repo.updateBookPrimaryFile).toHaveBeenCalledWith(77, 600);
    expect(mockGateway.emitBookTransferred).toHaveBeenCalledWith({ fromLibraryId: 1, toLibraryId: 3, bookIds: [77] });
  });

  it('does not emit a transfer event when a racing scan reports no library change', async () => {
    const destinationFile = makeFileStat({
      absolutePath: '/dest/Inbox/book.epub',
      relPath: 'Inbox/book.epub',
      ino: 4242n,
    });
    const sourceFile = makeBookFile({
      id: 500,
      bookId: 42,
      libraryFolderId: 10,
      absolutePath: '/source/Book/book.epub',
      relPath: 'Book/book.epub',
      ino: 4242n,
      fileHash: 'transfer-hash',
    });

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 20, path: '/dest', libraryId: 2 }]),
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([sourceFile]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'missing',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
      moveBookToLibrary: vi.fn().mockResolvedValue({
        id: 42,
        libraryId: 2,
        libraryFolderId: 20,
        folderPath: '/dest/Inbox',
        status: 'present',
        previousLibraryId: 2,
        libraryChanged: false,
      }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/dest/Inbox', [destinationFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(2, 'manual');
    await done;

    expect(repo.moveBookToLibrary).toHaveBeenCalledWith(42, 2, 20, '/dest/Inbox');
    expect(mockGateway.emitBookTransferred).not.toHaveBeenCalled();
  });

  it('does not transfer ownership when destination folder already has a book', async () => {
    const destinationFile = makeFileStat({
      absolutePath: '/dest/Inbox/book.epub',
      relPath: 'Inbox/book.epub',
      ino: 5151n,
    });
    const sourceFile = makeBookFile({
      id: 700,
      bookId: 88,
      libraryFolderId: 12,
      absolutePath: '/source/Book/book.epub',
      relPath: 'Book/book.epub',
      ino: 5151n,
      fileHash: 'transfer-hash',
    });
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 30, path: '/dest', libraryId: 4 }]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 9, libraryId: 4, libraryFolderId: 30, folderPath: '/dest/Inbox', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'missing',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'missing',
        folderPath: '/source/Book',
        libraryFolderPath: '/source',
      }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/dest/Inbox', [destinationFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(4, 'manual');
    await done;

    expect(repo.moveBookToLibrary).not.toHaveBeenCalled();
    expect(repo.createBook).not.toHaveBeenCalled();
  });
});

// ── A reused inode ──────────────────────────────────────────────────────────
// Linux gives a deleted file's inode to the next file created, so an inode match alone proves no move.

describe('a new file that only reuses a deleted inode', () => {
  const deletedPath = '/library/Author/Deleted/deleted.epub';
  const addedPath = '/library/Author/Added/added.epub';
  const added = (overrides: Partial<FileStat> = {}) =>
    makeFileStat({ absolutePath: addedPath, relPath: 'Author/Added/added.epub', ino: 5151n, sizeBytes: 2048, ...overrides });
  const deleted = () =>
    makeBookFile({ id: 21, bookId: 10, absolutePath: deletedPath, relPath: 'Author/Deleted/deleted.epub', ino: 5151n, fileHash: 'deleted-content' });
  const recordedElsewhere = (libraryId: number) => ({
    file: deleted(),
    libraryId,
    bookStatus: 'missing',
    folderPath: '/library/Author/Deleted',
    libraryFolderPath: '/library',
  });
  const book = (id: number, folderPath: string) => ({ id, libraryId: 1, libraryFolderId: 1, folderPath, status: 'present' });

  const scan = async (repo: ReturnType<typeof makeRepo>, candidate: BookCandidate) => {
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    mockFingerprint.mockResolvedValue('added-content');
    mockStat.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }));
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;
    expect(repo.failScanJob).not.toHaveBeenCalled();
  };

  it("does not move another library's book here", async () => {
    const repo = makeRepo({
      findBookFilesByBookId: vi.fn().mockResolvedValue([deleted()]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue(recordedElsewhere(2)),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue(recordedElsewhere(2)),
    });

    await scan(repo, makeCandidate('/library/Author/Added', [added()]));

    expect(repo.moveBookToLibrary).not.toHaveBeenCalled();
    expect(repo.createBook).toHaveBeenCalled();
  });

  it('does not hand the deleted book of this library to the new folder', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([book(10, '/library/Author/Deleted')]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([deleted()]),
    });

    await scan(repo, makeCandidate('/library/Author/Added', [added()]));

    expect(repo.updateBookFolderPath).not.toHaveBeenCalled();
    expect(repo.createBook).toHaveBeenCalled();
  });

  it('records it as a new file of the book it was added to', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([book(9, '/library/Author/Added'), book(10, '/library/Author/Deleted')]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([deleted()]),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue(recordedElsewhere(1)),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue(recordedElsewhere(1)),
    });

    await scan(repo, makeCandidate('/library/Author/Added', [added()]));

    expect(repo.updateBookFile).not.toHaveBeenCalledWith(21, expect.anything());
    expect(repo.createBookFile).toHaveBeenCalledWith(expect.objectContaining({ bookId: 9, absolutePath: addedPath }));
  });

  it('follows a moved file whose time changed but whose content did not', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([book(10, '/library/Author/Deleted')]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([{ ...deleted(), sizeBytes: 2048, fileHash: 'added-content' }]),
    });

    await scan(repo, makeCandidate('/library/Author/Added', [added({ mtime: new Date('2025-06-01') })]));

    expect(repo.updateBookFolderPath).toHaveBeenCalledWith(10, '/library/Author/Added');
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('keeps the record of a file edited and renamed inside its own book', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([book(10, '/library/Author/Deleted')]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([deleted()]),
    });
    const renamedPath = '/library/Author/Deleted/renamed.epub';

    await scan(repo, makeCandidate('/library/Author/Deleted', [added({ absolutePath: renamedPath, relPath: 'Author/Deleted/renamed.epub' })]));

    expect(repo.updateBookFile).toHaveBeenCalledWith(21, expect.objectContaining({ absolutePath: renamedPath }));
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });
});

// ── Virtual sibling drain / merge ────────────────────────────────────────────

describe('virtual sibling drain', () => {
  it('does not merge nested child records into a new parent when child candidates are also seen', async () => {
    const parentFolder = '/library/Rising Queen (Court of the Sea Fae Trilogy Book 3) (2020)';
    const childFolder = `${parentFolder}/City of Thorns (2021)`;
    const parentFile = makeFileStat({
      absolutePath: `${parentFolder}/Rising Queen.epub`,
      relPath: 'Rising Queen (Court of the Sea Fae Trilogy Book 3) (2020)/Rising Queen.epub',
      ino: 1001n,
    });
    const childFile = makeFileStat({
      absolutePath: `${childFolder}/City of Thorns - C.N. Crawford.epub`,
      relPath: 'Rising Queen (Court of the Sea Fae Trilogy Book 3) (2020)/City of Thorns (2021)/City of Thorns - C.N. Crawford.epub',
      ino: 1002n,
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 2, libraryId: 1, libraryFolderId: 1, folderPath: childFolder, status: 'present' }]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 12, bookId: 2, absolutePath: childFile.absolutePath, relPath: childFile.relPath, ino: childFile.ino }),
        ]),
      createBook: vi.fn().mockResolvedValue({ id: 1, status: 'present', libraryFolderId: 1, folderPath: parentFolder, libraryId: 1 }),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(parentFolder, [parentFile]), makeCandidate(childFolder, [childFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).not.toHaveBeenCalledWith(2, parentFolder);
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
    expect(repo.completeScanJob).toHaveBeenCalledWith(100, expect.objectContaining({ missingCount: 0 }));
  });

  it('does not mark nested real book folders missing when parent and child candidates are both seen', async () => {
    const parentFolder = '/library/Rising Queen (Court of the Sea Fae Trilogy Book 3) (2020)';
    const childFolder = `${parentFolder}/City of Thorns (2021)`;
    const parentFile = makeFileStat({
      absolutePath: `${parentFolder}/Rising Queen.epub`,
      relPath: 'Rising Queen (Court of the Sea Fae Trilogy Book 3) (2020)/Rising Queen.epub',
      ino: 1001n,
    });
    const childFile = makeFileStat({
      absolutePath: `${childFolder}/City of Thorns - C.N. Crawford.epub`,
      relPath: 'Rising Queen (Court of the Sea Fae Trilogy Book 3) (2020)/City of Thorns (2021)/City of Thorns - C.N. Crawford.epub',
      ino: 1002n,
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        { id: 1, libraryId: 1, libraryFolderId: 1, folderPath: parentFolder, status: 'present' },
        { id: 2, libraryId: 1, libraryFolderId: 1, folderPath: childFolder, status: 'present' },
      ]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 11, bookId: 1, absolutePath: parentFile.absolutePath, relPath: parentFile.relPath, ino: parentFile.ino }),
          makeBookFile({ id: 12, bookId: 2, absolutePath: childFile.absolutePath, relPath: childFile.relPath, ino: childFile.ino }),
        ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(parentFolder, [parentFile]), makeCandidate(childFolder, [childFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
    expect(mockGateway.emitBookMissing).not.toHaveBeenCalled();
    expect(repo.completeScanJob).toHaveBeenCalledWith(100, expect.objectContaining({ missingCount: 0 }));
  });

  it('marks virtual children missing when real folder book exists (drain path)', async () => {
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        { id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series', status: 'present' },
        { id: 2, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleOne', status: 'present' },
        { id: 3, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleTwo', status: 'present' },
      ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Series', [makeFileStat({ absolutePath: '/library/Series/book.epub', relPath: 'Series/book.epub' })])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.markBooksAsMissing).toHaveBeenCalledWith(expect.arrayContaining([2, 3]));
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('picks lowest-id virtual child as survivor and updates its folderPath when no exact match exists (merge path)', async () => {
    const mergedFile = makeFileStat({ absolutePath: '/library/Series/book.epub', relPath: 'Series/book.epub' });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        { id: 3, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleOne', status: 'present' },
        { id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleTwo', status: 'present' },
      ]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 10, bookId: 1, absolutePath: mergedFile.absolutePath, relPath: mergedFile.relPath, ino: mergedFile.ino }),
        ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Series', [mergedFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).toHaveBeenCalledWith(1, '/library/Series');
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('uses inode ownership to merge renamed virtual children into the lowest-id survivor', async () => {
    const currentFirst = makeFileStat({ absolutePath: '/library/Series/renamed-one.epub', relPath: 'Series/renamed-one.epub', ino: 3003n });
    const currentSecond = makeFileStat({ absolutePath: '/library/Series/renamed-two.epub', relPath: 'Series/renamed-two.epub', ino: 1001n });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        { id: 3, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleOne', status: 'present' },
        { id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleTwo', status: 'present' },
      ]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([
        makeBookFile({
          id: 30,
          bookId: 3,
          absolutePath: '/library/Series/TitleOne/old-one.epub',
          relPath: 'Series/TitleOne/old-one.epub',
          ino: 3003n,
        }),
        makeBookFile({
          id: 10,
          bookId: 1,
          absolutePath: '/library/Series/TitleTwo/old-two.epub',
          relPath: 'Series/TitleTwo/old-two.epub',
          ino: 1001n,
        }),
      ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Series', [currentFirst, currentSecond])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).toHaveBeenCalledWith(1, '/library/Series');
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('restores the survivor to present when it was missing during the merge', async () => {
    const mergedFile = makeFileStat({ absolutePath: '/library/Series/book.epub', relPath: 'Series/book.epub' });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        { id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleOne', status: 'missing' },
        { id: 2, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Series/TitleTwo', status: 'present' },
      ]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 10, bookId: 1, absolutePath: mergedFile.absolutePath, relPath: mergedFile.relPath, ino: mergedFile.ino }),
        ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Series', [mergedFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.updateBookFolderPath).toHaveBeenCalledWith(1, '/library/Series');
    expect(repo.updateBookStatus).toHaveBeenCalledWith(1, 'present');
    expect(mockGateway.emitBookRestored).toHaveBeenCalledWith({ libraryId: 1, bookIds: [1] });
  });
});

// ── Reassigned file metadata extraction ──────────────────────────────────────

describe('reassigned file metadata extraction', () => {
  it('extracts metadata when a content file moves to a new book (path match, different bookId)', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/book.epub', relPath: 'Author/Book/book.epub', ino: 1001n });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ id: 5, bookId: 999, absolutePath: fileStat.absolutePath, ino: fileStat.ino })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), fileStat.absolutePath, 'epub');
  });

  it('extracts metadata when a content file is reassigned via inode match (different bookId)', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/book.epub', relPath: 'Author/Book/book.epub', ino: 7777n });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ id: 5, bookId: 999, absolutePath: '/library/OldBook/book.epub', ino: 7777n })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), fileStat.absolutePath, 'epub');
  });

  it('does not extract metadata when a sidecar/cover file is reassigned', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/cover.jpg', relPath: 'Author/Book/cover.jpg', ino: 2002n });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([
          makeBookFile({ id: 5, bookId: 999, absolutePath: fileStat.absolutePath, ino: fileStat.ino, format: 'jpg', role: 'cover' }),
        ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });

  it('extracts metadata when a content file is renamed and changed via inode match', async () => {
    const fileStat = makeFileStat({
      absolutePath: '/library/Author/Book/new-title.epub',
      relPath: 'Author/Book/new-title.epub',
      ino: 7778n,
      sizeBytes: 2048,
      mtime: new Date('2024-01-02'),
    });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([
        makeBookFile({
          id: 5,
          bookId: 1,
          absolutePath: '/library/Author/Book/old-title.epub',
          relPath: 'Author/Book/old-title.epub',
          ino: 7778n,
          sizeBytes: 1024,
          mtime: new Date('2024-01-01'),
        }),
      ]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), fileStat.absolutePath, 'epub');
  });

  it('does not extract metadata when the file stays in the same book (not reassigned)', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/book.epub', relPath: 'Author/Book/book.epub', ino: 1001n });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ id: 5, bookId: 1, absolutePath: fileStat.absolutePath, ino: fileStat.ino })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });
});

// ── Targeted book scan (scanBookFolder) ──────────────────────────────────────

describe('targeted book scan', () => {
  it('does nothing when buildSingleBookCandidate returns null (empty / no-primary-format folder)', async () => {
    mockBuildSingleCandidate.mockResolvedValue(null);
    const repo = makeRepo();
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/Book/book.epub', 1);

    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.createBookFile).not.toHaveBeenCalled();
  });

  it('does nothing when the file path does not belong to any watched library folder', async () => {
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/other-mount/book.epub', 1);

    expect(repo.createBook).not.toHaveBeenCalled();
    expect(mockBuildSingleCandidate).not.toHaveBeenCalled();
  });

  it('performs a shallow scan for a root-level file instead of triggering a full library rescan', async () => {
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    mockStat.mockResolvedValue({ isFile: () => true, ino: 9001n, size: 2048, mtime: new Date('2024-01-01') } as any);
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/book.epub', 1);

    expect(repo.createBook).toHaveBeenCalled();
    expect(mockBuildSingleCandidate).not.toHaveBeenCalled();
  });

  it('preserves precision-unsafe root-level inode values before creating book files', async () => {
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    mockStat.mockResolvedValue({ isFile: () => true, ino: 651896050678335552n, size: 2048, mtime: new Date('2024-01-01') } as any);
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/book.epub', 1);

    expect(repo.createBookFile).toHaveBeenCalledWith(
      expect.objectContaining({
        absolutePath: '/library/book.epub',
        ino: 651896050678335552n,
      }),
    );
  });

  it('creates a new book and extracts metadata for a genuinely new epub file', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/book.epub', relPath: 'Author/Book/book.epub' });
    mockBuildSingleCandidate.mockResolvedValue(makeCandidate('/library/Author/Book', [fileStat]));

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/Book/book.epub', 1);

    expect(repo.createBook).toHaveBeenCalledWith(expect.objectContaining({ folderPath: '/library/Author/Book', libraryId: 1 }));
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(expect.any(Number), fileStat.absolutePath, 'epub');
  });

  it.each([
    ['a folder', '/library/Author/Book/book.epub'],
    ['the root', '/library/book.epub'],
  ])('announces a book the folder watch finds in %s only while it is new, and not when its file is written again', async (_where, path) => {
    const fileStat = makeFileStat({ absolutePath: path, relPath: path.slice('/library/'.length) });
    mockBuildSingleCandidate.mockResolvedValue(makeCandidate('/library/Author/Book', [fileStat]));
    mockStat.mockResolvedValue({ isFile: () => true, ino: 9001n, size: 2048, mtime: new Date('2024-01-01') } as any);
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
      promoteProcessingBookToPresent: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
    });
    const { service, newBooks } = makeService(repo);

    await (service as any).scanBookFolder(path, 1);
    expect(newBooks.record).toHaveBeenCalledExactlyOnceWith(1, [expect.any(Number)]);

    await (service as any).scanBookFolder(path, 1);
    expect(repo.promoteProcessingBookToPresent).toHaveBeenCalledTimes(2);
    expect(newBooks.record).toHaveBeenCalledTimes(1);
  });

  it('uses buildSingleBookCandidate (not findBookCandidates) for targeted scans', async () => {
    mockBuildSingleCandidate.mockResolvedValue(null);
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/Book/book.epub', 1);

    expect(mockBuildSingleCandidate).toHaveBeenCalledWith('/library/Author/Book', '/library', expect.any(Array), expect.any(Function));
    expect(mockFindCandidates).not.toHaveBeenCalled();
  });

  it('walks up to parent folder when the file is inside a stem-named audio subfolder', async () => {
    const parentEpub = { name: 'BookTitle.epub', isFile: () => true, isDirectory: () => false } as unknown as Dirent;
    mockReaddir.mockResolvedValue([parentEpub]);

    const fileStat = makeFileStat({
      absolutePath: '/library/Author/BookTitle/01-chapter.mp3',
      relPath: 'Author/BookTitle/01-chapter.mp3',
    });
    mockBuildSingleCandidate.mockResolvedValue(makeCandidate('/library/Author/Book', [fileStat]));

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/BookTitle/01-chapter.mp3', 1);

    // Should scan the parent (/library/Author) not the audio subfolder (/library/Author/BookTitle)
    expect(mockBuildSingleCandidate).toHaveBeenCalledWith('/library/Author', '/library', expect.any(Array), expect.any(Function));
  });

  it('does not walk up when no sibling file in the parent matches the folder stem', async () => {
    const unrelatedFile = { name: 'SomethingElse.epub', isFile: () => true, isDirectory: () => false } as unknown as Dirent;
    mockReaddir.mockResolvedValue([unrelatedFile]);

    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/AudioBook/01.mp3', 1);

    // Should stay in the audio subfolder, not walk up
    expect(mockBuildSingleCandidate).toHaveBeenCalledWith('/library/Author/AudioBook', '/library', expect.any(Array), expect.any(Function));
  });

  it('recursively scans a created grouping directory for child book folders', async () => {
    const fileStat = makeFileStat({
      absolutePath: '/library/AJ Carter/Book/book.epub',
      relPath: 'AJ Carter/Book/book.epub',
    });
    mockBuildSingleCandidate.mockResolvedValue(null);
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/AJ Carter/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookDirectory('/library/AJ Carter', 1);

    expect(mockBuildSingleCandidate).toHaveBeenCalledWith('/library/AJ Carter', '/library', expect.any(Array), expect.any(Function));
    expect(mockFindCandidates).toHaveBeenCalledWith('/library/AJ Carter', expect.any(Array), expect.any(Function), undefined, new Set(), '/library');
    expect(repo.createBook).toHaveBeenCalledWith(expect.objectContaining({ folderPath: '/library/AJ Carter/Book', libraryId: 1 }));
    expect(repo.createBookFile).toHaveBeenCalledWith(expect.objectContaining({ relPath: 'AJ Carter/Book/book.epub' }));
  });

  it('keeps loose books and their sidecars when the targeted directory is the library root', async () => {
    const audio = makeFileStat({ absolutePath: '/library/Book.m4b', relPath: 'Book.m4b', format: 'm4b', role: 'content' });
    const cue = makeFileStat({ absolutePath: '/library/Book.cue', relPath: 'Book.cue', ino: 1002n, format: 'cue', role: 'supplement' });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(audio.absolutePath, [audio, cue])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = makeRepo();
    const { service } = makeService(repo);

    await (service as any).scanBookDirectory('/library', 1);

    expect(mockBuildSingleCandidate).not.toHaveBeenCalled();
    expect(repo.createBook).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ folderPath: audio.absolutePath }));
    expect(repo.createBookFile).toHaveBeenCalledWith(expect.objectContaining({ relPath: 'Book.cue', role: 'supplement' }));
  });

  it('keeps direct files under the folder book when a retry finds files missed by the first folder read', async () => {
    const path = '/library/Book';
    const audio = makeFileStat({ absolutePath: `${path}/Book.m4b`, relPath: 'Book/Book.m4b', format: 'm4b', role: 'content' });
    const cue = makeFileStat({ absolutePath: `${path}/Book.cue`, relPath: 'Book/Book.cue', ino: 1002n, format: 'cue', role: 'supplement' });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate(audio.absolutePath, [audio, cue])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockBuildSingleCandidate.mockResolvedValueOnce(null).mockResolvedValueOnce(makeCandidate(path, [audio, cue]));
    const repo = makeRepo();
    const { service } = makeService(repo);

    await (service as any).scanBookDirectory(path, 1);
    expect(repo.createBook).not.toHaveBeenCalled();

    await (service as any).scanBookDirectory(path, 1);
    expect(repo.createBook).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ folderPath: path }));
    expect(repo.createBookFile).toHaveBeenCalledWith(expect.objectContaining({ relPath: 'Book/Book.cue', role: 'supplement' }));
  });
});

// ── book_per_file mode — runScan ──────────────────────────────────────────────

describe('book_per_file mode — runScan', () => {
  it('calls findLooseFileCandidates instead of findBookCandidates when organizationMode is book_per_file', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockFindLooseCandidates).toHaveBeenCalledWith('/library', [], expect.any(Function), undefined, new Set());
    expect(mockFindCandidates).not.toHaveBeenCalled();
  });

  it('calls findBookCandidates (not loose) when organizationMode is book_per_folder', async () => {
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockFindCandidates).toHaveBeenCalled();
    expect(mockFindLooseCandidates).not.toHaveBeenCalled();
  });

  it('passes excludePatterns to findLooseFileCandidates in book_per_file mode', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: ['samples', '*.bak'],
        organizationMode: 'book_per_file',
      }),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(mockFindLooseCandidates).toHaveBeenCalledWith('/library', ['samples', '*.bak'], expect.any(Function), undefined, new Set());
  });

  it('creates one book per loose-file candidate', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
    });

    const file1 = makeFileStat({ absolutePath: '/library/Author/book1.epub', relPath: 'Author/book1.epub', ino: 5001n });
    const file2 = makeFileStat({ absolutePath: '/library/Author/book2.epub', relPath: 'Author/book2.epub', ino: 5002n });
    mockFindLooseCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/book1.epub', [file1]), makeCandidate('/library/Author/book2.epub', [file2])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.createBook).toHaveBeenCalledTimes(2);
    const folderPaths = repo.createBook.mock.calls.map((c: [{ folderPath: string }]) => c[0].folderPath).sort();
    expect(folderPaths).toContain('/library/Author/book1.epub');
    expect(folderPaths).toContain('/library/Author/book2.epub');
  });

  it('allowedFormats filter still applies in book_per_file mode', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: ['epub'],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
    });

    const epubFile = makeFileStat({ absolutePath: '/library/book.epub', relPath: 'book.epub', ino: 6001n });
    const pdfFile = makeFileStat({ absolutePath: '/library/book.pdf', relPath: 'book.pdf', ino: 6002n });
    mockFindLooseCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/book.epub', [epubFile]), makeCandidate('/library/book.pdf', [pdfFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // Only the epub candidate passes the allowedFormats filter
    expect(repo.createBook).toHaveBeenCalledTimes(1);
    expect(repo.createBook.mock.calls[0][0].folderPath).toBe('/library/book.epub');
  });
});

// ── book_per_file mode — scanBookFolder ──────────────────────────────────────

describe('book_per_file mode — scanBookFolder', () => {
  it('builds a single-file candidate from the exact file path (no folder resolution)', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/Book/book.epub', 1);

    // Must NOT call buildSingleBookCandidate or findBookCandidates
    expect(mockBuildSingleCandidate).not.toHaveBeenCalled();
    expect(mockFindCandidates).not.toHaveBeenCalled();
    // Should attempt to create a book with folderPath = file path
    expect(repo.createBook).toHaveBeenCalledWith(expect.objectContaining({ folderPath: '/library/Author/Book/book.epub' }));
  });

  it('skips non-content files in book_per_file mode', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    // cover.jpg is not a primary content format
    await (service as any).scanBookFolder('/library/Author/Book/cover.jpg', 1);

    expect(repo.createBook).not.toHaveBeenCalled();
    expect(mockBuildSingleCandidate).not.toHaveBeenCalled();
  });

  it('skips file not matching allowedFormats in book_per_file mode', async () => {
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: ['epub'],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/Book/book.pdf', 1);

    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('skips when stat fails (file disappeared) in book_per_file mode', async () => {
    mockStat.mockResolvedValueOnce(null as any);

    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/Book/book.epub', 1);

    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('falls through to normal folder scan when mode is book_per_folder', async () => {
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/Author/Book/book.epub', 1);

    // Normal path: buildSingleBookCandidate is called for the folder
    expect(mockBuildSingleCandidate).toHaveBeenCalledWith('/library/Author/Book', '/library', expect.any(Array), expect.any(Function));
  });

  it('reuses a same-library moved file when directory scan sees the add before unlink marks missing', async () => {
    const movedFile = makeFileStat({
      absolutePath: '/library/Moved/Alpha.epub',
      relPath: 'Moved/Alpha.epub',
      ino: 3001n,
    });
    const sourceFile = makeBookFile({
      id: 9,
      bookId: 7,
      absolutePath: '/library/Alpha.epub',
      relPath: 'Alpha.epub',
      ino: 3001n,
    });
    const repo = makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['embedded'],
        excludePatterns: [],
        organizationMode: 'book_per_file',
      }),
      findLibraryFolders: vi.fn().mockResolvedValue([{ id: 1, path: '/library', libraryId: 1 }]),
      findBooksByFolderPath: vi.fn().mockResolvedValue([]),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([]),
      findBookFilesByBookId: vi.fn().mockResolvedValue([sourceFile]),
      findMissingBookFileWithContextByIno: vi.fn().mockResolvedValue(null),
      findBookFileWithContextByIno: vi.fn().mockResolvedValue({
        file: sourceFile,
        libraryId: 1,
        bookStatus: 'present',
        folderPath: '/library/Alpha.epub',
        libraryFolderPath: '/library',
      }),
    });
    mockFindLooseCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Moved/Alpha.epub', [movedFile])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    mockStat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    const { service } = makeService(repo);

    await (service as any).scanBookDirectory('/library/Moved', 1);

    expect(repo.moveBookToLibrary).toHaveBeenCalledWith(7, 1, 1, '/library/Moved/Alpha.epub');
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.updateBookFile).toHaveBeenCalledWith(
      9,
      expect.objectContaining({
        bookId: 7,
        absolutePath: '/library/Moved/Alpha.epub',
        relPath: 'Moved/Alpha.epub',
      }),
    );
  });
});

describe('bootstrap, wrappers, and cover refresh', () => {
  it('marks running scan jobs as failed on application bootstrap', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);

    await service.onApplicationBootstrap();

    expect(repo.failAllRunningJobs).toHaveBeenCalledWith('Server restarted during scan');
  });

  it('does not start another async scan when one is already running', () => {
    const repo = makeRepo();
    const { service, jobStore } = makeService(repo);
    const startScanSpy = vi.spyOn(service, 'startScan');
    jobStore.create(500, 1, 0, 'manual');

    service.startScanAsync(1);

    expect(startScanSpy).not.toHaveBeenCalled();
  });

  it('logs async start failures from startScanAsync', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);
    vi.spyOn(service, 'startScan').mockRejectedValue(new Error('queue failed'));

    service.startScanAsync(4);
    await Promise.resolve();

    expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('[scanner.start_scan] [fail] libraryId=4'));
  });

  it('reports scan running state from ScanJobStore', () => {
    const repo = makeRepo();
    const { service, jobStore } = makeService(repo);

    expect(service.isScanRunning(8)).toBe(false);
    jobStore.create(900, 8, 0, 'manual');
    expect(service.isScanRunning(8)).toBe(true);
  });

  it('logs targeted scan failures from scanBookFolderAsync wrapper', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);
    vi.spyOn(service as any, 'scanBookFolder').mockRejectedValue(new Error('targeted scan failed'));

    service.scanBookFolderAsync('/library/Author/Book/book.epub', 1);
    await vi.waitFor(() => expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('[scanner.targeted_book_scan] [fail]')));
  });

  it('coalesces repeated file repairs through an active library scan and permits a later repair', async () => {
    const { service, libraryGate } = makeService(makeRepo());
    const finish = Promise.withResolvers<void>();
    const repair = vi
      .spyOn(service as unknown as { refreshRegisteredFile: () => Promise<void> }, 'refreshRegisteredFile')
      .mockReturnValue(finish.promise);
    const release = libraryGate.tryAcquire(1, 'scan')!;
    const request = () => service.rescanRegisteredFile(1, 2, 3, '/library/book.epub');
    request();
    request();
    expect(repair).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(repair).toHaveBeenCalledTimes(1));
    request();
    expect(repair).toHaveBeenCalledTimes(1);
    finish.resolve();
    await finish.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    request();
    expect(repair).toHaveBeenCalledTimes(2);
  });

  it('limits concurrent targeted scans from watcher bursts', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);
    const resolveScan: Array<() => void> = [];
    const scanSpy = vi.spyOn(service as unknown as { scanBookFolder: (p: string, l: number) => Promise<void> }, 'scanBookFolder').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveScan.push(resolve);
        }),
    );

    for (let i = 0; i < 10; i++) {
      service.scanBookFolderAsync(`/library/root-${i}.epub`, 1);
    }

    expect(scanSpy).toHaveBeenCalledTimes(8);

    resolveScan.shift()?.();
    await vi.waitFor(() => expect(scanSpy).toHaveBeenCalledTimes(9));

    for (const resolve of resolveScan.splice(0)) resolve();
    await vi.waitFor(() => expect(scanSpy).toHaveBeenCalledTimes(10));
  });

  it('refreshes covers in the background and emits progress/completion events', async () => {
    const repo = makeRepo({
      findPrimaryBookFilesByLibrary: vi.fn().mockResolvedValue([
        { bookId: 1, absolutePath: '/library/Book/book.epub', format: 'epub' },
        { bookId: 2, absolutePath: '/library/Book/readme.txt', format: 'txt' },
        { bookId: 3, absolutePath: '/library/Book/book.pdf', format: 'pdf' },
      ]),
    });
    mockMetadata.refreshCoverForBook.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { service } = makeService(repo);

    await expect(service.refreshCovers(1)).resolves.toEqual({ queued: 2 });
    await Promise.resolve();
    await Promise.resolve();

    expect(mockMetadata.refreshCoverForBook).toHaveBeenNthCalledWith(1, 1, '/library/Book/book.epub', 'epub');
    expect(mockMetadata.refreshCoverForBook).toHaveBeenNthCalledWith(2, 3, '/library/Book/book.pdf', 'pdf');
    expect(mockGateway.emitCoverRefreshed).not.toHaveBeenCalled();
    expect(mockGateway.emitCoverRefreshProgress).toHaveBeenNthCalledWith(1, { libraryId: 1, processed: 0, total: 2, status: 'running' });
    expect(mockGateway.emitCoverRefreshProgress).toHaveBeenNthCalledWith(2, { libraryId: 1, processed: 2, total: 2, status: 'completed' });
  });

  it('re-extracts every slot the book files can fill, then reconciles the book', async () => {
    const repo = makeRepo({
      findPrimaryBookFilesByLibrary: vi.fn().mockResolvedValue([{ bookId: 4, absolutePath: '/library/Book/book.epub', format: 'epub' }]),
      findLibrarySettings: vi.fn().mockResolvedValue({ formatPriority: ['epub', 'm4b'] }),
      findBookFilesByBookIds: vi.fn().mockResolvedValue([
        { id: 40, bookId: 4, absolutePath: '/library/Book/book.epub', format: 'epub', role: 'content', sizeBytes: 10, mediaOverlayAvailable: false },
        { id: 41, bookId: 4, absolutePath: '/library/Book/book.m4b', format: 'm4b', role: 'content', sizeBytes: 10, mediaOverlayAvailable: false },
        { id: 42, bookId: 4, absolutePath: '/library/Book/cover.jpg', format: 'jpg', role: 'cover', sizeBytes: 10, mediaOverlayAvailable: false },
      ]),
    });
    const coverReconciler = { enqueue: vi.fn().mockResolvedValue(undefined) };
    mockMetadata.refreshCoverForBook.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { service } = makeService(repo, undefined, undefined, coverReconciler);

    await expect(service.refreshCovers(1)).resolves.toEqual({ queued: 1 });
    await vi.waitFor(() => expect(coverReconciler.enqueue).toHaveBeenCalledWith([4]));

    expect(mockMetadata.refreshCoverForBook).toHaveBeenCalledTimes(2);
    expect(mockMetadata.refreshCoverForBook).toHaveBeenNthCalledWith(1, 4, '/library/Book/book.epub', 'epub', 'ebook');
    expect(mockMetadata.refreshCoverForBook).toHaveBeenNthCalledWith(2, 4, '/library/Book/book.m4b', 'm4b', 'audio');
  });

  it('rethrows refreshCovers query failures', async () => {
    const repo = makeRepo({
      findPrimaryBookFilesByLibrary: vi.fn().mockRejectedValue(new Error('lookup failed')),
    });
    const { service } = makeService(repo);

    await expect(service.refreshCovers(9)).rejects.toThrow('lookup failed');
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('[scanner.refresh_covers] [fail]'));
  });

  it('continues processing remaining covers when one item fails in a batch', async () => {
    const repo = makeRepo({
      findPrimaryBookFilesByLibrary: vi.fn().mockResolvedValue([
        { bookId: 7, absolutePath: '/library/Book/book.epub', format: 'epub' },
        { bookId: 8, absolutePath: '/library/Book2/book2.epub', format: 'epub' },
      ]),
    });
    mockMetadata.refreshCoverForBook.mockRejectedValueOnce(new Error('provider timeout'));
    mockMetadata.refreshCoverForBook.mockResolvedValueOnce(true);
    const { service } = makeService(repo);

    await expect(service.refreshCovers(5)).resolves.toEqual({ queued: 2 });
    // Let the background IIFE settle
    await new Promise((r) => setTimeout(r, 10));
    await Promise.resolve();

    // Second item should still have been processed despite first one failing
    expect(mockMetadata.refreshCoverForBook).toHaveBeenCalledTimes(2);
  });

  it('flushes buffered added books immediately at threshold and emits built cards', async () => {
    vi.useFakeTimers();
    const repo = makeRepo({
      findBookCardData: vi.fn().mockResolvedValue({ rows: [{ id: 1 }], authorRows: [], fileRows: [], genreRows: [] }),
    });
    const assembleSpy = vi.spyOn(assembleBookCardsModule, 'assembleBookCards').mockReturnValue([{ id: 1 }] as any);
    const { service } = makeService(repo);
    const flushSpy = vi.spyOn(service as any, 'flushBookEmitBuffer');

    for (let i = 0; i < 20; i++) {
      (service as any).bufferBookForEmit(3, i + 1);
    }

    expect(flushSpy).toHaveBeenCalledWith(3);
    await (service as any).buildAndEmitBookCards(3, [1]);
    expect(mockGateway.emitBooksAdded).toHaveBeenCalledWith({ libraryId: 3, books: [{ id: 1 }] });
    expect(assembleSpy).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('schedules a delayed book buffer flush before the threshold is reached', () => {
    vi.useFakeTimers();
    const repo = makeRepo();
    const { service } = makeService(repo);
    const flushSpy = vi.spyOn(service as any, 'flushBookEmitBuffer').mockImplementation(() => undefined);

    (service as any).bufferBookForEmit(6, 42);
    vi.runOnlyPendingTimers();

    expect(flushSpy).toHaveBeenCalledWith(6);
    vi.useRealTimers();
  });
});

// ── TOCTOU start lock ─────────────────────────────────────────────────────────

describe('TOCTOU start lock', () => {
  it('rejects concurrent startScan calls with ConflictException via start lock', async () => {
    const repo = makeRepo();
    const { service, jobStore } = makeService(repo);
    jobStore.acquireStartLock(1);

    await expect(service.startScan(1, 'manual')).rejects.toThrow(ConflictException);
  });

  it('releases the lock after successful scan completion', async () => {
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service, jobStore } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(jobStore.isStartLocked(1)).toBe(false);
  });

  it('releases the lock even when scan setup throws', async () => {
    const repo = makeRepo({ findLibraryFolders: vi.fn().mockResolvedValue([]) });
    const { service, jobStore } = makeService(repo);

    await expect(service.startScan(1, 'manual')).rejects.toThrow();
    expect(jobStore.isStartLocked(1)).toBe(false);
  });
});

// ── inode zero guard ──────────────────────────────────────────────────────────

describe('inode zero guard', () => {
  it('skips global inode lookup in processFile when file has ino=0', async () => {
    const fileStat = makeFileStat({ ino: 0n });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });

    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.findBookFileWithContextByIno).not.toHaveBeenCalled();
    expect(repo.findMissingBookFileWithContextByIno).not.toHaveBeenCalled();
  });
});

// ── pendingRescan chain ───────────────────────────────────────────────────────

describe('pendingRescan chain', () => {
  it('startScanAsync marks pending rescan when scan is already running', () => {
    const repo = makeRepo();
    const { service, jobStore } = makeService(repo);
    jobStore.create(500, 1, 0, 'manual');
    const startScanSpy = vi.spyOn(service, 'startScan');

    service.startScanAsync(1);

    expect(startScanSpy).not.toHaveBeenCalled();
    // Verify pending was marked by consuming it
    expect(jobStore.consumePendingRescan(1)).toBe(true);
  });

  it('startScanAsync marks pending rescan when start lock is held', () => {
    const repo = makeRepo();
    const { service, jobStore } = makeService(repo);
    jobStore.acquireStartLock(1);
    const startScanSpy = vi.spyOn(service, 'startScan');

    service.startScanAsync(1);

    expect(startScanSpy).not.toHaveBeenCalled();
    expect(jobStore.consumePendingRescan(1)).toBe(true);
  });
});

// ── Incremental scan — dir state and settings invalidation ─────────────────

describe('incremental scan — dir state', () => {
  it('loads dir scan state and passes to walk function', async () => {
    const storedMtimes = new Map([
      ['/library/Author', 1000],
      ['/library/Author/Book', 2000],
    ]);
    const repo = makeRepo({
      findDirScanStateSnapshot: vi.fn().mockResolvedValue({ version: 4, mtimes: storedMtimes }),
    });
    const { service } = makeService(repo);

    // First scan: seeds settings hash (forces full scan, no stored hash)
    let done = awaitScan(repo);
    await service.startScan(1, 'manual');
    await done;
    await new Promise((r) => setTimeout(r, 10));

    // Second scan: settings hash matches, so incremental scan loads dir state
    repo.createScanJob.mockResolvedValue({ id: 101 });
    done = awaitScan(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.findDirScanStateSnapshot).toHaveBeenCalledWith(1);
    expect(mockFindCandidates).toHaveBeenCalledWith('/library', [], expect.any(Function), storedMtimes, new Set());
  });

  it('persists dir mtimes after successful scan', async () => {
    const dirMtimes = new Map([
      ['/library/Author', 1000],
      ['/library/Author/Book', 2000],
    ]);
    mockFindCandidates.mockResolvedValue({
      candidates: [],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes,
    });
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.persistDirScanState).toHaveBeenCalledWith(
      1,
      1,
      expect.arrayContaining([
        { dirPath: '/library/Author', mtimeMs: 1000 },
        { dirPath: '/library/Author/Book', mtimeMs: 2000 },
      ]),
    );
  });

  it('does not restore directory state invalidated while a scan is in flight', async () => {
    const state = new Map<string, number>([['/library/Author/Book', 2000]]);
    let version = 0;
    let releaseWalk: (() => void) | undefined;
    let markWalkStarted: (() => void) | undefined;
    const walkStarted = new Promise<void>((resolve) => {
      markWalkStarted = resolve;
    });
    const walkReleased = new Promise<void>((resolve) => {
      releaseWalk = resolve;
    });
    const repo = makeRepo({
      findDirScanStateSnapshot: vi.fn().mockImplementation(() => Promise.resolve({ version, mtimes: new Map(state) })),
      clearDirScanState: vi.fn().mockImplementation(() => {
        state.clear();
        version += 1;
        return Promise.resolve(version);
      }),
      persistDirScanState: vi
        .fn()
        .mockImplementation((_folderId: number, expectedVersion: number, entries: Array<{ dirPath: string; mtimeMs: number }>) => {
          if (expectedVersion !== version) return Promise.resolve(false);
          state.clear();
          for (const entry of entries) state.set(entry.dirPath, entry.mtimeMs);
          return Promise.resolve(true);
        }),
    });
    const { service, jobStore } = makeService(repo);

    let done = awaitScan(repo);
    await service.startScan(1, 'manual');
    await done;
    await vi.waitFor(() => expect(jobStore.isRunning(1)).toBe(false));

    mockFindCandidates.mockImplementationOnce(async () => {
      markWalkStarted?.();
      await walkReleased;
      return {
        candidates: [],
        skippedDirs: new Set(),
        unchangedDirs: new Set(['/library/Author/Book']),
        dirMtimes: new Map([['/library/Author/Book', 2000]]),
      };
    });
    repo.createScanJob.mockResolvedValueOnce({ id: 101 });
    done = awaitScan(repo);
    await service.startScan(1, 'manual');
    await walkStarted;

    state.clear();
    version += 1;
    releaseWalk?.();
    await done;

    expect(state.size).toBe(0);
  });

  it('clears dir state when forceFullScan is true', async () => {
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual', true);
    await done;

    expect(repo.clearDirScanState).toHaveBeenCalledWith(1);
    expect(repo.findDirScanStateSnapshot).not.toHaveBeenCalled();
  });

  it('excludes books in unchanged dirs from missing detection', async () => {
    mockFindCandidates.mockResolvedValue({
      candidates: [],
      skippedDirs: new Set(),
      unchangedDirs: new Set(['/library/Author/Book']),
      dirMtimes: new Map(),
    });
    const repo = makeRepo({
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // Book in unchanged dir should NOT be marked missing
    expect(repo.markBooksAsMissing).not.toHaveBeenCalled();
  });
});

describe('incremental scan — settings invalidation', () => {
  it('forces full scan on first scan after service start (no stored hash)', async () => {
    const repo = makeRepo();
    const done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;

    // First scan has no stored hash, so it should force full scan (clear dir state)
    expect(repo.clearDirScanState).toHaveBeenCalledWith(1);
  });

  it('forces full scan when scan-affecting settings change between runs', async () => {
    const repo = makeRepo();

    // First scan
    let done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;
    await new Promise((r) => setTimeout(r, 10));

    // Change settings for next scan
    repo.findLibrarySettings.mockResolvedValue({
      allowedFormats: ['epub'],
      formatPriority: ['epub', 'pdf'],
      excludePatterns: ['*.bak'],
      organizationMode: 'book_per_folder',
    });
    repo.createScanJob.mockResolvedValue({ id: 101 });
    repo.clearDirScanState.mockClear();

    // Second scan with changed settings
    done = awaitScan(repo);
    await service.startScan(1, 'manual');
    await done;

    // Settings changed, so clearDirScanState should have been called
    expect(repo.clearDirScanState).toHaveBeenCalledWith(1);
  });

  it('uses incremental scan when settings are unchanged', async () => {
    const repo = makeRepo();

    // First scan (stores hash, forces full scan)
    let done = awaitScan(repo);
    const { service } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;
    await new Promise((r) => setTimeout(r, 10));

    // Second scan with same settings — should NOT clear dir state
    repo.createScanJob.mockResolvedValue({ id: 101 });
    repo.clearDirScanState.mockClear();

    done = awaitScan(repo);
    await service.startScan(1, 'manual');
    await done;

    expect(repo.clearDirScanState).not.toHaveBeenCalled();
  });
});

// ── Cover slot reconcile ─────────────────────────────────────────────────────

describe('cover slot reconcile after a scan', () => {
  function makeReconciler() {
    return { enqueue: vi.fn().mockResolvedValue(undefined), enqueueExpiredDormant: vi.fn().mockResolvedValue(undefined) };
  }

  it('reconciles a book whose files changed, and lets dormant slots expire, before the job completes', async () => {
    const candidate = makeCandidate('/library/Book', [makeFileStat({ absolutePath: '/library/Book/book.epub', relPath: 'Book/book.epub' })]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    const repo = makeRepo();
    const reconciler = makeReconciler();
    const done = awaitScan(repo);
    const { service } = makeService(repo, undefined, undefined, reconciler);

    await service.startScan(1, 'manual');
    await done;

    expect(reconciler.enqueue).toHaveBeenCalledWith([1], { filesChanged: true });
    expect(reconciler.enqueueExpiredDormant).toHaveBeenCalledWith(1);
    expect(reconciler.enqueue.mock.invocationCallOrder[0]).toBeLessThan(repo.completeScanJob.mock.invocationCallOrder[0]!);
  });

  it('leaves a book with unchanged files alone', async () => {
    const mtime = new Date('2024-01-01');
    const fileStat = makeFileStat({ mtime });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ mtime, sizeBytes: fileStat.sizeBytes, mediaOverlayCheckedAt: new Date('2024-01-01') })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const reconciler = makeReconciler();
    const done = awaitScan(repo);
    const { service } = makeService(repo, undefined, undefined, reconciler);

    await service.startScan(1, 'manual');
    await done;

    expect(reconciler.enqueue).not.toHaveBeenCalled();
  });

  it('reconciles the book a file was taken from as well as the book it joined', async () => {
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/book.m4b', relPath: 'Author/Book/book.m4b', ino: 1001n, format: 'm4b' });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ id: 5, bookId: 999, absolutePath: fileStat.absolutePath, ino: fileStat.ino, format: 'm4b' })]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const reconciler = makeReconciler();
    const done = awaitScan(repo);
    const { service } = makeService(repo, undefined, undefined, reconciler);

    await service.startScan(1, 'manual');
    await done;

    expect(reconciler.enqueue).toHaveBeenCalledWith(expect.arrayContaining([1, 999]), { filesChanged: true });
  });

  it('reconciles a book whose EPUB turned out to carry read-along audio', async () => {
    const mtime = new Date('2024-01-01T00:00:00Z');
    const fileStat = makeFileStat({ absolutePath: '/library/Author/Book/book.epub', sizeBytes: 1024, mtime });
    const repo = makeRepo({
      findBookFilesByLibraryFolder: vi
        .fn()
        .mockResolvedValue([makeBookFile({ mtime, sizeBytes: fileStat.sizeBytes, mediaOverlayCheckedAt: null, mediaOverlayAvailable: false })]),
      findBooksByLibraryFolder: vi
        .fn()
        .mockResolvedValue([{ id: 1, libraryId: 1, libraryFolderId: 1, folderPath: '/library/Author/Book', status: 'present' }]),
    });
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [fileStat])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const reconciler = makeReconciler();
    const done = awaitScan(repo);
    const { service } = makeService(repo, undefined, undefined, reconciler);
    vi.spyOn(service as unknown as { inspectMediaOverlayFields: () => Promise<unknown> }, 'inspectMediaOverlayFields').mockResolvedValue({
      mediaOverlayAvailable: true,
      mediaOverlayDurationSeconds: 60,
      mediaOverlayCheckedAt: new Date(),
    });

    await service.startScan(1, 'manual');
    await done;

    expect(reconciler.enqueue).toHaveBeenCalledWith([1], { filesChanged: true });
  });
});

describe('regex metadata scan integration', () => {
  const regexConfig = { rules: [{ pattern: '(?<series>[^/]+)/[^/]+$', flags: '' }] };
  function regexRepo(overrides: Record<string, unknown> = {}) {
    return makeRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['regex', 'embedded', 'opfFile'],
        regexMetadata: regexConfig,
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      }),
      ...overrides,
    });
  }

  it('passes the primary relative path and precedence to the shared extraction flow', async () => {
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [makeFileStat()])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = regexRepo();
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { seriesName: 'Book' }, diagnostics: [] });
    await service.startScan(1, 'manual');
    await done;
    expect(regexMetadata.evaluate).toHaveBeenCalledWith(regexConfig, 'Author/Book/book.epub');
    expect(mockMetadata.extractAndSaveWithRegex).toHaveBeenCalledWith(
      1,
      [{ key: 'embedded', absolutePath: '/library/Author/Book/book.epub', format: 'epub' }],
      { seriesName: 'Book' },
      ['regex', 'embedded', 'opfFile'],
      { units: false },
    );
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });

  it.each(['book_per_folder', 'book_per_file'])('refreshes renamed primary paths in %s mode without content changes', async (organizationMode) => {
    const file = makeFileStat({ absolutePath: '/library/Author/Book/renamed.epub', relPath: 'Author/Book/renamed.epub' });
    const folderPath = organizationMode === 'book_per_file' ? file.absolutePath : '/library/Author/Book';
    const walk = { candidates: [makeCandidate(folderPath, [file])], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() };
    mockFindCandidates.mockResolvedValue(walk);
    mockFindLooseCandidates.mockResolvedValue(walk);
    mockStat.mockRejectedValue(Object.assign(new Error('missing old path'), { code: 'ENOENT' }));
    const repo = regexRepo({
      findLibrarySettings: vi.fn().mockResolvedValue({
        allowedFormats: [],
        formatPriority: DEFAULT_FORMAT_PRIORITY,
        metadataPrecedence: ['regex', 'embedded'],
        regexMetadata: regexConfig,
        excludePatterns: [],
        organizationMode,
      }),
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([
        {
          id: 1,
          status: 'present',
          folderPath: organizationMode === 'book_per_file' ? '/library/Author/Book/book.epub' : folderPath,
          primaryFileId: 1,
        },
      ]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile()]),
    });
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { title: 'renamed' }, diagnostics: [] });
    await service.startScan(1, 'manual', true);
    await done;
    expect(regexMetadata.evaluate).toHaveBeenCalledWith(regexConfig, file.relPath);
    expect(mockMetadata.extractAndSaveWithRegex).toHaveBeenCalledWith(1, expect.any(Array), { title: 'renamed' }, ['regex', 'embedded'], {
      units: false,
    });
    expect(repo.failScanJob).not.toHaveBeenCalled();
  });

  it.each([false, true])('refreshes a changed primary identity unless a self write is active (%s)', async (suppressed) => {
    const file = makeFileStat();
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [file])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = regexRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 1, status: 'present', folderPath: '/library/Author/Book', primaryFileId: 2 }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile()]),
    });
    const done = awaitScan(repo);
    const { service, regexMetadata, selfWriteRegistry } = makeService(repo);
    if (suppressed) selfWriteRegistry.begin([file.absolutePath]);
    await service.startScan(1, 'manual', true);
    await done;
    expect(regexMetadata.evaluate).toHaveBeenCalledTimes(suppressed ? 0 : 1);
    selfWriteRegistry.end([file.absolutePath]);
    expect(repo.failScanJob).not.toHaveBeenCalled();
  });

  it.each(['file extraction failed', 'scoring failed after metadata was saved'])('continues later books without retry after %s', async (message) => {
    mockFindCandidates.mockResolvedValue({
      candidates: [
        makeCandidate('/library/Author/Book', [makeFileStat()]),
        makeCandidate('/library/Author/Other', [
          makeFileStat({ absolutePath: '/library/Author/Other/book.epub', relPath: 'Author/Other/book.epub', ino: 2002n }),
        ]),
      ],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = regexRepo();
    repo.createBook
      .mockResolvedValueOnce({ id: 1, status: 'present', folderPath: '/library/Author/Book' })
      .mockResolvedValueOnce({ id: 2, status: 'present', folderPath: '/library/Author/Other' });
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { title: 'Regex title' }, diagnostics: [] });
    mockMetadata.extractAndSaveWithRegex.mockRejectedValueOnce(new Error(message));
    await service.startScan(1, 'manual');
    await done;
    expect(mockMetadata.extractAndSaveWithRegex).toHaveBeenCalledTimes(2);
    expect(mockMetadata.extractAndSaveWithRegex).toHaveBeenNthCalledWith(
      2,
      2,
      expect.any(Array),
      { title: 'Regex title' },
      ['regex', 'embedded', 'opfFile'],
      { units: false },
    );
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
    expect(repo.failScanJob).not.toHaveBeenCalled();
    expect(repo.completeScanJob).toHaveBeenCalled();
    expect(repo.promoteProcessingBookToPresent).toHaveBeenCalledWith(1);
    expect(repo.promoteProcessingBookToPresent).toHaveBeenCalledWith(2);
  });

  it('still uses file metadata when regex evaluation throws before persistence', async () => {
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [makeFileStat()])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = regexRepo();
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    regexMetadata.evaluate.mockRejectedValue(new Error('worker unavailable'));
    await service.startScan(1, 'manual');
    await done;
    expect(mockMetadata.extractAndSaveWithRegex).not.toHaveBeenCalled();
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(repo.failScanJob).not.toHaveBeenCalled();
  });

  it('does not re-extract unchanged books on a full scan after changing rules', async () => {
    mockFindCandidates.mockResolvedValue({
      candidates: [makeCandidate('/library/Author/Book', [makeFileStat()])],
      skippedDirs: new Set(),
      unchangedDirs: new Set(),
      dirMtimes: new Map(),
    });
    const repo = regexRepo({
      findBooksByLibraryFolder: vi.fn().mockResolvedValue([{ id: 1, status: 'present', folderPath: '/library/Author/Book', primaryFileId: 1 }]),
      findBookFilesByLibraryFolder: vi.fn().mockResolvedValue([makeBookFile()]),
    });
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    await service.startScan(1, 'manual', true);
    await done;
    expect(regexMetadata.evaluate).not.toHaveBeenCalled();
    expect(mockMetadata.extractAndSaveWithRegex).not.toHaveBeenCalled();
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });

  function candidatesFor(count: number) {
    return Array.from({ length: count }, (_, index) =>
      makeCandidate(`/library/Author/Book${index}`, [
        makeFileStat({ absolutePath: `/library/Author/Book${index}/book.epub`, relPath: `Author/Book${index}/book.epub`, ino: BigInt(3000 + index) }),
      ]),
    );
  }

  it('falls back per book after a pool failure and skips regex once failures reach the limit', async () => {
    mockFindCandidates.mockResolvedValue({ candidates: candidatesFor(4), skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    const repo = regexRepo();
    for (let index = 0; index < 4; index++)
      repo.createBook.mockResolvedValueOnce({ id: index + 1, status: 'present', folderPath: `/library/Author/Book${index}` });
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    regexMetadata.evaluate.mockResolvedValue({ matched: false, metadata: {}, diagnostics: [{ code: 'timeout' }] });
    await service.startScan(1, 'manual');
    await done;
    expect(regexMetadata.evaluate).toHaveBeenCalledTimes(3);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(4);
    expect(mockMetadata.extractAndSaveWithRegex).not.toHaveBeenCalled();
  });

  it('keeps applying regex to later books after one book hits a pool failure', async () => {
    mockFindCandidates.mockResolvedValue({ candidates: candidatesFor(2), skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    const repo = regexRepo();
    repo.createBook
      .mockResolvedValueOnce({ id: 1, status: 'present', folderPath: '/library/Author/Book0' })
      .mockResolvedValueOnce({ id: 2, status: 'present', folderPath: '/library/Author/Book1' });
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    regexMetadata.evaluate
      .mockResolvedValueOnce({ matched: false, metadata: {}, diagnostics: [{ code: 'busy' }] })
      .mockResolvedValueOnce({ matched: true, metadata: { seriesName: 'Book1' }, diagnostics: [] });
    await service.startScan(1, 'manual');
    await done;
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSaveWithRegex).toHaveBeenCalledWith(
      2,
      expect.any(Array),
      { seriesName: 'Book1' },
      ['regex', 'embedded', 'opfFile'],
      { units: false },
    );
  });

  it('skips regex for the rest of the scan as soon as the rules themselves fail', async () => {
    mockFindCandidates.mockResolvedValue({ candidates: candidatesFor(2), skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    const repo = regexRepo();
    repo.createBook
      .mockResolvedValueOnce({ id: 1, status: 'present', folderPath: '/library/Author/Book0' })
      .mockResolvedValueOnce({ id: 2, status: 'present', folderPath: '/library/Author/Book1' });
    const done = awaitScan(repo);
    const { service, regexMetadata } = makeService(repo);
    regexMetadata.evaluate.mockResolvedValue({ matched: false, metadata: {}, diagnostics: [{ code: 'invalid_pattern', ruleIndex: 0 }] });
    await service.startScan(1, 'manual');
    await done;
    expect(regexMetadata.evaluate).toHaveBeenCalledTimes(1);
    expect(mockMetadata.extractAndSave).toHaveBeenCalledTimes(2);
  });
});

describe('regex metadata outside a scan', () => {
  const regexConfig = { rules: [{ pattern: '^(?<series>[^/]+)/', flags: '' }] };
  const book = { id: 7, libraryId: 1, primaryFileId: 11, status: 'present', folderPath: '/library/Series/Book' };
  const primary = {
    id: 11,
    bookId: 7,
    format: 'epub',
    role: 'content',
    absolutePath: '/library/Series/Book/book.epub',
    relPath: 'Series/Book/book.epub',
    sizeBytes: 10,
    durationSeconds: null,
    mediaOverlayAvailable: false,
    sortOrder: 0,
  };
  function rulesRepo(regexMetadata: unknown) {
    return makeRepo({
      findBookById: vi.fn().mockResolvedValue(book),
      findBookFilesByBookId: vi.fn().mockResolvedValue([primary]),
      findLibrarySettings: vi.fn().mockResolvedValue({ metadataPrecedence: ['regex', 'embedded'], regexMetadata }),
    });
  }

  it('leaves books in libraries without rules to the caller', async () => {
    const repo = rulesRepo(null);
    const { service, regexMetadata } = makeService(repo);
    await expect(service.extractMetadataWithLibraryRules(7)).resolves.toBe(false);
    expect(repo.findBookFilesByBookId).not.toHaveBeenCalled();
    expect(regexMetadata.evaluate).not.toHaveBeenCalled();
  });

  it('applies the rules to the primary file path with the library precedence', async () => {
    const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
    regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { seriesName: 'Series' }, diagnostics: [] });
    await expect(service.extractMetadataWithLibraryRules(7)).resolves.toBe(true);
    expect(regexMetadata.evaluate).toHaveBeenCalledWith(regexConfig, 'Series/Book/book.epub');
    expect(mockMetadata.extractAndSaveWithRegex).toHaveBeenCalledWith(
      7,
      [{ key: 'embedded', absolutePath: '/library/Series/Book/book.epub', format: 'epub' }],
      { seriesName: 'Series' },
      ['regex', 'embedded'],
      { units: false },
    );
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });

  it('brings along how the old name of a moved magazine issue was read', async () => {
    const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
    const previous = { number: '1207' };
    const readIssue = vi.fn().mockResolvedValue(previous);
    Object.assign(regexMetadata, { readIssue });
    regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { seriesName: 'Series', issue: {} }, diagnostics: [] });

    await service.extractMetadataWithLibraryRules(7, 'Series/Book/1207.epub');
    await service.extractMetadataWithLibraryRules(7, 'Series/Book/book.epub');

    expect(readIssue).toHaveBeenCalledExactlyOnceWith(regexConfig, 'Series/Book/1207.epub');
    expect(mockMetadata.extractAndSaveWithRegex.mock.calls.map((call) => call.at(-1))).toEqual([{ units: false, previous }, { units: false }]);
  });

  it('falls back to file metadata when no rule matches the path', async () => {
    const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
    regexMetadata.evaluate.mockResolvedValue({ matched: false, metadata: {}, diagnostics: [] });
    await expect(service.extractMetadataWithLibraryRules(7)).resolves.toBe(true);
    expect(mockMetadata.extractAndSaveWithRegex).not.toHaveBeenCalled();
    expect(mockMetadata.extractAndSave).toHaveBeenCalledWith(7, '/library/Series/Book/book.epub', 'epub');
  });

  it('does not read a book this instance is writing', async () => {
    const { service, regexMetadata, selfWriteRegistry } = makeService(rulesRepo(regexConfig));
    selfWriteRegistry.begin([primary.absolutePath]);
    await expect(service.extractMetadataWithLibraryRules(7)).resolves.toBe(true);
    selfWriteRegistry.end([primary.absolutePath]);
    expect(regexMetadata.evaluate).not.toHaveBeenCalled();
    expect(mockMetadata.extractAndSave).not.toHaveBeenCalled();
  });

  describe('applying saved rules to a book already in the library', () => {
    const rules = { config: regexConfig, precedence: ['embedded', 'regex'] };

    it('writes only rule-decided fields through the metadata service', async () => {
      const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
      regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { seriesName: 'Series' }, diagnostics: [] });
      mockMetadata.applyRegexMetadataRules.mockResolvedValueOnce('updated');

      await expect(service.applyLibraryRulesToBook(book, [primary] as never, rules)).resolves.toBe('updated');
      expect(regexMetadata.evaluate).toHaveBeenCalledWith(regexConfig, 'Series/Book/book.epub');
      expect(mockMetadata.applyRegexMetadataRules).toHaveBeenCalledWith(
        7,
        [{ key: 'embedded', absolutePath: '/library/Series/Book/book.epub', format: 'epub' }],
        { seriesName: 'Series' },
        ['embedded', 'regex'],
        { units: false },
      );
      expect(mockMetadata.extractAndSaveWithRegex).not.toHaveBeenCalled();
    });

    it('tells what a series folder would number an issue whose name has no number', async () => {
      const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
      regexMetadata.evaluate.mockImplementation((config: unknown) =>
        Promise.resolve({
          matched: true,
          metadata: config === regexConfig ? { seriesName: 'Series', issue: { number: null } } : { seriesIndex: '3' },
          diagnostics: [],
        }),
      );

      await service.applyLibraryRulesToBook(book, [primary] as never, rules);

      expect(mockMetadata.applyRegexMetadataRules.mock.calls.at(-1)!.at(-1)).toEqual({ units: false, seriesFolderNumber: '3' });
    });

    it('reports an unchanged book when the rules decide what it already has', async () => {
      const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
      regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { seriesName: 'Series' }, diagnostics: [] });

      await expect(service.applyLibraryRulesToBook(book, [primary] as never, rules)).resolves.toBe('unchanged');
    });

    it('reports a book whose files could not be read', async () => {
      const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
      regexMetadata.evaluate.mockResolvedValue({ matched: true, metadata: { seriesName: 'Series' }, diagnostics: [] });
      mockMetadata.applyRegexMetadataRules.mockResolvedValueOnce('unreadable');

      await expect(service.applyLibraryRulesToBook(book, [primary] as never, rules)).resolves.toBe('file_unavailable');
    });

    it('skips a book no rule matches, one without a primary file, and one being written', async () => {
      const { service, regexMetadata, selfWriteRegistry } = makeService(rulesRepo(regexConfig));
      regexMetadata.evaluate.mockResolvedValue({ matched: false, metadata: {}, diagnostics: [] });
      await expect(service.applyLibraryRulesToBook(book, [primary] as never, rules)).resolves.toBe('skipped');
      await expect(service.applyLibraryRulesToBook({ ...book, primaryFileId: null }, [primary] as never, rules)).resolves.toBe('skipped');
      selfWriteRegistry.begin([primary.absolutePath]);
      await expect(service.applyLibraryRulesToBook(book, [primary] as never, rules)).resolves.toBe('skipped');
      selfWriteRegistry.end([primary.absolutePath]);
      expect(regexMetadata.evaluate).toHaveBeenCalledTimes(1);
      expect(mockMetadata.applyRegexMetadataRules).not.toHaveBeenCalled();
    });

    it('tells a pool failure apart from rules that cannot run', async () => {
      const { service, regexMetadata } = makeService(rulesRepo(regexConfig));
      regexMetadata.evaluate.mockResolvedValueOnce({ matched: false, metadata: {}, diagnostics: [{ code: 'timeout' }] });
      regexMetadata.evaluate.mockResolvedValueOnce({ matched: false, metadata: {}, diagnostics: [{ code: 'invalid_pattern', ruleIndex: 0 }] });

      await expect(service.applyLibraryRulesToBook(book, [primary] as never, rules)).resolves.toBe('rules_unavailable');
      await expect(service.applyLibraryRulesToBook(book, [primary] as never, rules)).resolves.toBe('rules_invalid');
    });
  });
});

// ── Nested library folders ────────────────────────────────────────────────────

describe('nested library folders', () => {
  const outer = { id: 1, path: '/library', libraryId: 1 };
  const inner = { id: 2, path: '/library/comics', libraryId: 2 };

  it('walks the outer folder without the folder of the library nested inside it', async () => {
    const repo = makeRepo({ findAllLibraryRoots: vi.fn().mockResolvedValue([outer, inner]) });
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;

    expect(mockFindCandidates).toHaveBeenCalledWith('/library', [], expect.any(Function), undefined, new Set(['/library/comics']));
    expect(repo.findBooksToClaim).not.toHaveBeenCalled();
  });

  it('moves a book the outer library filed under the nested folder into the nested library before scanning it', async () => {
    const candidate = makeCandidate('/library/comics/Saga', [
      makeFileStat({ absolutePath: '/library/comics/Saga/saga.cbz', relPath: 'Saga/saga.cbz', format: 'cbz' }),
    ]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    const order: string[] = [];
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([inner]),
      findAllLibraryRoots: vi.fn().mockResolvedValue([outer, inner]),
      findBooksToClaim: vi.fn().mockResolvedValue([{ id: 42, libraryId: 1, folderPath: '/library/comics/Saga' }]),
      moveBookToLibrary: vi.fn().mockImplementation(() => {
        order.push('claim');
        return Promise.resolve({
          id: 42,
          libraryId: 2,
          libraryFolderId: 2,
          folderPath: '/library/comics/Saga',
          status: 'present',
          primaryFileId: 7,
          previousLibraryId: 1,
          libraryChanged: true,
        });
      }),
      findBooksByLibraryFolder: vi.fn().mockImplementation(() => {
        order.push('load');
        return Promise.resolve([]);
      }),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(2, 'manual');
    await done;

    expect(repo.findBooksToClaim).toHaveBeenCalledWith([1], 2, ['/library/comics/Saga']);
    expect(repo.moveBookToLibrary).toHaveBeenCalledWith(42, 2, 2, '/library/comics/Saga');
    expect(order).toEqual(['claim', 'load']);
    expect(mockGateway.emitBookTransferred).toHaveBeenCalledWith({ fromLibraryId: 1, toLibraryId: 2, bookIds: [42] });
  });

  it('leaves a book alone while another operation holds the outer library, and skips its folder this scan', async () => {
    const candidate = makeCandidate('/library/comics/Saga', [
      makeFileStat({ absolutePath: '/library/comics/Saga/saga.cbz', relPath: 'Saga/saga.cbz', format: 'cbz' }),
    ]);
    mockFindCandidates.mockResolvedValue({ candidates: [candidate], skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([inner]),
      findAllLibraryRoots: vi.fn().mockResolvedValue([outer, inner]),
      findBooksToClaim: vi.fn().mockResolvedValue([{ id: 42, libraryId: 1, folderPath: '/library/comics/Saga' }]),
    });
    const done = awaitScan(repo);
    const { service, libraryGate } = makeService(repo);
    const release = libraryGate.tryAcquire(1, 'book_merge');

    await service.startScan(2, 'manual');
    await done;
    release?.();

    expect(repo.moveBookToLibrary).not.toHaveBeenCalled();
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('ignores a targeted scan of a path that a nested library owns', async () => {
    const repo = makeRepo({
      findLibraryFolders: vi.fn().mockResolvedValue([outer]),
      findAllLibraryRoots: vi.fn().mockResolvedValue([outer, inner]),
    });
    const { service } = makeService(repo);

    await (service as any).scanBookFolder('/library/comics/Saga/saga.cbz', 1);
    await (service as any).scanBookDirectory('/library/comics/Saga', 1);

    expect(mockBuildSingleCandidate).not.toHaveBeenCalled();
    expect(mockFindCandidates).not.toHaveBeenCalled();
    expect(repo.createBook).not.toHaveBeenCalled();
  });

  it('answers whether a library owns a path, reading the folders once for a burst of events', async () => {
    const repo = makeRepo({ findAllLibraryRoots: vi.fn().mockResolvedValue([outer, inner]) });
    const { service } = makeService(repo);

    await expect(Promise.all([service.ownsPath(1, '/library/Dune/dune.epub'), service.ownsPath(1, '/library/Emma/emma.epub')])).resolves.toEqual([
      true,
      true,
    ]);
    await expect(service.ownsPath(2, '/library/comics/Saga/saga.cbz')).resolves.toBe(true);
    expect(repo.findAllLibraryRoots).toHaveBeenCalledTimes(1);

    service.forgetLibraryRoots();
    await service.ownsPath(1, '/library/Dune/dune.epub');
    expect(repo.findAllLibraryRoots).toHaveBeenCalledTimes(2);
  });

  it('drops an event under a folder another library owns only after reading the folders again', async () => {
    const repo = makeRepo({ findAllLibraryRoots: vi.fn().mockResolvedValue([outer, inner]) });
    const { service } = makeService(repo);
    await service.ownsPath(1, '/library/Dune/dune.epub');

    await expect(service.ownsPath(1, '/library/comics/Saga/saga.cbz')).resolves.toBe(false);
    expect(repo.findAllLibraryRoots).toHaveBeenCalledTimes(2);
  });

  it('keeps an event for its library when the remembered folders are out of date', async () => {
    const replacement = { id: 3, path: '/library/comics', libraryId: 3 };
    const repo = makeRepo({
      findAllLibraryRoots: vi.fn().mockResolvedValueOnce([outer, inner]).mockResolvedValue([outer, replacement]),
    });
    const { service } = makeService(repo);
    await service.ownsPath(1, '/library/Dune/dune.epub');

    await expect(service.ownsPath(3, '/library/comics/Saga/saga.cbz')).resolves.toBe(true);
    await expect(service.ownsPath(2, '/library/comics/Saga/saga.cbz')).resolves.toBe(false);
  });

  it('leaves a path under no known library folder to the library that saw it', async () => {
    const repo = makeRepo({ findAllLibraryRoots: vi.fn().mockResolvedValue([outer, inner]) });
    const { service } = makeService(repo);

    await expect(service.ownsPath(1, '/private/library/Dune/dune.epub')).resolves.toBe(true);
    expect(repo.findAllLibraryRoots).toHaveBeenCalledTimes(1);
  });
});

// ── Scan cost on large libraries (#2349) ──────────────────────────────────────

describe('scan cost on large libraries', () => {
  function newBookFolders(count: number, tracksPerBook = 1): BookCandidate[] {
    return Array.from({ length: count }, (_, index) => {
      const folderPath = `/library/Author/Book ${index + 1}`;
      const files = Array.from({ length: tracksPerBook }, (_, track) =>
        makeFileStat({
          absolutePath: tracksPerBook === 1 ? `${folderPath}/book.epub` : `${folderPath}/part-${track + 1}.mp3`,
          relPath: tracksPerBook === 1 ? `Author/Book ${index + 1}/book.epub` : `Author/Book ${index + 1}/part-${track + 1}.mp3`,
          ino: BigInt(10_000 + index * 100 + track),
        }),
      );
      return makeCandidate(folderPath, files);
    });
  }

  function scanOf(candidates: BookCandidate[]) {
    mockFindCandidates.mockResolvedValue({ candidates, skippedDirs: new Set(), unchangedDirs: new Set(), dirMtimes: new Map() });
  }

  function repoForNewBooks(overrides: Record<string, unknown> = {}) {
    let nextFileId = 1000;
    return makeRepo({
      createBook: vi
        .fn()
        .mockImplementation(({ folderPath }: { folderPath: string }) =>
          Promise.resolve({ id: Number(folderPath.split(' ').pop()), status: 'processing', libraryFolderId: 1, folderPath, libraryId: 1 }),
        ),
      createBookFile: vi.fn().mockImplementation((data: Record<string, unknown>) => Promise.resolve(makeBookFile({ ...data, id: nextFileId++ }))),
      ...overrides,
    });
  }

  /** Lets the scan's closing steps, which run after the job is marked complete, finish. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  }

  it('sends the books a full scan adds to the library page in batches, not one at a time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      scanOf(newBookFolders(45));
      const repo = repoForNewBooks();
      const done = awaitScan(repo);
      const { service } = makeService(repo);

      await service.startScan(1, 'manual');
      await done;
      await settle();

      const batches = (repo.findBookCardData as ReturnType<typeof vi.fn>).mock.calls.map(([ids]) => ids as number[]);
      expect(batches.map((ids) => ids.length)).toEqual([20, 20, 5]);
      expect(batches.flat()).toEqual(Array.from({ length: 45 }, (_, index) => index + 1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports what a full scan adds as new books, between the start and the end of the scan', async () => {
    scanOf(newBookFolders(45));
    const repo = repoForNewBooks();
    const done = awaitScan(repo);
    const { service, newBooks } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;
    await settle();

    expect(newBooks.record.mock.calls.flatMap(([libraryId, ids]) => (libraryId === 1 ? ids : []))).toHaveLength(45);
    expect(newBooks.scanStarted).toHaveBeenCalledExactlyOnceWith(1);
    expect(newBooks.scanEnded).toHaveBeenCalledExactlyOnceWith(1);
    expect(newBooks.scanStarted.mock.invocationCallOrder[0]).toBeLessThan(newBooks.record.mock.invocationCallOrder[0]);
    expect(newBooks.scanEnded.mock.invocationCallOrder[0]).toBeGreaterThan(newBooks.record.mock.invocationCallOrder.at(-1)!);
  });

  it('also ends the scan for the announcer when it fails', async () => {
    const repo = makeRepo({ findAllLibraryRoots: vi.fn().mockRejectedValue(new Error('roots unavailable')) });
    const done = awaitScan(repo);
    const { service, newBooks } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;
    await vi.waitFor(() => expect(newBooks.scanEnded).toHaveBeenCalledExactlyOnceWith(1));
  });

  it('reports no book that is only updated, or that another path had made visible', async () => {
    scanOf(newBookFolders(3));
    const repo = repoForNewBooks();
    repo.promoteProcessingBookToPresent = vi.fn().mockResolvedValue(false);
    repo.createBook = vi
      .fn()
      .mockResolvedValue({ id: 1, status: 'processing', libraryFolderId: 1, folderPath: '/library/Author/Book', libraryId: 1 });
    const done = awaitScan(repo);
    const { service, newBooks } = makeService(repo);
    await service.startScan(1, 'manual');
    await done;
    await settle();
    expect(newBooks.record).not.toHaveBeenCalled();
  });

  it('builds no book cards while nobody has the library open', async () => {
    mockGateway.hasLibraryListeners.mockImplementation(() => false);
    try {
      scanOf(newBookFolders(3));
      const repo = repoForNewBooks();
      const done = awaitScan(repo);
      const { service } = makeService(repo);

      await service.startScan(1, 'manual');
      await done;
      await settle();

      expect(mockGateway.hasLibraryListeners).toHaveBeenCalledWith(1);
      expect(repo.findBookCardData).not.toHaveBeenCalled();
      expect(mockGateway.emitBooksAdded).not.toHaveBeenCalled();
    } finally {
      mockGateway.hasLibraryListeners.mockImplementation(() => true);
    }
  });

  it('fingerprints each file of a new book once while registering it', async () => {
    scanOf(newBookFolders(1, 3));
    const repo = repoForNewBooks();
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;

    expect(mockFingerprint.mock.calls.map(([path]) => path).sort()).toEqual([
      '/library/Author/Book 1/part-1.mp3',
      '/library/Author/Book 1/part-2.mp3',
      '/library/Author/Book 1/part-3.mp3',
    ]);
  });

  it('asks once whether a new book is known in any library, and skips every per-file lookup when it is not', async () => {
    scanOf(newBookFolders(1, 3));
    const repo = repoForNewBooks({
      hasBookFileWithAnyIno: vi.fn().mockResolvedValue(false),
      hasBookFileWithAnyHash: vi.fn().mockResolvedValue(false),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;

    expect(repo.hasBookFileWithAnyIno).toHaveBeenCalledTimes(1);
    expect(repo.hasBookFileWithAnyIno).toHaveBeenCalledWith([10_000n, 10_001n, 10_002n]);
    expect(repo.hasBookFileWithAnyHash).toHaveBeenCalledTimes(1);
    expect(repo.hasBookFileWithAnyHash).toHaveBeenCalledWith(['hash-abc']);
    expect(repo.findMissingBookFileWithContextByIno).not.toHaveBeenCalled();
    expect(repo.findBookFileWithContextByIno).not.toHaveBeenCalled();
    expect(repo.findMissingBookFileWithContextByHash).not.toHaveBeenCalled();
    expect(repo.findBookFileWithContextByHash).not.toHaveBeenCalled();
    expect(repo.moveBookToLibrary).not.toHaveBeenCalled();
    expect(repo.createBook).toHaveBeenCalledTimes(1);
  });

  it('still looks a file up when the one question finds its inode recorded elsewhere', async () => {
    scanOf(newBookFolders(1));
    const repo = repoForNewBooks({ hasBookFileWithAnyHash: vi.fn().mockResolvedValue(false) });
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;

    expect(repo.findMissingBookFileWithContextByIno).toHaveBeenCalledWith(10_000n);
    expect(repo.findBookFileWithContextByIno).toHaveBeenCalledWith(10_000n);
    expect(repo.findMissingBookFileWithContextByHash).not.toHaveBeenCalled();
  });

  it('still stops at a file that cannot be fingerprinted when nothing about the book is known', async () => {
    const loose = makeFileStat({ absolutePath: '/library/loose.epub', relPath: 'loose.epub', ino: 7001n });
    scanOf([makeCandidate('/library/loose.epub', [loose])]);
    mockFingerprint.mockRejectedValue(Object.assign(new Error('I/O error'), { code: 'EIO' }));
    const repo = repoForNewBooks({
      hasBookFileWithAnyIno: vi.fn().mockResolvedValue(false),
      hasBookFileWithAnyHash: vi.fn().mockResolvedValue(false),
    });
    const done = awaitScan(repo);
    const { service } = makeService(repo);

    await service.startScan(1, 'manual');
    await done;

    expect(repo.hasBookFileWithAnyHash).not.toHaveBeenCalled();
    expect(repo.createBook).not.toHaveBeenCalled();
    expect(repo.failScanJob).toHaveBeenCalledWith(expect.any(Number), 'I/O error');
  });
});
