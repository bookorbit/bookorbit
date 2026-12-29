import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildPathExcludeMatcher } from '../../common/fs-walk.utils';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';

import { FileWatcherService, WATCHER_DEBOUNCE_MS } from './file-watcher.service';
import { FileEventProcessorService } from './file-event-processor.service';
import { ScanGateway } from './scan.gateway';
import { ScannerService } from './scanner.service';

function makeService(db: any = {}) {
  const processor = {
    handleUnlink: vi.fn().mockResolvedValue({ type: 'noop' }),
    handleUnlinkDir: vi.fn().mockResolvedValue({ type: 'noop' }),
    handleCreate: vi.fn().mockResolvedValue({ type: 'noop' }),
    reconcileMissingBooks: vi.fn().mockResolvedValue([]),
  } as unknown as FileEventProcessorService;

  const gateway = {
    emitBookMissing: vi.fn(),
    emitBookRestored: vi.fn(),
    emitBookMoved: vi.fn(),
    emitBookTransferred: vi.fn(),
  } as unknown as ScanGateway;

  const scannerService = {
    startScanAsync: vi.fn(),
    scanBookFolderAsync: vi.fn(),
    scanBookDirectoryAsync: vi.fn(),
    isScanRunning: vi.fn().mockReturnValue(false),
    ownsPath: vi.fn().mockResolvedValue(true),
    bufferWatcherNotification: vi.fn(),
    bufferBookMissingEvent: vi.fn(),
    bufferBooksUnavailableNotification: vi.fn(),
    bufferBooksRestoredNotification: vi.fn(),
    reconcileCoverSlotsAsync: vi.fn(),
    refreshRegexMetadataAfterMoveAsync: vi.fn(),
  } as unknown as ScannerService;

  const selfWriteRegistry = new SelfWriteRegistry();
  const service = new FileWatcherService(db, processor, gateway, scannerService, selfWriteRegistry);
  return { service, processor, gateway, scannerService, selfWriteRegistry };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// ── bootstrap resilience ─────────────────────────────────────────────────────

describe('onApplicationBootstrap()', () => {
  it('continues startup when a library watcher fails to bind', async () => {
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce({
          from: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue([{ id: 42, readOnly: true, excludePatterns: ['#SyncVersion'] }]) }),
        })
        .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue([{ path: '/books' }]) }) }),
    };
    const { service } = makeService(db);
    const startWatcher = vi.spyOn(service, 'startWatcher').mockRejectedValue(new Error('Bad file descriptor'));

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();

    expect(startWatcher).toHaveBeenCalledWith(42, ['/books'], true, ['#SyncVersion']);
    await service.onModuleDestroy();
  });
});

// ── process() routing ─────────────────────────────────────────────────────────

