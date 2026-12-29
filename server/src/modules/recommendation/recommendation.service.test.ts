import { NotFoundException } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import { RecommendationService } from './recommendation.service';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

function makeUser(isSuperuser = false): RequestUser {
  return {
    id: 12,
    username: 'reader',
    name: 'Reader',
    email: null,
    active: true,
    isSuperuser,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function makeService() {
  const recRepo = {
    getTargetBookData: vi.fn(),
    findAnnCandidates: vi.fn(),
    getCandidateMetadata: vi.fn(),
    getSeriesIdentity: vi.fn(),
    findSeriesBooks: vi.fn(),
    findAuthorBooks: vi.fn(),
  };
  const bookRepo = {
    resolveTitleOrder: vi.fn().mockResolvedValue('library'),
    findLibraryIdByBookId: vi.fn(),
    findRecommendationTitlesByBookIds: vi.fn(),
  };
  const libraryService = {
    verifyAccess: vi.fn().mockResolvedValue(undefined),
    findAll: vi.fn(),
    findAccessibleLibraryIds: vi.fn().mockResolvedValue([7]),
  };
  const embedder = {
    embedBook: vi.fn(),
  };
  const userBookStatusService = {
    findByBookIds: vi.fn().mockResolvedValue(new Map()),
  };
  const coverStore = {
    facesFor: vi.fn().mockResolvedValue(new Map()),
  };

  const service = new RecommendationService(
    recRepo as never,
    bookRepo as never,
    libraryService as never,
    embedder as never,
    userBookStatusService as never,
    coverStore as never,
  );

  return { service, recRepo, bookRepo, libraryService, embedder, userBookStatusService, coverStore };
}

describe('RecommendationService', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('throws NotFoundException when the target book does not exist', async () => {
    const { service, bookRepo } = makeService();
    bookRepo.findLibraryIdByBookId.mockResolvedValue(null);

    await expect(service.getRecommendations(999, makeUser())).rejects.toThrow(NotFoundException);
  });

  it('passes superuser status into access verification', async () => {
    const { service, bookRepo, libraryService, recRepo } = makeService();
    const user = makeUser(true);

    bookRepo.findLibraryIdByBookId.mockResolvedValue(21);
    recRepo.getTargetBookData.mockResolvedValue(null);

    await service.getRecommendations(1, user);

    expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, isSuperuser: true }), 21);
  });

  it('uses fallback embedding when the target book has no metadata row', async () => {
    const { service, bookRepo, recRepo, embedder, libraryService } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(21);
    recRepo.getTargetBookData.mockResolvedValue(null);
    embedder.embedBook.mockResolvedValue([0.4, 0.6]);
    libraryService.findAccessibleLibraryIds.mockResolvedValue([7, 9]);
    recRepo.findAnnCandidates.mockResolvedValue([{ bookId: 91, cosineSim: 0.78, seriesId: null, seriesName: null, rating: null }]);
    recRepo.getCandidateMetadata.mockResolvedValue([{ bookId: 91, authorNames: [], genreTagNames: [] }]);
    bookRepo.findRecommendationTitlesByBookIds.mockResolvedValue([
      { id: 91, title: 'Fallback Match', coverAspectRatio: '1/1', updatedAt: null, hasCover: false, authors: [], isAudiobook: false },
    ]);

    await expect(service.getRecommendations(55, makeUser())).resolves.toEqual([
      {
        id: 91,
        title: 'Fallback Match',
        coverAspectRatio: '1/1',
        updatedAt: null,
        hasCover: false,
        authors: [],
        isAudiobook: false,
        readStatus: null,
      },
    ]);
    expect(embedder.embedBook).toHaveBeenCalledWith(55);
    expect(recRepo.findAnnCandidates).toHaveBeenCalledWith([0.4, 0.6], 55, [7, 9], EMPTY_CONTENT_FILTER_RULES);
  });

  it('returns empty recommendations when fallback embedding is invalid', async () => {
    const { service, bookRepo, recRepo, embedder } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(3);
    recRepo.getTargetBookData.mockResolvedValue({
      embedding: null,
      seriesId: null,
      seriesName: null,
      rating: null,
      authorNames: [],
      genreTagNames: [],
    });
    embedder.embedBook.mockResolvedValue([]);

    await expect(service.getRecommendations(3, makeUser())).resolves.toEqual([]);
    expect(recRepo.findAnnCandidates).not.toHaveBeenCalled();
  });

  it('returns empty recommendations when metadata row is missing and generated embedding is invalid', async () => {
    const { service, bookRepo, recRepo, embedder } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(6);
    recRepo.getTargetBookData.mockResolvedValue(null);
    embedder.embedBook.mockResolvedValue([Number.NaN]);

    await expect(service.getRecommendations(6, makeUser())).resolves.toEqual([]);
    expect(recRepo.findAnnCandidates).not.toHaveBeenCalled();
  });

  it('rescales inconsistent provider values and keeps ranking deterministic', async () => {
    const { service, recRepo, bookRepo } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(9);
    recRepo.getTargetBookData.mockResolvedValue({
      embedding: [0.1, 0.2],
      seriesId: 45,
      seriesName: 'Dune Saga',
      rating: 4,
      authorNames: ['Frank Herbert'],
      genreTagNames: ['Sci-Fi', 'Classic'],
    });
    recRepo.findAnnCandidates.mockResolvedValue([
      { bookId: 100, cosineSim: 1.5, seriesId: 45, seriesName: ' dune saga ', rating: 9 },
      { bookId: 200, cosineSim: -2, seriesId: 99, seriesName: 'Other', rating: 4 },
    ]);
    recRepo.getCandidateMetadata.mockResolvedValue([
      { bookId: 100, authorNames: ['Frank Herbert'], genreTagNames: ['Sci-Fi'] },
      { bookId: 200, authorNames: [], genreTagNames: [] },
    ]);
    bookRepo.findRecommendationTitlesByBookIds.mockResolvedValue([
      { id: 200, title: 'Second', coverAspectRatio: '2/3', updatedAt: null, hasCover: true, authors: [], isAudiobook: false },
      { id: 100, title: 'First', coverAspectRatio: '1/1', updatedAt: null, hasCover: false, authors: ['Frank Herbert'], isAudiobook: false },
    ]);

    const result = await service.getRecommendations(9, makeUser());

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      id: 100,
      title: 'First',
      coverAspectRatio: '1/1',
      updatedAt: null,
      hasCover: false,
      authors: ['Frank Herbert'],
      isAudiobook: false,
      readStatus: null,
    });
    expect(result[1]).toEqual({
      id: 200,
      title: 'Second',
      coverAspectRatio: '2/3',
      updatedAt: null,
      hasCover: true,
      authors: [],
      isAudiobook: false,
      readStatus: null,
    });
  });

  it('normalizes author and genre-tag metadata before similarity scoring', async () => {
    const { service, recRepo, bookRepo } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(13);
    recRepo.getTargetBookData.mockResolvedValue({
      embedding: [0.4, 0.2],
      seriesId: null,
      seriesName: null,
      rating: null,
      authorNames: [' Frank Herbert '],
      genreTagNames: [' Sci-Fi '],
    });
    recRepo.findAnnCandidates.mockResolvedValue([
      { bookId: 1, cosineSim: 0.7, seriesId: null, seriesName: null, rating: null },
      { bookId: 2, cosineSim: 0.85, seriesId: null, seriesName: null, rating: null },
    ]);
    recRepo.getCandidateMetadata.mockResolvedValue([
      { bookId: 1, authorNames: ['frank herbert'], genreTagNames: ['sci-fi'] },
      { bookId: 2, authorNames: [], genreTagNames: [] },
    ]);
    bookRepo.findRecommendationTitlesByBookIds.mockResolvedValue([
      { id: 1, title: 'Token Match', coverAspectRatio: '2/3', updatedAt: null, hasCover: true, authors: ['frank herbert'], isAudiobook: true },
      { id: 2, title: 'Cosine Only', coverAspectRatio: '1/1', updatedAt: null, hasCover: false, authors: [], isAudiobook: false },
    ]);

    const result = await service.getRecommendations(13, makeUser());

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      id: 1,
      title: 'Token Match',
      coverAspectRatio: '2/3',
      updatedAt: null,
      hasCover: true,
      authors: ['frank herbert'],
      isAudiobook: true,
      readStatus: null,
    });
    expect(result[1]).toEqual({
      id: 2,
      title: 'Cosine Only',
      coverAspectRatio: '1/1',
      updatedAt: null,
      hasCover: false,
      authors: [],
      isAudiobook: false,
      readStatus: null,
    });
  });

  it('filters out ANN results that cannot be mapped to cards', async () => {
    const { service, recRepo, bookRepo } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(2);
    recRepo.getTargetBookData.mockResolvedValue({
      embedding: [0.2],
      seriesId: null,
      seriesName: null,
      rating: null,
      authorNames: [],
      genreTagNames: [],
    });
    recRepo.findAnnCandidates.mockResolvedValue([
      { bookId: 10, cosineSim: 0.9, seriesId: null, seriesName: null, rating: null },
      { bookId: 11, cosineSim: 0.8, seriesId: null, seriesName: null, rating: null },
    ]);
    recRepo.getCandidateMetadata.mockResolvedValue([
      { bookId: 10, authorNames: [], genreTagNames: [] },
      { bookId: 11, authorNames: [], genreTagNames: [] },
    ]);
    bookRepo.findRecommendationTitlesByBookIds.mockResolvedValue([
      { id: 11, title: 'Only Card', coverAspectRatio: '2/3', updatedAt: null, hasCover: true, authors: [], isAudiobook: false },
    ]);

    const result = await service.getRecommendations(2, makeUser());

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      id: 11,
      title: 'Only Card',
      coverAspectRatio: '2/3',
      updatedAt: null,
      hasCover: true,
      authors: [],
      isAudiobook: false,
      readStatus: null,
    });
  });

  it('shows each work once, as its best-scored edition', async () => {
    const { service, recRepo, bookRepo } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(2);
    recRepo.getTargetBookData.mockResolvedValue({
      embedding: [0.2],
      seriesId: null,
      seriesName: null,
      rating: null,
      authorNames: [],
      genreTagNames: [],
    });
    recRepo.findAnnCandidates.mockResolvedValue([
      { bookId: 10, workKey: 'g4', cosineSim: 0.9, seriesId: null, seriesName: null, rating: null },
      { bookId: 11, workKey: 'g4', cosineSim: 0.85, seriesId: null, seriesName: null, rating: null },
      { bookId: 12, workKey: 'b12', cosineSim: 0.8, seriesId: null, seriesName: null, rating: null },
    ]);
    recRepo.getCandidateMetadata.mockResolvedValue([]);
    bookRepo.findRecommendationTitlesByBookIds.mockResolvedValue([]);

    await service.getRecommendations(2, makeUser());

    expect(bookRepo.findRecommendationTitlesByBookIds).toHaveBeenCalledWith([10, 12]);
  });

  it('returns empty recommendations when user has no accessible libraries with ANN candidates', async () => {
    const { service, recRepo, bookRepo, libraryService } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(15);
    recRepo.getTargetBookData.mockResolvedValue({
      embedding: [0.2],
      seriesId: null,
      seriesName: null,
      rating: null,
      authorNames: [],
      genreTagNames: [],
    });
    libraryService.findAccessibleLibraryIds.mockResolvedValue([]);
    recRepo.findAnnCandidates.mockResolvedValue([]);

    await expect(service.getRecommendations(15, makeUser())).resolves.toEqual([]);
    expect(recRepo.getCandidateMetadata).not.toHaveBeenCalled();
    expect(bookRepo.findRecommendationTitlesByBookIds).not.toHaveBeenCalled();
  });

  it('limits rescored output to 25 candidates before loading cards', async () => {
    const { service, recRepo, bookRepo } = makeService();

    bookRepo.findLibraryIdByBookId.mockResolvedValue(8);
    recRepo.getTargetBookData.mockResolvedValue({
      embedding: [0.3],
      seriesId: null,
      seriesName: null,
      rating: null,
      authorNames: [],
      genreTagNames: [],
    });

    const candidates = Array.from({ length: 30 }, (_, i) => ({
      bookId: i + 1,
      cosineSim: 1 - i * 0.01,
      seriesId: null,
      seriesName: null,
      rating: null,
    }));

    recRepo.findAnnCandidates.mockResolvedValue(candidates);
    recRepo.getCandidateMetadata.mockResolvedValue(candidates.map((c) => ({ bookId: c.bookId, authorNames: [], genreTagNames: [] })));
    bookRepo.findRecommendationTitlesByBookIds.mockResolvedValue(
      Array.from({ length: 30 }, (_, i) => ({
        id: i + 1,
        title: `Book ${i + 1}`,
        coverAspectRatio: '2/3',
        updatedAt: null,
        hasCover: false,
        authors: [],
        isAudiobook: false,
      })),
    );

    const result = await service.getRecommendations(8, makeUser());

    expect(result).toHaveLength(25);
    expect(bookRepo.findRecommendationTitlesByBookIds).toHaveBeenCalledWith(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  describe('getSeriesBooks', () => {
    it('throws NotFoundException when the book does not exist', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(null);

      await expect(service.getSeriesBooks(999, makeUser())).rejects.toThrow(NotFoundException);
    });

    it('verifies user access to the book library', async () => {
      const { service, bookRepo, libraryService, recRepo } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(21);
      recRepo.getSeriesIdentity.mockResolvedValue(null);

      await service.getSeriesBooks(1, makeUser(true));

      expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: 12, isSuperuser: true }), 21);
    });

    it('returns empty array when the book has no series', async () => {
      const { service, bookRepo, recRepo } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      recRepo.getSeriesIdentity.mockResolvedValue(null);

      await expect(service.getSeriesBooks(10, makeUser())).resolves.toEqual([]);
      expect(recRepo.findSeriesBooks).not.toHaveBeenCalled();
    });

    it('returns series books ordered by index when book has a series', async () => {
      const { service, bookRepo, recRepo, libraryService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      recRepo.getSeriesIdentity.mockResolvedValue({ id: 42, name: 'Stormlight Archive', kind: 'books', orderDate: null });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5, 6]);
      recRepo.findSeriesBooks.mockResolvedValue([
        {
          bookId: 1,
          title: 'The Way of Kings',
          coverAspectRatio: '2/3',
          updatedAt: null,
          seriesIndex: '1',
          coverSource: 'extracted',
          authorNames: ['Brandon Sanderson'],
          isAudiobook: false,
        },
        {
          bookId: 2,
          title: 'Words of Radiance',
          coverAspectRatio: '1/1',
          updatedAt: null,
          seriesIndex: '2',
          coverSource: null,
          authorNames: [],
          isAudiobook: false,
        },
        {
          bookId: 3,
          title: 'Oathbringer',
          coverAspectRatio: '2/3',
          updatedAt: null,
          seriesIndex: '3',
          coverSource: 'custom',
          authorNames: ['Brandon Sanderson'],
          isAudiobook: false,
        },
      ]);

      const result = await service.getSeriesBooks(2, makeUser());

      expect(result).toEqual([
        {
          id: 1,
          title: 'The Way of Kings',
          coverAspectRatio: '2/3',
          updatedAt: null,
          seriesIndex: '1',
          hasCover: true,
          authors: ['Brandon Sanderson'],
          isAudiobook: false,
          readStatus: null,
        },
        {
          id: 2,
          title: 'Words of Radiance',
          coverAspectRatio: '1/1',
          updatedAt: null,
          seriesIndex: '2',
          hasCover: false,
          authors: [],
          isAudiobook: false,
          readStatus: null,
        },
        {
          id: 3,
          title: 'Oathbringer',
          coverAspectRatio: '2/3',
          updatedAt: null,
          seriesIndex: '3',
          hasCover: true,
          authors: ['Brandon Sanderson'],
          isAudiobook: false,
          readStatus: null,
        },
      ]);
      expect(recRepo.findSeriesBooks).toHaveBeenCalledWith(
        42,
        [5, 6],
        EMPTY_CONTENT_FILTER_RULES,
        { userId: expect.any(Number), openBookId: 2, titleOrder: 'library' },
        undefined,
      );
    });

    it('asks for the issues around the open one in a magazine, and hands on which issue each is', async () => {
      const { service, bookRepo, recRepo } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      recRepo.getSeriesIdentity.mockResolvedValue({ id: 42, name: 'Amazing Stories', kind: 'periodical', orderDate: '1928-07-01' });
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
      recRepo.findSeriesBooks.mockResolvedValue([
        {
          bookId: 3,
          title: 'Amazing Stories 1928-08',
          coverAspectRatio: '2/3',
          updatedAt: null,
          seriesIndex: null,
          coverSource: null,
          authorNames: [],
          isAudiobook: false,
          isComic: false,
          issue,
        },
      ]);

      const items = await service.getSeriesBooks(2, makeUser());

      expect(recRepo.findSeriesBooks.mock.calls[0]![4]).toEqual({ openBookId: 2, orderDate: '1928-07-01' });
      expect(items).toEqual([expect.objectContaining({ id: 3, issue })]);
    });

    it('uses findAccessibleLibraryIds instead of findAll', async () => {
      const { service, bookRepo, recRepo, libraryService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      recRepo.getSeriesIdentity.mockResolvedValue({ id: 99, name: 'Test Series', kind: 'books', orderDate: null });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findSeriesBooks.mockResolvedValue([]);

      await service.getSeriesBooks(1, makeUser());

      expect(libraryService.findAccessibleLibraryIds).toHaveBeenCalledWith(expect.objectContaining({ id: 12 }));
      expect(libraryService.findAll).not.toHaveBeenCalled();
    });
  });

  describe('getAuthorBooks', () => {
    it('throws NotFoundException when the book does not exist', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(null);

      await expect(service.getAuthorBooks(999, makeUser())).rejects.toThrow(NotFoundException);
    });

    it('verifies user access to the book library', async () => {
      const { service, bookRepo, libraryService, recRepo } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(21);
      recRepo.findAuthorBooks.mockResolvedValue([]);

      await service.getAuthorBooks(1, makeUser(true));

      expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: 12, isSuperuser: true }), 21);
    });

    it('returns books by the same author excluding the current book', async () => {
      const { service, bookRepo, recRepo, libraryService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findAuthorBooks.mockResolvedValue([
        {
          bookId: 10,
          title: 'Other Book A',
          coverAspectRatio: '2/3',
          updatedAt: null,
          coverSource: 'extracted',
          authorNames: ['Jane Austen'],
          isAudiobook: false,
        },
        { bookId: 20, title: 'Other Book B', coverAspectRatio: '1/1', updatedAt: null, coverSource: null, authorNames: [], isAudiobook: true },
      ]);

      const result = await service.getAuthorBooks(1, makeUser());

      expect(result).toEqual([
        {
          id: 10,
          title: 'Other Book A',
          coverAspectRatio: '2/3',
          updatedAt: null,
          hasCover: true,
          authors: ['Jane Austen'],
          isAudiobook: false,
          readStatus: null,
        },
        {
          id: 20,
          title: 'Other Book B',
          coverAspectRatio: '1/1',
          updatedAt: null,
          hasCover: false,
          authors: [],
          isAudiobook: true,
          readStatus: null,
        },
      ]);
      expect(recRepo.findAuthorBooks).toHaveBeenCalledWith(1, [5], EMPTY_CONTENT_FILTER_RULES, {
        userId: expect.any(Number),
        openBookId: 1,
        titleOrder: 'library',
      });
    });

    it("attaches the requesting user's read status to each book", async () => {
      const { service, bookRepo, recRepo, libraryService, userBookStatusService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findAuthorBooks.mockResolvedValue([
        { bookId: 10, title: 'Read One', coverAspectRatio: '2/3', updatedAt: null, coverSource: null, authorNames: [], isAudiobook: false },
        { bookId: 20, title: 'Untracked', coverAspectRatio: '2/3', updatedAt: null, coverSource: null, authorNames: [], isAudiobook: false },
      ]);
      const status = { status: 'reading', source: 'auto', startedAt: null, finishedAt: null, updatedAt: '2026-01-01T00:00:00.000Z' };
      userBookStatusService.findByBookIds.mockResolvedValue(new Map([[10, status]]));

      const result = await service.getAuthorBooks(1, makeUser());

      expect(userBookStatusService.findByBookIds).toHaveBeenCalledWith(12, [10, 20]);
      expect(result[0].readStatus).toEqual(status);
      expect(result[1].readStatus).toBeNull();
    });

    it("replaces the library's shape with each book's cover face", async () => {
      const { service, bookRepo, recRepo, libraryService, coverStore } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findAuthorBooks.mockResolvedValue([
        { bookId: 10, title: 'Audio First', coverAspectRatio: '2/3', updatedAt: null, coverSource: 'extracted', authorNames: [], isAudiobook: true },
        { bookId: 20, title: 'No Face', coverAspectRatio: '2/3', updatedAt: null, coverSource: null, authorNames: [], isAudiobook: false },
      ]);
      coverStore.facesFor.mockResolvedValue(new Map([[10, { coverAspectRatio: '1/1', coverVersion: 'audio:a:b' }]]));

      const result = await service.getAuthorBooks(1, makeUser());

      expect(coverStore.facesFor).toHaveBeenCalledWith([10, 20]);
      expect(result[0]).toMatchObject({ coverAspectRatio: '1/1', coverVersion: 'audio:a:b' });
      expect(result[1].coverAspectRatio).toBe('2/3');
      expect(result[1].coverVersion).toBeUndefined();
    });

    it('returns empty array when author has no other books', async () => {
      const { service, bookRepo, recRepo, libraryService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findAuthorBooks.mockResolvedValue([]);

      const result = await service.getAuthorBooks(1, makeUser());

      expect(result).toEqual([]);
    });

    it('uses findAccessibleLibraryIds instead of findAll', async () => {
      const { service, bookRepo, recRepo, libraryService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findAuthorBooks.mockResolvedValue([]);

      await service.getAuthorBooks(1, makeUser());

      expect(libraryService.findAccessibleLibraryIds).toHaveBeenCalledWith(expect.objectContaining({ id: 12 }));
      expect(libraryService.findAll).not.toHaveBeenCalled();
    });
  });

  describe('content filter enforcement', () => {
    it('passes contentFilters to findAnnCandidates for non-superuser', async () => {
      const { service, recRepo, bookRepo, libraryService } = makeService();
      const filters = { includeTagIds: [10], excludeTagIds: [], includeGenreIds: [], excludeGenreIds: [] };
      const user: RequestUser = { ...makeUser(false), contentFilters: filters };

      bookRepo.findLibraryIdByBookId.mockResolvedValue(3);
      recRepo.getTargetBookData.mockResolvedValue({
        embedding: [0.5],
        seriesId: null,
        seriesName: null,
        rating: null,
        authorNames: [],
        genreTagNames: [],
      });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([7]);
      recRepo.findAnnCandidates.mockResolvedValue([]);

      await service.getRecommendations(1, user);

      expect(recRepo.findAnnCandidates).toHaveBeenCalledWith([0.5], 1, [7], filters);
    });

    it('passes undefined to findAnnCandidates for superuser (bypasses filters)', async () => {
      const { service, recRepo, bookRepo, libraryService } = makeService();
      const filters = { includeTagIds: [10], excludeTagIds: [], includeGenreIds: [], excludeGenreIds: [] };
      const user: RequestUser = { ...makeUser(true), contentFilters: filters };

      bookRepo.findLibraryIdByBookId.mockResolvedValue(3);
      recRepo.getTargetBookData.mockResolvedValue({
        embedding: [0.5],
        seriesId: null,
        seriesName: null,
        rating: null,
        authorNames: [],
        genreTagNames: [],
      });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([7]);
      recRepo.findAnnCandidates.mockResolvedValue([]);

      await service.getRecommendations(1, user);

      expect(recRepo.findAnnCandidates).toHaveBeenCalledWith([0.5], 1, [7], undefined);
    });

    it('passes contentFilters to findSeriesBooks for non-superuser', async () => {
      const { service, recRepo, bookRepo, libraryService } = makeService();
      const filters = { includeTagIds: [], excludeTagIds: [5], includeGenreIds: [], excludeGenreIds: [] };
      const user: RequestUser = { ...makeUser(false), contentFilters: filters };

      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      recRepo.getSeriesIdentity.mockResolvedValue({ id: 17, name: 'Wheel of Time', kind: 'books', orderDate: null });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findSeriesBooks.mockResolvedValue([]);

      await service.getSeriesBooks(1, user);

      expect(recRepo.findSeriesBooks).toHaveBeenCalledWith(17, [5], filters, { userId: user.id, openBookId: 1, titleOrder: 'library' }, undefined);
    });

    it('passes undefined to findSeriesBooks for superuser', async () => {
      const { service, recRepo, bookRepo, libraryService } = makeService();
      const filters = { includeTagIds: [], excludeTagIds: [5], includeGenreIds: [], excludeGenreIds: [] };
      const user: RequestUser = { ...makeUser(true), contentFilters: filters };

      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      recRepo.getSeriesIdentity.mockResolvedValue({ id: 17, name: 'Wheel of Time', kind: 'books', orderDate: null });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findSeriesBooks.mockResolvedValue([]);

      await service.getSeriesBooks(1, user);

      expect(recRepo.findSeriesBooks).toHaveBeenCalledWith(17, [5], undefined, { userId: user.id, openBookId: 1, titleOrder: 'library' }, undefined);
    });

    it('passes contentFilters to findAuthorBooks for non-superuser', async () => {
      const { service, recRepo, bookRepo, libraryService } = makeService();
      const filters = { includeTagIds: [], excludeTagIds: [], includeGenreIds: [3], excludeGenreIds: [] };
      const user: RequestUser = { ...makeUser(false), contentFilters: filters };

      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findAuthorBooks.mockResolvedValue([]);

      await service.getAuthorBooks(1, user);

      expect(recRepo.findAuthorBooks).toHaveBeenCalledWith(1, [5], filters, { userId: user.id, openBookId: 1, titleOrder: 'library' });
    });

    it('passes undefined to findAuthorBooks for superuser', async () => {
      const { service, recRepo, bookRepo, libraryService } = makeService();
      const filters = { includeTagIds: [], excludeTagIds: [], includeGenreIds: [3], excludeGenreIds: [] };
      const user: RequestUser = { ...makeUser(true), contentFilters: filters };

      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      recRepo.findAuthorBooks.mockResolvedValue([]);

      await service.getAuthorBooks(1, user);

      expect(recRepo.findAuthorBooks).toHaveBeenCalledWith(1, [5], undefined, { userId: user.id, openBookId: 1, titleOrder: 'library' });
    });
  });
});
