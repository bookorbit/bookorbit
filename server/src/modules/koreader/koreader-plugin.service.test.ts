import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import { ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, AchievementEventsService } from '../achievement/achievement-events.service';
import { BookService } from '../book/book.service';
import { UserBookNoteService } from '../user-book-note/user-book-note.service';
import { UserBookStatusService } from '../user-book-status/user-book-status.service';
import type { BookStatesUploadDto, BulkProgressDto, MatchCheckDto, SweepCompleteDto } from './dto';
import { KoreaderPluginRepository } from './koreader-plugin.repository';
import { KoreaderPluginService } from './koreader-plugin.service';
import { KoreaderRepository } from './koreader.repository';
import { KoreaderService } from './koreader.service';

const DEVICE_ID = 'abcdef12-3456-7890-abcd-ef1234567890';
const HASH_A = 'a'.repeat(32);
const HASH_B = 'b'.repeat(32);

function makeUser(settings: Record<string, unknown> = {}): RequestUser {
  return { id: 7, settings } as unknown as RequestUser;
}

function deviceFields() {
  return { deviceId: DEVICE_ID, deviceModel: 'Kobo Libra 2', pluginVersion: '0.1.0' };
}

let accessibleLibraryIds: ReturnType<typeof vi.fn>;
const libraryScopeStub = () => ({ visibleIdsOrAll: accessibleLibraryIds, visibleIdsOrAllForUserId: accessibleLibraryIds });

