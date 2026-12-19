import { ConflictException, NotFoundException } from '@nestjs/common';

import { AnnotationHubService } from './annotation-hub.service';
import { DevicePositionRebuilderRegistry } from './device-position-rebuilder';

function makeHubRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    bookId: 5,
    cfi: 'epubcfi(/6/4!/4/2/1:0)',
    cfiStatus: 'exact',
    cfiExtras: { chapterIndex: 2 },
    text: 'selected text',
    color: 'yellow',
    style: 'highlight',
    note: 'a note',
    chapterTitle: 'Chapter 1',
    origin: 'web',
    version: 1,
    deletedAt: null,
    deviceCreatedAt: null,
    deviceUpdatedAt: null,
    sourceCreatedAt: null,
    createdAt: new Date('2026-01-10T00:00:00Z'),
    updatedAt: new Date('2026-01-10T00:00:00Z'),
    bookTitle: 'A Book',
    author: 'An Author',
    jumpFileId: 9,
    jumpFileFormat: 'fb2',
    pageno: null,
    xpointer: null,
    ...overrides,
  };
}

const USER = { id: 10, isSuperuser: false, contentFilters: undefined } as never;
const ACCESS = { libraryIds: [3], contentFilters: undefined };

function makeService(rebuilderRegistered = false) {
  const annotationRepo = {
    findHubPaginated: vi.fn().mockResolvedValue({ items: [makeHubRow()], total: 1 }),
    getHubStats: vi.fn().mockResolvedValue({ books: 1, withNotes: 1, web: 1, koreader: 0, kobo: 0 }),
    findHubAll: vi.fn().mockResolvedValue([makeHubRow()]),
    findHubBookFacets: vi.fn().mockResolvedValue([{ bookId: 5, bookTitle: 'A Book', author: 'An Author', count: 3 }]),
    findHubBookFacet: vi.fn().mockResolvedValue(null),
    bulkTrash: vi.fn().mockResolvedValue(2),
    bulkRestore: vi.fn().mockResolvedValue(1),
    bulkRestyle: vi.fn().mockResolvedValue(2),
    bulkSetStarred: vi.fn().mockResolvedValue(2),
    restore: vi.fn().mockResolvedValue(makeHubRow({ deletedAt: null })),
    findHubById: vi.fn().mockResolvedValue(makeHubRow()),
    purge: vi.fn().mockResolvedValue('purged'),
    countHub: vi.fn().mockResolvedValue(18000),
    getHubColorBreakdown: vi.fn().mockResolvedValue([]),
    countHubNeedsReview: vi.fn().mockResolvedValue(0),
    countHubTrashed: vi.fn().mockResolvedValue(0),
    getHubActivityWeeks: vi.fn().mockResolvedValue([]),
    getHubDeviceSummary: vi.fn().mockResolvedValue([]),
  };
  const exportService = { export: vi.fn().mockResolvedValue({ contentType: 'text/markdown', filename: 'x.md', content: '#' }) };
  const syncRepo = {
    findAnnotationById: vi.fn().mockResolvedValue({ id: 1, bookId: 5, origin: 'web', version: 3, deletedAt: null, text: 'selected text' }),
    findPositionsByAnnotationIds: vi
      .fn()
      .mockResolvedValue([
        { format: 'cfi', status: 'exact', extras: { reason: null }, converterVersion: 1, updatedAt: new Date('2026-01-10T00:00:00Z') },
      ]),
    findStatesByAnnotation: vi
      .fn()
      .mockResolvedValue([
        { source: 'kobo', deviceId: '7', lastAppliedVersion: 2, deleteAckedAt: null, lastSyncedAt: new Date('2026-01-10T00:00:00Z') },
      ]),
    findKoboDeviceNames: vi.fn().mockResolvedValue(new Map([['7', 'Kobo Libra 2']])),
    updatePosition: vi.fn().mockResolvedValue(undefined),
  };
  const conversionService = { ensureCfiPositionsForBook: vi.fn().mockResolvedValue(1) };
  const rebuilder = { rebuildCanonicalPositions: vi.fn().mockResolvedValue({ rebuilt: true }) };
  const rebuilderRegistry = new DevicePositionRebuilderRegistry();
  if (rebuilderRegistered) rebuilderRegistry.register(rebuilder);
  const libraryService = { findAccessibleLibraryIds: vi.fn().mockResolvedValue([3]) };
  const bookService = { verifyBookAccess: vi.fn().mockResolvedValue(undefined), resolveTitleOrder: vi.fn().mockResolvedValue('library') };
  const koreaderDevices = {
    describeDevices: vi.fn().mockResolvedValue(new Map()),
    describeExchangeDevices: vi.fn().mockResolvedValue(new Map()),
  };
  const service = new AnnotationHubService(
    annotationRepo as never,
    exportService as never,
    syncRepo as never,
    conversionService as never,
    rebuilderRegistry,
    libraryService as never,
    bookService as never,
    koreaderDevices as never,
  );
  return {
    service,
    annotationRepo,
    exportService,
    syncRepo,
    conversionService,
    rebuilder,
    rebuilderRegistry,
    libraryService,
    bookService,
    koreaderDevices,
  };
}

