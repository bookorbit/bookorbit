import type { RequestUser } from '../../common/types/request-user';
import { StatisticsService } from './statistics.service';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

const libraryScopeStub = { visibleIdsOrAll: vi.fn((user: { isSuperuser: boolean }) => Promise.resolve(user.isSuperuser ? null : [1])) };

function makeUser(isSuperuser = false): RequestUser {
  return {
    id: 42,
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
  const repo = {
    metadataScoreDistribution: vi.fn(),
    genreDistribution: vi.fn(),
  };

  return {
    repo,
    service: new StatisticsService(repo as never, libraryScopeStub as never),
  };
}

describe('StatisticsService', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('fills metadata score bins from 0-100 and preserves percentile metrics', async () => {
    const { service, repo } = makeService();
    repo.metadataScoreDistribution.mockResolvedValue({
      bins: [
        { minScore: 0, count: 2 },
        { minScore: 20, count: 5 },
        { minScore: 90, count: 1 },
      ],
      unknownCount: 7,
      totalCount: 8,
      percentile25: 10,
      percentile50: 25,
      percentile75: 40,
      percentile90: 90,
    });

    const result = await service.getMetadataScoreDistribution(makeUser(), {});

    expect(result.bins).toHaveLength(10);
    expect(result.bins[0]).toEqual({ minScore: 0, maxScore: 9, count: 2 });
    expect(result.bins[1]).toEqual({ minScore: 10, maxScore: 19, count: 0 });
    expect(result.bins[2]).toEqual({ minScore: 20, maxScore: 29, count: 5 });
    expect(result.bins[9]).toEqual({ minScore: 90, maxScore: 100, count: 1 });
    expect(result.percentile90).toBe(90);
    expect(result.unknownCount).toBe(7);
  });

  it('keeps the genre distribution shape the apps read, at most 25 genres', async () => {
    const { service, repo } = makeService();
    repo.genreDistribution.mockResolvedValue({
      items: Array.from({ length: 30 }, (_, index) => ({ id: index + 1, genre: `Genre ${index + 1}`, count: 30 - index })),
      unknownCount: 3,
    });

    const result = await service.getGenreDistribution(makeUser(), {});

    expect(result.unknownCount).toBe(3);
    expect(result.items).toHaveLength(25);
    expect(result.items[0]).toEqual({ id: 1, genre: 'Genre 1', count: 30 });
  });

  it('reuses cached metadata score distribution for identical scope', async () => {
    const { service, repo } = makeService();
    repo.metadataScoreDistribution.mockResolvedValue({
      bins: [{ minScore: 0, count: 1 }],
      unknownCount: 0,
      totalCount: 1,
      percentile25: 0,
      percentile50: 0,
      percentile75: 0,
      percentile90: 0,
    });

    await service.getMetadataScoreDistribution(makeUser(), { libraryIds: [2, 1] });
    await service.getMetadataScoreDistribution(makeUser(), { libraryIds: [1, 2] });

    expect(repo.metadataScoreDistribution).toHaveBeenCalledTimes(1);
  });

  it('caches per user: two readers get independent entries', async () => {
    const { service, repo } = makeService();
    repo.genreDistribution
      .mockResolvedValueOnce({ items: [{ id: 1, genre: 'A', count: 10 }], unknownCount: 0 })
      .mockResolvedValueOnce({ items: [{ id: 2, genre: 'B', count: 20 }], unknownCount: 0 });
    const userA = makeUser();
    const userB = { ...makeUser(), id: 43 };

    const firstA = await service.getGenreDistribution(userA, {});
    const firstB = await service.getGenreDistribution(userB, {});
    const secondA = await service.getGenreDistribution(userA, {});

    expect(repo.genreDistribution).toHaveBeenCalledTimes(2);
    expect(firstA.items[0]?.genre).toBe('A');
    expect(firstB.items[0]?.genre).toBe('B');
    expect(secondA).toEqual(firstA);
  });
});