describe('process()', () => {
  it('leaves an event under a folder another library owns to that library', async () => {
    const { service, processor, scannerService } = makeService();
    (scannerService as any).ownsPath = vi.fn().mockResolvedValue(false);
    processor.handleCreate = vi.fn();
    processor.handleUnlink = vi.fn();

    await (service as any).process('create', '/books/comics/Saga/saga.cbz', 1);
    await (service as any).process('delete', '/books/comics/Saga/saga.cbz', 1);

    expect((scannerService as any).ownsPath).toHaveBeenCalledWith(1, '/books/comics/Saga/saga.cbz');
    expect(processor.handleCreate).not.toHaveBeenCalled();
    expect(processor.handleUnlink).not.toHaveBeenCalled();
    expect(scannerService.scanBookFolderAsync).not.toHaveBeenCalled();
  });

  it('buffers book-missing when handleUnlink returns book-missing', async () => {
    const { service, processor, gateway, scannerService } = makeService();
    const missing = { type: 'book-missing', libraryId: 1, bookIds: [10, 11] };
    processor.handleUnlink = vi.fn().mockResolvedValue(missing);

    await (service as any).process('delete', '/books/Author/book.epub', 1);

    expect(gateway.emitBookMissing).not.toHaveBeenCalled();
    expect((scannerService as any).bufferBookMissingEvent).toHaveBeenCalledWith(1, [10, 11]);
    expect((scannerService as any).bufferBooksUnavailableNotification).toHaveBeenCalledWith(1, [10, 11]);
  });

  it('falls back to handleUnlinkDir when handleUnlink returns noop on delete', async () => {
    const { service, processor, gateway, scannerService } = makeService();
    const missing = { type: 'book-missing', libraryId: 3, bookIds: [20] };
    processor.handleUnlink = vi.fn().mockResolvedValue({ type: 'noop' });
    processor.handleUnlinkDir = vi.fn().mockResolvedValue(missing);

    await (service as any).process('delete', '/books/Author', 3);

    expect(processor.handleUnlink).toHaveBeenCalledWith('/books/Author', 3, undefined);
    expect(processor.handleUnlinkDir).toHaveBeenCalledWith('/books/Author', 3, undefined);
    expect(gateway.emitBookMissing).not.toHaveBeenCalled();
    expect((scannerService as any).bufferBookMissingEvent).toHaveBeenCalledWith(3, [20]);
    expect((scannerService as any).bufferBooksUnavailableNotification).toHaveBeenCalledWith(3, [20]);
  });

  it('emits book-restored when handleCreate returns book-restored', async () => {
    const { service, processor, gateway, scannerService } = makeService();
    const restored = { type: 'book-restored', libraryId: 1, bookIds: [7] };
    processor.handleCreate = vi.fn().mockResolvedValue(restored);

    await (service as any).process('create', '/books/Author/book.epub', 1);

    expect(processor.handleCreate).toHaveBeenCalledWith('/books/Author/book.epub', 1, undefined);
    expect((gateway as any).emitBookRestored).toHaveBeenCalledWith({ libraryId: 1, bookIds: [7] });
    expect((scannerService as any).bufferBooksRestoredNotification).toHaveBeenCalledWith(1, [7]);
    expect((scannerService as any).reconcileCoverSlotsAsync).toHaveBeenCalledWith([7]);
    expect(gateway.emitBookMissing).not.toHaveBeenCalled();
  });

  it('schedules a folder scan when a file event requires scanning', async () => {
    const { service, processor, scannerService } = makeService();
    const scheduleFolderScanSpy = vi.spyOn(service as any, 'scheduleFolderScan');
    processor.handleCreate = vi.fn().mockResolvedValue({ type: 'scan-required', scope: 'file' });

    await (service as any).process('create', '/books/new.epub', 5);

    expect(scheduleFolderScanSpy).toHaveBeenCalledWith('/books/new.epub', 5);
    expect(scannerService.startScanAsync).not.toHaveBeenCalled();
  });

  it('schedules a targeted directory scan when a directory event requires scanning', async () => {
    const { service, processor, scannerService } = makeService();
    const tempDir = await mkdtemp(join(tmpdir(), 'watcher-dir-create-'));
    processor.handleCreate = vi.fn().mockResolvedValue({ type: 'scan-required', scope: 'directory' });

    try {
      await (service as any).process('create', tempDir, 8);
      expect(scannerService.scanBookDirectoryAsync).toHaveBeenCalledWith(tempDir, 8);
      expect(scannerService.startScanAsync).not.toHaveBeenCalled();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('suppresses folder scan for file creates under a recently created directory while full scan is running', async () => {
    const { service, processor, scannerService } = makeService();
    const scheduleFolderScanSpy = vi.spyOn(service as any, 'scheduleFolderScan');
    const tempDir = await mkdtemp(join(tmpdir(), 'watcher-dir-suppress-'));
    const nestedFile = join(tempDir, 'book.epub');
    processor.handleCreate = vi
      .fn()
      .mockResolvedValueOnce({ type: 'scan-required', scope: 'directory' })
      .mockResolvedValueOnce({ type: 'scan-required', scope: 'file' });

    try {
      await (service as any).process('create', tempDir, 9);
      (scannerService.isScanRunning as vi.Mock).mockReturnValue(true);
      await (service as any).process('create', nestedFile, 9);

      expect(scannerService.scanBookDirectoryAsync).toHaveBeenCalledWith(tempDir, 9);
      // The nested file's folder scan should be suppressed due to recently created dir
      expect(scheduleFolderScanSpy).not.toHaveBeenCalled();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('schedules a folder scan and emits book-moved when handleCreate returns book-moved', async () => {
    const { service, processor, gateway, scannerService } = makeService();
    const scheduleFolderScanSpy = vi.spyOn(service as any, 'scheduleFolderScan');
    const previousRelPaths = new Map([[5, 'Author/old.epub']]);
    processor.handleCreate = vi.fn().mockResolvedValue({ type: 'book-moved', libraryId: 1, bookIds: [5], previousRelPaths });

    await (service as any).process('create', '/books/moved.epub', 1);

    expect((gateway as any).emitBookMoved).toHaveBeenCalledWith({ libraryId: 1, bookIds: [5] });
    expect(scheduleFolderScanSpy).toHaveBeenCalledWith('/books/moved.epub', 1);
    expect(scannerService.refreshRegexMetadataAfterMoveAsync).toHaveBeenCalledWith([5], previousRelPaths);
    expect(scannerService.startScanAsync).not.toHaveBeenCalled();
  });

  it('does not schedule a scan when a create event is already reflected in persisted state', async () => {
    const { service, scannerService } = makeService();
    const scheduleFolderScanSpy = vi.spyOn(service as any, 'scheduleFolderScan');

    await (service as any).process('create', '/books/already-updated.epub', 1);

    expect(scheduleFolderScanSpy).not.toHaveBeenCalled();
    expect(scannerService.scanBookDirectoryAsync).not.toHaveBeenCalled();
  });

  it('emits book-transferred when an event processor result crosses libraries', async () => {
    const { service, processor, gateway, scannerService } = makeService();
    processor.handleUnlink = vi.fn().mockResolvedValue({ type: 'book-transferred', fromLibraryId: 1, toLibraryId: 2, bookIds: [5] });

    await (service as any).process('delete', '/books/moved.epub', 1);

    expect((gateway as any).emitBookTransferred).toHaveBeenCalledWith({ fromLibraryId: 1, toLibraryId: 2, bookIds: [5] });
    expect((gateway as any).emitBookMoved).not.toHaveBeenCalled();
    expect((scannerService as any).bufferBookMissingEvent).not.toHaveBeenCalled();
    expect((scannerService as any).bufferBooksUnavailableNotification).not.toHaveBeenCalled();
  });

  it('emits nothing when both handlers return noop', async () => {
    const { service, gateway } = makeService();

    await (service as any).process('delete', '/nowhere/file.epub', 1);

    expect(gateway.emitBookMissing).not.toHaveBeenCalled();
  });
});

// ── schedule() debounce ───────────────────────────────────────────────────────

describe('schedule() debounce', () => {
  it('debounces rapid events for the same path — process called only once', async () => {
    const { service } = makeService();
    // Register a subscription so the orphaned-timer guard lets events through
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('delete', '/books/file.epub', 1);
    (service as any).schedule('delete', '/books/file.epub', 1);
    (service as any).schedule('delete', '/books/file.epub', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith('delete', '/books/file.epub', 1);
  });

  it('last event type wins when delete and create race for the same path', async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('delete', '/books/file.epub', 1);
    (service as any).schedule('create', '/books/file.epub', 1); // overrides delete

    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith('create', '/books/file.epub', 1);
  });

  it("ignores a hidden entry below the library root - the write path's own temp file", async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    (service as any).watchedRoots.set(1, new Map([['/books', buildPathExcludeMatcher('/books', [], true)]]));
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('create', '/books/Author/Book/.bookorbit-write-abc.mp3', 1);
    (service as any).schedule('delete', '/books/Author/Book/.bookorbit-write-abc.mp3', 1);
    (service as any).schedule('create', '/books/Author/.hidden/book.mp3', 1);
    (service as any).schedule('create', '/books/Author/Book/.DS_Store', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).not.toHaveBeenCalled();
  });

  it('still processes events under a library root that is itself hidden', async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    (service as any).watchedRoots.set(1, new Map([['/mnt/.private/books', buildPathExcludeMatcher('/mnt/.private/books', [], true)]]));
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('create', '/mnt/.private/books/Author/book.mp3', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).toHaveBeenCalledWith('create', '/mnt/.private/books/Author/book.mp3', 1);
  });

  it('does not debounce events for different paths', async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('delete', '/books/file-a.epub', 1);
    (service as any).schedule('delete', '/books/file-b.epub', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).toHaveBeenCalledTimes(2);
  });

  it('defers a self-write event until the write is released', async () => {
    const { service, selfWriteRegistry } = makeService();
    const path = '/books/file.epub';
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);
    selfWriteRegistry.begin([path]);

    (service as any).schedule('create', path, 1);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);

    expect(processSpy).not.toHaveBeenCalled();
    expect((service as any).pendingTimers.has(path)).toBe(true);

    selfWriteRegistry.end([path]);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);

    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith('create', path, 1);
    expect((service as any).pendingTimers.has(path)).toBe(false);
  });

  it('processes the latest event after a self-write is released', async () => {
    const { service, selfWriteRegistry } = makeService();
    const path = '/books/file.epub';
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);
    selfWriteRegistry.begin([path]);

    (service as any).schedule('delete', path, 1);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);
    (service as any).schedule('create', path, 1);
    selfWriteRegistry.end([path]);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);

    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith('create', path, 1);
  });

  it('does not scan a deferred self-write event when persisted state already matches', async () => {
    const { service, scannerService, selfWriteRegistry } = makeService();
    const path = '/books/file.epub';
    (service as any).subscriptions.set(1, []);
    const scheduleFolderScanSpy = vi.spyOn(service as any, 'scheduleFolderScan');
    selfWriteRegistry.begin([path]);

    (service as any).schedule('create', path, 1);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);
    selfWriteRegistry.end([path]);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);

    expect(scheduleFolderScanSpy).not.toHaveBeenCalled();
    expect(scannerService.scanBookDirectoryAsync).not.toHaveBeenCalled();
  });

  it('scans a deferred event when an external change differs after release', async () => {
    const { service, processor, selfWriteRegistry } = makeService();
    const path = '/books/file.epub';
    (service as any).subscriptions.set(1, []);
    const scheduleFolderScanSpy = vi.spyOn(service as any, 'scheduleFolderScan');
    processor.handleCreate = vi.fn().mockResolvedValue({ type: 'scan-required', scope: 'file' });
    selfWriteRegistry.begin([path]);

    (service as any).schedule('create', path, 1);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);
    selfWriteRegistry.end([path]);
    await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);

    expect(scheduleFolderScanSpy).toHaveBeenCalledWith(path, 1);
  });
});

