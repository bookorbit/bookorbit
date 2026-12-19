import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EMPTY_CONTENT_FILTER_RULES, Permission, type SeriesKind } from '@bookorbit/types';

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
    kind: SeriesKind;
    firstYear: number | null;
    lastYear: number | null;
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
    kind: 'books',
    firstYear: null,
    lastYear: null,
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
    findLadderRows: vi.fn(),
    findMemberLibraryIds: vi.fn(),
    findSortNameRow: vi.fn(),
    findMemberLanguages: vi.fn(),
    setSortName: vi.fn(),
    buildVisibleBooksWhere: vi.fn(),
  };

  const bookReadService = {
    findCardsByBookIds: vi.fn(),
    attachCardGuides: vi.fn(),
  };

  const libraryService = {
    findAccessibleLibraryIds: vi.fn(),
    findEditableLibraryIds: vi.fn(),
  };

  const userPreferences = {
    getTitleOrderMode: vi.fn(),
  };

  const bookChanges = {
    notify: vi.fn(),
  };

  const coverStore = {
    enrichCardFaces: vi.fn(),
    versionsFor: vi.fn(),
  };

  const magazineService = {
    describeRows: vi.fn(),
    findPageIssues: vi.fn(),
  };

  let service: SeriesService;

  beforeEach(() => {
    vi.resetAllMocks();
    magazineService.describeRows.mockResolvedValue(new Map());
    magazineService.findPageIssues.mockResolvedValue({ latestIssue: null, readingIssue: null });
    coverStore.enrichCardFaces.mockResolvedValue(undefined);
    coverStore.versionsFor.mockResolvedValue(new Map());
    service = new SeriesService(
      seriesRepo as any,
      bookReadService as any,
      libraryService as any,
      coverStore as any,
      magazineService as any,
      userPreferences as any,
      bookChanges as any,
    );
    libraryService.findAccessibleLibraryIds.mockResolvedValue([1, 2]);
    libraryService.findEditableLibraryIds.mockResolvedValue([1, 2]);
    seriesRepo.findMemberLibraryIds.mockResolvedValue([]);
    userPreferences.getTitleOrderMode.mockResolvedValue('library');
  });

  describe('countByKind', () => {
    it('counts book series and magazines across the accessible libraries with the user content filters', async () => {
      seriesRepo.countSeries.mockResolvedValue({ books: 1200, periodicals: 12 });

      await expect(service.countByKind(reqUser())).resolves.toEqual({ books: 1200, periodicals: 12 });
      expect(seriesRepo.countSeries).toHaveBeenCalledWith({ libraryIds: [1, 2], contentFilters: undefined });
    });

    it('asks for the count of no library when the user has no library access', async () => {
      libraryService.findAccessibleLibraryIds.mockResolvedValue([]);
      seriesRepo.countSeries.mockResolvedValue({ books: 0, periodicals: 0 });

      await expect(service.countByKind(reqUser())).resolves.toEqual({ books: 0, periodicals: 0 });
      expect(seriesRepo.countSeries).toHaveBeenCalledWith({ libraryIds: [], contentFilters: undefined });
    });
  });

  describe('findLadders', () => {
    const member = (bookId: number, seriesIndex: string, status: string | null): SeriesMemberRow => ({
      bookId,
      seriesIndex,
      title: null,
      status,
      unit: 'issue',
      volumeIndex: null,
    });

    it('answers in the order asked for, with the missing numbers in place and the next book named', async () => {
      seriesRepo.findLadderRows.mockResolvedValue([
        { id: 1, name: 'One', expectedBookCount: null, members: [member(1, '1', 'read')], membersTruncated: false },
        {
          id: 2,
          name: 'Two',
          expectedBookCount: null,
          members: [member(5, '11', 'read'), member(6, '12', 'reading'), member(7, '14', null)],
          membersTruncated: false,
        },
      ]);

      const ladders = await service.findLadders(reqUser(), [1, 2], [2, 3, 1], 100);

      expect(seriesRepo.findLadderRows).toHaveBeenCalledWith({ seriesIds: [2, 3, 1], userId: 7, libraryIds: [1, 2], contentFilters: undefined });
      expect(ladders.map((ladder) => ladder.seriesId)).toEqual([2, 1]);
      expect(ladders[0]).toMatchObject({ name: 'Two', unit: 'issue', nextBookId: 6, ownedCount: 3, finishedCount: 1, missingCount: 1 });
      expect(ladders[0]!.slots.map((slot) => [slot.index, slot.bookId])).toEqual([
        [11, 5],
        [12, 6],
        [13, null],
        [14, 7],
      ]);
      expect(ladders[1]!.nextBookId).toBeNull();
    });

    it('stops at the slot limit', async () => {
      const members = Array.from({ length: 10 }, (_, index) => member(index + 1, String(index + 1), null));
      seriesRepo.findLadderRows.mockResolvedValue([{ id: 1, name: 'One', expectedBookCount: null, members, membersTruncated: false }]);

      const [ladder] = await service.findLadders(reqUser(), [1], [1], 4);

      expect(ladder!.slots).toHaveLength(4);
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
      expect(result.seriesInfo.canEditSortName).toBe(false);
    });

    it('reports canEditSortName in empty state when the user may edit every member library', async () => {
      seriesRepo.findDetail.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: 42,
        name: 'The Expanse',
        sortName: 'Expanse, The',
        sortNameSource: 'auto',
        bookCount: 2,
        readCount: 0,
        authors: [],
        indices: [],
      });
      seriesRepo.findMemberLanguages.mockResolvedValue([{ language: 'en', count: 2 }]);
      seriesRepo.findMemberLibraryIds.mockResolvedValue([1]);
      libraryService.findEditableLibraryIds.mockResolvedValue([1, 2]);

      const editor = { ...reqUser(), permissions: [Permission.LibraryEditMetadata] };
      const result = await service.findBooks(editor, 42, { libraryId: 2 });

      expect(result.seriesInfo.canEditSortName).toBe(true);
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
      seriesRepo.countSeries.mockResolvedValue({ books: 3, periodicals: 0 });

      await service.countByKind(hidingUser());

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
  describe('magazines', () => {
    const ISSUE = { date: '1928-07-01', precision: 'month', endDate: null, number: '4', numberEnd: null, volume: '3', label: null, special: false };
    const magazineDetail = {
      id: 42,
      name: 'Amazing Stories',
      kind: 'periodical',
      bookCount: 61,
      workCount: 60,
      readCount: 5,
      authors: [],
      expectedBookCount: null,
      indices: [],
      members: [],
      firstYear: 1926,
      lastYear: 1930,
      undatedCount: 4,
    };
    const card = (memberships: unknown[]) => ({
      rows: [
        {
          id: 10,
          status: 'present',
          folderPath: '/a',
          addedAt: new Date(),
          title: 'July 1928',
          seriesId: 42,
          seriesName: 'Amazing Stories',
          seriesIndex: '4',
          publishedYear: 1928,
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
      seriesMembershipRows: memberships,
      total: 1,
    });

    beforeEach(() => {
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 61 });
    });

    it('lists the kind asked for, and describes only the magazines among the rows', async () => {
      seriesRepo.findPage.mockResolvedValue({
        items: [
          summaryRow({ id: 1, name: 'Dune' }),
          summaryRow({ id: 42, name: 'Amazing Stories', kind: 'periodical', bookCount: 61, firstYear: 1926, lastYear: 1930 }),
        ],
        total: 2,
        facets: EMPTY_FACETS,
        page: 0,
        size: 50,
      });
      magazineService.describeRows.mockResolvedValue(new Map([[42, { latestIssue: ISSUE, coverBookIds: [9, 8] }]]));
      const user = reqUser();

      const result = await service.findAll(user, { kind: 'periodical' });

      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'periodical' }));
      expect(magazineService.describeRows).toHaveBeenCalledExactlyOnceWith(user, [42], [1, 2]);
      expect(result.items).toEqual([
        expect.objectContaining({ id: 1, kind: 'books', latestIssue: null, firstYear: null, lastYear: null }),
        expect.objectContaining({ id: 42, kind: 'periodical', latestIssue: ISSUE, coverBookIds: [9, 8], firstYear: 1926, lastYear: 1930 }),
      ]);
    });

    it('reports a magazine without gaps, volumes or a length, counting every issue as one', async () => {
      seriesRepo.findDetail.mockResolvedValue(magazineDetail);

      const { seriesInfo } = await service.findBooks(reqUser(), 42, {});

      expect(seriesInfo).toMatchObject({
        kind: 'periodical',
        bookCount: 61,
        ownedVolumeCount: 61,
        readVolumeCount: 5,
        possibleGaps: [],
        chapterGaps: [],
        chapterGapPositions: [],
        expectedBookCount: null,
        unitCounts: { volume: 0, chapter: 0, issue: 61 },
        chapterReadCount: 5,
        firstYear: 1926,
        lastYear: 1930,
        undatedCount: 4,
      });
    });

    it('calls no book of a book series undated', async () => {
      seriesRepo.findDetail.mockResolvedValue({ ...magazineDetail, kind: 'books', firstYear: null, lastYear: null, undatedCount: 61 });

      const { seriesInfo } = await service.findBooks(reqUser(), 42, {});

      expect(seriesInfo.undatedCount).toBe(0);
      expect(magazineService.findPageIssues).not.toHaveBeenCalled();
    });

    it('names the newest issue and the one to go on with on the first page of the whole list only', async () => {
      seriesRepo.findDetail.mockResolvedValue(magazineDetail);
      magazineService.findPageIssues.mockResolvedValue({ latestIssue: ISSUE, readingIssue: null });
      const user = reqUser();

      const first = await service.findBooks(user, 42, {});
      expect(first.seriesInfo).toMatchObject({ latestIssue: ISSUE, readingIssue: null });
      expect(magazineService.findPageIssues).toHaveBeenCalledExactlyOnceWith(user, 42, [1, 2]);

      const later = await service.findBooks(user, 42, { page: 1 });
      const year = await service.findBooks(user, 42, { year: 1928 });
      expect(later.seriesInfo).not.toHaveProperty('latestIssue');
      expect(year.seriesInfo).not.toHaveProperty('latestIssue');
      expect(magazineService.findPageIssues).toHaveBeenCalledTimes(1);
    });

    it('reads those issues from the libraries the list was read from', async () => {
      seriesRepo.findDetail.mockResolvedValue(magazineDetail);
      const user = { ...reqUser(), settings: { libraryVisibility: { hidden: { series: [2] } } } };

      await service.findBooks(user, 42, {});
      expect(magazineService.findPageIssues).toHaveBeenLastCalledWith(user, 42, [1]);

      seriesRepo.findDetail.mockReset().mockResolvedValueOnce(null).mockResolvedValueOnce(magazineDetail);
      await service.findBooks(user, 42, {});
      expect(magazineService.findPageIssues).toHaveBeenLastCalledWith(user, 42, [1, 2]);
    });

    it('asks for one year, or the issues without a date, only when told to', async () => {
      seriesRepo.findDetail.mockResolvedValue(magazineDetail);

      await service.findBooks(reqUser(), 42, { year: 1928 });
      await service.findBooks(reqUser(), 42, { year: 'none' });
      await service.findBooks(reqUser(), 42, {});

      const asked = seriesRepo.findBookIds.mock.calls.map(([params]) => params);
      expect(asked.map((params) => params.year)).toEqual([1928, 'none', undefined]);
      expect(asked[2]).not.toHaveProperty('year');
    });

    it('gives an issue that is in two magazines the number it has in this one', async () => {
      seriesRepo.findDetail.mockResolvedValue(magazineDetail);
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [10], total: 1 });
      const membership = (seriesId: number, seriesIndex: string, volumeIndex: string) => ({
        bookId: 10,
        seriesId,
        seriesName: `Magazine ${seriesId}`,
        kind: 'periodical',
        seriesIndex,
        unit: 'issue',
        volumeIndex,
        expectedBookCount: null,
        displayOrder: seriesId === 7 ? 0 : 1,
        publishedDate: '1928-07-01',
        publishedYear: 1928,
        publishedDatePrecision: 'month',
      });
      bookReadService.findCardsByBookIds.mockResolvedValue(card([membership(7, '100', '9'), membership(42, '4', '3')]));

      const result = await service.findBooks(reqUser(), 42, {});

      expect(result.items[0]).toMatchObject({ seriesId: 42, seriesIndex: '4', issue: ISSUE });
    });

    it('answers a year of a library that holds none of the magazine with an empty magazine', async () => {
      seriesRepo.findDetail.mockResolvedValueOnce(null).mockResolvedValueOnce(magazineDetail);
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });

      const result = await service.findBooks(reqUser(), 42, { libraryId: 2 });

      expect(result.seriesInfo).toMatchObject({
        kind: 'periodical',
        bookCount: 0,
        firstYear: null,
        lastYear: null,
        undatedCount: 0,
        latestIssue: null,
        readingIssue: null,
      });
      expect(magazineService.findPageIssues).not.toHaveBeenCalled();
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

    it('says which issue of a magazine comes next', async () => {
      const issue = {
        date: '1928-08-01',
        precision: 'month',
        endDate: null,
        number: null,
        numberEnd: null,
        volume: null,
        label: null,
        special: false,
      };
      seriesRepo.findNextReadableBook.mockResolvedValue({ ...row, seriesIndex: null, seriesUnit: 'issue', issue });

      const { next } = await service.findNextBook(reqUser(), 42, 90, {});

      expect(next).toMatchObject({ bookId: 91, seriesIndex: null, seriesUnit: 'issue', issue });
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

  describe('title order', () => {
    it.each(['library', 'original'] as const)('lists series in the reader %s order', async (mode) => {
      userPreferences.getTitleOrderMode.mockResolvedValue(mode);
      seriesRepo.findPage.mockResolvedValue({ items: [], total: 0, facets: EMPTY_FACETS, page: 0, size: 50 });

      await service.findAll(reqUser(9), { sort: 'name' });

      expect(userPreferences.getTitleOrderMode).toHaveBeenCalledWith(9);
      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ titleOrder: mode }));
    });

    it('reads the mode for a series listing even when the sort is not by name, since names break its ties', async () => {
      seriesRepo.findPage.mockResolvedValue({ items: [], total: 0, facets: EMPTY_FACETS, page: 0, size: 50 });

      await service.findAll(reqUser(), { sort: 'bookCount' });

      expect(seriesRepo.findPage).toHaveBeenCalledWith(expect.objectContaining({ titleOrder: 'library' }));
    });

    it('orders the books of a series by the reader mode only when sorting by title', async () => {
      seriesRepo.findDetail.mockResolvedValue({
        id: 42,
        name: 'Test',
        sortNameSource: 'manual',
        bookCount: 0,
        readCount: 0,
        authors: [],
        indices: [],
      });
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });
      userPreferences.getTitleOrderMode.mockResolvedValue('original');

      await service.findBooks(reqUser(), 42, { sort: 'title' });
      expect(seriesRepo.findBookIds).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'title', titleOrder: 'original' }));

      userPreferences.getTitleOrderMode.mockClear();
      await service.findBooks(reqUser(), 42, { sort: 'seriesIndex' });
      expect(userPreferences.getTitleOrderMode).not.toHaveBeenCalled();
      expect(seriesRepo.findBookIds.mock.calls.at(-1)![0]).not.toHaveProperty('titleOrder');
    });
  });

  describe('series sort name in the detail payload', () => {
    const detail = (overrides: Record<string, unknown>) => ({
      id: 42,
      name: 'The Hobbit',
      sortName: 'Hobbit, The',
      sortNameSource: 'auto',
      bookCount: 0,
      readCount: 0,
      authors: [],
      indices: [],
      ...overrides,
    });

    beforeEach(() => {
      seriesRepo.findBookIds.mockResolvedValue({ bookIds: [], total: 0 });
    });

    it('names the generation language while the Sort Name is automatic', async () => {
      seriesRepo.findDetail.mockResolvedValue(detail({}));
      seriesRepo.findMemberLanguages.mockResolvedValue(['en', 'en', 'de']);

      const { seriesInfo } = await service.findBooks(reqUser(), 42, {});

      expect(seriesRepo.findMemberLanguages).toHaveBeenCalledWith(42);
      expect(seriesInfo).toMatchObject({ sortName: 'Hobbit, The', sortNameSource: 'auto', sortNameLanguage: 'en' });
    });

    it('reports no language, and reads none, for an edited or imported Sort Name', async () => {
      seriesRepo.findDetail.mockResolvedValue(detail({ sortNameSource: 'manual' }));

      const { seriesInfo } = await service.findBooks(reqUser(), 42, {});

      expect(seriesRepo.findMemberLanguages).not.toHaveBeenCalled();
      expect(seriesInfo).toMatchObject({ sortName: 'Hobbit, The', sortNameSource: 'manual', sortNameLanguage: null });
    });

    it('falls back to the name when no Sort Name is stored', async () => {
      seriesRepo.findDetail.mockResolvedValue(detail({ sortName: null, sortNameSource: 'embedded' }));

      const { seriesInfo } = await service.findBooks(reqUser(), 42, {});

      expect(seriesInfo).toMatchObject({ sortName: 'The Hobbit', sortNameSource: 'embedded', sortNameLanguage: null });
    });
  });

  describe('updateSortName', () => {
    const editor = { ...reqUser(), permissions: [Permission.LibraryEditMetadata] };
    const visibleWhere = { visible: true };
    const stored = (overrides: Record<string, unknown> = {}) => ({
      id: 42,
      name: 'The Hobbit',
      sortName: 'Hobbit Saga, The',
      sortNameSource: 'manual',
      ...overrides,
    });

    beforeEach(() => {
      seriesRepo.buildVisibleBooksWhere.mockReturnValue(visibleWhere);
      seriesRepo.findMemberLibraryIds.mockResolvedValue([1, 2]);
      seriesRepo.findSortNameRow.mockResolvedValue(stored());
      seriesRepo.setSortName.mockResolvedValue(undefined);
      seriesRepo.findMemberLanguages.mockResolvedValue(['en']);
    });

    it('sets a manual Sort Name, announces it and answers with the stored value', async () => {
      const result = await service.updateSortName(editor, 42, { sortName: 'Hobbit Saga, The' });

      expect(seriesRepo.setSortName).toHaveBeenCalledWith(42, 'Hobbit Saga, The');
      expect(bookChanges.notify).toHaveBeenCalledExactlyOnceWith({ everyone: true });
      expect(result).toEqual({ sortName: 'Hobbit Saga, The', sortNameSource: 'manual', sortNameLanguage: null });
    });

    it('returns the series to automatic for null and names the language that generated it', async () => {
      seriesRepo.findSortNameRow.mockResolvedValue(stored({ sortName: 'Hobbit, The', sortNameSource: 'auto' }));

      const result = await service.updateSortName(editor, 42, { sortName: null });

      expect(seriesRepo.setSortName).toHaveBeenCalledWith(42, null);
      expect(result).toEqual({ sortName: 'Hobbit, The', sortNameSource: 'auto', sortNameLanguage: 'en' });
      expect(bookChanges.notify).toHaveBeenCalledOnce();
    });

    it('checks the series against the books this reader can see', async () => {
      await service.updateSortName(editor, 42, { sortName: 'X' });

      expect(seriesRepo.buildVisibleBooksWhere).toHaveBeenCalledWith([1, 2], undefined);
      expect(seriesRepo.findMemberLibraryIds).toHaveBeenNthCalledWith(1, 42, visibleWhere);
      expect(seriesRepo.findMemberLibraryIds).toHaveBeenNthCalledWith(2, 42);
    });

    it('applies the content filters of a reader who is not a superuser', async () => {
      const filtered = { ...editor, contentFilters: EMPTY_CONTENT_FILTER_RULES };

      await service.updateSortName(filtered as any, 42, { sortName: 'X' });

      expect(seriesRepo.buildVisibleBooksWhere).toHaveBeenCalledWith([1, 2], EMPTY_CONTENT_FILTER_RULES);
    });

    it('refuses with 403 when any library holding a member is not one the reader may edit', async () => {
      libraryService.findEditableLibraryIds.mockResolvedValue([1]);

      await expect(service.updateSortName(editor, 42, { sortName: 'X' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(seriesRepo.setSortName).not.toHaveBeenCalled();
      expect(bookChanges.notify).not.toHaveBeenCalled();
    });

    it('refuses when a member sits in a library the reader cannot even see, without naming it', async () => {
      seriesRepo.findMemberLibraryIds.mockResolvedValueOnce([1]).mockResolvedValueOnce([1, 99]);

      const error = await service.updateSortName(editor, 42, { sortName: 'X' }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).message).not.toMatch(/99/);
      expect(seriesRepo.setSortName).not.toHaveBeenCalled();
    });

    it('answers 404 for a series that does not exist', async () => {
      seriesRepo.findMemberLibraryIds.mockResolvedValue([]);

      await expect(service.updateSortName(editor, 404, { sortName: 'X' })).rejects.toBeInstanceOf(NotFoundException);
      expect(seriesRepo.setSortName).not.toHaveBeenCalled();
    });

    it('answers 404 for a series none of whose books the reader can see, even in a library they could edit', async () => {
      seriesRepo.findMemberLibraryIds.mockResolvedValueOnce([]);

      await expect(service.updateSortName(editor, 42, { sortName: 'X' })).rejects.toBeInstanceOf(NotFoundException);
      expect(seriesRepo.setSortName).not.toHaveBeenCalled();
    });

    it('answers 404 without querying when the reader has no library access', async () => {
      libraryService.findAccessibleLibraryIds.mockResolvedValue([]);

      await expect(service.updateSortName(editor, 42, { sortName: 'X' })).rejects.toBeInstanceOf(NotFoundException);
      expect(seriesRepo.findMemberLibraryIds).not.toHaveBeenCalled();
    });

    it('answers 404 when the series is gone by the time the stored value is read', async () => {
      seriesRepo.findSortNameRow.mockResolvedValue(null);

      await expect(service.updateSortName(editor, 42, { sortName: 'X' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
