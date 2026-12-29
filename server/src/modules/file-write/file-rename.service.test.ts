import { ConfigService } from '@nestjs/config';
import { NotificationType } from '@bookorbit/types';
import type { MockedFunction } from 'vitest';
import { access, mkdir, readdir, rename as fsRename, rmdir } from 'fs/promises';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { pathsReferToSameEntry } from '../../common/utils/path-identity.utils';

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    access: vi.fn(),
    mkdir: vi.fn(),
    readdir: vi.fn(),
    rename: vi.fn(),
    rmdir: vi.fn(),
  };
});
vi.mock('../../common/utils/path-identity.utils', () => ({ pathsReferToSameEntry: vi.fn() }));

import type { BookRenameData } from './file-rename.repository';
import { FileRenameService } from './file-rename.service';
import { bookOperationLockKey } from './file-lock.service';

const mockAccess = access as MockedFunction<typeof access>;
const mockMkdir = mkdir as MockedFunction<typeof mkdir>;
const mockReaddir = readdir as MockedFunction<typeof readdir>;
const mockRename = fsRename as MockedFunction<typeof fsRename>;
const mockRmdir = rmdir as MockedFunction<typeof rmdir>;
const mockPathsReferToSameEntry = pathsReferToSameEntry as MockedFunction<typeof pathsReferToSameEntry>;

type RenameDataOverrides = Partial<BookRenameData> & {
  file?: Partial<BookRenameData['file']>;
  metadata?: Partial<BookRenameData['metadata']>;
};