// ── reconcile() ───────────────────────────────────────────────────────────────

describe('reconcile()', () => {
  it('emits book-restored for each restored result from reconcileMissingBooks', async () => {
    const { service, processor, gateway, scannerService } = makeService();
    (service as any).subscriptions.set(1, []);
    (processor.reconcileMissingBooks as vi.Mock).mockResolvedValue([
      { type: 'book-restored', libraryId: 1, bookIds: [10, 11] },
      { type: 'book-restored', libraryId: 2, bookIds: [20] },
    ]);

    await (service as any).reconcile();

    expect(gateway.emitBookRestored).toHaveBeenCalledTimes(2);
    expect(gateway.emitBookRestored).toHaveBeenCalledWith({ libraryId: 1, bookIds: [10, 11] });
    expect(gateway.emitBookRestored).toHaveBeenCalledWith({ libraryId: 2, bookIds: [20] });
    expect((scannerService as any).bufferBooksRestoredNotification).toHaveBeenCalledWith(1, [10, 11]);
    expect((scannerService as any).bufferBooksRestoredNotification).toHaveBeenCalledWith(2, [20]);
  });

  it('buffers book-missing and emits move or transfer results from reconcileMissingBooks', async () => {
    const { service, processor, gateway, scannerService } = makeService();
    (service as any).subscriptions.set(1, []);
    (processor.reconcileMissingBooks as vi.Mock).mockResolvedValue([
      { type: 'book-missing', libraryId: 1, bookIds: [20] },
      { type: 'book-moved', libraryId: 1, bookIds: [30] },
      { type: 'book-transferred', fromLibraryId: 1, toLibraryId: 2, bookIds: [40] },
    ]);

    await (service as any).reconcile();

    expect(gateway.emitBookMissing).not.toHaveBeenCalled();
    expect((scannerService as any).bufferBookMissingEvent).toHaveBeenCalledWith(1, [20]);
    expect((scannerService as any).bufferBooksUnavailableNotification).toHaveBeenCalledWith(1, [20]);
    expect(gateway.emitBookMoved).toHaveBeenCalledWith({ libraryId: 1, bookIds: [30] });
    expect((gateway as any).emitBookTransferred).toHaveBeenCalledWith({ fromLibraryId: 1, toLibraryId: 2, bookIds: [40] });
    expect((scannerService as any).reconcileCoverSlotsAsync).toHaveBeenCalledWith([30]);
    expect((scannerService as any).reconcileCoverSlotsAsync).toHaveBeenCalledWith([40]);
    expect((scannerService as any).reconcileCoverSlotsAsync).not.toHaveBeenCalledWith([20]);
  });

  it('emits book-transferred from cross-library reconcile results', async () => {
    const { service, processor, gateway } = makeService();
    (service as any).subscriptions.set(1, []);
    (service as any).subscriptions.set(2, []);
    (processor.reconcileMissingBooks as vi.Mock).mockResolvedValue([{ type: 'book-transferred', fromLibraryId: 1, toLibraryId: 2, bookIds: [50] }]);

    (service as any).scheduleCrossLibraryReconcile();
    await vi.advanceTimersByTimeAsync(1500);

    expect(processor.reconcileMissingBooks).toHaveBeenCalledWith([1, 2]);
    expect((gateway as any).emitBookTransferred).toHaveBeenCalledWith({ fromLibraryId: 1, toLibraryId: 2, bookIds: [50] });
    expect(gateway.emitBookMoved).not.toHaveBeenCalled();
  });

  it('does nothing when reconcileMissingBooks returns empty', async () => {
    const { service, gateway } = makeService();
    (service as any).subscriptions.set(1, []);

    await (service as any).reconcile();

    expect(gateway.emitBookRestored).not.toHaveBeenCalled();
  });

  it('does nothing when no libraries are being watched', async () => {
    const { service, processor, gateway } = makeService();

    await (service as any).reconcile();

    expect(processor.reconcileMissingBooks).not.toHaveBeenCalled();
    expect(gateway.emitBookRestored).not.toHaveBeenCalled();
  });
});

