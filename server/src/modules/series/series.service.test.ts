import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

import { SeriesService } from './series.service';
import type { SeriesMemberRow } from './series.repository';

const EMPTY_FACETS = { all: 0, notStarted: 0, inProgress: 0, complete: 0, hasGaps: 0 };

function summaryRow(
  overrides: Partial<{
    id: number;
    name: string;
    bookCount: number;
    readCount: number;
    readingCount: number;
    expectedBookCount: number | null;
    authors: string[];
    coverBookIds: number[];
    lastAddedAt: string | null;
    members: SeriesMemberRow[];
    membersTruncated: boolean;
    libraryNames: string[];
  }>,
) {
  return {
    id: 1,
    name: 'Series',
    bookCount: 1,
    readCount: 0,
    readingCount: 0,
    expectedBookCount: null,
    authors: [],
    coverBookIds: [],
    lastAddedAt: null,
    members: [],
    membersTruncated: false,
    libraryNames: [],
    ...overrides,
  };
}

function reqUser(id = 7, superuser = false) {
  return { id, isSuperuser: superuser, permissions: [], contentFilters: undefined } as any;
}

describe('SeriesService', () => {
  const seriesRepo = {
    findPage: vi.fn(),
    findDetail: vi.fn(),
    findBookIds: vi.fn(),
    findNextReadableBook: vi.fn(),
    countSeries: vi.fn(),
  };

  const bookReadService = {
    findCardsByBookIds: vi.fn(),
    attachCardGuides: vi.fn(),
  };

  const libraryService = {
    findAccessibleLibraryIds: vi.fn(),
  };

  const coverStore = {
    enrichCardFaces: vi.fn(),
    versionsFor: vi.fn(),
  };

  let service: SeriesService;

  beforeEach(() => {
    vi.resetAllMocks();
    coverStore.enrichCardFaces.mockResolvedValue(undefined);
    coverStore.versionsFor.mockResolvedValue(new Map());
    service = new SeriesService(seriesRepo as any, bookReadService as any, libraryService as any, coverStore as any);
    libraryService.findAccessibleLibraryIds.mockResolvedValue([1, 2]);
  });

  describe('countAll', () => {
    it('counts series across the accessible libraries with the user content filters', async () => {
      seriesRepo.countSeries.mockResolvedValue(1200);

      await expect(service.countAll(reqUser())).resolves.toBe(1200);
      expect(seriesRepo.countSeries).toHaveBeenCalledWith({ libraryIds: [1, 2], contentFilters: undefined });
    });

    it('skips the query when the user has no library access', async () => {
      libraryService.findAccessibleLibraryIds.mockResolvedValue([]);

      await expect(service.countAll(reqUser())).resolves.toBe(0);
      expect(seriesRepo.countSeries).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('returns empty page when user has no library access', async () => {
      libraryService.findAccessibleLibraryIds.mockResolvedValue([]);
      const result = await service.findAll(reqUser(), { page: 0, size: 50 });
      expect(result).toEqual({ items: [], total: 0, page: 0, size: 50, facets: EMPTY_FACETS });
      expect(seriesRepo.findPage).not.toHaveBeenCalled();
    });

    it('delegates to repository with correct params', async () => {
      seriesRepo.findPage.mockResolvedValue({
        items: [
          summaryRow({
            id: 42,
            name: 'Harry Potter',
            bookCount: 7,
            readCount: 3,
            readingCount: 1,
            authors: ['J.K. Rowling'],
            coverBookIds: [1, 2, 3, 4],
            lastAddedAt: '2024-01-01 00:00:00',
            members: [
              { bookId: 1, seriesIndex: '1', title: 'Stone', status: 'read' },
              { bookId: 2, seriesIndex: '2', title: 'Chamber', status: 'read' },
              { bookId: 3, seriesIndex: '3', title: 'Azkaban', status: 'read' },
              { bookId: 4, seriesIndex: '5', title: 'Phoenix', status: 'reading' },
            ],
          }),
        ],
        total: 1,
        facets: { ...EMPTY_FACETS, all: 1, inProgress: 1 },
        page: 0,
        size: 50,
      });

      const result = await service.findAll(reqUser(), { sort: 'bookCount', order: 'desc' });

      expect(seriesRepo.findPage).toHaveBeenCalledWith(
        expect.objectContaining({
          sort: 'bookCount',
          order: 'desc',
          libraryIds: [1, 2],
          userId: 7,
          contentFilters: undefined,
        }),
      );
      expect(result.items).toHaveLength(1);
      expect(result.items[0]!.name).toBe('Harry Potter');
      expect(result.items[0]!.lastAddedAt).toBe('2024-01-01 00:00:00');
      expect(result.facets).toEqual({ ...EMPTY_FACETS, all: 1, inProgress: 1 });
    });

    it('builds a volume ladder that names the holes between the numbers it holds', async () => {
      seriesRepo.findPage.mockResolvedValue({
        items: [
          summaryRow({
            id: 7,
            name: 'Absolute Batman',
            bookCount: 3,
            readCount: 2,
            members: [
              { bookId: 11, seriesIndex: '1', title: 'One', status: 'read' },
              { bookId: 12, seriesIndex: '2', title: 'Two', status: 'read' },
              { bookId: 13, seriesIndex: '5', title: 'Five', status: null },
            ],
          }),
        ],
        total: 1,
        facets: { ...EMPTY_FACETS, all: 1, hasGaps: 1 },
        page: 0,
        size: 50,
      });

      const item = (await service.findAll(reqUser(), {})).items[0]!;

      expect(item.volumes.map((v) => v.status)).toEqual(['read', 'read', 'missing', 'missing', 'unread']);
      expect(item.gaps).toEqual([3, 4]);
      expect(item.gapCount).toBe(2);
      expect(item.nextBookId).toBe(13);
      expect(item.nextIndex).toBe('5');
    });

    it('collapses two copies of one volume onto a single rung, keeping the furthest read', async () => {
      seriesRepo.findPage.mockResolvedValue({
        items: [
          summaryRow({
            id: 8,
            name: 'Two editions',
            bookCount: 4,
            readCount: 1,
            members: [
              { bookId: 21, seriesIndex: '1', title: 'One ebook', status: null },
              { bookId: 22, seriesIndex: '1', title: 'One audio', status: 'read' },
              { bookId: 23, seriesIndex: '2', title: 'Two ebook', status: 'reading' },
              { bookId: 24, seriesIndex: '2', title: 'Two audio', status: null },
            ],
          }),
        ],
        total: 1,
        facets: { ...EMPTY_FACETS, all: 1 },
        page: 0,
        size: 50,
      });

      const item = (await service.findAll(reqUser(), {})).items[0]!;

      expect(item.volumes).toHaveLength(2);
      expect(item.volumes.map((v) => v.status)).toEqual(['read', 'reading']);
      expect(item.gapCount).toBe(0);
    });

    it('draws no ladder for a series too long to read in full, rather than a wrong one', async () => {
      seriesRepo.findPage.mockResolvedValue({
        items: [
          summaryRow({
            id: 9,
            name: 'Enormous',
            bookCount: 900,
            readCount: 0,
            membersTruncated: true,
            members: [{ bookId: 31, seriesIndex: '1', title: 'One', status: null }],
          }),
        ],
        total: 1,
        facets: { ...EMPTY_FACETS, all: 1 },
        page: 0,
        size: 50,
      });

      const item = (await service.findAll(reqUser(), {})).items[0]!;

      expect(item.volumes).toEqual([]);
      expect(item.volumesTruncated).toBe(true);
      expect(item.gapCount).toBe(0);
      expect(item.nextBookId).toBe(31);
      expect(item).toMatchObject({ ownedVolumeCount: 900, readVolumeCount: 0, readingVolumeCount: 0 });
    });

    it('reports the true volume counts for a series longer than the ladder cap', async () => {
      seriesRepo.findPage.mockResolvedValue({
        items: [
          summaryRow({
            id: 10,
            name: 'Hellblazer',
            bookCount: 300,
            readCount: 60,
            members: Array.from({ length: 300 }, (_, i) => ({
              bookId: 100 + i,
              seriesIndex: String(i + 1),
              title: `Issue ${i + 1}`,
              status: i < 60 ? 'read' : null,
            })),
          }),
        ],
        total: 1,
        facets: { ...EMPTY_FACETS, all: 1, inProgress: 1 },
        page: 0,
        size: 50,
      });

      const item = (await service.findAll(reqUser(), {})).items[0]!;

      expect(item.volumes).toHaveLength(60);
      expect(item.volumesTruncated).toBe(true);
      expect(item).toMatchObject({ ownedVolumeCount: 300, readVolumeCount: 60, readingVolumeCount: 0 });
    });

    it('scopes to specific library when libraryId provided', async () => {
      seriesRepo.findPage.mockResolvedValue({ items: [], total: 0, facets: EMPTY_FACETS, page: 0, size: 50 });
      await service.findAll(reqUser(), { libraryId: 2 });
      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [2], contentFilters: undefined }));
    });

    it('returns empty when scoped library is inaccessible', async () => {
      const result = await service.findAll(reqUser(), { libraryId: 99 });
      expect(result).toEqual({ items: [], total: 0, page: 0, size: 50, facets: EMPTY_FACETS });
    });

    it('rejects deep pagination', async () => {
      await expect(service.findAll(reqUser(), { page: 10000, size: 100 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('converts null lastAddedAt to null', async () => {
      seriesRepo.findPage.mockResolvedValue({
        items: [summaryRow({ id: 42, name: 'Test', bookCount: 1, readCount: 0, lastAddedAt: null })],
        total: 1,
        facets: { ...EMPTY_FACETS, all: 1 },
        page: 0,
        size: 50,
      });

      const result = await service.findAll(reqUser(), {});
      expect(result.items[0]!.lastAddedAt).toBeNull();
    });

    describe('cover versions', () => {
      it('names the cover version of every book a card can draw, so the cover is requested by version', async () => {
        seriesRepo.findPage.mockResolvedValue({
          items: [
            summaryRow({
              id: 42,
              name: 'Harry Potter',
              bookCount: 3,
              coverBookIds: [11, 12],
              members: [
                { bookId: 10, seriesIndex: '1', title: 'Stone', status: 'read' },
                { bookId: 11, seriesIndex: '2', title: 'Chamber', status: 'unread' },
                { bookId: 12, seriesIndex: '3', title: 'Azkaban', status: 'unread' },
              ],
            }),
          ],
          total: 1,
          facets: { ...EMPTY_FACETS, all: 1 },
          page: 0,
          size: 50,
        });
        coverStore.versionsFor.mockResolvedValue(
          new Map([
            [10, 'ebook:2026-12-06T00:00:00.000Z:-'],
            [11, 'ebook:2026-12-06T00:00:01.000Z:-'],
            [12, 'legacy:2026-01-01T00:00:00.000Z'],
          ]),
        );

        const result = await service.findAll(reqUser(), {});

        expect(result.items[0]!.coverVersionByBookId).toEqual({
          10: 'ebook:2026-12-06T00:00:00.000Z:-',
          11: 'ebook:2026-12-06T00:00:01.000Z:-',
          12: 'legacy:2026-01-01T00:00:00.000Z',
        });
        expect(result.items[0]!.coverBookIds).toEqual([11, 12]);
      });

      it('looks up the whole page at once, once per book, and only for the covers a card draws', async () => {
        const members = (firstBookId: number) =>
          Array.from({ length: 8 }, (_, i) => ({
            bookId: firstBookId + i,
            seriesIndex: String(i + 1),
            title: `Vol ${i + 1}`,
            status: 'unread' as const,
          }));
        seriesRepo.findPage.mockResolvedValue({
          items: [
            summaryRow({ id: 1, name: 'Long', bookCount: 8, coverBookIds: [100, 101, 102, 103, 104, 105, 106, 107], members: members(100) }),
            summaryRow({ id: 2, name: 'Other', bookCount: 8, coverBookIds: [200, 201], members: members(200) }),
          ],
          total: 2,
          facets: { ...EMPTY_FACETS, all: 2 },
          page: 0,
          size: 50,
        });

        await service.findAll(reqUser(), {});

        expect(coverStore.versionsFor).toHaveBeenCalledTimes(1);
        expect(coverStore.versionsFor.mock.calls[0]![0]).toEqual([100, 101, 102, 103, 104, 200, 201, 202, 203, 204]);
      });

      it('leaves out a book the cover store cannot resolve instead of failing the page', async () => {
        seriesRepo.findPage.mockResolvedValue({
          items: [
            summaryRow({
              id: 42,
              name: 'Partial',
              bookCount: 2,
              coverBookIds: [10],
              members: [
                { bookId: 10, seriesIndex: '1', title: 'One', status: 'unread' },
                { bookId: 11, seriesIndex: '2', title: 'Two', status: 'unread' },
              ],
            }),
          ],
          total: 1,
          facets: { ...EMPTY_FACETS, all: 1 },
          page: 0,
          size: 50,
        });
        coverStore.versionsFor.mockResolvedValue(new Map([[10, 'ebook:2026-12-06T00:00:00.000Z:-']]));

        const result = await service.findAll(reqUser(), {});

        expect(result.items[0]!.coverVersionByBookId).toEqual({ 10: 'ebook:2026-12-06T00:00:00.000Z:-' });
      });

      it('versions the covers of a series whose ladder could not be drawn, from its cover ids', async () => {
        seriesRepo.findPage.mockResolvedValue({
          items: [summaryRow({ id: 42, name: 'Too long', bookCount: 300, coverBookIds: [7, 8], members: [], membersTruncated: true })],
          total: 1,
          facets: { ...EMPTY_FACETS, all: 1 },
          page: 0,
          size: 50,
        });
        coverStore.versionsFor.mockResolvedValue(
          new Map([
            [7, 'v7'],
            [8, 'v8'],
          ]),
        );

        const result = await service.findAll(reqUser(), {});

        expect(coverStore.versionsFor.mock.calls[0]![0]).toEqual([7, 8]);
        expect(result.items[0]!.coverVersionByBookId).toEqual({ 7: 'v7', 8: 'v8' });
      });
    });
  });

  describe('findBooks', () => {
    it('throws NotFoundException when no libraries accessible', async () => {
      libraryService.findAccessibleLibraryIds.mockResolvedValue([]);
      await expect(service.findBooks(reqUser(), 42, {})).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws NotFoundException when series not found', async () => {
      seriesRepo.findDetail.mockResolvedValue(null);
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });
      await expect(service.findBooks(reqUser(), 42, {})).rejects.toBeInstanceOf(NotFoundException);
    });

    it('returns books with series info and gap detection', async () => {
      seriesRepo.findDetail.mockResolvedValue({
        id: 42,
        name: 'Dune',
        bookCount: 3,
        readCount: 1,
        authors: ['Frank Herbert'],
        indices: ['1', '2', '4'],
      });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [10, 11, 12], total: 3 });
      bookReadService.findCardsByBookIds.mockResolvedValue({
        rows: [
          {
            id: 10,
            status: 'present',
            folderPath: '/a',
            addedAt: new Date(),
            title: 'Dune',
            seriesName: 'Dune',
            seriesIndex: 1,
            publishedYear: null,
            language: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
          },
          {
            id: 11,
            status: 'present',
            folderPath: '/b',
            addedAt: new Date(),
            title: 'Dune Messiah',
            seriesName: 'Dune',
            seriesIndex: 2,
            publishedYear: null,
            language: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
          },
          {
            id: 12,
            status: 'present',
            folderPath: '/c',
            addedAt: new Date(),
            title: 'Children of Dune',
            seriesName: 'Dune',
            seriesIndex: 4,
            publishedYear: null,
            language: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
          },
        ],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 3,
      });

      const result = await service.findBooks(reqUser(), 42, {});

      expect(result.seriesInfo.possibleGaps).toEqual([3]);
      expect(result.seriesInfo.authors).toEqual(['Frank Herbert']);
      expect(result.items).toHaveLength(3);
      expect(result.total).toBe(3);
    });

    it('marks the books that have a story guide', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'Dune', bookCount: 2, readCount: 0, authors: [], indices: ['1', '2'] });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [10, 11], total: 2 });
      const row = (id: number, title: string) => ({
        id,
        status: 'present',
        folderPath: `/${id}`,
        addedAt: new Date(),
        title,
        seriesName: 'Dune',
        seriesIndex: id - 9,
        publishedYear: null,
        language: null,
        rating: null,
        coverSource: null,
        lockedFields: null,
      });
      bookReadService.findCardsByBookIds.mockResolvedValue({
        rows: [row(10, 'Dune'), row(11, 'Dune Messiah')],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 2,
      });
      bookReadService.attachCardGuides.mockImplementationOnce((cards: Array<{ id: number; hasStoryGuide?: true }>) => {
        for (const card of cards) if (card.id === 11) card.hasStoryGuide = true;
        return Promise.resolve();
      });

      const result = await service.findBooks(reqUser(), 42, {});

      expect(bookReadService.attachCardGuides).toHaveBeenCalledOnce();
      expect(result.items.map((card) => [card.id, card.hasStoryGuide])).toEqual([
        [10, undefined],
        [11, true],
      ]);
    });

    it('reports logical volume counts without changing raw book counts', async () => {
      seriesRepo.findDetail.mockResolvedValue({
        id: 42,
        name: 'Two formats',
        bookCount: 4,
        readCount: 2,
        authors: [],
        indices: ['1', '1', '2', '2'],
        expectedBookCount: 3,
        members: [
          { seriesIndex: '1', status: null },
          { seriesIndex: '1', status: 'read' },
          { seriesIndex: '2', status: 'reading' },
          { seriesIndex: '2', status: 'read' },
        ],
      });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 4 });

      const result = await service.findBooks(reqUser(), 42, {});

      expect(result.seriesInfo).toMatchObject({
        bookCount: 4,
        readCount: 2,
        ownedVolumeCount: 2,
        readVolumeCount: 2,
        possibleGaps: [3],
      });
    });

    it('counts the chapters read beside the volumes', async () => {
      seriesRepo.findDetail.mockResolvedValue({
        id: 42,
        name: 'Mixed',
        bookCount: 4,
        readCount: 3,
        authors: [],
        indices: ['1', '2', '80', '81'],
        expectedBookCount: null,
        members: [
          { seriesIndex: '1', unit: 'volume', status: 'read' },
          { seriesIndex: '2', unit: 'volume', status: null },
          { seriesIndex: '80', unit: 'chapter', status: 'read' },
          { seriesIndex: '81', unit: 'issue', status: 'read' },
        ],
      });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 4 });

      const result = await service.findBooks(reqUser(), 42, {});

      expect(result.seriesInfo).toMatchObject({ ownedVolumeCount: 2, readVolumeCount: 1, chapterReadCount: 2 });
    });

    it('preserves book order from repository', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'Test', bookCount: 2, readCount: 0, authors: [], indices: ['1', '2'] });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [20, 10], total: 2 });
      bookReadService.findCardsByBookIds.mockResolvedValue({
        rows: [
          {
            id: 10,
            status: 'present',
            folderPath: '/a',
            addedAt: new Date(),
            title: 'B',
            seriesName: 'Test',
            seriesIndex: 2,
            publishedYear: null,
            language: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
          },
          {
            id: 20,
            status: 'present',
            folderPath: '/b',
            addedAt: new Date(),
            title: 'A',
            seriesName: 'Test',
            seriesIndex: 1,
            publishedYear: null,
            language: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
          },
        ],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 2,
      });

      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.items[0]!.id).toBe(20);
      expect(result.items[1]!.id).toBe(10);
    });

    it('handles empty book list gracefully', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'Empty', bookCount: 0, readCount: 0, authors: [], indices: [] });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.items).toEqual([]);
      expect(result.seriesInfo.possibleGaps).toEqual([]);
    });

    it('rejects deep pagination', async () => {
      await expect(service.findBooks(reqUser(), 42, { page: 10000, size: 100 })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('content filter enforcement', () => {
    it('passes contentFilters to findPage for non-superuser', async () => {
      seriesRepo.findPage.mockResolvedValue({ items: [], total: 0, page: 0, size: 50 });

      await service.findAll({ ...reqUser(), contentFilters: EMPTY_CONTENT_FILTER_RULES }, {});

      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ contentFilters: EMPTY_CONTENT_FILTER_RULES }));
    });

    it('passes undefined to findPage for superuser', async () => {
      seriesRepo.findPage.mockResolvedValue({ items: [], total: 0, page: 0, size: 50 });

      await service.findAll({ ...reqUser(7, true), contentFilters: EMPTY_CONTENT_FILTER_RULES }, {});

      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ contentFilters: undefined }));
    });

    it('passes contentFilters to findDetail and findBookIds for non-superuser', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'Dune', bookCount: 0, readCount: 0, authors: [], indices: [] });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      await service.findBooks({ ...reqUser(), contentFilters: EMPTY_CONTENT_FILTER_RULES }, 42, {});

      expect(seriesRepo.findDetail).toHaveBeenCalledWith(expect.objectContaining({ contentFilters: EMPTY_CONTENT_FILTER_RULES }));
      expect(seriesRepo.findBookIds).toHaveBeenCalledWith(expect.objectContaining({ contentFilters: EMPTY_CONTENT_FILTER_RULES }));
    });

    it('passes undefined to findDetail and findBookIds for superuser', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'Dune', bookCount: 0, readCount: 0, authors: [], indices: [] });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      await service.findBooks({ ...reqUser(7, true), contentFilters: EMPTY_CONTENT_FILTER_RULES }, 42, {});

      expect(seriesRepo.findDetail).toHaveBeenCalledWith(expect.objectContaining({ contentFilters: undefined }));
      expect(seriesRepo.findBookIds).toHaveBeenCalledWith(expect.objectContaining({ contentFilters: undefined }));
    });
  });

  describe('findBooks - library filter empty state', () => {
    it('returns empty state when series exists in another library', async () => {
      seriesRepo.findDetail
        .mockResolvedValueOnce(null) // first call with scoped library [2]
        .mockResolvedValueOnce({ id: 42, name: 'Dune', bookCount: 5, readCount: 2, authors: ['Frank Herbert'], indices: ['1', '2', '3', '4', '5'] }); // second call with all libraries [1, 2]
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      const result = await service.findBooks(reqUser(), 42, { libraryId: 2 });

      expect(result.items).toEqual([]);
      expect(result.total).toBe(0);
      expect(result.seriesInfo.name).toBe('Dune');
      expect(result.seriesInfo.authors).toEqual(['Frank Herbert']);
      expect(result.seriesInfo.possibleGaps).toEqual([]);
      expect(result.seriesInfo.bookCount).toBe(0);
      expect(result.seriesInfo.ownedVolumeCount).toBe(0);
      expect(result.seriesInfo.readVolumeCount).toBe(0);
    });

    it('throws 404 when series does not exist in any library', async () => {
      seriesRepo.findDetail.mockResolvedValue(null);
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      await expect(service.findBooks(reqUser(), 42, { libraryId: 1 })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws 404 when no library filter and series not found', async () => {
      seriesRepo.findDetail.mockResolvedValue(null);
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      await expect(service.findBooks(reqUser(), 42, {})).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('libraries hidden from Series', () => {
    const hidingUser = () => ({ ...reqUser(), settings: { libraryVisibility: { hidden: { series: [2] } } } });
    const dune = { id: 42, name: 'Dune', bookCount: 1, readCount: 0, authors: [], indices: ['1'] };

    it('lists series from shown libraries only', async () => {
      seriesRepo.findPage.mockResolvedValue({ items: [], total: 0, facets: EMPTY_FACETS, page: 0, size: 50 });

      await service.findAll(hidingUser(), {});

      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [1] }));
    });

    it('still lists a hidden library picked in the library filter', async () => {
      seriesRepo.findPage.mockResolvedValue({ items: [], total: 0, facets: EMPTY_FACETS, page: 0, size: 50 });

      await service.findAll(hidingUser(), { libraryId: 2 });

      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [2] }));
    });

    it('counts series the way the Series page lists them', async () => {
      seriesRepo.countSeries.mockResolvedValue(3);

      await service.countAll(hidingUser());

      expect(seriesRepo.countSeries).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [1] }));
    });

    it('shows a mixed series with the books from shown libraries', async () => {
      seriesRepo.findDetail.mockResolvedValue(dune);
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      await service.findBooks(hidingUser(), 42, {});

      expect(seriesRepo.findDetail).toHaveBeenCalledTimes(1);
      expect(seriesRepo.findDetail).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [1] }));
      expect(seriesRepo.findBookIds).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [1] }));
    });

    it('opens a series kept only in hidden libraries with all its books', async () => {
      seriesRepo.findDetail.mockResolvedValueOnce(null).mockResolvedValueOnce(dune);
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      const result = await service.findBooks(hidingUser(), 42, {});

      expect(result.seriesInfo.name).toBe('Dune');
      expect(seriesRepo.findDetail).toHaveBeenLastCalledWith(expect.objectContaining({ libraryIds: [1, 2] }));
      expect(seriesRepo.findBookIds).toHaveBeenLastCalledWith(expect.objectContaining({ libraryIds: [1, 2] }));
    });
  });

  describe('computeGaps edge cases', () => {
    beforeEach(() => {
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });
    });

    it('returns empty gaps when all indices are non-integer', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'S', bookCount: 3, readCount: 0, authors: [], indices: ['0.5', '1.5', '2.5'] });
      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.seriesInfo.possibleGaps).toEqual([]);
    });

    it('returns empty gaps when min index < 1', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'S', bookCount: 2, readCount: 0, authors: [], indices: ['0', '5'] });
      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.seriesInfo.possibleGaps).toEqual([]);
    });

    it('returns empty gaps when max index > 10000', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'S', bookCount: 2, readCount: 0, authors: [], indices: ['1', '10001'] });
      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.seriesInfo.possibleGaps).toEqual([]);
    });

    it('handles duplicate indices', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'S', bookCount: 3, readCount: 0, authors: [], indices: ['1', '1', '3'] });
      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.seriesInfo.possibleGaps).toEqual([2]);
    });

    it('handles empty indices array', async () => {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'S', bookCount: 0, readCount: 0, authors: [], indices: [] });
      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.seriesInfo.possibleGaps).toEqual([]);
    });
  });

  describe('computeGaps with a provider expected book count', () => {
    beforeEach(() => {
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });
    });

    async function gapsFor(indices: string[], bookCount: number, expectedBookCount: number | null) {
      seriesRepo.findDetail.mockResolvedValue({ id: 42, name: 'S', bookCount, readCount: 0, authors: [], indices, expectedBookCount });
      const result = await service.findBooks(reqUser(), 42, {});
      return result.seriesInfo.possibleGaps;
    }

    it('reports books past the highest owned index, which is the whole point of the total', async () => {
      expect(await gapsFor(['1', '2', '4'], 3, 7)).toEqual([3, 5, 6, 7]);
    });

    it('reports the books below the lowest owned index', async () => {
      expect(await gapsFor(['4'], 1, 5)).toEqual([1, 2, 3, 5]);
    });

    it('reports no gaps for a complete series', async () => {
      expect(await gapsFor(['1', '2', '3'], 3, 3)).toEqual([]);
    });

    it('still reports gaps for a single owned book, which the interior-only rule cannot', async () => {
      expect(await gapsFor(['2'], 1, 3)).toEqual([1, 3]);
      expect(await gapsFor(['2'], 1, null)).toEqual([]);
    });

    it('exposes the expected count on the series payload', async () => {
      seriesRepo.findDetail.mockResolvedValue({
        id: 42,
        name: 'S',
        bookCount: 1,
        readCount: 0,
        authors: [],
        indices: ['1'],
        expectedBookCount: 7,
      });
      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.seriesInfo.expectedBookCount).toBe(7);
    });

    it('reports null when no provider has supplied a total', async () => {
      seriesRepo.findDetail.mockResolvedValue({
        id: 42,
        name: 'S',
        bookCount: 1,
        readCount: 0,
        authors: [],
        indices: ['1'],
        expectedBookCount: null,
      });
      const result = await service.findBooks(reqUser(), 42, {});
      expect(result.seriesInfo.expectedBookCount).toBeNull();
    });

    describe('distrusting the total rather than naming a book missing wrongly', () => {
      it('falls back to interior gaps when a book has no series index', async () => {
        // Four books but only three numbered: the unnumbered one could be any of #4 to #7.
        expect(await gapsFor(['1', '2', '5'], 4, 7)).toEqual([3, 4]);
      });

      it('falls back to interior gaps when a book has a fractional index', async () => {
        expect(await gapsFor(['1', '2.5', '4'], 3, 7)).toEqual([2, 3]);
      });

      it('falls back when an owned book is numbered past the provider total', async () => {
        expect(await gapsFor(['1', '2', '9'], 3, 7)).toEqual([3, 4, 5, 6, 7, 8]);
      });

      it('ignores a total of zero or below', async () => {
        expect(await gapsFor(['1', '3'], 2, 0)).toEqual([2]);
        expect(await gapsFor(['1', '3'], 2, -5)).toEqual([2]);
      });

      it('ignores a total beyond the ceiling so gap enumeration stays bounded', async () => {
        expect(await gapsFor(['1', '3'], 2, 10_001)).toEqual([2]);
      });

      it('ignores a fractional total', async () => {
        expect(await gapsFor(['1', '3'], 2, 4.5)).toEqual([2]);
      });
    });

    it('counts duplicate editions of one entry as a single owned position', async () => {
      // Two files for #1 plus #3: bookCount 3 matches the three index rows, so the total is trusted.
      expect(await gapsFor(['1', '1', '3'], 3, 4)).toEqual([2, 4]);
    });
  });
  describe('findNextBook', () => {
    const row = { bookId: 91, title: 'Issue 10', seriesIndex: '10', fileId: 501, format: 'cbr' };

    it('resolves the next book down to the file the reader should open', async () => {
      seriesRepo.findNextReadableBook.mockResolvedValue(row);

      await expect(service.findNextBook(reqUser(), 42, 90, { formatGroup: 'cbx' })).resolves.toEqual({
        next: { bookId: 91, fileId: 501, format: 'cbr', title: 'Issue 10', seriesIndex: '10', seriesUnit: null, seriesVolumeIndex: null },
      });
    });

    it('limits candidates to the formats the requesting reader can open', async () => {
      seriesRepo.findNextReadableBook.mockResolvedValue(null);

      await service.findNextBook(reqUser(), 42, 90, { formatGroup: 'cbx' });

      const params = seriesRepo.findNextReadableBook.mock.calls[0]![0];
      expect(params).toMatchObject({ seriesId: 42, bookId: 90, libraryIds: [1, 2] });
      expect([...params.formats].sort()).toEqual(['cb7', 'cbr', 'cbz']);
    });

    it('offers DjVu only to a caller that says it can open it', async () => {
      seriesRepo.findNextReadableBook.mockResolvedValue(null);

      await service.findNextBook(reqUser(), 42, 90, { formatGroup: 'cbx', includeDjvu: true });
      await service.findNextBook(reqUser(), 42, 90, { includeDjvu: true });

      expect([...seriesRepo.findNextReadableBook.mock.calls[0]![0].formats].sort()).toEqual(['cb7', 'cbr', 'cbz', 'djvu']);
      expect(seriesRepo.findNextReadableBook.mock.calls[1]![0].formats).toContain('djvu');
    });

    it('allows every readable format except opt-in ones when no group is requested', async () => {
      seriesRepo.findNextReadableBook.mockResolvedValue(null);

      await service.findNextBook(reqUser(), 42, 90, {});

      const params = seriesRepo.findNextReadableBook.mock.calls[0]![0];
      expect(params.formats).toEqual(expect.arrayContaining(['epub', 'pdf', 'cbz', 'm4b']));
      expect(params.formats).not.toContain('djvu');
    });

    it('applies the user content filters and exempts superusers', async () => {
      seriesRepo.findNextReadableBook.mockResolvedValue(null);
      const filtered = { ...reqUser(), contentFilters: EMPTY_CONTENT_FILTER_RULES };

      await service.findNextBook(filtered as any, 42, 90, { formatGroup: 'cbx' });
      expect(seriesRepo.findNextReadableBook.mock.calls[0]![0].contentFilters).toBe(EMPTY_CONTENT_FILTER_RULES);

      await service.findNextBook(reqUser(7, true), 42, 90, { formatGroup: 'cbx' });
      expect(seriesRepo.findNextReadableBook.mock.calls[1]![0].contentFilters).toBeUndefined();
    });

    it('returns no next book without querying when the user has no library access', async () => {
      libraryService.findAccessibleLibraryIds.mockResolvedValue([]);

      await expect(service.findNextBook(reqUser(), 42, 90, {})).resolves.toEqual({ next: null });
      expect(seriesRepo.findNextReadableBook).not.toHaveBeenCalled();
    });

    it('returns no next book when the candidate file has no format', async () => {
      seriesRepo.findNextReadableBook.mockResolvedValue({ ...row, format: null });

      await expect(service.findNextBook(reqUser(), 42, 90, {})).resolves.toEqual({ next: null });
    });
  });
});