describe('AnnotationHubService', () => {
  describe('countActive', () => {
    it('counts the annotations the hub lists by default, excluding the trash', async () => {
      const { service, annotationRepo } = makeService();

      await expect(service.countActive(USER)).resolves.toBe(18000);
      expect(annotationRepo.countHub).toHaveBeenCalledWith(10, { status: 'active', access: ACCESS });
    });
  });

  describe('list', () => {
    it('returns starredAt on hub items as an ISO string or null', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.findHubPaginated.mockResolvedValueOnce({
        items: [makeHubRow({ starredAt: new Date('2026-02-02T02:02:02Z') }), makeHubRow({ id: 2, starredAt: null })],
        total: 2,
      });

      const result = await service.list(USER, {});

      expect(result.items.map((item) => item.starredAt)).toEqual(['2026-02-02T02:02:02.000Z', null]);
    });

    it('maps the date range to Date objects and the notes-only flag into repository filters', async () => {
      const { service, annotationRepo } = makeService();

      await service.list(USER, {
        hasNote: true,
        dateFrom: '2026-01-01T00:00:00.000Z',
        dateTo: '2026-01-31T23:59:59.999Z',
        page: 2,
        pageSize: 50,
      });

      const [userId, filters, sort, page, pageSize] = annotationRepo.findHubPaginated.mock.calls[0];
      expect(userId).toBe(10);
      expect(filters.hasNote).toBe(true);
      expect(filters.dateFrom).toBeInstanceOf(Date);
      expect(filters.dateFrom.toISOString()).toBe('2026-01-01T00:00:00.000Z');
      expect(filters.dateTo.toISOString()).toBe('2026-01-31T23:59:59.999Z');
      expect(filters.status).toBe('active');
      expect(sort).toEqual({ by: 'createdAt', dir: 'desc' });
      expect(page).toBe(2);
      expect(pageSize).toBe(50);
      // stats query receives the same filters so the counts match the filtered list
      expect(annotationRepo.getHubStats.mock.calls[0][1].hasNote).toBe(true);
    });

    it('omits the date range and notes-only filter when not provided', async () => {
      const { service, annotationRepo } = makeService();

      await service.list(USER, {});

      const filters = annotationRepo.findHubPaginated.mock.calls[0][1];
      expect(filters.hasNote).toBeUndefined();
      expect(filters.dateFrom).toBeUndefined();
      expect(filters.dateTo).toBeUndefined();
    });

    it('treats hasNote=false as no filter', async () => {
      const { service, annotationRepo } = makeService();

      await service.list(USER, { hasNote: false });

      expect(annotationRepo.findHubPaginated.mock.calls[0][1].hasNote).toBeUndefined();
    });

    it('passes the book sort through to the repository', async () => {
      const { service, annotationRepo } = makeService();

      await service.list(USER, { sortBy: 'book', sortDir: 'asc' });

      expect(annotationRepo.findHubPaginated.mock.calls[0][2]).toEqual({ by: 'book', dir: 'asc' });
    });

    it('splits comma-separated colors, styles and origins into arrays', async () => {
      const { service, annotationRepo } = makeService();

      await service.list(USER, { colors: '#FACC15, #4ADE80', styles: 'highlight,underline', origins: 'web , koreader' });

      const filters = annotationRepo.findHubPaginated.mock.calls[0][1];
      expect(filters.colors).toEqual(['#FACC15', '#4ADE80']);
      expect(filters.styles).toEqual(['highlight', 'underline']);
      expect(filters.origins).toEqual(['web', 'koreader']);
    });

    it('drops filter values that are empty after splitting', async () => {
      const { service, annotationRepo } = makeService();

      await service.list(USER, { colors: ' , , ' });

      expect(annotationRepo.findHubPaginated.mock.calls[0][1].colors).toBeUndefined();
    });

    it('maps a trashed row with no cfi position to a null status, null chapter and a deletedAt timestamp', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.findHubPaginated.mockResolvedValueOnce({
        items: [makeHubRow({ cfi: null, cfiStatus: null, cfiExtras: null, deletedAt: new Date('2026-01-05T00:00:00Z') })],
        total: 1,
      });

      const result = await service.list(USER, {});

      expect(result.items[0].positionStatus).toBeNull();
      expect(result.items[0].chapterIndex).toBeNull();
      expect(result.items[0].deletedAt).toBe('2026-01-05T00:00:00.000Z');
    });

    it('returns mapped items and computed stats', async () => {
      const { service } = makeService();

      const result = await service.list(USER, {});

      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.pageSize).toBe(25);
      expect(result.items[0]).toMatchObject({
        id: 1,
        bookId: 5,
        note: 'a note',
        chapterIndex: 2,
        positionStatus: 'exact',
        jumpFileId: 9,
        jumpFileFormat: 'fb2',
      });
      expect(result.stats.books).toBe(1);
      expect(result.stats.withNotes).toBe(1);
      expect(result.stats.originBreakdown).toEqual([{ origin: 'web', count: 1 }]);
    });

    it('surfaces a PDF annotation with the fields the hub deep link needs (pdf format, pageno, null cfi)', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.findHubPaginated.mockResolvedValueOnce({
        items: [makeHubRow({ cfi: null, cfiStatus: null, cfiExtras: null, jumpFileFormat: 'pdf', pageno: 4 })],
        total: 1,
      });

      const result = await service.list(USER, {});

      expect(result.items[0]).toMatchObject({ cfi: null, jumpFileId: 9, jumpFileFormat: 'pdf', pageno: 4 });
    });

    it('returns source highlight time separately from ingestion time', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.findHubPaginated.mockResolvedValueOnce({
        items: [
          makeHubRow({
            origin: 'koreader',
            sourceCreatedAt: new Date('2026-01-15T16:30:00.000Z'),
            createdAt: new Date('2026-09-06T17:10:19.332Z'),
          }),
        ],
        total: 1,
      });

      const result = await service.list(USER, {});

      expect(result.items[0]).toMatchObject({
        highlightedAt: '2026-01-15T16:30:00.000Z',
        createdAt: '2026-09-06T17:10:19.332Z',
      });
    });
  });

  describe('listBooks', () => {
    it('maps book facets and forwards the default limit', async () => {
      const { service, annotationRepo } = makeService();

      const facets = await service.listBooks(USER, { status: 'active' });

      expect(annotationRepo.findHubBookFacets).toHaveBeenCalledWith(10, {
        status: 'active',
        q: undefined,
        limit: 20,
        access: ACCESS,
        titleOrder: 'library',
      });
      expect(facets).toEqual([{ bookId: 5, bookTitle: 'A Book', author: 'An Author', count: 3 }]);
    });

    it('forwards the search term and a custom limit', async () => {
      const { service, annotationRepo } = makeService();

      await service.listBooks(USER, { status: 'trashed', q: 'dune', limit: 5 });

      expect(annotationRepo.findHubBookFacets).toHaveBeenCalledWith(10, {
        status: 'trashed',
        q: 'dune',
        limit: 5,
        access: ACCESS,
        titleOrder: 'library',
      });
    });

    it('pins the selected book at the top when it is outside the returned facets', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.findHubBookFacet.mockResolvedValue({ bookId: 99, bookTitle: 'Pinned', author: null, count: 7 });

      const facets = await service.listBooks(USER, { status: 'active', selectedId: 99 });

      expect(annotationRepo.findHubBookFacet).toHaveBeenCalledWith(10, 'active', 99, ACCESS);
      expect(facets[0]).toEqual({ bookId: 99, bookTitle: 'Pinned', author: null, count: 7 });
      expect(facets).toHaveLength(2);
    });

    it('does not re-fetch or duplicate the selected book when it is already present', async () => {
      const { service, annotationRepo } = makeService();

      const facets = await service.listBooks(USER, { status: 'active', selectedId: 5 });

      expect(annotationRepo.findHubBookFacet).not.toHaveBeenCalled();
      expect(facets).toHaveLength(1);
    });
  });

  describe('bulk', () => {
    it('trashes the given ids', async () => {
      const { service, annotationRepo } = makeService();

      const result = await service.bulk(USER, { ids: [1, 2], action: 'trash' });

      expect(annotationRepo.bulkTrash).toHaveBeenCalledWith(10, [1, 2], ACCESS);
      expect(result).toEqual({ affected: 2 });
    });

    it('restores the given ids through the restore that resets device sync state', async () => {
      const { service, annotationRepo } = makeService();

      expect(await service.bulk(USER, { ids: [1], action: 'restore' })).toEqual({ affected: 1 });

      expect(annotationRepo.bulkRestore).toHaveBeenCalledWith(10, [1], ACCESS);
      expect(annotationRepo.bulkTrash).not.toHaveBeenCalled();
    });

    it('restyles the given ids with color and style', async () => {
      const { service, annotationRepo } = makeService();

      await service.bulk(USER, { ids: [1], action: 'restyle', color: '#38BDF8', style: 'underline' });

      expect(annotationRepo.bulkRestyle).toHaveBeenCalledWith(10, [1], { color: '#38BDF8', style: 'underline' }, ACCESS);
    });

    it('stars and unstars the given ids without touching deletion or style', async () => {
      const { service, annotationRepo } = makeService();

      expect(await service.bulk(USER, { ids: [1, 2], action: 'star' })).toEqual({ affected: 2 });
      await service.bulk(USER, { ids: [3], action: 'unstar' });

      expect(annotationRepo.bulkSetStarred).toHaveBeenNthCalledWith(1, 10, [1, 2], true, ACCESS);
      expect(annotationRepo.bulkSetStarred).toHaveBeenNthCalledWith(2, 10, [3], false, ACCESS);
      expect(annotationRepo.bulkTrash).not.toHaveBeenCalled();
      expect(annotationRepo.bulkRestore).not.toHaveBeenCalled();
      expect(annotationRepo.bulkRestyle).not.toHaveBeenCalled();
    });
  });

  describe('restore', () => {
    it('restores and returns the refreshed hub item', async () => {
      const { service } = makeService();

      const result = await service.restore(USER, 1);

      expect(result).toMatchObject({ id: 1, bookId: 5 });
    });

    it('throws NotFoundException when the annotation is not in trash', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.restore.mockResolvedValueOnce(null);

      await expect(service.restore(USER, 1)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('falls back to the restored row when the hub re-read misses', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.findHubById.mockResolvedValueOnce(null);

      const result = await service.restore(USER, 1);

      expect(result).toMatchObject({ id: 1, cfi: null });
    });
  });

  describe('purge', () => {
    it('resolves when the annotation is purged', async () => {
      const { service } = makeService();

      await expect(service.purge(USER, 1)).resolves.toBeUndefined();
    });

    it('throws ConflictException when a device still has it queued', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.purge.mockResolvedValueOnce('pending_device_sync');

      const error = await service.purge(USER, 1).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        errorCode: 'ANNOTATION_PURGE_PENDING_DEVICE_SYNC',
        message: expect.stringContaining('still queued for deletion'),
      });
    });

    it('throws NotFoundException when nothing matched', async () => {
      const { service, annotationRepo } = makeService();
      annotationRepo.purge.mockResolvedValueOnce('not_found');

      await expect(service.purge(USER, 1)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('overview', () => {
    it('labels each synced device, KOReader ones with their given name and model', async () => {
      const { service, annotationRepo, syncRepo, koreaderDevices } = makeService();
      const lastSyncedAt = new Date('2026-01-10T00:00:00Z');
      annotationRepo.getHubDeviceSummary.mockResolvedValueOnce([
        { source: 'koreader', deviceId: 'phone-1', annotations: 4, behind: 0, lastSyncedAt },
        { source: 'kobo', deviceId: '7', annotations: 2, behind: 1, lastSyncedAt },
        { source: 'koreader', deviceId: 'rendition:abc', annotations: 1, behind: 0, lastSyncedAt },
      ]);
      koreaderDevices.describeDevices.mockResolvedValueOnce(new Map([['phone-1', { deviceId: 'phone-1', model: 'husky', name: null }]]));

      const overview = await service.overview(USER, {});

      expect(syncRepo.findKoboDeviceNames).toHaveBeenCalledWith([7]);
      expect(koreaderDevices.describeDevices).toHaveBeenCalledWith(USER.id, ['phone-1']);
      expect(koreaderDevices.describeExchangeDevices).not.toHaveBeenCalled();
      expect(overview.devices).toEqual([
        {
          source: 'koreader',
          deviceId: 'phone-1',
          deviceName: null,
          deviceModel: 'husky',
          annotations: 4,
          behind: 0,
          lastSyncedAt: lastSyncedAt.toISOString(),
        },
        {
          source: 'kobo',
          deviceId: '7',
          deviceName: 'Kobo Libra 2',
          deviceModel: null,
          annotations: 2,
          behind: 1,
          lastSyncedAt: lastSyncedAt.toISOString(),
        },
        {
          source: 'koreader',
          deviceId: 'rendition:abc',
          deviceName: null,
          deviceModel: null,
          annotations: 1,
          behind: 0,
          lastSyncedAt: lastSyncedAt.toISOString(),
        },
      ]);
    });
  });

  describe('syncDetail', () => {
    it('returns positions and per-device sync info with kobo display names', async () => {
      const { service } = makeService();

      const detail = await service.syncDetail(USER, 1);

      expect(detail.annotationId).toBe(1);
      expect(detail.version).toBe(3);
      expect(detail.positions[0]).toMatchObject({ format: 'cfi', status: 'exact', reason: null });
      expect(detail.devices[0]).toMatchObject({ source: 'kobo', deviceName: 'Kobo Libra 2', upToDate: false });
    });

    it('marks a deleted annotation up to date once the device acknowledged the deletion', async () => {
      const { service, syncRepo } = makeService();
      syncRepo.findAnnotationById.mockResolvedValueOnce({
        id: 1,
        bookId: 5,
        origin: 'koreader',
        version: 3,
        deletedAt: new Date('2026-01-05T00:00:00Z'),
      });
      syncRepo.findStatesByAnnotation.mockResolvedValueOnce([
        {
          source: 'koreader',
          deviceId: 'kdev',
          lastAppliedVersion: 1,
          deleteAckedAt: new Date('2026-01-06T00:00:00Z'),
          lastSyncedAt: new Date('2026-01-06T00:00:00Z'),
        },
      ]);

      const detail = await service.syncDetail(USER, 1);

      expect(detail.devices[0].upToDate).toBe(true);
      expect(detail.devices[0].deleteAckedAt).toBe('2026-01-06T00:00:00.000Z');
      expect(detail.devices[0].deviceName).toBeNull();
    });

    it('names a KOReader device by the name given to it and the model it reports', async () => {
      const { service, syncRepo, koreaderDevices } = makeService();
      const lastSyncedAt = new Date('2026-01-10T00:00:00Z');
      syncRepo.findStatesByAnnotation.mockResolvedValueOnce([
        { source: 'kobo', deviceId: '7', lastAppliedVersion: 3, deleteAckedAt: null, lastSyncedAt },
        { source: 'koreader', deviceId: 'phone-1', lastAppliedVersion: 3, deleteAckedAt: null, lastSyncedAt },
        { source: 'koreader', deviceId: 'gone-2', lastAppliedVersion: 3, deleteAckedAt: null, lastSyncedAt },
        { source: 'koreader', deviceId: 'rendition:abc', lastAppliedVersion: 3, deleteAckedAt: null, lastSyncedAt },
      ]);
      koreaderDevices.describeExchangeDevices.mockResolvedValueOnce(
        new Map([['rendition:abc', { deviceId: 'kobo-3', model: 'Kobo_io', name: null }]]),
      );
      koreaderDevices.describeDevices.mockResolvedValueOnce(
        new Map([
          ['phone-1', { deviceId: 'phone-1', model: 'husky', name: 'Pixel' }],
          ['gone-2', { deviceId: 'gone-2', model: null, name: null }],
        ]),
      );

      const detail = await service.syncDetail(USER, 1);

      expect(koreaderDevices.describeDevices).toHaveBeenCalledWith(USER.id, ['phone-1', 'gone-2']);
      expect(koreaderDevices.describeExchangeDevices).toHaveBeenCalledWith(USER.id, 5, ['phone-1', 'gone-2', 'rendition:abc']);
      expect(detail.devices.map(({ source, deviceName, deviceModel }) => ({ source, deviceName, deviceModel }))).toEqual([
        { source: 'kobo', deviceName: 'Kobo Libra 2', deviceModel: null },
        { source: 'koreader', deviceName: 'Pixel', deviceModel: 'husky' },
        { source: 'koreader', deviceName: null, deviceModel: null },
        { source: 'koreader', deviceName: null, deviceModel: 'Kobo_io' },
      ]);
    });

    it('throws NotFoundException for an unknown annotation', async () => {
      const { service, syncRepo } = makeService();
      syncRepo.findAnnotationById.mockResolvedValueOnce(null);

      await expect(service.syncDetail(USER, 99)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('answers not found for a highlight on a book the user can no longer open', async () => {
      const { service, bookService, syncRepo } = makeService();
      bookService.verifyBookAccess.mockRejectedValueOnce(new NotFoundException('Book 5 not found'));

      await expect(service.syncDetail(USER, 1)).rejects.toBeInstanceOf(NotFoundException);
      expect(bookService.verifyBookAccess).toHaveBeenCalledWith(5, USER);
      expect(syncRepo.findStatesByAnnotation).not.toHaveBeenCalled();
    });
  });

  describe('retryPosition', () => {
    it('marks the cfi position pending and recomputes it immediately', async () => {
      const { service, syncRepo, conversionService } = makeService();

      await service.retryPosition(USER, 1, 'cfi');

      expect(syncRepo.updatePosition).toHaveBeenCalledWith(1, 'cfi', { status: 'pending', converterVersion: null });
      expect(conversionService.ensureCfiPositionsForBook).toHaveBeenCalledWith(10, 5);
    });

    it('does not run the cfi backfill for an xpointer retry', async () => {
      const { service, conversionService } = makeService();

      await service.retryPosition(USER, 1, 'xpointer');

      expect(conversionService.ensureCfiPositionsForBook).not.toHaveBeenCalled();
    });

    it('rebuilds from the device position instead of the cfi backfill when one is available', async () => {
      const { service, rebuilder, conversionService } = makeService(true);

      await service.retryPosition(USER, 1, 'cfi');

      expect(rebuilder.rebuildCanonicalPositions).toHaveBeenCalledWith(10, { id: 1, bookId: 5, text: 'selected text' });
      expect(conversionService.ensureCfiPositionsForBook).not.toHaveBeenCalled();
    });

    it('falls back to the cfi backfill when the device rebuild has no source position', async () => {
      const { service, rebuilder, conversionService } = makeService(true);
      rebuilder.rebuildCanonicalPositions.mockResolvedValueOnce({ rebuilt: false, reason: 'no_kobo_span_position' });

      await service.retryPosition(USER, 1, 'cfi');

      expect(conversionService.ensureCfiPositionsForBook).toHaveBeenCalledWith(10, 5);
    });

    it('rebuilds an xpointer position, which the cfi backfill can never produce', async () => {
      const { service, rebuilder, syncRepo } = makeService(true);

      await service.retryPosition(USER, 1, 'xpointer');

      expect(syncRepo.updatePosition).toHaveBeenCalledWith(1, 'xpointer', { status: 'pending', converterVersion: null });
      expect(rebuilder.rebuildCanonicalPositions).toHaveBeenCalledWith(10, { id: 1, bookId: 5, text: 'selected text' });
    });

    it('leaves a device-native format to its own next sync', async () => {
      const { service, rebuilder, conversionService } = makeService(true);

      await service.retryPosition(USER, 1, 'kobo_span');

      expect(rebuilder.rebuildCanonicalPositions).not.toHaveBeenCalled();
      expect(conversionService.ensureCfiPositionsForBook).not.toHaveBeenCalled();
    });

    it('throws NotFoundException for an unknown annotation', async () => {
      const { service, syncRepo } = makeService();
      syncRepo.findAnnotationById.mockResolvedValueOnce(null);

      await expect(service.retryPosition(USER, 99, 'cfi')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('export', () => {
    it('forwards the notes-only and date filters to the repository and the export service', async () => {
      const { service, annotationRepo, exportService } = makeService();

      const result = await service.export(USER, { hasNote: true, dateFrom: '2026-01-01T00:00:00.000Z', format: 'csv' }, 'library');

      const filters = annotationRepo.findHubAll.mock.calls[0][1];
      expect(filters.hasNote).toBe(true);
      expect(filters.dateFrom).toBeInstanceOf(Date);
      expect(exportService.export).toHaveBeenCalledWith([makeHubRow()], 'csv', 'library');
      expect(result.filename).toBe('x.md');
    });

    it('defaults the export format to markdown when omitted', async () => {
      const { service, exportService } = makeService();

      await service.export(USER, {}, 'library');

      expect(exportService.export.mock.calls[0][1]).toBe('md');
    });
  });
});