// ── scheduleFolderScan() debounce ─────────────────────────────────────────────

describe('scheduleFolderScan() debounce', () => {
  it('debounces multiple events for files in the same folder — scan triggered once', async () => {
    const { service, scannerService } = makeService();

    (service as any).scheduleFolderScan('/books/Author/Book/file1.epub', 1);
    (service as any).scheduleFolderScan('/books/Author/Book/file2.epub', 1);
    (service as any).scheduleFolderScan('/books/Author/Book/file3.epub', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(scannerService.scanBookFolderAsync).toHaveBeenCalledTimes(1);
  });

  it('fires separate scans for files in different folders', async () => {
    const { service, scannerService } = makeService();

    (service as any).scheduleFolderScan('/books/Author/BookA/file.epub', 1);
    (service as any).scheduleFolderScan('/books/Author/BookB/file.epub', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(scannerService.scanBookFolderAsync).toHaveBeenCalledTimes(2);
  });

  it('fires separate scans for root-level files because each file is its own book candidate', async () => {
    const { service, scannerService } = makeService();
    (service as any).watchedRoots.set(1, new Map([['/books', buildPathExcludeMatcher('/books', [], true)]]));

    (service as any).scheduleFolderScan('/books/first.epub', 1);
    (service as any).scheduleFolderScan('/books/second.epub', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(scannerService.scanBookFolderAsync).toHaveBeenCalledWith('/books/first.epub', 1);
    expect(scannerService.scanBookFolderAsync).toHaveBeenCalledWith('/books/second.epub', 1);
    expect(scannerService.scanBookFolderAsync).toHaveBeenCalledTimes(2);
  });

  it('uses the last filePath when the same folder has multiple rapid events', async () => {
    const { service, scannerService } = makeService();

    (service as any).scheduleFolderScan('/books/Author/Book/first.epub', 1);
    (service as any).scheduleFolderScan('/books/Author/Book/last.epub', 1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(scannerService.scanBookFolderAsync).toHaveBeenCalledWith('/books/Author/Book/last.epub', 1);
  });
});

// ── orphaned timer guard ──────────────────────────────────────────────────────

describe('orphaned timer guard', () => {
  it('silently drops events for unwatched libraries', async () => {
    const { service } = makeService();
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('create', '/books/new.epub', 99);
    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).not.toHaveBeenCalled();
  });
});

// ── dir-level coalescing ──────────────────────────────────────────────────────

describe('dir-level coalescing', () => {
  it('drops individual file events when folder scan is pending for parent dir', async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).pendingFolderScanTimers.set('1:/books/Author/Book', { timer: setTimeout(() => {}, 10000), libraryId: 1 });

    (service as any).schedule('create', '/books/Author/Book/file.epub', 1);
    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).not.toHaveBeenCalled();
  });

  it('processes events when no folder scan is pending', async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('create', '/books/Author/Book/file.epub', 1);
    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).toHaveBeenCalledTimes(1);
  });
});

