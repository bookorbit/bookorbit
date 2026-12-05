import { ScannerRepository } from './scanner.repository';

type QueryKind = 'select' | 'insert' | 'update' | 'delete';

type ChainState = {
  proxy: any;
  mocks: Record<string, vi.Mock>;
};

function makeChain(initialResult: unknown): ChainState {
  let result = initialResult;
  const mocks: Record<string, vi.Mock> = {};
  const proxy = new Proxy(
    {},
    {
      get(_target, key) {
        if (key === 'then') {
          return (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
            Promise.resolve(result).then(onFulfilled, onRejected);
        }
        if (key === '__setResult') {
          return (next: unknown) => {
            result = next;
          };
        }
        const method = String(key);
        if (!mocks[method]) {
          mocks[method] = vi.fn(() => proxy);
        }
        return mocks[method];
      },
    },
  );

  return { proxy, mocks };
}

function makeDb() {
  const queues: Record<QueryKind, unknown[]> = { select: [], insert: [], update: [], delete: [] };
  const chains: Record<QueryKind, ChainState[]> = { select: [], insert: [], update: [], delete: [] };

  const next = (kind: QueryKind) => {
    const state = makeChain(queues[kind].length > 0 ? queues[kind].shift() : []);
    chains[kind].push(state);
    return state.proxy;
  };

  const db: any = {};
  Object.assign(db, {
    execute: vi.fn().mockResolvedValue(undefined),
    select: vi.fn(() => next('select')),
    insert: vi.fn(() => next('insert')),
    update: vi.fn(() => next('update')),
    delete: vi.fn(() => next('delete')),
    transaction: vi.fn((callback: (tx: unknown) => unknown) => callback(db)),
  });

  return {
    queues,
    chains,
    db,
  };
}

function makeRepo() {
  const fixture = makeDb();
  return { ...fixture, repo: new ScannerRepository(fixture.db as any) };
}

describe('ScannerRepository', () => {
  it('handles scan job lifecycle writes', async () => {
    const { repo, queues, db, chains } = makeRepo();
    queues.insert.push([{ id: 501, libraryId: 3, triggeredBy: 'manual' }]);

    const job = await repo.createScanJob(3, 'manual');
    await repo.completeScanJob(501, { addedCount: 1, updatedCount: 2, missingCount: 3 });
    await repo.failScanJob(501, 'failed');
    await repo.failAllRunningJobs('restart');

    expect(job).toEqual({ id: 501, libraryId: 3, triggeredBy: 'manual' });
    expect(db.update).toHaveBeenCalledTimes(3);
    expect(chains.update[0].mocks.set).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', addedCount: 1 }));
    expect(chains.update[1].mocks.set).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorMessage: 'failed' }));
    expect(chains.update[2].mocks.set).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', errorMessage: 'restart' }));
  });

  it('reads library folders/settings and returns null when rows are absent', async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([{ id: 1, path: '/books' }]);
    queues.select.push([
      {
        allowedFormats: ['epub'],
        formatPriority: ['epub'],
        metadataPrecedence: ['opfFile', 'embedded'],
        excludePatterns: [],
        organizationMode: 'book_per_folder',
      },
    ]);
    queues.select.push([]);
    queues.select.push([{ path: '/books' }]);
    queues.select.push([]);

    await expect(repo.findLibraryFolders(1)).resolves.toEqual([{ id: 1, path: '/books' }]);
    await expect(repo.findLibrarySettings(1)).resolves.toEqual({
      allowedFormats: ['epub'],
      formatPriority: ['epub'],
      metadataPrecedence: ['opfFile', 'embedded'],
      excludePatterns: [],
      organizationMode: 'book_per_folder',
    });
    await expect(repo.findLibrarySettings(2)).resolves.toBeNull();
    await expect(repo.findLibraryFolderPath(1)).resolves.toBe('/books');
    await expect(repo.findLibraryFolderPath(2)).resolves.toBeNull();
  });

  it('reads library name and returns null when missing', async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([{ name: 'Shelf One' }]);
    queues.select.push([]);

    await expect(repo.findLibraryName(1)).resolves.toBe('Shelf One');
    await expect(repo.findLibraryName(2)).resolves.toBeNull();
  });

  it('returns unique accessible user ids including explicit library access and superusers', async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([{ userId: 2 }, { userId: 3 }]);
    queues.select.push([{ userId: 1 }, { userId: 3 }]);

    await expect(repo.findLibraryAccessibleUserIds(9)).resolves.toEqual([2, 3, 1]);
  });

  it('creates and updates books, including primary file reassignment and missing state', async () => {
    const { repo, queues, db, chains } = makeRepo();
    queues.insert.push([{ id: 11, libraryId: 9, folderPath: '/books/Book', status: 'present' }]);
    queues.insert.push([]);

    const created = await repo.createBook({ libraryId: 9, libraryFolderId: 3, folderPath: '/books/Book', status: 'present' } as any);
    await repo.updateBookStatus(11, 'missing');
    await repo.updateBookPrimaryFile(11, 77);
    await repo.updateBookPrimaryFile(11, null);
    await repo.markBooksAsMissing([11, 12]);

    expect(created).toEqual({ id: 11, libraryId: 9, folderPath: '/books/Book', status: 'present' });
    // The book and its metadata row commit together.
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.insert).toHaveBeenCalledTimes(2);
    expect(chains.insert[0].mocks.onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(chains.insert[1].mocks.onConflictDoNothing).toHaveBeenCalledTimes(1);
    expect(db.update).toHaveBeenCalledTimes(4);
  });

  it('promotes processing books to present and reports whether a row changed', async () => {
    const { repo, queues } = makeRepo();
    queues.update.push([{ id: 10 }]);
    queues.update.push([]);

    await expect(repo.promoteProcessingBookToPresent(10)).resolves.toBe(true);
    await expect(repo.promoteProcessingBookToPresent(99)).resolves.toBe(false);
  });

  it('queries book/file lookups with optional scope variants', async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([{ id: 1, status: 'present', folderPath: '/books/A', primaryFileId: 90 }]);
    queues.select.push([{ bookId: 1, absolutePath: '/books/A/book.epub', format: 'epub' }]);
    queues.select.push([{ id: 7, absolutePath: '/books/A/book.epub' }]);
    queues.select.push([
      { id: 90, bookId: 1, absolutePath: '/books/A/book.epub', relPath: 'A/book.epub', ino: 999n, sizeBytes: 10, mtime: new Date(), fileHash: 'x' },
    ]);
    queues.select.push([{ id: 15, bookId: 1, libraryId: 4, primaryFileId: 90, libraryFolderPath: '/books' }]);
    queues.select.push([{ id: 16, bookId: 2, libraryId: 5, primaryFileId: 91, libraryFolderPath: '/books' }]);
    queues.select.push([{ id: 3, folderPath: '/books/A' }]);
    queues.select.push([{ id: 4, folderPath: '/books/B' }]);
    queues.select.push([{ id: 8, folderPath: '/books/A', status: 'missing' }]);
    queues.select.push([]);
    queues.select.push([{ id: 11, folderPath: '/books/A', status: 'missing' }]);
    queues.select.push([{ id: 12, folderPath: '/books/B', status: 'missing' }]);

    await expect(repo.findBooksByLibraryFolder(4)).resolves.toEqual([{ id: 1, status: 'present', folderPath: '/books/A', primaryFileId: 90 }]);
    await expect(repo.findPrimaryBookFilesByLibrary(4)).resolves.toEqual([{ bookId: 1, absolutePath: '/books/A/book.epub', format: 'epub' }]);
    await expect(repo.findPrimaryBookFilesByBookId(1)).resolves.toEqual([{ id: 7, absolutePath: '/books/A/book.epub' }]);
    await expect(repo.findBookFilesByLibraryFolder(4)).resolves.toEqual([
      {
        id: 90,
        bookId: 1,
        absolutePath: '/books/A/book.epub',
        relPath: 'A/book.epub',
        ino: 999n,
        sizeBytes: 10,
        mtime: expect.any(Date),
        fileHash: 'x',
      },
    ]);
    await expect(repo.findBookFileByAbsolutePath('/books/A/book.epub')).resolves.toEqual({
      id: 15,
      bookId: 1,
      libraryId: 4,
      primaryFileId: 90,
      libraryFolderPath: '/books',
    });
    await expect(repo.findBookFileByAbsolutePath('/books/B/book.epub', 5)).resolves.toEqual({
      id: 16,
      bookId: 2,
      libraryId: 5,
      primaryFileId: 91,
      libraryFolderPath: '/books',
    });
    await expect(repo.findBooksByFolderPath('/books/A')).resolves.toEqual([{ id: 3, folderPath: '/books/A' }]);
    await expect(repo.findBooksByFolderPath('/books/B', 5)).resolves.toEqual([{ id: 4, folderPath: '/books/B' }]);
    await expect(repo.findMissingBookByFolderPath('/books/A')).resolves.toEqual({ id: 8, folderPath: '/books/A', status: 'missing' });
    await expect(repo.findMissingBookByFolderPath('/books/B', 5)).resolves.toBeNull();
    await expect(repo.findMissingBooksByFolderPath('/books/A')).resolves.toEqual([{ id: 11, folderPath: '/books/A', status: 'missing' }]);
    await expect(repo.findMissingBooksByFolderPath('/books/B', 5)).resolves.toEqual([{ id: 12, folderPath: '/books/B', status: 'missing' }]);
  });

  it('includes the owning library cover ratio in scanner book-card data', async () => {
    const { repo, queues, db, chains } = makeRepo();
    queues.select.push([
      {
        id: 1,
        status: 'present',
        coverAspectRatio: '1/1',
        primaryFileId: 10,
        folderPath: '/books/Audio',
        addedAt: new Date('2026-01-01T00:00:00.000Z'),
        title: 'Audio',
      },
    ]);
    queues.select.push([]);
    queues.select.push([{ bookId: 1, id: 10, format: 'm4b', role: 'primary', sizeBytes: 123 }]);
    queues.select.push([]);

    const result = await repo.findBookCardData([1]);

    expect(result.rows).toEqual([
      expect.objectContaining({
        id: 1,
        coverAspectRatio: '1/1',
      }),
    ]);
    expect(db.select.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ libraryId: expect.anything(), coverAspectRatio: expect.anything() }));
    expect(chains.select[0]?.mocks.innerJoin).toHaveBeenCalledTimes(1);
  });

  it('creates and updates book files and supports hash lookup', async () => {
    const { repo, queues, chains, db } = makeRepo();
    queues.select.push([{ id: 50, fileHash: 'abc123' }]);
    queues.insert.push([{ id: 300, absolutePath: '/books/C/book.epub', fileHash: 'abc123' }]);
    queues.update.push([]); // orphan-sync update inside createBookFile
    queues.update.push([{ id: 300, absolutePath: '/books/C/book.epub', fileHash: 'abc123', format: 'epub' }]);

    await expect(repo.findBookFileByHash('abc123', 9)).resolves.toEqual({ id: 50, fileHash: 'abc123' });
    await expect(repo.createBookFile({ bookId: 1, libraryFolderId: 9, absolutePath: '/books/C/book.epub' } as any)).resolves.toEqual({
      id: 300,
      absolutePath: '/books/C/book.epub',
      fileHash: 'abc123',
    });
    await expect(repo.updateBookFile(300, { format: 'epub' } as any)).resolves.toEqual({
      id: 300,
      absolutePath: '/books/C/book.epub',
      fileHash: 'abc123',
      format: 'epub',
    });
    expect(chains.update[1].mocks.set).toHaveBeenCalledWith(expect.objectContaining({ format: 'epub' }));
    expect(db.insert).toHaveBeenCalledTimes(1);
  });

  it('discards a stale repair before writing file state or invalidating reading progress', async () => {
    const { repo, queues, db } = makeRepo();
    const expected = { bookId: 1, libraryFolderId: 2, absolutePath: '/books/sample.epub', fileHash: 'old', updatedAt: new Date(1000) };
    queues.select.push([{ ...expected, path: expected.absolutePath, updatedAt: new Date(2000), fileHash: 'newer' }]);
    await expect(repo.updateBookFile(3, { fileHash: 'observed' }, expected)).resolves.toBeUndefined();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('handles missing/present transitions and moving books across libraries', async () => {
    const { repo, queues, db } = makeRepo();
    queues.select.push([
      { id: 1, status: 'missing' },
      { id: 2, status: 'missing' },
    ]);
    queues.update.push([]);
    queues.select.push([{ id: 99, libraryId: 5, libraryFolderId: 6, folderPath: '/source/Book', status: 'missing' }]);
    queues.update.push([{ id: 99, libraryId: 7, libraryFolderId: 8, folderPath: '/dest/Book', status: 'present' }]);
    queues.select.push([]);

    await expect(repo.findMissingBooksForLibraries([7, 8])).resolves.toEqual([
      { id: 1, status: 'missing' },
      { id: 2, status: 'missing' },
    ]);
    await repo.markBooksAsPresent([1, 2]);
    await expect(repo.moveBookToLibrary(99, 7, 8, '/dest/Book')).resolves.toEqual({
      id: 99,
      libraryId: 7,
      libraryFolderId: 8,
      folderPath: '/dest/Book',
      status: 'present',
      previousLibraryId: 5,
      libraryChanged: true,
    });
    await expect(repo.moveBookToLibrary(100, 7, 8, '/dest/Missing')).resolves.toBeNull();

    expect(db.update).toHaveBeenCalledTimes(2);
  });

  it('supports context lookups by inode/hash and file deletion', async () => {
    const { repo, queues, db } = makeRepo();
    queues.select.push([{ id: 1, bookId: 1 }]);
    queues.select.push([{ id: 2, bookId: 2 }]);
    queues.select.push([{ id: 10, file: { id: 10, ino: 123n } }]);
    queues.select.push([{ id: 11, file: { id: 11, ino: 124n } }]);
    queues.select.push([{ id: 12, file: { id: 12, fileHash: 'x' } }]);
    queues.select.push([{ id: 13, file: { id: 13, fileHash: 'y' } }]);
    queues.select.push([{ id: 14, file: { id: 14, fileHash: 'z' } }]);
    queues.select.push([{ id: 15, file: { id: 15, fileHash: 'zz' } }]);
    queues.select.push([{ id: 20, bookId: 4, absolutePath: '/books/D/book.epub' }]);
    queues.select.push([{ id: 21, bookId: 5, absolutePath: '/books/E/book.epub' }]);

    await expect(repo.findBookFilesByBookId(1)).resolves.toEqual([{ id: 1, bookId: 1 }]);
    await expect(repo.findBookFilesByBookIds([1, 2])).resolves.toEqual([{ id: 2, bookId: 2 }]);
    await expect(repo.findBookFileWithContextByIno(123)).resolves.toEqual({ id: 10, file: { id: 10, ino: 123n } });
    await expect(repo.findBookFileWithContextByIno(124, 4)).resolves.toEqual({ id: 11, file: { id: 11, ino: 124n } });
    await expect(repo.findMissingBookFileWithContextByIno(125)).resolves.toEqual({ id: 12, file: { id: 12, fileHash: 'x' } });
    await expect(repo.findBookFileWithContextByHash('abc')).resolves.toEqual({ id: 13, file: { id: 13, fileHash: 'y' } });
    await expect(repo.findMissingBookFileWithContextByHash('def')).resolves.toEqual({ id: 14, file: { id: 14, fileHash: 'z' } });
    await expect(repo.findBookFileByAbsolutePath('/books/D/book.epub', 4)).resolves.toEqual({
      id: 15,
      file: { id: 15, fileHash: 'zz' },
    });
    await expect(repo.findBookFilesByBookId(4)).resolves.toEqual([{ id: 20, bookId: 4, absolutePath: '/books/D/book.epub' }]);
    await expect(repo.findBookFilesByBookIds([4, 5])).resolves.toEqual([{ id: 21, bookId: 5, absolutePath: '/books/E/book.epub' }]);
    await repo.deleteBookFile(21);
    await repo.updateBookFolderPath(4, '/books/D');

    // Keeping the file's reading sessions and deleting it commit in one transaction.
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.execute).toHaveBeenCalledTimes(2);
    expect(db.update).toHaveBeenCalledTimes(1);
  });

  it('finds books by id and returns null when absent', async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([{ id: 44, folderPath: '/books/Found' }]);
    queues.select.push([]);
    queues.select.push([{ id: 44, libraryId: 1, status: 'missing' }]);

    await expect(repo.findBookById(44)).resolves.toEqual({ id: 44, folderPath: '/books/Found' });
    await expect(repo.findBookById(45)).resolves.toBeNull();
    await expect(repo.findBooksByIds([44, 45])).resolves.toEqual([{ id: 44, libraryId: 1, status: 'missing' }]);
  });

  it('returns empty card data for empty input and aggregates card data for requested books', async () => {
    const { repo, queues } = makeRepo();
    await expect(repo.findBookCardData([])).resolves.toEqual({ rows: [], authorRows: [], fileRows: [], genreRows: [] });

    queues.select.push([{ id: 1, title: 'Book One', lockedFields: [] }]);
    queues.select.push([{ bookId: 1, name: 'Author One' }]);
    queues.select.push([{ bookId: 1, id: 10, format: 'epub', role: 'content' }]);
    queues.select.push([{ bookId: 1, name: 'Fiction' }]);

    await expect(repo.findBookCardData([1])).resolves.toEqual({
      rows: [{ id: 1, title: 'Book One', lockedFields: [] }],
      authorRows: [{ bookId: 1, name: 'Author One' }],
      fileRows: [{ bookId: 1, id: 10, format: 'epub', role: 'content' }],
      genreRows: [{ bookId: 1, name: 'Fiction' }],
    });
  });

  it('loads a versioned directory scan-state snapshot', async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([
      { version: 7, dirPath: '/books/a', lastSeenMtimeMs: 100 },
      { version: 7, dirPath: '/books/b', lastSeenMtimeMs: 200 },
    ]);

    const snapshot = await repo.findDirScanStateSnapshot(7);

    expect(snapshot?.version).toBe(7);
    expect(snapshot?.mtimes).toEqual(
      new Map([
        ['/books/a', 100],
        ['/books/b', 200],
      ]),
    );
  });

  it('returns an empty snapshot for a folder without state and null for a missing folder', async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([{ version: 3, dirPath: null, lastSeenMtimeMs: null }]);
    queues.select.push([]);

    await expect(repo.findDirScanStateSnapshot(7)).resolves.toEqual({ version: 3, mtimes: new Map() });
    await expect(repo.findDirScanStateSnapshot(8)).resolves.toBeNull();
  });

  it('persists directory scan state atomically when the version still matches', async () => {
    const { repo, queues, db } = makeRepo();
    queues.select.push([{ version: 7 }]);
    queues.insert.push([]);
    queues.insert.push([]);
    queues.select.push([
      { id: 1, dirPath: '/books/0' },
      { id: 2, dirPath: '/stale' },
    ]);

    const entries = Array.from({ length: 501 }, (_, i) => ({ dirPath: `/books/${i}`, mtimeMs: i + 0.4 }));
    await expect(repo.persistDirScanState(7, 7, entries)).resolves.toBe(true);

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.insert).toHaveBeenCalledTimes(2);
    expect(db.delete).toHaveBeenCalledTimes(1);
  });

  it('skips directory scan-state persistence after the version changes', async () => {
    const { repo, queues, db } = makeRepo();
    queues.select.push([{ version: 8 }]);

    await expect(repo.persistDirScanState(7, 7, [{ dirPath: '/books', mtimeMs: 100 }])).resolves.toBe(false);

    expect(db.insert).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
  });

  it('clears directory scan state under the folder lock and returns its version', async () => {
    const { repo, queues, db } = makeRepo();
    queues.update.push([{ version: 9 }]);

    await expect(repo.clearDirScanState(21)).resolves.toBe(9);

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(db.delete).toHaveBeenCalledTimes(1);
  });

  it('does not clear directory scan state when the library folder no longer exists', async () => {
    const { repo, queues, db } = makeRepo();
    queues.update.push([]);

    await expect(repo.clearDirScanState(21)).resolves.toBeNull();

    expect(db.delete).not.toHaveBeenCalled();
  });

  it('findRecentScanJobs reads the newest jobs for one library', async () => {
    const { repo, queues, db } = makeRepo();
    queues.select.push([{ id: 2 }, { id: 1 }]);

    await expect(repo.findRecentScanJobs(4, 5)).resolves.toEqual([{ id: 2 }, { id: 1 }]);
    expect(db.select).toHaveBeenCalledTimes(1);
  });

  it('findLatestScanJobs issues no query for an empty id list', async () => {
    const { repo, db } = makeRepo();
    db.selectDistinctOn = vi.fn();

    await expect(repo.findLatestScanJobs([])).resolves.toEqual([]);
    expect(db.selectDistinctOn).not.toHaveBeenCalled();
  });

  it('reads nothing for the Jobs area when the viewer can access no library, or for Needs you', async () => {
    const { repo, db } = makeRepo();
    const query = { cutoffAt: new Date(), after: null, typeIndex: 7, limit: 50 };

    await expect(repo.pageForJobs({ ...query, view: 'history', libraryIds: [] })).resolves.toEqual([]);
    await expect(repo.pageForJobs({ ...query, view: 'needs-you', libraryIds: null })).resolves.toEqual([]);
    await expect(repo.countForJobs([], new Date())).resolves.toEqual({ running: 0, failed: 0 });
    await expect(repo.findLibraryNames([])).resolves.toEqual(new Map());
    await expect(repo.findScanJobsByIds([])).resolves.toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('reports how many scan jobs the sweep deleted', async () => {
    const { repo, db } = makeRepo();
    db.execute.mockResolvedValueOnce({ rowCount: 7 }).mockResolvedValueOnce({ rowCount: null });

    await expect(repo.deleteFinishedScanJobsBefore(new Date('2026-08-17T00:00:00.000Z'), 1000)).resolves.toBe(7);
    await expect(repo.deleteFinishedScanJobsBefore(new Date('2026-08-17T00:00:00.000Z'), 1000)).resolves.toBe(0);
  });

  describe('realignAudioTrackOrder', () => {
    it('renumbers the tracks inside a transaction that holds the book row', async () => {
      const { repo, queues, db, chains } = makeRepo();
      queues.select.push([{ id: 4 }]);
      queues.select.push([
        { id: 41, absolutePath: '/books/Book/Part 2.mp3', format: 'mp3', sortOrder: 0 },
        { id: 42, absolutePath: '/books/Book/Part 1.mp3', format: 'mp3', sortOrder: 1 },
      ]);

      await expect(repo.realignAudioTrackOrder(4)).resolves.toBe(2);

      expect(db.transaction).toHaveBeenCalledTimes(1);
      expect(chains.select[0]!.mocks.for).toHaveBeenCalledWith('update');
      expect(chains.update).toHaveLength(1);
      expect(chains.update[0]!.mocks.set).toHaveBeenCalledWith({ sortOrder: expect.anything() });
    });

    it('does not write when the tracks already play in path order', async () => {
      const { repo, queues, chains } = makeRepo();
      queues.select.push([{ id: 4 }]);
      queues.select.push([
        { id: 41, absolutePath: '/books/Book/Part 1.mp3', format: 'mp3', sortOrder: 0 },
        { id: 42, absolutePath: '/books/Book/Part 2.mp3', format: 'mp3', sortOrder: 1 },
      ]);

      await expect(repo.realignAudioTrackOrder(4)).resolves.toBe(0);

      expect(chains.update).toHaveLength(0);
    });
  });

  describe('remapAudioPositions', () => {
    it('moves audio bookmarks and progress percentages in one transaction, skipping finished books and unplaceable rows', async () => {
      const { repo, queues, db, chains } = makeRepo();
      queues.select.push([
        { id: 1, positionSeconds: 350 },
        { id: 2, positionSeconds: 50 },
        { id: 3, positionSeconds: 9999 },
      ]);
      queues.select.push([
        { userId: 7, currentFileId: 21, positionSeconds: 20, percentage: 12 },
        { userId: 8, currentFileId: 21, positionSeconds: 20, percentage: 100 },
        { userId: 9, currentFileId: 99, positionSeconds: 20, percentage: 30 },
      ]);
      const remap = vi.fn((seconds: number) => (seconds === 350 ? 150 : seconds === 9999 ? null : seconds));
      const percentageAt = vi.fn((fileId: number) => (fileId === 21 ? 42 : null));

      await expect(repo.remapAudioPositions(4, remap, percentageAt)).resolves.toEqual({ bookmarks: 1, progress: 1 });

      expect(db.transaction).toHaveBeenCalledTimes(1);
      expect(chains.select[0]!.mocks.for).toHaveBeenCalledWith('update');
      expect(chains.select[1]!.mocks.for).toHaveBeenCalledWith('update');
      expect(db.update).toHaveBeenCalledTimes(2);
      expect(chains.update[0]!.mocks.set).toHaveBeenCalledWith({ positionSeconds: 150 });
      expect(chains.update[1]!.mocks.set).toHaveBeenCalledWith({ percentage: 42 });
      expect(percentageAt.mock.calls).toEqual([
        [21, 20],
        [99, 20],
      ]);
    });
  });

  it("reads the formats of a book's files", async () => {
    const { repo, queues } = makeRepo();
    queues.select.push([{ id: 3, format: 'mp3' }]);

    await expect(repo.findBookFileFormats(4)).resolves.toEqual([{ id: 3, format: 'mp3' }]);
  });
});