describe('KoreaderPluginService', () => {
  let koreaderRepo: {
    resolveBookFilesByHashes: ReturnType<typeof vi.fn>;
    upsertUnmatchedBooks: ReturnType<typeof vi.fn>;
    clearUnmatchedBooks: ReturnType<typeof vi.fn>;
    restoreDevice: ReturnType<typeof vi.fn>;
    createBookHashLinkIfAbsent: ReturnType<typeof vi.fn>;
  };
  let pluginRepo: {
    getRatings: ReturnType<typeof vi.fn>;
    upsertRatings: ReturnType<typeof vi.fn>;
    upsertSweep: ReturnType<typeof vi.fn>;
    listSweeps: ReturnType<typeof vi.fn>;
    getPluginTotals: ReturnType<typeof vi.fn>;
    getGlobalMaxFileTimestamp: ReturnType<typeof vi.fn>;
    getHashLinkVersion: ReturnType<typeof vi.fn>;
    getHashHistoryVersion: ReturnType<typeof vi.fn>;
  };
  let koreaderService: { applyBulkProgress: ReturnType<typeof vi.fn> };
  let userBookStatusService: {
    findOne: ReturnType<typeof vi.fn>;
    findByBookIds: ReturnType<typeof vi.fn>;
    updateManual: ReturnType<typeof vi.fn>;
  };
  let userBookNoteService: {
    findByBookIds: ReturnType<typeof vi.fn>;
    setNotes: ReturnType<typeof vi.fn>;
    normalizeNote: (value: string | null | undefined) => string | null;
  };
  let achievementEvents: { emit: ReturnType<typeof vi.fn> };
  let bookService: { verifyFileAccess: ReturnType<typeof vi.fn> };
  let service: KoreaderPluginService;

  beforeEach(async () => {
    accessibleLibraryIds = vi.fn().mockResolvedValue([1]);
    vi.restoreAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    koreaderRepo = {
      resolveBookFilesByHashes: vi.fn().mockResolvedValue(new Map([[HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1 }]])),
      upsertUnmatchedBooks: vi.fn().mockResolvedValue(undefined),
      clearUnmatchedBooks: vi.fn().mockResolvedValue(undefined),
      restoreDevice: vi.fn().mockResolvedValue(undefined),
      createBookHashLinkIfAbsent: vi.fn().mockResolvedValue(undefined),
    };
    pluginRepo = {
      getRatings: vi.fn().mockResolvedValue(new Map()),
      upsertRatings: vi.fn().mockResolvedValue(undefined),
      upsertSweep: vi.fn().mockResolvedValue(new Date('2026-06-09T10:00:00.000Z')),
      listSweeps: vi.fn().mockResolvedValue([]),
      getPluginTotals: vi.fn().mockResolvedValue({ matchedBooks: 0, pageStatEvents: 0, annotations: 0, unmatchedBooks: 0 }),
      getGlobalMaxFileTimestamp: vi.fn().mockResolvedValue(new Date('2026-06-01T00:00:00.000Z')),
      getHashLinkVersion: vi.fn().mockResolvedValue({ count: 0, maxTs: null }),
      getHashHistoryVersion: vi.fn().mockResolvedValue('1:0'),
    };
    koreaderService = { applyBulkProgress: vi.fn().mockResolvedValue({ shared: 0, stale: 0 }) };
    userBookStatusService = {
      findOne: vi.fn().mockResolvedValue(null),
      findByBookIds: vi.fn().mockResolvedValue(new Map()),
      updateManual: vi.fn().mockImplementation((_userId, _bookId, patch) => ({ ...patch, source: 'manual', updatedAt: new Date().toISOString() })),
    };
    userBookNoteService = {
      findByBookIds: vi.fn().mockResolvedValue(new Map()),
      setNotes: vi.fn().mockResolvedValue(undefined),
      normalizeNote: (value) => {
        const trimmed = value?.trim();
        return trimmed ? trimmed : null;
      },
    };
    achievementEvents = { emit: vi.fn() };
    bookService = { verifyFileAccess: vi.fn() };
    const module = await Test.createTestingModule({
      providers: [
        KoreaderPluginService,
        { provide: LibraryScopeService, useValue: libraryScopeStub() },
        { provide: KoreaderRepository, useValue: koreaderRepo },
        { provide: KoreaderPluginRepository, useValue: pluginRepo },
        { provide: KoreaderService, useValue: koreaderService },
        { provide: UserBookStatusService, useValue: userBookStatusService },
        { provide: UserBookNoteService, useValue: userBookNoteService },
        { provide: AchievementEventsService, useValue: achievementEvents },
        { provide: BookService, useValue: bookService },
      ],
    }).compile();
    service = module.get(KoreaderPluginService);
  });

  describe('matchCheck', () => {
    it('returns matches and a stable 16-char library version token', async () => {
      const dto = { ...deviceFields(), hashes: [HASH_A.toUpperCase(), HASH_A, HASH_B] } as MatchCheckDto;

      const result = await service.matchCheck(makeUser(), dto);

      expect(koreaderRepo.resolveBookFilesByHashes).toHaveBeenCalledWith([HASH_A, HASH_B], [1], 7);
      expect(koreaderRepo.clearUnmatchedBooks).toHaveBeenCalledWith(7, [HASH_A]);
      expect(koreaderRepo.upsertUnmatchedBooks).toHaveBeenCalledWith(7, [{ hash: HASH_B, source: 'statistics' }], DEVICE_ID);
      expect(result.matches).toEqual([{ hash: HASH_A, bookId: 20, bookFileId: 10 }]);
      expect(result.libraryVersion).toMatch(/^[0-9a-f]{16}$/);
    });

    it('marks a match whose device copy cannot place positions, and only that one', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(
        new Map([
          [HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1, progressCompatible: false }],
          [HASH_B, { bookFileId: 11, bookId: 21, libraryId: 1 }],
        ]),
      );
      const dto = { ...deviceFields(), hashes: [HASH_A, HASH_B] } as MatchCheckDto;

      const result = await service.matchCheck(makeUser(), dto);

      expect(result.matches).toEqual([
        { hash: HASH_A, bookId: 20, bookFileId: 10, positionCompatible: false },
        { hash: HASH_B, bookId: 21, bookFileId: 11 },
      ]);
    });

    it('links an explicitly downloaded catalog file when its hash resolved to another file', async () => {
      koreaderRepo.resolveBookFilesByHashes
        .mockResolvedValueOnce(new Map([[HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1 }]]))
        .mockResolvedValueOnce(new Map([[HASH_A, { bookFileId: 11, bookId: 20, libraryId: 1 }]]));
      bookService.verifyFileAccess.mockResolvedValue({ id: 11, bookId: 20, libraryId: 1, format: 'epub', role: 'content' });
      const dto = {
        ...deviceFields(),
        hashes: [HASH_A],
        books: [{ hash: HASH_A, source: 'file', bookFileId: 11, title: 'Read-along edition' }],
      } as MatchCheckDto;

      const result = await service.matchCheck(makeUser(), dto);

      expect(bookService.verifyFileAccess).toHaveBeenCalledWith(11, makeUser());
      expect(koreaderRepo.createBookHashLinkIfAbsent).toHaveBeenCalledWith(7, HASH_A, 11, {
        title: 'Read-along edition',
        authors: null,
        lastOpen: null,
      });
      expect(result.matches).toEqual([{ hash: HASH_A, bookId: 20, bookFileId: 11 }]);
    });

    it('links an opened file using its previously verified file identity', async () => {
      koreaderRepo.resolveBookFilesByHashes
        .mockResolvedValueOnce(new Map())
        .mockResolvedValueOnce(new Map([[HASH_B, { bookFileId: 11, bookId: 21, libraryId: 1 }]]));
      bookService.verifyFileAccess.mockResolvedValue({ id: 11, bookId: 21, libraryId: 1, format: 'epub', role: 'content' });
      const dto = {
        ...deviceFields(),
        hashes: [HASH_B],
        books: [{ hash: HASH_B, source: 'current_file', bookFileId: 11, title: 'Recovered book' }],
      } as MatchCheckDto;

      const result = await service.matchCheck(makeUser(), dto);

      expect(koreaderRepo.createBookHashLinkIfAbsent).toHaveBeenCalledWith(7, HASH_B, 11, {
        title: 'Recovered book',
        authors: null,
        lastOpen: null,
      });
      expect(result.matches).toEqual([{ hash: HASH_B, bookId: 21, bookFileId: 11 }]);
    });

    it.each(['file', 'current_file'])(
      'keeps the resolved manual target when a %s candidate has a stale file ID from another book',
      async (source) => {
        bookService.verifyFileAccess.mockResolvedValue({ id: 11, bookId: 21, libraryId: 1, format: 'epub', role: 'content' });
        const result = await service.matchCheck(makeUser(), {
          ...deviceFields(),
          hashes: [HASH_A],
          books: [{ hash: HASH_A, source, bookFileId: 11 }],
        } as MatchCheckDto);
        expect(result.matches).toEqual([{ hash: HASH_A, bookId: 20, bookFileId: 10 }]);
        expect(koreaderRepo.createBookHashLinkIfAbsent).not.toHaveBeenCalled();
      },
    );

    it('keeps a manual file choice within the same book when conditional link creation declines the stale candidate', async () => {
      bookService.verifyFileAccess.mockResolvedValue({ id: 11, bookId: 20, libraryId: 1, format: 'epub', role: 'content' });
      const result = await service.matchCheck(makeUser(), {
        ...deviceFields(),
        hashes: [HASH_A],
        books: [{ hash: HASH_A, source: 'current_file', bookFileId: 11 }],
      } as MatchCheckDto);
      expect(result.matches).toEqual([{ hash: HASH_A, bookId: 20, bookFileId: 10 }]);
      expect(koreaderRepo.resolveBookFilesByHashes).toHaveBeenCalledTimes(2);
    });

    it('returns a concurrently created manual target after conditional candidate linking', async () => {
      koreaderRepo.resolveBookFilesByHashes
        .mockResolvedValueOnce(new Map())
        .mockResolvedValueOnce(new Map([[HASH_B, { bookFileId: 30, bookId: 40, libraryId: 1 }]]));
      bookService.verifyFileAccess.mockResolvedValue({ id: 11, bookId: 21, libraryId: 1, format: 'epub', role: 'content' });
      const result = await service.matchCheck(makeUser(), {
        ...deviceFields(),
        hashes: [HASH_B],
        books: [{ hash: HASH_B, source: 'current_file', bookFileId: 11 }],
      } as MatchCheckDto);
      expect(result.matches).toEqual([{ hash: HASH_B, bookId: 40, bookFileId: 30 }]);
      expect(koreaderRepo.resolveBookFilesByHashes).toHaveBeenLastCalledWith([HASH_B], [1], 7);
    });

    it('does not trust a file id reported only by a statistics row', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(new Map());
      const dto = {
        ...deviceFields(),
        hashes: [HASH_B],
        books: [{ hash: HASH_B, source: 'statistics', bookFileId: 11 }],
      } as MatchCheckDto;

      const result = await service.matchCheck(makeUser(), dto);

      expect(bookService.verifyFileAccess).not.toHaveBeenCalled();
      expect(koreaderRepo.createBookHashLinkIfAbsent).not.toHaveBeenCalled();
      expect(result.matches).toEqual([]);
    });

    it('does not link an opened file when the reported file is inaccessible', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(new Map());
      bookService.verifyFileAccess.mockRejectedValue(new Error('forbidden'));
      const dto = {
        ...deviceFields(),
        hashes: [HASH_B],
        books: [{ hash: HASH_B, source: 'current_file', bookFileId: 11 }],
      } as MatchCheckDto;

      const result = await service.matchCheck(makeUser(), dto);

      expect(koreaderRepo.createBookHashLinkIfAbsent).not.toHaveBeenCalled();
      expect(result.matches).toEqual([]);
    });

    it('does not rewrite an existing link when the explicit catalog file already resolves', async () => {
      const dto = {
        ...deviceFields(),
        hashes: [HASH_A],
        books: [{ hash: HASH_A, source: 'file', bookFileId: 10 }],
      } as MatchCheckDto;

      await service.matchCheck(makeUser(), dto);

      expect(bookService.verifyFileAccess).not.toHaveBeenCalled();
      expect(koreaderRepo.createBookHashLinkIfAbsent).not.toHaveBeenCalled();
    });

    it('persists unmatched candidate metadata from the device statistics database', async () => {
      const dto = {
        ...deviceFields(),
        hashes: [HASH_A, HASH_B],
        books: [
          { hash: HASH_A, title: 'Matched title', authors: 'Matched author', lastOpen: 100 },
          { hash: HASH_B.toUpperCase(), title: 'Unmatched title', authors: 'Author One', lastOpen: 200 },
        ],
      } as MatchCheckDto;

      await service.matchCheck(makeUser(), dto);

      expect(koreaderRepo.upsertUnmatchedBooks).toHaveBeenCalledWith(
        7,
        [{ hash: HASH_B, title: 'Unmatched title', authors: 'Author One', lastOpen: 200, source: 'statistics', metadataAmbiguous: false }],
        DEVICE_ID,
      );
    });

    it('keeps the strongest unmatched source and ambiguity flag for duplicate candidate metadata', async () => {
      const dto = {
        ...deviceFields(),
        hashes: [HASH_B],
        books: [
          { hash: HASH_B, title: 'Stats title', lastOpen: 100, source: 'statistics' },
          { hash: HASH_B, title: 'File title', authors: 'File author', lastOpen: 200, source: 'file', metadataAmbiguous: true },
        ],
      } as MatchCheckDto;

      await service.matchCheck(makeUser(), dto);

      expect(koreaderRepo.upsertUnmatchedBooks).toHaveBeenCalledWith(
        7,
        [{ hash: HASH_B, title: 'File title', authors: 'File author', lastOpen: 200, source: 'file', metadataAmbiguous: true }],
        DEVICE_ID,
      );
    });

    it('does not overwrite stronger unmatched metadata with a weaker later candidate', async () => {
      const dto = {
        ...deviceFields(),
        hashes: [HASH_B],
        books: [
          { hash: HASH_B, title: 'Open file title', authors: 'Open file author', lastOpen: 200, source: 'current_file', metadataAmbiguous: false },
          { hash: HASH_B, title: 'Stats title', authors: 'Stats author', lastOpen: 300, source: 'statistics', metadataAmbiguous: true },
        ],
      } as MatchCheckDto;

      await service.matchCheck(makeUser(), dto);

      expect(koreaderRepo.upsertUnmatchedBooks).toHaveBeenCalledWith(
        7,
        [{ hash: HASH_B, title: 'Open file title', authors: 'Open file author', lastOpen: 300, source: 'current_file', metadataAmbiguous: false }],
        DEVICE_ID,
      );
    });

    // The plugin treats matchCheck's libraryVersion and the bulk manifest's
    // manifestVersion as the same token and feeds both into one invalidation
    // path. A divergence here would show up on device as permanent spurious
    // rematching, not as a failure, so it is pinned.
    it('returns the same token the bulk manifest exposes as manifestVersion', async () => {
      const dto = { ...deviceFields(), hashes: [HASH_A] } as MatchCheckDto;

      const result = await service.matchCheck(makeUser(), dto);

      await expect(service.getLibraryVersion(7)).resolves.toBe(result.libraryVersion);
    });

    it('skips the global file timestamp when no library is accessible', async () => {
      accessibleLibraryIds.mockResolvedValue([]);
      await service.getLibraryVersion(7);
      expect(pluginRepo.getGlobalMaxFileTimestamp).not.toHaveBeenCalled();
      expect(pluginRepo.getHashHistoryVersion).toHaveBeenCalledWith([]);
    });

    it('changes the library version token when the accessible library set changes', async () => {
      const dto = { ...deviceFields(), hashes: [HASH_A] } as MatchCheckDto;

      const first = await service.matchCheck(makeUser(), dto);
      accessibleLibraryIds.mockResolvedValue([1, 2]);
      const second = await service.matchCheck(makeUser(), dto);

      expect(second.libraryVersion).not.toBe(first.libraryVersion);
    });

    it('changes the library version token when manual hash links change', async () => {
      const dto = { ...deviceFields(), hashes: [HASH_A] } as MatchCheckDto;

      const first = await service.matchCheck(makeUser(), dto);
      pluginRepo.getHashLinkVersion.mockResolvedValue({ count: 1, maxTs: new Date('2026-06-02T00:00:00.000Z') });
      const second = await service.matchCheck(makeUser(), dto);

      expect(second.libraryVersion).not.toBe(first.libraryVersion);
    });

    it('changes the library version token when a manual hash link count changes without a newer timestamp', async () => {
      const dto = { ...deviceFields(), hashes: [HASH_A] } as MatchCheckDto;
      const maxTs = new Date('2026-06-02T00:00:00.000Z');
      pluginRepo.getHashLinkVersion.mockResolvedValue({ count: 2, maxTs });

      const first = await service.matchCheck(makeUser(), dto);
      pluginRepo.getHashLinkVersion.mockResolvedValue({ count: 1, maxTs });
      const second = await service.matchCheck(makeUser(), dto);

      expect(second.libraryVersion).not.toBe(first.libraryVersion);
    });
  });

  describe('hash history freshness', () => {
    it.each(['1:1', '1:2', '1:9007199254740993'])('invalidates cached matches for revision %s', async (version) => {
      const before = await service.getLibraryVersion(7);
      pluginRepo.getHashHistoryVersion.mockResolvedValue(version);
      expect(await service.getLibraryVersion(7)).not.toBe(before);
      expect(pluginRepo.getHashHistoryVersion).toHaveBeenCalledWith([1]);
    });
    it('stays stable for unchanged revisions', async () => {
      pluginRepo.getHashHistoryVersion.mockResolvedValue('1:1');
      const first = await service.getLibraryVersion(7);
      expect(await service.getLibraryVersion(7)).toBe(first);
    });
  });

  describe('uploadBookStates', () => {
    function statesDto(books: BookStatesUploadDto['books']): BookStatesUploadDto {
      return { ...deviceFields(), books } as BookStatesUploadDto;
    }

    function serverStatus(status: string, updatedAt: string) {
      userBookStatusService.findByBookIds.mockResolvedValue(new Map([[20, { status, source: 'manual', updatedAt }]]));
    }

    function serverRating(rating: number | null, updatedAt: Date) {
      pluginRepo.getRatings.mockResolvedValue(new Map([[20, { rating, updatedAt }]]));
    }

    function serverNote(note: string | null, updatedAt: string) {
      userBookNoteService.findByBookIds.mockResolvedValue(new Map([[20, { note, updatedAt }]]));
    }

    it('reports unmatched hashes', async () => {
      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_B, status: 'reading' }]));
      expect(result.unmatched).toEqual([HASH_B]);
      expect(result.results).toHaveLength(0);
    });

    it('applies a status when no server status exists', async () => {
      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'complete', statusModified: '2026-06-01' }]));

      expect(userBookStatusService.updateManual).toHaveBeenCalledWith(
        7,
        20,
        { status: 'read', finishedAt: new Date('2026-06-01T00:00:00.000Z') },
        { endedOn: '2026-06-01' },
        'UTC',
      );
      expect(result.results[0]).toMatchObject({ hash: HASH_A, statusApplied: true, ratingApplied: false, reviewApplied: false });
    });

    it('files a batched status change on the reader own calendar, resolved once for the batch', async () => {
      await service.uploadBookStates(
        makeUser({ timezone: 'America/Chicago' }),
        statesDto([{ hash: HASH_A, status: 'complete', statusModified: '2026-06-01' }]),
      );

      expect(userBookStatusService.updateManual).toHaveBeenCalledWith(
        7,
        20,
        { status: 'read', finishedAt: new Date('2026-06-01T00:00:00.000Z') },
        { endedOn: '2026-06-01' },
        'America/Chicago',
      );
    });

    it.each([undefined, '2026-02-30', '0000-01-01'])('keeps completion uploads compatible without a usable date: %s', async (statusModified) => {
      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'complete', statusModified }]));

      expect(userBookStatusService.updateManual).toHaveBeenCalledExactlyOnceWith(7, 20, { status: 'read' }, undefined, 'UTC');
      expect(result.results[0]!.statusApplied).toBe(true);
    });

    it('does not introduce a date-order failure when a device finish precedes the existing start', async () => {
      userBookStatusService.findByBookIds.mockResolvedValue(
        new Map([[20, { status: 'reading', source: 'manual', startedAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-06-01T08:00:00.000Z' }]]),
      );

      await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'complete', statusModified: '2026-06-02' }]));

      expect(userBookStatusService.updateManual).toHaveBeenCalledExactlyOnceWith(7, 20, { status: 'read' }, undefined, 'UTC');
    });

    it('treats an identical status as applied without writing', async () => {
      serverStatus('read', '2026-06-05T08:00:00.000Z');

      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'complete', statusModified: '2026-01-01' }]));

      expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
      expect(result.results[0]!.statusApplied).toBe(true);
    });

    it('applies the device status when its date is strictly newer than the server update', async () => {
      serverStatus('reading', '2026-06-05T08:00:00.000Z');

      await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'abandoned', statusModified: '2026-06-06' }]));

      expect(userBookStatusService.updateManual).toHaveBeenCalledWith(7, 20, { status: 'on_hold' }, undefined, 'UTC');
    });

    it('stores a KOReader hold as On hold on the first sync and answers with the device name for it', async () => {
      userBookStatusService.updateManual.mockResolvedValue({ status: 'on_hold', updatedAt: '2026-06-06T08:00:00.000Z' });

      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'abandoned', statusModified: '2026-06-06' }]));

      expect(userBookStatusService.updateManual).toHaveBeenCalledExactlyOnceWith(7, 20, { status: 'on_hold' }, undefined, 'UTC');
      expect(result.results[0]).toMatchObject({ status: 'abandoned', statusApplied: true });
    });

    it('keeps a book abandoned in BookOrbit when the device echoes it as a hold', async () => {
      serverStatus('abandoned', '2026-06-05T08:00:00.000Z');

      await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'abandoned', statusModified: '2026-06-06' }]));

      expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
    });

    it.each(['complete', 'abandoned'])('keeps the server status over an older device %s', async (status) => {
      serverStatus('reading', '2026-06-05T08:00:00.000Z');

      const older = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status, statusModified: '2026-06-04' }]));

      expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
      expect(older.results[0]!.statusApplied).toBe(false);
    });

    it.each(['read', 'want_to_read'])('keeps a server %s over a hold made the same day', async (status) => {
      serverStatus(status, '2026-06-05T08:00:00.000Z');

      const tie = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'abandoned', statusModified: '2026-06-05' }]));

      expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
      expect(tie.results[0]!.statusApplied).toBe(false);
    });

    it.each(['reading', 'rereading'])('accepts a same-day hold from %s using the account timezone', async (status) => {
      serverStatus(status, '2026-06-06T01:00:00.000Z');
      userBookStatusService.updateManual.mockResolvedValue({ status: 'on_hold', updatedAt: '2026-06-06T02:00:00.000Z' });

      const result = await service.uploadBookStates(
        makeUser({ timezone: 'America/Denver' }),
        statesDto([{ hash: HASH_A, status: 'abandoned', statusModified: '2026-06-05' }]),
      );

      expect(result.results[0]).toMatchObject({ status: 'abandoned', statusApplied: true });
      expect(userBookStatusService.updateManual).toHaveBeenCalledExactlyOnceWith(7, 20, { status: 'on_hold' }, undefined, 'America/Denver');
    });

    it.each(['reading', 'rereading'])('accepts same-day completion from %s using the account timezone', async (status) => {
      serverStatus(status, '2026-06-06T01:00:00.000Z');
      userBookStatusService.updateManual.mockResolvedValue({ status: 'read', updatedAt: '2026-06-06T02:00:00.000Z' });
      const result = await service.uploadBookStates(
        makeUser({ timezone: 'America/Denver' }),
        statesDto([{ hash: HASH_A, status: 'complete', statusModified: '2026-06-05' }]),
      );

      expect(result.results[0]).toMatchObject({ status: 'complete', statusApplied: true });
      expect(userBookStatusService.updateManual).toHaveBeenCalledWith(
        7,
        20,
        { status: 'read', finishedAt: new Date('2026-06-05T00:00:00.000Z') },
        { endedOn: '2026-06-05' },
        'America/Denver',
      );
    });

    it.each(['want_to_read', 'rereading'])('preserves %s when a later device echoes its projected Reading status', async (status) => {
      serverStatus(status, '2026-06-05T08:00:00.000Z');
      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'reading', statusModified: '2026-06-06' }]));

      expect(result.results[0]).toMatchObject({ status: 'reading', statusApplied: false, statusUpdatedAt: '2026-06-05T08:00:00.000Z' });
      expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
    });

    it.each([
      ['unread', 'reading'],
      ['rereading', 'reading'],
      ['read', 'complete'],
      ['skimmed', 'complete'],
      ['on_hold', 'abandoned'],
    ])('projects canonical %s into device %s without a write', async (canonical, device) => {
      serverStatus(canonical, '2026-06-05T08:00:00.000Z');
      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A }]));
      expect(result.results[0]).toMatchObject({ status: device, statusSet: true, statusUpdatedAt: '2026-06-05T08:00:00.000Z' });
      expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
    });

    it('returns projected rereading after an accepted device reading write', async () => {
      userBookStatusService.updateManual.mockResolvedValue({ status: 'rereading', updatedAt: '2026-06-06T08:00:00.000Z' });
      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'reading' }]));
      expect(result.results[0]).toMatchObject({ status: 'reading', statusSet: true });
    });

    it('applies a rating when none exists and emits the rating event', async () => {
      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, rating: 4 }]));

      expect(pluginRepo.upsertRatings).toHaveBeenCalledWith(7, [{ bookId: 20, rating: 4 }], expect.any(Date));
      expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId: 7, bookIds: [20], rating: 4 });
      expect(result.results[0]!.ratingApplied).toBe(true);
    });

    it('keeps the server rating on a same-day tie and never clears without a device rating', async () => {
      serverRating(5, new Date('2026-06-05T08:00:00.000Z'));

      const tie = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, rating: 3, statusModified: '2026-06-05' }]));
      const noRating = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: 'reading' }]));

      expect(pluginRepo.upsertRatings).not.toHaveBeenCalled();
      expect(tie.results[0]!.ratingApplied).toBe(false);
      expect(noRating.results[0]!.ratingApplied).toBe(false);
    });

    it('overwrites the server rating when the device change is newer', async () => {
      serverRating(2, new Date('2026-06-01T08:00:00.000Z'));

      await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, rating: 5, statusModified: '2026-06-02' }]));

      expect(pluginRepo.upsertRatings).toHaveBeenCalledWith(7, [{ bookId: 20, rating: 5 }], expect.any(Date));
    });

    it('does not treat transformed optional undefined fields as clears during a newer status write', async () => {
      serverRating(4, new Date('2026-06-01T08:00:00.000Z'));
      serverNote('Keep this review', '2026-06-01T08:00:00.000Z');
      const result = await service.uploadBookStates(
        makeUser(),
        statesDto([{ hash: HASH_A, status: 'reading', statusModified: '2026-06-02', rating: undefined, reviewNote: undefined }]),
      );
      expect(result.results[0]).toMatchObject({ rating: 4, reviewNote: 'Keep this review' });
      expect(pluginRepo.upsertRatings).not.toHaveBeenCalled();
      expect(userBookNoteService.setNotes).not.toHaveBeenCalled();
    });

    it('clears a rating when the device clear is newer and reports the written timestamp', async () => {
      serverRating(2, new Date('2026-06-01T08:00:00.000Z'));

      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, ratingCleared: true, statusModified: '2026-06-02' }]));

      expect(pluginRepo.upsertRatings).toHaveBeenCalledWith(7, [{ bookId: 20, rating: null }], expect.any(Date));
      const writtenAt = pluginRepo.upsertRatings.mock.calls[0]![2] as Date;
      expect(result.results[0]).toMatchObject({ rating: null, ratingSet: false, ratingUpdatedAt: writtenAt.toISOString() });
    });

    describe('changes the reader made by hand on the device', () => {
      const at = (iso: string) => Date.parse(iso) / 1000;

      it.each([
        ['given', { rating: 5 }, 5],
        ['taken away', { ratingCleared: true }, null],
      ])('takes a rating %s later the same day', async (_change, change, stored) => {
        serverRating(4, new Date('2026-06-05T08:00:00.000Z'));

        await service.uploadBookStates(
          makeUser(),
          statesDto([{ hash: HASH_A, ...change, statusModified: '2026-06-05', ratingEditedAt: at('2026-06-05T08:00:01Z') }]),
        );

        expect(pluginRepo.upsertRatings).toHaveBeenCalledWith(7, [{ bookId: 20, rating: stored }], expect.any(Date));
      });

      it('keeps a server rating given after it', async () => {
        serverRating(4, new Date('2026-06-05T08:00:00.000Z'));

        const result = await service.uploadBookStates(
          makeUser(),
          statesDto([{ hash: HASH_A, rating: 5, statusModified: '2026-06-05', ratingEditedAt: at('2026-06-05T07:59:59Z') }]),
        );

        expect(pluginRepo.upsertRatings).not.toHaveBeenCalled();
        expect(result.results[0]).toMatchObject({ ratingApplied: false, rating: 4 });
      });

      it.each([
        ['read', 'reading', 'reading'],
        ['rereading', 'reading', 'reading'],
        ['skimmed', 'complete', 'read'],
        ['abandoned', 'abandoned', 'on_hold'],
      ])('replaces a server %s with a device %s chosen later the same day', async (server, device, stored) => {
        serverStatus(server, '2026-06-05T08:00:00.000Z');

        await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, status: device, statusEditedAt: at('2026-06-05T09:00:00Z') }]));

        expect(userBookStatusService.updateManual).toHaveBeenCalledExactlyOnceWith(7, 20, { status: stored }, undefined, 'UTC');
      });

      it('keeps a server status chosen after it', async () => {
        serverStatus('read', '2026-06-05T08:00:00.000Z');

        await service.uploadBookStates(
          makeUser(),
          statesDto([{ hash: HASH_A, status: 'reading', statusModified: '2026-06-05', statusEditedAt: at('2026-06-05T07:00:00Z') }]),
        );

        expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
      });
    });

    it('applies a review note when none exists and returns canonical personal state', async () => {
      const result = await service.uploadBookStates(
        makeUser(),
        statesDto([{ hash: HASH_A, reviewNote: ' Loved it. ', reviewModified: '2026-06-03' }]),
      );

      expect(userBookNoteService.setNotes).toHaveBeenCalledWith(7, [{ bookId: 20, note: 'Loved it.' }], expect.any(Date));
      const writtenAt = userBookNoteService.setNotes.mock.calls[0]![2] as Date;
      expect(result.results[0]).toMatchObject({
        reviewApplied: true,
        reviewNote: 'Loved it.',
        reviewNoteSet: true,
        reviewUpdatedAt: writtenAt.toISOString(),
      });
    });

    it('keeps the server review on a same-day tie', async () => {
      serverNote('Server note', '2026-06-05T08:00:00.000Z');

      const result = await service.uploadBookStates(
        makeUser(),
        statesDto([{ hash: HASH_A, reviewNote: 'Device note', reviewModified: '2026-06-05' }]),
      );

      expect(userBookNoteService.setNotes).not.toHaveBeenCalled();
      expect(result.results[0]).toMatchObject({ reviewApplied: false, reviewNote: 'Server note' });
    });

    it('clears a review when the device clear is newer', async () => {
      serverNote('Server note', '2026-06-01T08:00:00.000Z');

      const result = await service.uploadBookStates(makeUser(), statesDto([{ hash: HASH_A, reviewCleared: true, reviewModified: '2026-06-02' }]));

      expect(userBookNoteService.setNotes).toHaveBeenCalledWith(7, [{ bookId: 20, note: null }], expect.any(Date));
      expect(result.results[0]).toMatchObject({ reviewApplied: true, reviewNote: null, reviewNoteSet: false });
    });

    it('reads server state once per request regardless of book count', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(
        new Map([
          [HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1 }],
          [HASH_B, { bookFileId: 11, bookId: 21, libraryId: 1 }],
        ]),
      );

      await service.uploadBookStates(
        makeUser(),
        statesDto([
          { hash: HASH_A, status: 'reading', rating: 3, reviewNote: 'A' },
          { hash: HASH_B, status: 'reading', rating: 4, reviewNote: 'B' },
        ]),
      );

      expect(userBookStatusService.findByBookIds).toHaveBeenCalledTimes(1);
      expect(userBookStatusService.findByBookIds).toHaveBeenCalledWith(7, [20, 21]);
      expect(pluginRepo.getRatings).toHaveBeenCalledTimes(1);
      expect(userBookNoteService.findByBookIds).toHaveBeenCalledTimes(1);
      expect(userBookStatusService.findOne).not.toHaveBeenCalled();
    });

    it('writes ratings and reviews once for the whole batch and groups rating events by value', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(
        new Map([
          [HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1 }],
          [HASH_B, { bookFileId: 11, bookId: 21, libraryId: 1 }],
        ]),
      );

      await service.uploadBookStates(
        makeUser(),
        statesDto([
          { hash: HASH_A, rating: 4, reviewNote: 'A' },
          { hash: HASH_B, rating: 4, reviewNote: 'B' },
        ]),
      );

      expect(pluginRepo.upsertRatings).toHaveBeenCalledTimes(1);
      expect(pluginRepo.upsertRatings).toHaveBeenCalledWith(
        7,
        [
          { bookId: 20, rating: 4 },
          { bookId: 21, rating: 4 },
        ],
        expect.any(Date),
      );
      expect(userBookNoteService.setNotes).toHaveBeenCalledTimes(1);
      expect(achievementEvents.emit).toHaveBeenCalledTimes(1);
      expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId: 7, bookIds: [20, 21], rating: 4 });
    });

    it('lets a later entry for the same book observe the earlier rating and review writes', async () => {
      const result = await service.uploadBookStates(
        makeUser(),
        statesDto([
          { hash: HASH_A, rating: 4, reviewNote: 'First' },
          { hash: HASH_A.toUpperCase(), rating: 4, reviewNote: 'First' },
        ]),
      );

      expect(pluginRepo.upsertRatings).toHaveBeenCalledWith(7, [{ bookId: 20, rating: 4 }], expect.any(Date));
      expect(userBookNoteService.setNotes).toHaveBeenCalledWith(7, [{ bookId: 20, note: 'First' }], expect.any(Date));
      expect(result.results[1]).toMatchObject({ ratingApplied: true, reviewApplied: true, rating: 4, reviewNote: 'First' });
      expect(achievementEvents.emit).toHaveBeenCalledTimes(1);
    });

    it('reuses the canonical status returned by a write for later entries in the batch', async () => {
      userBookStatusService.updateManual.mockResolvedValue({ status: 'read', source: 'manual', updatedAt: '2026-06-06T08:00:00.000Z' });

      const result = await service.uploadBookStates(
        makeUser(),
        statesDto([
          { hash: HASH_A, status: 'complete', statusModified: '2026-06-06' },
          { hash: HASH_A.toUpperCase(), status: 'complete', statusModified: '2026-06-06' },
        ]),
      );

      expect(userBookStatusService.updateManual).toHaveBeenCalledTimes(1);
      expect(userBookStatusService.findOne).not.toHaveBeenCalled();
      expect(result.results.map((entry) => entry.statusApplied)).toEqual([true, true]);
    });

    it('returns results in input order', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(
        new Map([
          [HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1 }],
          [HASH_B, { bookFileId: 11, bookId: 21, libraryId: 1 }],
        ]),
      );

      const result = await service.uploadBookStates(
        makeUser(),
        statesDto([{ hash: HASH_B, rating: 1 }, { hash: HASH_A, rating: 2 }, { hash: HASH_B }]),
      );

      expect(result.results.map((entry) => entry.hash)).toEqual([HASH_B, HASH_A, HASH_B]);
    });
  });

  describe('bulkProgress', () => {
    function progressDto(items: BulkProgressDto['items']): BulkProgressDto {
      return { ...deviceFields(), items } as BulkProgressDto;
    }

    it('hands every matched item to one bulk apply carrying the shared device identity', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(
        new Map([
          [HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1 }],
          [HASH_B, { bookFileId: 11, bookId: 21, libraryId: 1 }],
        ]),
      );

      const result = await service.bulkProgress(
        makeUser(),
        progressDto([
          { hash: HASH_A, percentage: 0.5, progress: '/body/DocFragment[3]/body', timestamp: 1700000000 },
          { hash: HASH_B, percentage: 0.1 },
        ]),
      );

      expect(koreaderService.applyBulkProgress).toHaveBeenCalledTimes(1);
      expect(koreaderService.applyBulkProgress).toHaveBeenCalledWith(
        7,
        [
          {
            bookFile: { id: 10, bookId: 20, libraryId: 1 },
            percentage: 0.5,
            progress: '/body/DocFragment[3]/body',
            timestamp: 1700000000,
          },
          { bookFile: { id: 11, bookId: 21, libraryId: 1 }, percentage: 0.1, progress: undefined, timestamp: undefined },
        ],
        { device: 'Kobo Libra 2', deviceId: DEVICE_ID },
        'UTC',
      );
      expect(result.results).toEqual([
        { hash: HASH_A, accepted: true },
        { hash: HASH_B, accepted: true },
      ]);
    });

    it('reports unmatched hashes and passes only matched items to the bulk apply', async () => {
      const result = await service.bulkProgress(
        makeUser(),
        progressDto([
          { hash: HASH_B, percentage: 0.3 },
          { hash: HASH_A, percentage: 0.4 },
        ]),
      );

      expect(result.unmatched).toEqual([HASH_B]);
      expect(result.results).toEqual([{ hash: HASH_A, accepted: true }]);
      expect(koreaderService.applyBulkProgress).toHaveBeenCalledWith(
        7,
        [{ bookFile: { id: 10, bookId: 20, libraryId: 1 }, percentage: 0.4, progress: undefined, timestamp: undefined }],
        expect.any(Object),
        'UTC',
      );
    });
  });

  describe('bulkProgress timezone', () => {
    it('resolves the reader own timezone once for the whole sweep', async () => {
      koreaderRepo.resolveBookFilesByHashes.mockResolvedValue(new Map([[HASH_A, { bookFileId: 10, bookId: 20, libraryId: 1, format: 'epub' }]]));
      koreaderService.applyBulkProgress.mockResolvedValue({ shared: 1, stale: 0, held: 0 });

      await service.bulkProgress(makeUser({ timezone: 'America/Chicago' }), {
        ...deviceFields(),
        items: [{ hash: HASH_A, percentage: 0.4 }],
      } as BulkProgressDto);

      expect(koreaderService.applyBulkProgress).toHaveBeenCalledTimes(1);
      expect(koreaderService.applyBulkProgress.mock.calls[0]![3]).toBe('America/Chicago');
    });
  });

  describe('sweepComplete', () => {
    it('records the sweep and returns the library version', async () => {
      const dto = { ...deviceFields(), booksMatched: 3, pageStatsUploaded: 120, annotationsUpserted: 4 } as SweepCompleteDto;

      const result = await service.sweepComplete(makeUser(), dto);

      expect(pluginRepo.upsertSweep).toHaveBeenCalledWith({
        userId: 7,
        deviceId: DEVICE_ID,
        deviceModel: 'Kobo Libra 2',
        pluginVersion: '0.1.0',
        booksMatched: 3,
        pageStatsUploaded: 120,
        annotationsUpserted: 4,
      });
      expect(result).toEqual({ ok: true, lastSweepAt: '2026-06-09T10:00:00.000Z', libraryVersion: expect.stringMatching(/^[0-9a-f]{16}$/) });
    });
  });
});