// ── pause / resume ────────────────────────────────────────────────────────────

// Bulk rename and book move stop the watcher only so it will not react to their own writes. They
// used to do that with stopWatcher, whose close() releases one operating system handle per watched
// directory: 9.5s of blocking work across 944 directories on a real library, before a single file
// moved, and then a full re-walk to rebuild it. Event delivery is gated on library membership in
// `subscriptions`, so dropping the entry gives the same isolation at no cost.
describe('pauseWatcher() / resumeWatcher()', () => {
  it('drops events while paused and delivers them again after resuming', async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    expect(service.pauseWatcher(1)).toBe(true);

    (service as any).schedule('create', '/books/during-pause.epub', 1);
    vi.runAllTimers();
    await Promise.resolve();
    expect(processSpy).not.toHaveBeenCalled();

    expect(service.resumeWatcher(1)).toBe(true);

    (service as any).schedule('create', '/books/after-resume.epub', 1);
    vi.runAllTimers();
    await Promise.resolve();
    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith('create', '/books/after-resume.epub', 1);
  });

  it('discards events that were already pending when the pause began', async () => {
    const { service } = makeService();
    (service as any).subscriptions.set(1, []);
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    (service as any).schedule('create', '/books/inflight.epub', 1);
    service.pauseWatcher(1);
    service.resumeWatcher(1);

    vi.runAllTimers();
    await Promise.resolve();

    expect(processSpy).not.toHaveBeenCalled();
  });

  it('keeps the watcher instance rather than closing it', () => {
    const { service } = makeService();
    const close = vi.fn().mockResolvedValue(undefined);
    const sub = { close } as any;
    (service as any).subscriptions.set(1, [sub]);

    service.pauseWatcher(1);

    // Closing is the blocking work this whole change exists to avoid.
    expect(close).not.toHaveBeenCalled();
    expect((service as any).pausedWatchers.get(1)).toEqual([sub]);

    service.resumeWatcher(1);

    expect(close).not.toHaveBeenCalled();
    expect((service as any).subscriptions.get(1)).toEqual([sub]);
    expect((service as any).pausedWatchers.has(1)).toBe(false);
  });

  it('reports when there was no live watcher to pause', () => {
    const { service } = makeService();

    expect(service.pauseWatcher(7)).toBe(false);
    expect(service.resumeWatcher(7)).toBe(false);
  });

  it('closes a paused watcher when the library is stopped outright', async () => {
    const { service } = makeService();
    const close = vi.fn().mockResolvedValue(undefined);
    (service as any).subscriptions.set(1, [{ close } as any]);

    service.pauseWatcher(1);
    await service.stopWatcher(1);

    // A paused watcher still owns handles, so a real stop must release them.
    expect(close).toHaveBeenCalledTimes(1);
    expect((service as any).pausedWatchers.has(1)).toBe(false);
    // The run that paused it resumes later and must not bring back a watcher that was switched off.
    expect(service.resumeWatcher(1)).toBe(false);
    expect((service as any).subscriptions.has(1)).toBe(false);
  });

  it('closes a paused watcher on shutdown', async () => {
    const { service } = makeService();
    const close = vi.fn().mockResolvedValue(undefined);
    (service as any).subscriptions.set(1, [{ close } as any]);

    service.pauseWatcher(1);
    await service.onModuleDestroy();

    expect(close).toHaveBeenCalledTimes(1);
  });
});