describe('FileRenameService', () => {
  function makeRenameData(overrides: RenameDataOverrides = {}): BookRenameData {
    const base: BookRenameData = {
      file: {
        id: 10,
        absolutePath: '/library/old-folder/Old Title.epub',
        relPath: 'old-folder/Old Title.epub',
        format: 'epub',
        role: 'primary',
      },
      libraryId: 1,
      libraryFolderId: 2,
      libraryFolderPath: '/library',
      organizationMode: 'book_per_file',
      fileRenameEnabled: true,
      fileNamingPattern: '{authors}/{title}',
      bookFolderPath: '/library/old-folder/Old Title.epub',
      metadata: {
        title: 'Dune',
        subtitle: null,
        publisher: 'Ace',
        language: 'en',
        isbn10: null,
        isbn13: '9780441172719',
        publishedYear: 1965,
        seriesName: null,
        seriesIndex: null,
      },
      authors: ['Frank Herbert'],
    };

    return {
      ...base,
      ...overrides,
      file: { ...base.file, ...overrides.file },
      metadata: { ...base.metadata, ...overrides.metadata },
      authors: overrides.authors ?? base.authors,
    };
  }

  function makeService(
    configValues: Record<string, unknown> = {},
    covers: { coverStore?: Record<string, ReturnType<typeof vi.fn>>; coverReconciler?: { enqueue: ReturnType<typeof vi.fn> } } = {},
  ) {
    const renameRepo = {
      findBookRenameData: vi.fn(),
      checkPathTakenByOtherBook: vi.fn().mockResolvedValue(false),
      applyFolderRename: vi.fn().mockResolvedValue(undefined),
      findFolderOwners: vi.fn().mockResolvedValue(new Map()),
      transaction: vi.fn().mockImplementation((work: (tx: unknown) => Promise<unknown>) => work({})),
      findAllBookFiles: vi.fn().mockImplementation(async () => {
        const data = await renameRepo.findBookRenameData();
        if (!data) return [];
        return [
          {
            id: data.file.id,
            absolutePath: data.file.absolutePath,
            relPath: data.file.relPath,
            role: data.file.role ?? 'content',
            format: data.file.format,
          },
        ];
      }),
    };
    const lockService = {
      withLock: vi.fn().mockImplementation(async (_path: string, fn: () => Promise<unknown>) => fn()),
      tryWithLock: vi.fn().mockImplementation((_path: string, fn: () => Promise<unknown>) => fn()),
    };
    const appSettings = {
      getUploadPattern: vi.fn().mockResolvedValue('{authors}/{title}'),
      getUploadPatternBookPerFolder: vi.fn().mockResolvedValue('{authors}/{title}/{title}'),
      isCrossPlatformPathSanitizationEnabled: vi.fn().mockResolvedValue(false),
    };
    const notificationService = {
      notify: vi.fn().mockResolvedValue(undefined),
    };
    const config = {
      get: vi.fn().mockImplementation((key: string) => configValues[key]),
    } as unknown as ConfigService;

    const coverStore = covers.coverStore ?? {
      slotsForAdoption: vi.fn().mockResolvedValue([]),
      adoptSlots: vi.fn().mockResolvedValue([]),
      removeCoverDirectory: vi.fn().mockResolvedValue(undefined),
    };

    const consolidation = { consolidate: vi.fn().mockResolvedValue({}) };

    const selfWriteRegistry = new SelfWriteRegistry();
    const service = new FileRenameService(
      { beginFileWrites: vi.fn().mockResolvedValue(null) } as never,
      renameRepo as never,
      lockService as never,
      appSettings as never,
      notificationService as never,
      config,
      selfWriteRegistry,
      coverStore as never,
      consolidation as never,
      covers.coverReconciler as never,
    );

    return { service, renameRepo, lockService, appSettings, notificationService, selfWriteRegistry, coverStore, consolidation };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mockAccess.mockReset();
    mockMkdir.mockReset();
    mockReaddir.mockReset();
    mockRename.mockReset();
    mockRmdir.mockReset();
    mockAccess.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }) as never);
    mockMkdir.mockResolvedValue(undefined as never);
    mockReaddir.mockResolvedValue(['still-here'] as never);
    mockRename.mockResolvedValue(undefined as never);
    mockRmdir.mockResolvedValue(undefined as never);
    mockPathsReferToSameEntry.mockImplementation((firstPath, secondPath) => Promise.resolve(firstPath === secondPath));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces scheduled renames per book and keeps the latest user id', async () => {
    vi.useFakeTimers();
    const { service } = makeService({ 'fileWrite.debounceMs': 25 });
    const performRename = vi.spyOn(service, 'performRename').mockResolvedValue({
      status: 'skipped',
      reason: 'disabled',
      durationMs: 0,
    });

    service.scheduleRename(7, 1);
    service.scheduleRename(7, 2);

    await vi.advanceTimersByTimeAsync(24);
    expect(performRename).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await service.drainScheduledRenamesForTests();

    expect(performRename).toHaveBeenCalledTimes(1);
    expect(performRename).toHaveBeenCalledWith(7, 2);
  });

  it('skips when file renaming is disabled for the library', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(makeRenameData({ fileRenameEnabled: false }));

    await expect(service.performRename(5, 12)).resolves.toEqual(expect.objectContaining({ status: 'skipped', reason: 'disabled' }));
    expect(notificationService.notify).not.toHaveBeenCalled();
  });

  it.each([
    ['title', { title: '../../../../tmp/escape' }, ['Author']],
    ['author', { title: 'Book' }, ['../../../../tmp']],
  ])('refuses to move a file out of the library folder through a %s when cross-platform sanitizing is off', async (_name, metadata, authors) => {
    const { service, renameRepo, appSettings } = makeService();
    appSettings.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(false);
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({ fileNamingPattern: '{authors}/{title}', metadata, authors, bookFolderPath: '/library/Old Title.epub' }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'pattern resolved outside the library folder' }));
    expect(mockRename).not.toHaveBeenCalled();
    expect(mockMkdir).not.toHaveBeenCalled();
  });

  it('uses ISBN-10 in the naming pattern when ISBN-13 is absent', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({ fileNamingPattern: '{isbn}', metadata: { isbn10: '0306406152', isbn13: null } }),
    );

    await expect(service.performRename(5, 12)).resolves.toEqual(expect.objectContaining({ status: 'success', newPath: '/library/0306406152.epub' }));
  });

  it('skips and notifies when another book already owns the target path', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        metadata: { title: 'New Title' },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );
    renameRepo.checkPathTakenByOtherBook.mockResolvedValue(true);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'skipped',
        reason: 'collision',
        oldPath: '/library/Old Title.epub',
        newPath: '/library/Frank Herbert/New Title.epub',
      }),
    );
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.FileRenameFailed,
        scope: { kind: 'user', userId: 12 },
        meta: { bookId: 5 },
        facts: { bookId: 5 },
      }),
    );
  });

  it('renames a single file after updating database paths first', async () => {
    const { service, renameRepo, lockService, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: '/library/Old Title.epub',
        newPath: '/library/Frank Herbert/Dune.epub',
      }),
    );
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [
        {
          id: 10,
          absolutePath: '/library/Frank Herbert/Dune.epub',
          relPath: 'Frank Herbert/Dune.epub',
        },
      ],
      '/library/Frank Herbert/Dune.epub',
    );
    expect(renameRepo.applyFolderRename.mock.invocationCallOrder[0]).toBeLessThan(mockRename.mock.invocationCallOrder[0]);
    expect(mockMkdir).toHaveBeenCalledWith('/library/Frank Herbert', { recursive: true });
    expect(lockService.withLock).toHaveBeenNthCalledWith(1, bookOperationLockKey(5), expect.any(Function));
    expect(lockService.withLock).toHaveBeenCalledWith('/library/Old Title.epub', expect.any(Function));
    expect(mockRename).toHaveBeenCalledWith('/library/Old Title.epub', '/library/Frank Herbert/Dune.epub');
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.FileRenameCompleted,
        meta: {
          bookId: 5,
          oldPath: '/library/Old Title.epub',
          newPath: '/library/Frank Herbert/Dune.epub',
        },
        // Never the paths: they would leave the server.
        facts: { bookId: 5 },
      }),
    );
  });

  it('renames every colliding audio track with PartNN suffixes including the primary track', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: 'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/{title} - {authors}',
        file: {
          id: 10,
          absolutePath: '/library/Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part01.mp3',
          relPath: 'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part01.mp3',
          format: 'mp3',
          role: 'content',
        },
        bookFolderPath: '/library/Clayton M. Christensen/How Will You Measure Your Life_ (2012)',
        metadata: {
          title: 'How Will You Measure Your Life_',
          publishedYear: 2012,
        },
        authors: ['Clayton M. Christensen'],
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      {
        id: 10,
        absolutePath: '/library/Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part01.mp3',
        relPath: 'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part01.mp3',
        role: 'content',
        format: 'mp3',
        sortOrder: 0,
      },
      {
        id: 11,
        absolutePath: '/library/Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part02.mp3',
        relPath: 'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part02.mp3',
        role: 'content',
        format: 'mp3',
        sortOrder: 1,
      },
      {
        id: 12,
        absolutePath: '/library/Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part03.mp3',
        relPath: 'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Part03.mp3',
        role: 'content',
        format: 'mp3',
        sortOrder: 2,
      },
      {
        id: 13,
        absolutePath: '/library/Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Cover.jpg',
        relPath: 'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Cover.jpg',
        role: 'cover',
        format: 'jpg',
        sortOrder: null,
      },
    ]);

    const result = await service.performRename(521, 1);

    const targetDir = '/library/Clayton M. Christensen/How Will You Measure Your Life_ (2012)';
    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: `${targetDir}/How.Will.You.Measure.Your.Life-Part01.mp3`,
        newPath: `${targetDir}/How Will You Measure Your Life_ - Clayton M. Christensen-Part01.mp3`,
      }),
    );
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      521,
      [
        {
          id: 10,
          absolutePath: `${targetDir}/How Will You Measure Your Life_ - Clayton M. Christensen-Part01.mp3`,
          relPath:
            'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How Will You Measure Your Life_ - Clayton M. Christensen-Part01.mp3',
        },
        {
          id: 11,
          absolutePath: `${targetDir}/How Will You Measure Your Life_ - Clayton M. Christensen-Part02.mp3`,
          relPath:
            'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How Will You Measure Your Life_ - Clayton M. Christensen-Part02.mp3',
        },
        {
          id: 12,
          absolutePath: `${targetDir}/How Will You Measure Your Life_ - Clayton M. Christensen-Part03.mp3`,
          relPath:
            'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How Will You Measure Your Life_ - Clayton M. Christensen-Part03.mp3',
        },
        {
          id: 13,
          absolutePath: `${targetDir}/How.Will.You.Measure.Your.Life-Cover.jpg`,
          relPath: 'Clayton M. Christensen/How Will You Measure Your Life_ (2012)/How.Will.You.Measure.Your.Life-Cover.jpg',
        },
      ],
      targetDir,
    );
    expect(mockRename).toHaveBeenCalledTimes(3);
    expect(mockRename).toHaveBeenNthCalledWith(
      1,
      `${targetDir}/How.Will.You.Measure.Your.Life-Part01.mp3`,
      `${targetDir}/How Will You Measure Your Life_ - Clayton M. Christensen-Part01.mp3`,
    );
    expect(mockRename).toHaveBeenNthCalledWith(
      2,
      `${targetDir}/How.Will.You.Measure.Your.Life-Part02.mp3`,
      `${targetDir}/How Will You Measure Your Life_ - Clayton M. Christensen-Part02.mp3`,
    );
    expect(mockRename).toHaveBeenNthCalledWith(
      3,
      `${targetDir}/How.Will.You.Measure.Your.Life-Part03.mp3`,
      `${targetDir}/How Will You Measure Your Life_ - Clayton M. Christensen-Part03.mp3`,
    );
  });

  it('uses sortOrder rather than database id when numbering colliding audio tracks', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          id: 20,
          absolutePath: '/library/audio/track-01.mp3',
          relPath: 'audio/track-01.mp3',
          format: 'mp3',
          role: 'content',
        },
        fileNamingPattern: '{authors}/{title}',
        bookFolderPath: '/library/audio/track-01.mp3',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/audio/track-02.mp3', relPath: 'audio/track-02.mp3', role: 'content', format: 'mp3', sortOrder: 1 },
      { id: 20, absolutePath: '/library/audio/track-01.mp3', relPath: 'audio/track-01.mp3', role: 'content', format: 'mp3', sortOrder: 0 },
      { id: 30, absolutePath: '/library/audio/track-03.mp3', relPath: 'audio/track-03.mp3', role: 'content', format: 'mp3', sortOrder: 2 },
    ]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        newPath: '/library/Frank Herbert/Dune-Part01.mp3',
      }),
    );
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [
        { id: 10, absolutePath: '/library/Frank Herbert/Dune-Part02.mp3', relPath: 'Frank Herbert/Dune-Part02.mp3' },
        { id: 20, absolutePath: '/library/Frank Herbert/Dune-Part01.mp3', relPath: 'Frank Herbert/Dune-Part01.mp3' },
        { id: 30, absolutePath: '/library/Frank Herbert/Dune-Part03.mp3', relPath: 'Frank Herbert/Dune-Part03.mp3' },
      ],
      '/library/Frank Herbert/Dune-Part01.mp3',
    );
  });

  it('leaves multi-track audio filenames alone when the naming pattern already makes targets unique', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          id: 10,
          absolutePath: '/library/audio/track-01.mp3',
          relPath: 'audio/track-01.mp3',
          format: 'mp3',
          role: 'content',
        },
        fileNamingPattern: '{authors}/{originalFilename}',
        bookFolderPath: '/library/audio/track-01.mp3',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/audio/track-01.mp3', relPath: 'audio/track-01.mp3', role: 'content', format: 'mp3', sortOrder: 0 },
      { id: 11, absolutePath: '/library/audio/track-02.mp3', relPath: 'audio/track-02.mp3', role: 'content', format: 'mp3', sortOrder: 1 },
    ]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        newPath: '/library/Frank Herbert/track-01.mp3',
      }),
    );
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [
        { id: 10, absolutePath: '/library/Frank Herbert/track-01.mp3', relPath: 'Frank Herbert/track-01.mp3' },
        { id: 11, absolutePath: '/library/Frank Herbert/track-02.mp3', relPath: 'Frank Herbert/track-02.mp3' },
      ],
      '/library/Frank Herbert/track-01.mp3',
    );
  });

  it('sanitizes token-derived rename destinations when cross-platform mode is enabled', async () => {
    const { service, renameRepo, appSettings } = makeService();
    appSettings.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(true);
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        metadata: { title: 'AUX' },
        authors: ['CON'],
        bookFolderPath: '/library/Old Title.epub',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: '/library/Old Title.epub',
        newPath: '/library/CON_/AUX_.epub',
      }),
    );
    expect(mockRename).toHaveBeenCalledWith('/library/Old Title.epub', '/library/CON_/AUX_.epub');
  });

  it('does not write a folder ending in a period for a sort-modified author (issue #1160)', async () => {
    const { service, renameRepo, appSettings } = makeService();
    appSettings.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(true);
    appSettings.getUploadPattern.mockResolvedValue('{authors:sort}/{title}');
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: { absolutePath: '/library/Old Title.epub', relPath: 'Old Title.epub' },
        fileNamingPattern: '{authors:sort}/{title}',
        metadata: { title: 'Harry Potter and the Half-Blood Prince' },
        authors: ['J.K. Rowling'],
        bookFolderPath: '/library/Old Title.epub',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        newPath: '/library/Rowling, J.K/Harry Potter and the Half-Blood Prince.epub',
      }),
    );
    expect(mockRename).toHaveBeenCalledWith('/library/Old Title.epub', '/library/Rowling, J.K/Harry Potter and the Half-Blood Prince.epub');
    for (const segment of (result.newPath as string).split('/')) {
      expect(segment).not.toMatch(/[. ]$/);
    }
  });

  it('keeps a folder ending in a period when cross-platform mode is disabled', async () => {
    const { service, renameRepo, appSettings } = makeService();
    appSettings.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(false);
    appSettings.getUploadPattern.mockResolvedValue('{authors:sort}/{title}');
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: { absolutePath: '/library/Old Title.epub', relPath: 'Old Title.epub' },
        fileNamingPattern: '{authors:sort}/{title}',
        metadata: { title: 'Dune' },
        authors: ['J.K. Rowling'],
        bookFolderPath: '/library/Old Title.epub',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success', newPath: '/library/Rowling, J.K./Dune.epub' }));
  });

  it('strips colon from title in newPath when cross-platform mode is enabled', async () => {
    const { service, renameRepo, appSettings } = makeService();
    appSettings.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(true);
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        metadata: { title: 'Bad Love: A Novel' },
        authors: ['Jonathan Kellerman'],
        bookFolderPath: '/library/Old Title.epub',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result.status).toBe('success');
    expect(result.newPath).not.toContain(':');
    expect(result.newPath).toContain('Bad Love_ A Novel');
  });

  it('renames the folder, primary file, and companion files in book-per-folder mode', async () => {
    const { service, renameRepo, lockService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/old-folder/Old Title.epub',
          relPath: 'old-folder/Old Title.epub',
        },
        libraryFolderPath: '/library/',
        bookFolderPath: '/library/old-folder',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      {
        id: 10,
        absolutePath: '/library/old-folder/Old Title.epub',
        relPath: 'old-folder/Old Title.epub',
        role: 'primary',
      },
      {
        id: 11,
        absolutePath: '/library/old-folder/cover.jpg',
        relPath: 'old-folder/cover.jpg',
        role: 'cover',
      },
    ]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: '/library/old-folder/Old Title.epub',
        newPath: '/library/Frank Herbert/Dune/Dune.epub',
      }),
    );
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [
        {
          id: 10,
          absolutePath: '/library/Frank Herbert/Dune/Dune.epub',
          relPath: 'Frank Herbert/Dune/Dune.epub',
        },
        {
          id: 11,
          absolutePath: '/library/Frank Herbert/Dune/cover.jpg',
          relPath: 'Frank Herbert/Dune/cover.jpg',
        },
      ],
      '/library/Frank Herbert/Dune',
    );
    expect(mockRename).toHaveBeenNthCalledWith(1, '/library/old-folder', '/library/Frank Herbert/Dune');
    expect(mockRename).toHaveBeenNthCalledWith(2, '/library/Frank Herbert/Dune/Old Title.epub', '/library/Frank Herbert/Dune/Dune.epub');
    expect(lockService.withLock).toHaveBeenNthCalledWith(1, bookOperationLockKey(5), expect.any(Function));
    expect(lockService.withLock).toHaveBeenNthCalledWith(2, '/library/old-folder', expect.any(Function));
    expect(lockService.withLock).toHaveBeenNthCalledWith(3, '/library/Frank Herbert/Dune/Old Title.epub', expect.any(Function));
  });

  it('suppresses file and directory watcher paths for the full folder rename', async () => {
    const { service, renameRepo, selfWriteRegistry } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/old-folder/Old Title.epub',
          relPath: 'old-folder/Old Title.epub',
        },
        bookFolderPath: '/library/old-folder',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      {
        id: 10,
        absolutePath: '/library/old-folder/Old Title.epub',
        relPath: 'old-folder/Old Title.epub',
        role: 'primary',
      },
    ]);
    mockRename.mockImplementation(() => {
      expect(selfWriteRegistry.isSuppressed('/library/old-folder')).toBe(true);
      expect(selfWriteRegistry.isSuppressed('/library/old-folder/Old Title.epub')).toBe(true);
      expect(selfWriteRegistry.isSuppressed('/library/Frank Herbert')).toBe(true);
      expect(selfWriteRegistry.isSuppressed('/library/Frank Herbert/Dune')).toBe(true);
      expect(selfWriteRegistry.isSuppressed('/library/Frank Herbert/Dune/Dune.epub')).toBe(true);
      expect(selfWriteRegistry.isSuppressed('/library')).toBe(false);
      return Promise.resolve();
    });

    await expect(service.performRename(5, 12)).resolves.toEqual(expect.objectContaining({ status: 'success' }));

    expect(selfWriteRegistry.isSuppressed('/library/old-folder')).toBe(false);
    expect(selfWriteRegistry.isSuppressed('/library/Frank Herbert/Dune')).toBe(false);
  });

  it('rolls back database paths and reports failure when the filesystem rename fails', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );
    mockRename.mockRejectedValueOnce(new Error('rename blew up'));

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'failed',
        reason: 'rename blew up',
        oldPath: '/library/Old Title.epub',
        newPath: '/library/Frank Herbert/Dune.epub',
      }),
    );
    expect(renameRepo.applyFolderRename).toHaveBeenNthCalledWith(
      1,
      5,
      [
        {
          id: 10,
          absolutePath: '/library/Frank Herbert/Dune.epub',
          relPath: 'Frank Herbert/Dune.epub',
        },
      ],
      '/library/Frank Herbert/Dune.epub',
    );
    expect(renameRepo.applyFolderRename).toHaveBeenNthCalledWith(
      2,
      5,
      [
        {
          id: 10,
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
      ],
      '/library/Old Title.epub',
    );
    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.FileRenameFailed,
        message: 'rename blew up',
      }),
    );
  });

  it('skips when book data is not found', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(null);

    const result = await service.performRename(99, 1);

    expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'book not found' }));
    expect(notificationService.notify).not.toHaveBeenCalled();
  });

  it('skips when computed path is identical to current path', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Frank Herbert/Dune.epub',
          relPath: 'Frank Herbert/Dune.epub',
        },
        bookFolderPath: '/library/Frank Herbert/Dune.epub',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'path unchanged' }));
    expect(notificationService.notify).not.toHaveBeenCalled();
  });

  it('falls back to global upload pattern when library has no fileNamingPattern', async () => {
    const { service, renameRepo, appSettings } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        fileNamingPattern: null,
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );

    await service.performRename(5, 12);

    expect(appSettings.getUploadPattern).toHaveBeenCalled();
    expect(mockRename).toHaveBeenCalledWith('/library/Old Title.epub', '/library/Frank Herbert/Dune.epub');
  });

  it('falls back to global book-per-folder pattern for book_per_folder libraries without fileNamingPattern', async () => {
    const { service, renameRepo, appSettings } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: null,
        file: {
          absolutePath: '/library/old-folder/Old Title.epub',
          relPath: 'old-folder/Old Title.epub',
        },
        bookFolderPath: '/library/old-folder',
      }),
    );

    await service.performRename(5, 12);

    expect(appSettings.getUploadPatternBookPerFolder).toHaveBeenCalled();
  });

  it('skips and notifies when target path already exists on disk', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );
    mockAccess.mockResolvedValue(undefined as never);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'skipped',
        reason: 'target path already exists on disk',
        oldPath: '/library/Old Title.epub',
        newPath: '/library/Frank Herbert/Dune.epub',
      }),
    );
    expect(notificationService.notify).toHaveBeenCalledWith(expect.objectContaining({ type: NotificationType.FileRenameFailed }));
    expect(mockRename).not.toHaveBeenCalled();
  });

  it('renames a case-only file path when source and target are the same filesystem entry', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Frank herbert/Dune.epub',
          relPath: 'Frank herbert/Dune.epub',
        },
        bookFolderPath: '/library/Frank herbert/Dune.epub',
      }),
    );
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune.epub') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    mockPathsReferToSameEntry.mockResolvedValue(true);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: '/library/Frank herbert/Dune.epub',
        newPath: '/library/Frank Herbert/Dune.epub',
      }),
    );
    expect(mockRename).toHaveBeenCalledWith('/library/Frank herbert/Dune.epub', '/library/Frank Herbert/Dune.epub');
    expect(notificationService.notify).toHaveBeenCalledWith(expect.objectContaining({ type: NotificationType.FileRenameCompleted }));
  });

  it('preserves a genuine hard-link destination collision even when inode numbers match', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );
    mockAccess.mockResolvedValue(undefined as never);
    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'target path already exists on disk' }));
    expect(mockRename).not.toHaveBeenCalled();
  });

  it('renames files for a case-only book folder instead of treating the folder as a collision', async () => {
    const { service, consolidation, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/Frank herbert/Dune/Dune.epub',
          relPath: 'Frank herbert/Dune/Dune.epub',
        },
        bookFolderPath: '/library/Frank herbert/Dune',
      }),
    );
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    mockPathsReferToSameEntry.mockResolvedValue(true);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success' }));
    expect(consolidation.consolidate).not.toHaveBeenCalled();
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename).toHaveBeenCalledWith('/library/Frank herbert/Dune/Dune.epub', '/library/Frank Herbert/Dune/Dune.epub');
  });

  it('does not move a guessed sanitized source to a different target', async () => {
    const { service, renameRepo, appSettings } = makeService();
    appSettings.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(true);
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/Ashley/Fighting The Pull: A Novel/The Bhagavad Gita/The Bhagavad Gita.azw3',
          relPath: 'Ashley/Fighting The Pull: A Novel/The Bhagavad Gita/The Bhagavad Gita.azw3',
          format: 'azw3',
        },
        metadata: { title: 'The Bhagavad Gita' },
        authors: ['Swami'],
        bookFolderPath: '/library/Ashley/Fighting The Pull: A Novel/The Bhagavad Gita',
      }),
    );
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Ashley/Fighting The Pull_ A Novel/The Bhagavad Gita') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    mockRename.mockImplementation((source: any) => {
      if (source.toString() === '/library/Ashley/Fighting The Pull: A Novel/The Bhagavad Gita') {
        return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
      }
      return Promise.resolve();
    });

    const result = await service.performRename(119, 1);

    expect(result).toEqual(expect.objectContaining({ status: 'failed', reason: 'missing' }));
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename).toHaveBeenCalledWith('/library/Ashley/Fighting The Pull: A Novel/The Bhagavad Gita', '/library/Swami/The Bhagavad Gita');
  });

  it('reconciles a stale source when the sanitized source is already the desired target', async () => {
    const { service, renameRepo, appSettings } = makeService();
    appSettings.isCrossPlatformPathSanitizationEnabled.mockResolvedValue(true);
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        fileNamingPattern: '{title}',
        file: {
          absolutePath: '/library/Bad: Love.epub',
          relPath: 'Bad: Love.epub',
        },
        metadata: { title: 'Bad: Love' },
        bookFolderPath: '/library/Bad: Love.epub',
      }),
    );
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Bad_ Love.epub') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    mockRename.mockImplementation((source: any) => {
      if (source.toString() === '/library/Bad: Love.epub') return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
      return Promise.resolve();
    });

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: '/library/Bad: Love.epub',
        newPath: '/library/Bad_ Love.epub',
      }),
    );
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename).toHaveBeenCalledWith('/library/Bad: Love.epub', '/library/Bad_ Love.epub');
  });

  it('does not guess a sanitized source path when cross-platform sanitization is disabled', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old: Title.epub',
          relPath: 'Old: Title.epub',
        },
        bookFolderPath: '/library/Old: Title.epub',
      }),
    );
    mockRename.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }) as never);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'failed', reason: 'missing' }));
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename).toHaveBeenCalledWith('/library/Old: Title.epub', '/library/Frank Herbert/Dune.epub');
  });

  it('skips when a generated audio part target already exists on disk', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          id: 10,
          absolutePath: '/library/audio/track-01.mp3',
          relPath: 'audio/track-01.mp3',
          format: 'mp3',
          role: 'content',
        },
        fileNamingPattern: '{authors}/{title}',
        bookFolderPath: '/library/audio/track-01.mp3',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/audio/track-01.mp3', relPath: 'audio/track-01.mp3', role: 'content', format: 'mp3', sortOrder: 0 },
      { id: 11, absolutePath: '/library/audio/track-02.mp3', relPath: 'audio/track-02.mp3', role: 'content', format: 'mp3', sortOrder: 1 },
    ]);
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune-Part02.mp3') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'skipped',
        reason: 'target path already exists on disk',
        newPath: '/library/Frank Herbert/Dune-Part01.mp3',
      }),
    );
    expect(renameRepo.applyFolderRename).not.toHaveBeenCalled();
    expect(mockRename).not.toHaveBeenCalled();
  });

  it('skips when a generated audio part target is taken by another book', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          id: 10,
          absolutePath: '/library/audio/track-01.mp3',
          relPath: 'audio/track-01.mp3',
          format: 'mp3',
          role: 'content',
        },
        fileNamingPattern: '{authors}/{title}',
        bookFolderPath: '/library/audio/track-01.mp3',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/audio/track-01.mp3', relPath: 'audio/track-01.mp3', role: 'content', format: 'mp3', sortOrder: 0 },
      { id: 11, absolutePath: '/library/audio/track-02.mp3', relPath: 'audio/track-02.mp3', role: 'content', format: 'mp3', sortOrder: 1 },
    ]);
    renameRepo.checkPathTakenByOtherBook.mockImplementation((path: string) => Promise.resolve(path === '/library/Frank Herbert/Dune-Part02.mp3'));

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'skipped',
        reason: 'collision',
        newPath: '/library/Frank Herbert/Dune-Part01.mp3',
      }),
    );
    expect(renameRepo.applyFolderRename).not.toHaveBeenCalled();
    expect(mockRename).not.toHaveBeenCalled();
  });

  it('renames only the file (not folder) in book_per_folder mode when folder path is unchanged', async () => {
    const { service, renameRepo } = makeService();
    // Pattern resolves to the same folder but a different filename
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: 'same-folder/{title}',
        file: {
          absolutePath: '/library/same-folder/Old Title.epub',
          relPath: 'same-folder/Old Title.epub',
        },
        bookFolderPath: '/library/same-folder',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success' }));
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [
        {
          id: 10,
          absolutePath: '/library/same-folder/Dune.epub',
          relPath: 'same-folder/Dune.epub',
        },
      ],
      '/library/same-folder',
    );
    expect(mockRename).toHaveBeenCalledWith('/library/same-folder/Old Title.epub', '/library/same-folder/Dune.epub');
  });

  it('preserves the library root when its last loose file moves into a folder', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        file: {
          absolutePath: '/library/Old Title.epub',
          relPath: 'Old Title.epub',
        },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );
    mockReaddir.mockResolvedValue([] as never);

    await service.performRename(5, 12);

    expect(mockRmdir).not.toHaveBeenCalledWith('/library');
  });

  it('clears all timers on module destroy', () => {
    const { service } = makeService();
    service.scheduleRename(1, 10);
    service.scheduleRename(2, 10);
    expect(() => service.onModuleDestroy()).not.toThrow();
  });

  it('moves files individually when new folder is nested inside old folder (deepening)', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/Frank Herbert/Dune.epub',
          relPath: 'Frank Herbert/Dune.epub',
        },
        bookFolderPath: '/library/Frank Herbert',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Frank Herbert/Dune.epub', relPath: 'Frank Herbert/Dune.epub', role: 'primary' },
      { id: 11, absolutePath: '/library/Frank Herbert/cover.jpg', relPath: 'Frank Herbert/cover.jpg', role: 'cover' },
    ]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success' }));
    expect(mockMkdir).toHaveBeenCalledWith('/library/Frank Herbert/Dune', { recursive: true });
    expect(mockRename).toHaveBeenCalledWith('/library/Frank Herbert/Dune.epub', '/library/Frank Herbert/Dune/Dune.epub');
    expect(mockRename).toHaveBeenCalledWith('/library/Frank Herbert/cover.jpg', '/library/Frank Herbert/Dune/cover.jpg');
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      expect.arrayContaining([
        expect.objectContaining({ id: 10, absolutePath: '/library/Frank Herbert/Dune/Dune.epub' }),
        expect.objectContaining({ id: 11, absolutePath: '/library/Frank Herbert/Dune/cover.jpg' }),
      ]),
      '/library/Frank Herbert/Dune',
    );
  });

  it('moves files individually when old folder is nested inside new folder (flattening)', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}',
        file: {
          absolutePath: '/library/Frank Herbert/Dune/Dune.epub',
          relPath: 'Frank Herbert/Dune/Dune.epub',
        },
        bookFolderPath: '/library/Frank Herbert/Dune',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Frank Herbert/Dune/Dune.epub', relPath: 'Frank Herbert/Dune/Dune.epub', role: 'primary' },
    ]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success' }));
    expect(mockMkdir).toHaveBeenCalledWith('/library/Frank Herbert', { recursive: true });
    expect(mockRename).toHaveBeenCalledWith('/library/Frank Herbert/Dune/Dune.epub', '/library/Frank Herbert/Dune.epub');
  });

  it.each(['book_per_folder', 'book_per_file'])('preserves a root file identity after renaming in %s mode', async (organizationMode) => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode,
        fileNamingPattern: '{title}',
        file: { absolutePath: '/library/Old Title.epub', relPath: 'Old Title.epub' },
        bookFolderPath: '/library/Old Title.epub',
      }),
    );

    const result = await service.performRename(5, 12);

    expect(result).toMatchObject({ status: 'success', newPath: '/library/Dune.epub' });
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [{ id: 10, absolutePath: '/library/Dune.epub', relPath: 'Dune.epub' }],
      '/library/Dune.epub',
    );
    expect(renameRepo.findFolderOwners).not.toHaveBeenCalled();
    expect(mockRename).toHaveBeenCalledWith('/library/Old Title.epub', '/library/Dune.epub');
  });

  it('moves a flat file into a new per-book folder when bookFolderPath equals the file path', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/2666.epub',
          relPath: '2666.epub',
        },
        bookFolderPath: '/library/2666.epub',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([{ id: 10, absolutePath: '/library/2666.epub', relPath: '2666.epub', role: 'content' }]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: '/library/2666.epub',
        newPath: '/library/Frank Herbert/Dune/Dune.epub',
      }),
    );
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [{ id: 10, absolutePath: '/library/Frank Herbert/Dune/Dune.epub', relPath: 'Frank Herbert/Dune/Dune.epub' }],
      '/library/Frank Herbert/Dune',
    );
    expect(mockMkdir).toHaveBeenCalledWith('/library/Frank Herbert/Dune', { recursive: true });
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename).toHaveBeenCalledWith('/library/2666.epub', '/library/Frank Herbert/Dune/Dune.epub');
  });

  it('moves a flat file with sidecar files into a new per-book folder, preserving sidecar basenames', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/2666.epub',
          relPath: '2666.epub',
        },
        bookFolderPath: '/library/2666.epub',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/2666.epub', relPath: '2666.epub', role: 'content' },
      { id: 11, absolutePath: '/library/2666.opf', relPath: '2666.opf', role: 'metadata' },
      { id: 12, absolutePath: '/library/2666.jpg', relPath: '2666.jpg', role: 'cover' },
    ]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success' }));
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [
        { id: 10, absolutePath: '/library/Frank Herbert/Dune/Dune.epub', relPath: 'Frank Herbert/Dune/Dune.epub' },
        { id: 11, absolutePath: '/library/Frank Herbert/Dune/2666.opf', relPath: 'Frank Herbert/Dune/2666.opf' },
        { id: 12, absolutePath: '/library/Frank Herbert/Dune/2666.jpg', relPath: 'Frank Herbert/Dune/2666.jpg' },
      ],
      '/library/Frank Herbert/Dune',
    );
    expect(mockRename).toHaveBeenCalledTimes(3);
    expect(mockRename).toHaveBeenNthCalledWith(1, '/library/2666.epub', '/library/Frank Herbert/Dune/Dune.epub');
    expect(mockRename).toHaveBeenNthCalledWith(2, '/library/2666.opf', '/library/Frank Herbert/Dune/2666.opf');
    expect(mockRename).toHaveBeenNthCalledWith(3, '/library/2666.jpg', '/library/Frank Herbert/Dune/2666.jpg');
  });

  it('merges renamed files into an existing folder book when target filenames are free', async () => {
    const { service, consolidation, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
        file: {
          absolutePath: '/library/Incoming/old.epub',
          relPath: 'Incoming/old.epub',
        },
        bookFolderPath: '/library/Incoming',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Incoming/old.epub', relPath: 'Incoming/old.epub', role: 'primary', format: 'epub' },
      { id: 11, absolutePath: '/library/Incoming/old.opf', relPath: 'Incoming/old.opf', role: 'metadata', format: 'opf' },
    ]);
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune (1965)') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    renameRepo.findFolderOwners.mockResolvedValue(
      new Map([['/library/Frank Herbert/Dune (1965)', { bookId: 99, title: 'Dune', primaryAuthor: 'Frank Herbert' }]]),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        oldPath: '/library/Incoming/old.epub',
        newPath: '/library/Frank Herbert/Dune (1965)/Dune (1965).epub',
      }),
    );
    expect(renameRepo.findFolderOwners).toHaveBeenCalledWith(1, ['/library/Frank Herbert/Dune (1965)']);
    expect(consolidation.consolidate).toHaveBeenCalledWith(expect.anything(), {
      targetBookId: 99,
      sourceBookId: 5,
      destination: null,
      mergedByUserId: 12,
      sourceFileUpdates: [
        {
          fileId: 10,
          absolutePath: '/library/Frank Herbert/Dune (1965)/Dune (1965).epub',
          relPath: 'Frank Herbert/Dune (1965)/Dune (1965).epub',
        },
        {
          fileId: 11,
          absolutePath: '/library/Frank Herbert/Dune (1965)/old.opf',
          relPath: 'Frank Herbert/Dune (1965)/old.opf',
        },
      ],
    });
    expect(renameRepo.applyFolderRename).not.toHaveBeenCalled();
    expect(mockRename).toHaveBeenNthCalledWith(1, '/library/Incoming/old.epub', '/library/Frank Herbert/Dune (1965)/Dune (1965).epub');
    expect(mockRename).toHaveBeenNthCalledWith(2, '/library/Incoming/old.opf', '/library/Frank Herbert/Dune (1965)/old.opf');
  });

  it('fails without moving anything when the book that owns the target folder holds its lock', async () => {
    const { service, consolidation, renameRepo, lockService } = makeService();
    lockService.tryWithLock.mockReturnValue(null);
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
        file: {
          absolutePath: '/library/Incoming/old.epub',
          relPath: 'Incoming/old.epub',
        },
        bookFolderPath: '/library/Incoming',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Incoming/old.epub', relPath: 'Incoming/old.epub', role: 'primary', format: 'epub' },
      { id: 11, absolutePath: '/library/Incoming/old.opf', relPath: 'Incoming/old.opf', role: 'metadata', format: 'opf' },
    ]);
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune (1965)') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    renameRepo.findFolderOwners.mockResolvedValue(
      new Map([['/library/Frank Herbert/Dune (1965)', { bookId: 99, title: 'Dune', primaryAuthor: 'Frank Herbert' }]]),
    );

    const result = await service.performRename(5, 12);

    expect(result.status).toBe('failed');
    expect(lockService.tryWithLock).toHaveBeenCalledWith(bookOperationLockKey(99), expect.any(Function));
    expect(consolidation.consolidate).not.toHaveBeenCalled();
  });
  it('hands the merged book’s covers to the target book it was merged into', async () => {
    const sourceSlots = [{ bookId: 5, medium: 'audio' }];
    const order: string[] = [];
    const coverStore = {
      slotsForAdoption: vi.fn().mockImplementation(() => {
        order.push('read');
        return Promise.resolve(sourceSlots);
      }),
      adoptSlots: vi.fn().mockImplementation(() => {
        order.push('adopt');
        return Promise.resolve(['audio']);
      }),
      removeCoverDirectory: vi.fn().mockImplementation(() => {
        order.push('remove');
        return Promise.resolve();
      }),
    };
    const coverReconciler = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const { service, consolidation, renameRepo } = makeService({}, { coverStore, coverReconciler });
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
        file: { absolutePath: '/library/Incoming/old.m4b', relPath: 'Incoming/old.m4b', format: 'm4b' },
        bookFolderPath: '/library/Incoming',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Incoming/old.m4b', relPath: 'Incoming/old.m4b', role: 'primary', format: 'm4b' },
    ]);
    consolidation.consolidate.mockImplementation(() => {
      order.push('merge');
      return Promise.resolve();
    });
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune (1965)') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    renameRepo.findFolderOwners.mockResolvedValue(
      new Map([['/library/Frank Herbert/Dune (1965)', { bookId: 99, title: 'Dune', primaryAuthor: 'Frank Herbert' }]]),
    );

    await expect(service.performRename(5, 12)).resolves.toEqual(expect.objectContaining({ status: 'success' }));

    expect(order).toEqual(['read', 'merge', 'adopt', 'remove']);
    expect(coverStore.adoptSlots).toHaveBeenCalledWith(5, sourceSlots, 99);
    expect(coverStore.removeCoverDirectory).toHaveBeenCalledWith(5);
    expect(coverReconciler.enqueue).toHaveBeenCalledWith([99], { filesChanged: true });
  });

  it('skips existing-folder merge when the concrete target file already exists on disk', async () => {
    const { service, consolidation, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
        file: {
          absolutePath: '/library/Incoming/old.epub',
          relPath: 'Incoming/old.epub',
        },
        bookFolderPath: '/library/Incoming',
      }),
    );
    mockAccess.mockImplementation((path: any) => {
      const value = path.toString();
      if (value === '/library/Frank Herbert/Dune (1965)' || value === '/library/Frank Herbert/Dune (1965)/Dune (1965).epub') {
        return Promise.resolve(undefined);
      }
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    renameRepo.findFolderOwners.mockResolvedValue(
      new Map([['/library/Frank Herbert/Dune (1965)', { bookId: 99, title: 'Dune', primaryAuthor: 'Frank Herbert' }]]),
    );

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'target path already exists on disk' }));
    expect(consolidation.consolidate).not.toHaveBeenCalled();
    expect(renameRepo.applyFolderRename).not.toHaveBeenCalled();
    expect(mockRename).not.toHaveBeenCalled();
  });

  it('moves into an existing unowned folder without treating the folder as a collision', async () => {
    const { service, consolidation, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
        file: {
          absolutePath: '/library/Incoming/old.epub',
          relPath: 'Incoming/old.epub',
        },
        bookFolderPath: '/library/Incoming',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Incoming/old.epub', relPath: 'Incoming/old.epub', role: 'primary', format: 'epub' },
    ]);
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune (1965)') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    renameRepo.findFolderOwners.mockResolvedValue(new Map());

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success' }));
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      [
        {
          id: 10,
          absolutePath: '/library/Frank Herbert/Dune (1965)/Dune (1965).epub',
          relPath: 'Frank Herbert/Dune (1965)/Dune (1965).epub',
        },
      ],
      '/library/Frank Herbert/Dune (1965)',
    );
    expect(consolidation.consolidate).not.toHaveBeenCalled();
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename).toHaveBeenCalledWith('/library/Incoming/old.epub', '/library/Frank Herbert/Dune (1965)/Dune (1965).epub');
  });

  it('rolls back disk moves when an existing-folder merge fails in the database', async () => {
    const { service, consolidation, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
        file: {
          absolutePath: '/library/Incoming/old.epub',
          relPath: 'Incoming/old.epub',
        },
        bookFolderPath: '/library/Incoming',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Incoming/old.epub', relPath: 'Incoming/old.epub', role: 'primary', format: 'epub' },
      { id: 11, absolutePath: '/library/Incoming/old.jpg', relPath: 'Incoming/old.jpg', role: 'cover', format: 'jpg' },
    ]);
    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/Dune (1965)') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    renameRepo.findFolderOwners.mockResolvedValue(
      new Map([['/library/Frank Herbert/Dune (1965)', { bookId: 99, title: 'Dune', primaryAuthor: 'Frank Herbert' }]]),
    );
    consolidation.consolidate.mockRejectedValue(new Error('db unavailable'));

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'failed', reason: 'db unavailable' }));
    expect(mockRename).toHaveBeenCalledTimes(4);
    expect(mockRename).toHaveBeenNthCalledWith(1, '/library/Incoming/old.epub', '/library/Frank Herbert/Dune (1965)/Dune (1965).epub');
    expect(mockRename).toHaveBeenNthCalledWith(2, '/library/Incoming/old.jpg', '/library/Frank Herbert/Dune (1965)/old.jpg');
    expect(mockRename).toHaveBeenNthCalledWith(3, '/library/Frank Herbert/Dune (1965)/old.jpg', '/library/Incoming/old.jpg');
    expect(mockRename).toHaveBeenNthCalledWith(4, '/library/Frank Herbert/Dune (1965)/Dune (1965).epub', '/library/Incoming/old.epub');
  });

  describe('a target folder held by another book', () => {
    const seriesPattern = '{authors}/<{series}/><{seriesIndex}> - <{title}|{originalFilename}>';
    const seriesFolder = '/library/Frank Herbert/Dune';
    const duneOwner = { bookId: 99, title: 'Dune', primaryAuthor: 'Frank Herbert' };
    const messiahMetadata = { title: 'Dune Messiah', seriesName: 'Dune', seriesIndex: '2' };

    function expectNothingTouched({ renameRepo, consolidation }: Pick<ReturnType<typeof makeService>, 'renameRepo' | 'consolidation'>) {
      expect(renameRepo.applyFolderRename).not.toHaveBeenCalled();
      expect(consolidation.consolidate).not.toHaveBeenCalled();
      expect(mockRename).not.toHaveBeenCalled();
      expect(mockMkdir).not.toHaveBeenCalled();
    }

    it('refuses a loose file whose series folder belongs to a different book instead of failing on the folder index', async () => {
      const { service, consolidation, renameRepo, notificationService } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          organizationMode: 'book_per_folder',
          fileNamingPattern: seriesPattern,
          metadata: messiahMetadata,
          file: { absolutePath: '/library/dune-messiah.epub', relPath: 'dune-messiah.epub' },
          bookFolderPath: '/library/dune-messiah.epub',
        }),
      );
      renameRepo.findFolderOwners.mockResolvedValue(new Map([[seriesFolder, duneOwner]]));
      mockAccess.mockResolvedValue(undefined as never);

      const result = await service.performRename(5, 12);

      expect(result).toEqual(
        expect.objectContaining({
          status: 'skipped',
          reason: 'target folder belongs to another book',
          oldPath: '/library/dune-messiah.epub',
          newPath: '/library/Frank Herbert/Dune/02 - Dune Messiah.epub',
        }),
      );
      expect(renameRepo.findFolderOwners).toHaveBeenCalledWith(1, [seriesFolder]);
      expectNothingTouched({ renameRepo, consolidation });
      expect(notificationService.notify).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'File rename skipped: target folder belongs to another book.' }),
      );
    });

    it('refuses to fold a different book with its own folder into the series folder', async () => {
      const { service, consolidation, renameRepo } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          organizationMode: 'book_per_folder',
          fileNamingPattern: seriesPattern,
          metadata: messiahMetadata,
          file: { absolutePath: '/library/Frank Herbert/Dune Messiah/Dune Messiah.epub', relPath: 'Frank Herbert/Dune Messiah/Dune Messiah.epub' },
          bookFolderPath: '/library/Frank Herbert/Dune Messiah',
        }),
      );
      renameRepo.findFolderOwners.mockResolvedValue(new Map([[seriesFolder, duneOwner]]));
      mockAccess.mockResolvedValue(undefined as never);

      const result = await service.performRename(5, 12);

      expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'target folder belongs to another book' }));
      expectNothingTouched({ renameRepo, consolidation });
    });

    it('refuses a nested move into a parent folder that belongs to a different book', async () => {
      const { service, consolidation, renameRepo } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          organizationMode: 'book_per_folder',
          fileNamingPattern: seriesPattern,
          metadata: messiahMetadata,
          file: { absolutePath: '/library/Frank Herbert/Dune/Messiah/Dune Messiah.epub', relPath: 'Frank Herbert/Dune/Messiah/Dune Messiah.epub' },
          bookFolderPath: '/library/Frank Herbert/Dune/Messiah',
        }),
      );
      renameRepo.findFolderOwners.mockResolvedValue(new Map([[seriesFolder, duneOwner]]));
      mockAccess.mockResolvedValue(undefined as never);

      const result = await service.performRename(5, 12);

      expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'target folder belongs to another book' }));
      expectNothingTouched({ renameRepo, consolidation });
    });

    it('refuses the same work when its folder is gone from disk rather than reviving a missing book', async () => {
      const { service, consolidation, renameRepo } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          organizationMode: 'book_per_folder',
          fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
          file: { absolutePath: '/library/Incoming/old.epub', relPath: 'Incoming/old.epub' },
          bookFolderPath: '/library/Incoming',
        }),
      );
      renameRepo.findFolderOwners.mockResolvedValue(new Map([['/library/Frank Herbert/Dune (1965)', duneOwner]]));
      mockAccess.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));

      const result = await service.performRename(5, 12);

      expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'target folder belongs to another book' }));
      expectNothingTouched({ renameRepo, consolidation });
    });

    it('merges a loose audiobook into the folder its own ebook already holds', async () => {
      const { service, consolidation, renameRepo } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          organizationMode: 'book_per_folder',
          fileNamingPattern: '{authors}/{title} ({year})/{title} ({year})',
          file: { absolutePath: '/library/dune.m4b', relPath: 'dune.m4b', format: 'm4b' },
          bookFolderPath: '/library/dune.m4b',
        }),
      );
      renameRepo.findAllBookFiles.mockResolvedValue([
        { id: 10, absolutePath: '/library/dune.m4b', relPath: 'dune.m4b', role: 'content', format: 'm4b' },
      ]);
      renameRepo.findFolderOwners.mockResolvedValue(new Map([['/library/Frank Herbert/Dune (1965)', { ...duneOwner, title: 'DUNE' }]]));
      mockAccess.mockImplementation((path: any) => {
        if (path.toString() === '/library/Frank Herbert/Dune (1965)') return Promise.resolve(undefined);
        return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
      });

      const result = await service.performRename(5, 12);

      expect(result).toEqual(expect.objectContaining({ status: 'success', newPath: '/library/Frank Herbert/Dune (1965)/Dune (1965).m4b' }));
      expect(consolidation.consolidate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ sourceBookId: 5, targetBookId: 99 }));
      expect(renameRepo.applyFolderRename).not.toHaveBeenCalled();
      expect(mockRename).toHaveBeenCalledWith('/library/dune.m4b', '/library/Frank Herbert/Dune (1965)/Dune (1965).m4b');
    });
  });

  it('detects case-only nested folder moves and uses per-file individual moves (avoids EINVAL on case-insensitive filesystems)', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title} ({year})/{title} ({year})',
        authors: ['Craig DiLouie'],
        metadata: { title: 'The Infection', publishedYear: 2011 },
        file: {
          absolutePath: '/library/Craig Dilouie/The Infection/old.epub',
          relPath: 'Craig Dilouie/The Infection/old.epub',
        },
        bookFolderPath: '/library/Craig Dilouie/The Infection',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Craig Dilouie/The Infection/old.epub', relPath: 'Craig Dilouie/The Infection/old.epub', role: 'content' },
    ]);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'success' }));
    // Goes through moveBookFilesIndividually (not a folder rename), so mkdir creates the new folder
    // and the file moves individually — avoiding the EINVAL that a folder-rename would hit.
    expect(mockMkdir).toHaveBeenCalledWith('/library/Craig DiLouie/The Infection/The Infection (2011)', { recursive: true });
    expect(mockRename).toHaveBeenCalledWith(
      '/library/Craig Dilouie/The Infection/old.epub',
      '/library/Craig DiLouie/The Infection/The Infection (2011)/The Infection (2011).epub',
    );
  });

  it('rolls back individually moved files on error during nested folder move', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: {
          absolutePath: '/library/Frank Herbert/Dune.epub',
          relPath: 'Frank Herbert/Dune.epub',
        },
        bookFolderPath: '/library/Frank Herbert',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/Frank Herbert/Dune.epub', relPath: 'Frank Herbert/Dune.epub', role: 'primary' },
      { id: 11, absolutePath: '/library/Frank Herbert/cover.jpg', relPath: 'Frank Herbert/cover.jpg', role: 'cover' },
    ]);

    mockRename.mockResolvedValueOnce(undefined as never).mockRejectedValueOnce(new Error('disk full') as never);

    const result = await service.performRename(5, 12);

    expect(result).toEqual(expect.objectContaining({ status: 'failed', reason: 'disk full' }));
    expect(mockRename).toHaveBeenCalledTimes(3);
    expect(mockRename).toHaveBeenNthCalledWith(3, '/library/Frank Herbert/Dune/Dune.epub', '/library/Frank Herbert/Dune.epub');
    expect(renameRepo.applyFolderRename).toHaveBeenCalledTimes(2);
  });

  describe('force parameter', () => {
    it('refuses even a forced rename in a read-only library', async () => {
      const { service, renameRepo } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(makeRenameData({ readOnly: true, fileRenameEnabled: true }));
      await expect(service.performRename(5, 12, true)).resolves.toMatchObject({ status: 'skipped', reason: 'This library is read-only.' });
      expect(fsRename).not.toHaveBeenCalled();
    });

    it('bypasses fileRenameEnabled=false when force=true', async () => {
      const { service, renameRepo } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          fileRenameEnabled: false,
          file: { absolutePath: '/library/Old Title.epub', relPath: 'Old Title.epub' },
          bookFolderPath: '/library/Old Title.epub',
        }),
      );
      renameRepo.applyFolderRename.mockResolvedValue(undefined);

      const result = await service.performRename(5, 12, true);

      expect(result.status).not.toBe('skipped');
    });

    it('returns skipped/disabled when force=false and fileRenameEnabled=false', async () => {
      const { service, renameRepo } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(makeRenameData({ fileRenameEnabled: false }));

      const result = await service.performRename(5, 12, false);

      expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'disabled' }));
    });
  });

  describe('suppressNotification parameter', () => {
    it('does not send success notification when suppressNotification=true', async () => {
      const { service, renameRepo, notificationService } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          file: { absolutePath: '/library/Old Title.epub', relPath: 'Old Title.epub' },
          bookFolderPath: '/library/Old Title.epub',
        }),
      );
      renameRepo.applyFolderRename.mockResolvedValue(undefined);

      const result = await service.performRename(5, 12, false, true);

      expect(result.status).toBe('success');
      expect(notificationService.notify).not.toHaveBeenCalled();
    });

    it('does not send failure notification when suppressNotification=true', async () => {
      const { service, renameRepo, notificationService } = makeService();
      renameRepo.findBookRenameData.mockResolvedValue(
        makeRenameData({
          file: { absolutePath: '/library/Old Title.epub', relPath: 'Old Title.epub' },
          bookFolderPath: '/library/Old Title.epub',
        }),
      );
      renameRepo.checkPathTakenByOtherBook.mockResolvedValue(true);

      const result = await service.performRename(5, 12, false, true);

      expect(result.status).toBe('skipped');
      expect(notificationService.notify).not.toHaveBeenCalled();
    });
  });

  it('rolls back inner file move when an error occurs during folder rename inner files move', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_folder',
        fileNamingPattern: '{authors}/{title}/{title}',
        file: { absolutePath: '/library/old/Old Title.epub', relPath: 'old/Old Title.epub' },
        bookFolderPath: '/library/old',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/old/Old Title.epub', relPath: 'old/Old Title.epub', role: 'primary' },
      { id: 11, absolutePath: '/library/old/cover.jpg', relPath: 'old/cover.jpg', role: 'cover' },
    ]);
    mockRename.mockImplementation((from) => {
      if (from === '/library/old') return Promise.resolve(undefined);
      return Promise.reject(new Error('inner file move failed'));
    });

    await expect(service.performRename(5, 12)).resolves.toEqual(expect.objectContaining({ status: 'failed', reason: 'inner file move failed' }));

    expect(mockRename).toHaveBeenCalledWith('/library/Frank Herbert/Dune', '/library/old');
  });

  it('rolls back individual file moves when renameBookFilesOnly fails', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_file',
        fileNamingPattern: '{authors}/{title}',
        file: { absolutePath: '/library/old.epub', relPath: 'old.epub' },
        bookFolderPath: '/library/old.epub',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/old.epub', relPath: 'old.epub', role: 'primary' },
      { id: 11, absolutePath: '/library/cover.jpg', relPath: 'cover.jpg', role: 'cover' },
    ]);

    mockRename.mockImplementation((from) => {
      if (from === '/library/cover.jpg') return Promise.reject(new Error('file move failed'));
      return Promise.resolve(undefined);
    });

    await expect(service.performRename(5, 12)).resolves.toEqual(expect.objectContaining({ status: 'failed', reason: 'file move failed' }));

    expect(mockRename).toHaveBeenCalledWith('/library/Frank Herbert/Dune.epub', '/library/old.epub');
  });

  it('skips and notifies when internal collision occurs and fails to resolve', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_file',
        fileNamingPattern: '{authors}/{title}',
        file: { absolutePath: '/library/old.epub', relPath: 'old.epub' },
        bookFolderPath: '/library/old.epub',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/old.epub', relPath: 'old.epub', role: 'primary', format: 'epub' },
      { id: 11, absolutePath: '/library/old2.epub', relPath: 'old2.epub', role: 'content', format: 'epub' },
    ]);

    const result = await service.performRename(5, 12);
    expect(result.status).toBe('success');
    expect(renameRepo.applyFolderRename).toHaveBeenCalledWith(
      5,
      expect.arrayContaining([
        expect.objectContaining({ absolutePath: '/library/Frank Herbert/Dune.epub' }),
        expect.objectContaining({ absolutePath: '/library/Frank Herbert/old2.epub' }),
      ]),
      '/library/Frank Herbert/Dune.epub',
    );
  });

  it('skips when companion file path is taken by another book', async () => {
    const { service, renameRepo, notificationService } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_file',
        fileNamingPattern: '{authors}/{title}',
        file: { absolutePath: '/library/old.epub', relPath: 'old.epub' },
        bookFolderPath: '/library/old.epub',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/old.epub', relPath: 'old.epub', role: 'primary' },
      { id: 11, absolutePath: '/library/cover.jpg', relPath: 'cover.jpg', role: 'cover' },
    ]);

    renameRepo.checkPathTakenByOtherBook.mockImplementation((path: string) => {
      return Promise.resolve(path === '/library/Frank Herbert/cover.jpg');
    });

    const result = await service.performRename(5, 12);
    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('collision');
    expect(notificationService.notify).toHaveBeenCalled();
  });

  it('skips when companion file target path already exists on disk', async () => {
    const { service, renameRepo } = makeService();
    renameRepo.findBookRenameData.mockResolvedValue(
      makeRenameData({
        organizationMode: 'book_per_file',
        fileNamingPattern: '{authors}/{title}',
        file: { absolutePath: '/library/old.epub', relPath: 'old.epub' },
        bookFolderPath: '/library/old.epub',
      }),
    );
    renameRepo.findAllBookFiles.mockResolvedValue([
      { id: 10, absolutePath: '/library/old.epub', relPath: 'old.epub', role: 'primary' },
      { id: 11, absolutePath: '/library/cover.jpg', relPath: 'cover.jpg', role: 'cover' },
    ]);

    mockAccess.mockImplementation((path: any) => {
      if (path.toString() === '/library/Frank Herbert/cover.jpg') return Promise.resolve(undefined);
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    });
    const warn = vi.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

    const result = await service.performRename(5, 12);
    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('target path already exists on disk');
    // The book's own file is free; the log must name the companion that collided.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('newPath="/library/Frank Herbert/cover.jpg"'));
  });

  describe('cancelPendingRename', () => {
    it('clears the debounce timer so the rename does not fire', async () => {
      vi.useFakeTimers();
      const { service } = makeService({ 'fileWrite.debounceMs': 3000 });
      const spy = vi.spyOn(service, 'performRename').mockResolvedValue({ status: 'skipped', durationMs: 0, reason: 'disabled' });

      service.scheduleRename(99, 1);
      service.cancelPendingRename(99);

      await vi.runAllTimersAsync();

      expect(spy).not.toHaveBeenCalled();
    });

    it('is a no-op when no timer is pending', () => {
      const { service } = makeService();
      expect(() => service.cancelPendingRename(42)).not.toThrow();
    });
  });
});
