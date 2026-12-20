import { FileWriteRepository } from './file-write.repository';

function extractSqlStrings(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.queryChunks)) return record.queryChunks.flatMap(extractSqlStrings);
  if (Array.isArray(record.value)) return record.value.filter((entry): entry is string => typeof entry === 'string');
  return [];
}

function extractSqlParams(value: unknown): unknown[] {
  if (typeof value === 'number' || typeof value === 'string' || value === null || typeof value === 'boolean') return [value];
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  return Array.isArray(record.queryChunks) ? record.queryChunks.flatMap(extractSqlParams) : [];
}

describe('FileWriteRepository', () => {
  function chain<T>(result: T) {
    return {
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue(result),
      orderBy: vi.fn().mockResolvedValue(result),
    };
  }

  it('findPrimaryFileForBook returns row or null', async () => {
    const primary = { id: 1, absolutePath: '/a.epub', format: 'epub', sizeBytes: 5, fileHash: 'hash', libraryId: 10 };
    const c1 = chain([primary]);
    const c2 = chain([]);

    const db = {
      select: vi.fn().mockReturnValueOnce(c1).mockReturnValueOnce(c2),
    };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.findPrimaryFileForBook(1)).resolves.toEqual(primary);
    await expect(repo.findPrimaryFileForBook(2)).resolves.toBeNull();
  });

  it('findFilesForBook returns all file write targets in stable order', async () => {
    const rows = [
      { id: 1, absolutePath: '/a/01.mp3', format: 'mp3', sizeBytes: 5, fileHash: 'hash1', libraryId: 10 },
      { id: 2, absolutePath: '/a/02.mp3', format: 'mp3', sizeBytes: 6, fileHash: 'hash2', libraryId: 10 },
    ];
    const c = chain(rows);
    const db = {
      select: vi.fn().mockReturnValue(c),
    };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.findFilesForBook(1)).resolves.toEqual(rows);
    expect(c.orderBy).toHaveBeenCalledTimes(1);
  });

  it('findLibraryFileWriteConfig selects audio write-back settings', async () => {
    const settings = {
      fileWriteEnabled: true,
      fileWriteWriteCover: true,
      fileWriteEpubEnabled: true,
      fileWriteEpubMaxFileSizeMb: 100,
      fileWritePdfEnabled: true,
      fileWritePdfMaxFileSizeMb: 100,
      fileWriteCbxEnabled: false,
      fileWriteCbxMaxFileSizeMb: 500,
      fileWriteKindleEnabled: true,
      fileWriteKindleMaxFileSizeMb: 100,
      fileWriteAudioEnabled: true,
      fileWriteAudioMaxFileSizeMb: 500,
    };
    const c = chain([settings]);
    const db = {
      select: vi.fn().mockReturnValue(c),
    };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.findLibraryFileWriteConfig(10)).resolves.toEqual(settings);
    expect(db.select).toHaveBeenCalledWith(
      expect.objectContaining({
        fileWriteAudioEnabled: expect.anything(),
        fileWriteAudioMaxFileSizeMb: expect.anything(),
        fileWriteAllFiles: expect.anything(),
        fileWriteReadAlongEnabled: expect.anything(),
        fileWriteReadAlongMaxFileSizeMb: expect.anything(),
      }),
    );
  });

  it('findPrimaryFileForBook carries the library write scope', async () => {
    const c = chain([]);
    const db = { select: vi.fn().mockReturnValue(c) };

    await new FileWriteRepository(db as never).findPrimaryFileForBook(1);

    expect(db.select).toHaveBeenCalledWith(expect.objectContaining({ libraryId: expect.anything(), fileWriteAllFiles: expect.anything() }));
    expect(c.innerJoin).toHaveBeenCalledTimes(2);
  });

  it('findFileWriteScopeForBook returns the library scope of a book with or without a primary file', async () => {
    const scope = { libraryId: 10, fileWriteAllFiles: true };
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(chain([scope]))
        .mockReturnValueOnce(chain([])),
    };
    const repo = new FileWriteRepository(db as never);

    await expect(repo.findFileWriteScopeForBook(1)).resolves.toEqual(scope);
    await expect(repo.findFileWriteScopeForBook(2)).resolves.toBeNull();
    expect(db.select).toHaveBeenCalledWith({ libraryId: expect.anything(), fileWriteAllFiles: expect.anything() });
  });

  it('findFilesForBook selects the role and order the target selector needs', async () => {
    const c = chain([]);
    const db = { select: vi.fn().mockReturnValue(c) };

    await new FileWriteRepository(db as never).findFilesForBook(1);

    expect(db.select).toHaveBeenCalledWith(
      expect.objectContaining({ role: expect.anything(), sortOrder: expect.anything(), mediaOverlayAvailable: expect.anything() }),
    );
  });

  it('loadPayload returns null when metadata row is absent', async () => {
    const metaChain = chain([]);
    const db = { select: vi.fn().mockReturnValue(metaChain) };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.loadPayload(11)).resolves.toBeNull();
  });

  it('loadPayload normalizes an unknown zero page count to null', async () => {
    const metadataChain = chain([{ title: 'Unknown length', pageCount: 0 }]);
    const emptyRelatedRows = chain([]);
    const db = {
      select: vi.fn().mockReturnValue(emptyRelatedRows).mockReturnValueOnce(metadataChain),
    };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.loadPayload(12)).resolves.toMatchObject({ pageCount: null });
  });

  it('loadPayload says how exact the published date is', async () => {
    const metadataChain = chain([{ title: 'July 1928', publishedDate: '1928-07-01', publishedDatePrecision: 'month', publishedYear: 1928 }]);
    const db = { select: vi.fn().mockReturnValue(chain([])).mockReturnValueOnce(metadataChain) };

    await expect(new FileWriteRepository(db as never).loadPayload(13)).resolves.toMatchObject({
      publishedDate: '1928-07-01',
      publishedDatePrecision: 'month',
      publishedYear: 1928,
    });
  });

  it('loadPayload maps metadata, authors, genres, and tags', async () => {
    const meta = {
      title: 'The Dune',
      sortTitle: 'Dune, The',
      sortTitleSource: 'embedded',
      publishedDate: null,
      publishedDatePrecision: null,
      subtitle: 'Book One',
      description: 'Arrakis',
      publisher: 'Ace',
      publishedYear: 1965,
      language: 'en',
      pageCount: 412,
      seriesName: 'Dune',
      seriesIndex: '1',
      isbn10: '123',
      isbn13: '978123',
      googleBooksId: 'g',
      goodreadsId: 'gr',
      amazonId: 'a',
      hardcoverId: 'h',
      hardcoverEditionId: '8941973',
      openLibraryId: 'ol',
      ranobedbId: 'rn',
      koboId: 'kb',
      comicvineId: 'cv',
      lubimyczytacId: 'lc',
      aladinId: 'al',
      itunesId: 'it',
      audibleId: 'aud',
      librofmId: '9781234567890',
      rating: 4,
    };

    const metaChain = chain([meta]);
    const authorChain = {
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockResolvedValue([{ name: 'Frank Herbert', sortName: 'Herbert, Frank' }]),
    };
    const genreChain = {
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockResolvedValue([{ name: 'Sci-Fi' }]),
    };
    const tagChain = {
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockResolvedValue([{ name: 'Classic' }]),
    };
    const narratorChain = {
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockResolvedValue([{ name: 'Simon Vance' }]),
    };
    const comicChain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([
        {
          issueNumber: '12',
          volumeName: 'Volume One',
          pencillers: ['Penciller A'],
          inkers: ['Inker A'],
          colorists: ['Colorist A'],
          letterers: ['Letterer A'],
          coverArtists: ['Cover Artist A'],
          characters: ['Character A'],
          teams: ['Team A'],
          locations: ['Location A'],
          storyArcs: ['Arc A'],
        },
      ]),
    };
    const customMetadataChain = {
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockResolvedValue([
        {
          fieldId: 3,
          key: 'mood',
          label: 'Mood',
          type: 'text',
          displayOrder: 0,
          valueText: 'Melancholy',
          valueNumber: null,
          valueDate: null,
          valueBoolean: null,
        },
        {
          fieldId: 4,
          key: 'read',
          label: 'Read',
          type: 'boolean',
          displayOrder: 1,
          valueText: null,
          valueNumber: null,
          valueDate: null,
          valueBoolean: false,
        },
      ]),
    };

    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(metaChain)
        .mockReturnValueOnce(authorChain)
        .mockReturnValueOnce(narratorChain)
        .mockReturnValueOnce(genreChain)
        .mockReturnValueOnce(tagChain)
        .mockReturnValueOnce(comicChain)
        .mockReturnValueOnce(customMetadataChain),
    };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.loadPayload(9)).resolves.toEqual({
      ...meta,
      authors: [{ name: 'Frank Herbert', sortName: 'Herbert, Frank' }],
      narrators: ['Simon Vance'],
      genres: ['Sci-Fi'],
      tags: ['Classic'],
      comicIssueNumber: '12',
      comicVolumeName: 'Volume One',
      comicPencillers: ['Penciller A'],
      comicInkers: ['Inker A'],
      comicColorists: ['Colorist A'],
      comicLetterers: ['Letterer A'],
      comicCoverArtists: ['Cover Artist A'],
      comicCharacters: ['Character A'],
      comicTeams: ['Team A'],
      comicLocations: ['Location A'],
      comicStoryArcs: ['Arc A'],
      customMetadata: [
        {
          fieldId: 3,
          key: 'mood',
          label: 'Mood',
          type: 'text',
          displayOrder: 0,
          value: 'Melancholy',
        },
        {
          fieldId: 4,
          key: 'read',
          label: 'Read',
          type: 'boolean',
          displayOrder: 1,
          value: false,
        },
      ],
    });
  });

  it('insertLog maps write result fields correctly', async () => {
    const values = vi.fn().mockResolvedValue(undefined);
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
    };

    const repo = new FileWriteRepository(db as never);

    await repo.insertLog({
      bookId: 1,
      bookFileId: 2,
      userId: 3,
      format: 'pdf',
      triggeredBy: 'sync',
      result: { status: 'failed', fieldsWritten: ['title'], durationMs: 90, reason: 'bad file' },
    });

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        bookId: 1,
        bookFileId: 2,
        userId: 3,
        format: 'pdf',
        status: 'failed',
        fieldsWritten: ['title'],
        errorMessage: 'bad file',
        durationMs: 90,
        triggeredBy: 'sync',
      }),
    );
  });

  it('findFieldsEverWritten returns the fields a successful write recorded, and asks nothing for none', async () => {
    const c = { from: vi.fn().mockReturnThis(), where: vi.fn().mockResolvedValue([{ rating: true, pageCount: false, tags: null }]) };
    const db = { select: vi.fn().mockReturnValue(c) };
    const repo = new FileWriteRepository(db as never);

    await expect(repo.findFieldsEverWritten(4, ['rating', 'pageCount', 'tags'])).resolves.toEqual(new Set(['rating']));
    await expect(repo.findFieldsEverWritten(4, [])).resolves.toEqual(new Set());
    expect(db.select).toHaveBeenCalledTimes(1);
  });

  it('findWriteLog normalizes fieldsWritten and writtenAt', async () => {
    const rowDate = new Date('2025-01-02T03:04:05.000Z');

    const selectChain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([
        {
          id: 8,
          format: 'epub',
          status: 'success',
          fieldsWritten: ['title', 123, 'genres'],
          triggeredBy: 'auto',
          writtenAt: rowDate,
          durationMs: 20,
          errorMessage: null,
        },
      ]),
    };
    const db = { select: vi.fn().mockReturnValue(selectChain) };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.findWriteLog(99, 1)).resolves.toEqual([
      {
        id: 8,
        format: 'epub',
        status: 'success',
        fieldsWritten: ['title', 'genres'],
        triggeredBy: 'auto',
        writtenAt: rowDate.toISOString(),
        durationMs: 20,
        errorMessage: null,
      },
    ]);
  });

  it('findLibraryWriteSettingsForBook returns settings or null without joining bookFiles', async () => {
    const settings = { fileWriteEnabled: true, fileRenameEnabled: false };
    const c1 = chain([settings]);
    const c2 = chain([]);

    const db = {
      select: vi.fn().mockReturnValueOnce(c1).mockReturnValueOnce(c2),
    };

    const repo = new FileWriteRepository(db as never);

    await expect(repo.findLibraryWriteSettingsForBook(1)).resolves.toEqual(settings);
    await expect(repo.findLibraryWriteSettingsForBook(2)).resolves.toBeNull();

    // innerJoin is called exactly once per query (books -> libraries only, no bookFiles join)
    expect(c1.innerJoin).toHaveBeenCalledTimes(1);
  });

  it('atomically acknowledges a metadata-only primary file hash transition in matching Kobo snapshots', async () => {
    const set = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
    const execute = vi.fn().mockResolvedValue(undefined);
    const tx = { update: vi.fn().mockReturnValue({ set }), execute };
    const db = {
      transaction: vi.fn().mockImplementation(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const repo = new FileWriteRepository(db as never);
    const mtime = new Date('2026-08-08T00:00:00.000Z');

    await repo.updateFileStateAfterMetadataWrite(5, 11, 'oldhash', {
      fileHash: 'newhash',
      mtime,
      sizeBytes: 57,
      ino: 99n,
    });

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ fileHash: 'newhash', mtime, sizeBytes: 57, ino: 99n, updatedAt: expect.any(Date) });
    expect(execute).toHaveBeenCalledTimes(1);

    const statement = execute.mock.calls[0]![0];
    const text = extractSqlStrings(statement).join(' ');
    expect(text).toContain('book.primary_file_id =');
    expect(text).toContain('snapshot.file_hash IS NOT DISTINCT FROM');
    expect(extractSqlParams(statement)).toEqual(expect.arrayContaining(['newhash', 'oldhash', 5, 11]));
  });

  it('leaves snapshots the device no longer holds out of the hash acknowledgement', async () => {
    const set = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
    const execute = vi.fn().mockResolvedValue(undefined);
    const tx = { update: vi.fn().mockReturnValue({ set }), execute };
    const db = {
      transaction: vi.fn().mockImplementation(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const repo = new FileWriteRepository(db as never);

    await repo.updateFileStateAfterMetadataWrite(5, 11, 'oldhash', { fileHash: 'newhash' });

    const text = extractSqlStrings(execute.mock.calls[0]![0]).join(' ');
    expect(text).toContain('snapshot.pending_delete = false');
    expect(text).toContain('snapshot.removed_by_device = false');
  });

  it('does not acknowledge Kobo snapshots when the post-write hash is unavailable', async () => {
    const set = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
    const db = {
      update: vi.fn().mockReturnValue({ set }),
      transaction: vi.fn(),
    };
    const repo = new FileWriteRepository(db as never);
    const mtime = new Date('2026-08-08T00:00:00.000Z');

    await repo.updateFileStateAfterMetadataWrite(5, 11, 'oldhash', { mtime, sizeBytes: 57, ino: 99n });

    expect(db.update).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ mtime, sizeBytes: 57, ino: 99n, updatedAt: expect.any(Date) });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('does not acknowledge Kobo snapshots when the rewrite left the hash unchanged', async () => {
    const set = vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) });
    const db = {
      update: vi.fn().mockReturnValue({ set }),
      transaction: vi.fn(),
    };
    const repo = new FileWriteRepository(db as never);
    const mtime = new Date('2026-08-08T00:00:00.000Z');

    await repo.updateFileStateAfterMetadataWrite(5, 11, 'samehash', { fileHash: 'samehash', mtime, sizeBytes: 57, ino: 99n });

    expect(db.update).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ fileHash: 'samehash', mtime, sizeBytes: 57, ino: 99n, updatedAt: expect.any(Date) });
    expect(db.transaction).not.toHaveBeenCalled();
  });
});