// A real chokidar watcher over a real directory, because the whole fix rests on the claim that a
// paused watcher delivers nothing and a resumed one delivers again.
describe('read-only library polling', () => {
  it('discovers an externally created file', async () => {
    vi.useRealTimers();
    const dir = await mkdtemp(join(tmpdir(), 'bookorbit-polling-'));
    const { service } = makeService();
    const { writeFile } = await import('fs/promises');
    const process = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);
    try {
      await service.startWatcher(1, [dir], true);
      const added = join(dir, 'external.epub');
      await writeFile(added, 'book');
      await vi.waitFor(() => expect(process.mock.calls.some((call) => call[1] === added)).toBe(true), { timeout: 15000, interval: 200 });
    } finally {
      await service.onModuleDestroy();
      await rm(dir, { recursive: true, force: true });
      vi.useFakeTimers();
    }
  }, 20000);
});

describe('pauseWatcher() against a real filesystem', () => {
  it('ignores a file created while paused and sees one created after resuming', async () => {
    vi.useRealTimers();
    const { writeFile } = await import('fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'bookorbit-watcher-'));
    const { service } = makeService();
    const processSpy = vi.spyOn(service as any, 'process').mockResolvedValue(undefined);

    const settle = () => new Promise((resolve) => setTimeout(resolve, WATCHER_DEBOUNCE_MS * 4));

    try {
      await service.startWatcher(1, [dir]);

      service.pauseWatcher(1);
      await writeFile(join(dir, 'while-paused.epub'), 'x');
      await settle();
      expect(processSpy).not.toHaveBeenCalled();

      service.resumeWatcher(1);
      await writeFile(join(dir, 'after-resume.epub'), 'x');
      await settle();

      const seen = processSpy.mock.calls.map((call) => call[1]);
      expect(seen).toContain(join(dir, 'after-resume.epub'));
      expect(seen).not.toContain(join(dir, 'while-paused.epub'));
    } finally {
      await service.onModuleDestroy();
      await rm(dir, { recursive: true, force: true });
      vi.useFakeTimers();
    }
  }, 20000);
});
