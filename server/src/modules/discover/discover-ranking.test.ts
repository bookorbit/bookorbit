import { DEFAULT_DISCOVERY_CONFIG, MetadataProviderKey, type MetadataCandidate } from '@bookorbit/types';
import { dashboardSeeds, rankSuggestions, selectSeeds, type Seed } from './discover-ranking';

const config = { ...DEFAULT_DISCOVERY_CONFIG, audible: { enabled: true, domain: 'audible.co.uk' as const }, goodreads: { enabled: true } };

function seed(bookId: number, fields: Partial<Seed> = {}): Seed {
  return {
    bookId,
    libraryId: 1,
    title: 'Book ' + bookId,
    author: 'Author ' + bookId,
    kind: 'library',
    asin: null,
    goodreadsId: null,
    groupId: null,
    series: null,
    language: null,
    ...fields,
  };
}
function candidate(title: string, id: string, fields: Partial<MetadataCandidate> = {}): MetadataCandidate {
  return { provider: MetadataProviderKey.AUDIBLE, providerId: id, title, authors: ['Sam Morgan'], ...fields };
}
function goodreads(title: string, id: string, fields: Partial<MetadataCandidate> = {}): MetadataCandidate {
  return candidate(title, id, { provider: MetadataProviderKey.GOODREADS, ...fields });
}
describe('discovery ranking', () => {
  it('interleaves six favorites and finishes before reaching for other books', () => {
    const favorites = Array.from({ length: 12 }, (_, i) => seed(i));
    const finished = Array.from({ length: 10 }, (_, i) => seed(i + 12));
    const selected = dashboardSeeds(favorites, finished, [seed(50)]);
    expect(selected.map((item) => item.bookId)).toEqual([0, 12, 1, 13, 2, 14, 3, 15, 4, 16, 5, 17]);
    expect(dashboardSeeds(favorites, [], [seed(50)]).every((item) => item.kind === 'favorite')).toBe(true);
  });

  it('says which library each reason comes from, and nothing for a book outside the library', () => {
    const answers = [
      { seed: seed(1, { libraryId: 4 }), source: 'audible' as const, candidates: [candidate('Found', 'B1')] },
      { seed: seed(0, { libraryId: null }), source: 'audible' as const, candidates: [candidate('Found', 'B1')] },
    ];
    expect(rankSuggestions(answers, new Set(), config)[0].reasons).toEqual([
      { bookId: 1, title: 'Book 1', kind: 'library', libraryId: 4 },
      { bookId: 0, title: 'Book 0', kind: 'library' },
    ]);
  });

  it('deduplicates linked editions, limiting repeated authors and series', () => {
    const books = [
      seed(1, { groupId: 1 }),
      seed(2, { groupId: 1 }),
      seed(3, { series: 'Series' }),
      seed(4, { series: 'Series' }),
      seed(5, { author: 'Author 1' }),
      seed(6, { author: 'Author 1' }),
    ];
    expect(selectSeeds([{ books, kind: 'library' }]).map((item) => item.bookId)).toEqual([1, 3, 5]);
  });

  it('gives each source one vote and keeps sequels and workbooks separate', () => {
    const one = candidate('Island: Book 1', 'B000000001');
    const two = candidate('Island: Book 2', 'B000000002');
    const workbook = candidate('Island: Workbook', 'B000000003');
    const results = rankSuggestions(
      [
        { seed: seed(1), source: 'audible', candidates: [one, two, workbook, { ...two, providerId: 'B000000004' }] },
        { seed: seed(2), source: 'audible', candidates: [two] },
      ],
      new Set(),
      config,
    );
    expect(results.map((item) => item.title)).toEqual([two.title, one.title, workbook.title]);
    expect(results[0].reasons).toHaveLength(2);
    expect(results[0].links).toEqual([{ source: 'audible', id: 'B000000002', url: 'https://www.audible.co.uk/pd/B000000002' }]);
  });

  it('blends both sites into one card that keeps Audible details and links to each', () => {
    const audio = candidate('Shared', 'B000000010', { coverUrl: 'https://m.media-amazon.com/images/I/51abc._SL500_.jpg', narrators: ['Alex'] });
    const text = goodreads('Shared', '4242', {
      coverUrl: 'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1601959039i/4242._SY180_.jpg',
      description: 'From Goodreads',
      communityRating: 4.1,
      communityRatingCount: 900,
    });
    const results = rankSuggestions(
      [
        { seed: seed(1), source: 'audible', candidates: [candidate('Audible only', 'B000000011'), audio] },
        { seed: seed(1), source: 'goodreads', candidates: [text] },
      ],
      new Set(),
      config,
    );
    expect(results[0]).toMatchObject({
      title: 'Shared',
      coverUrl: '/api/v1/discover/covers/audible/51abc',
      coverShape: 'square',
      narrators: ['Alex'],
      description: 'From Goodreads',
      rating: 4.1,
      ratingCount: 900,
      ratingSource: 'goodreads',
      links: [
        { source: 'audible', id: 'B000000010', url: 'https://www.audible.co.uk/pd/B000000010' },
        { source: 'goodreads', id: '4242', url: 'https://www.goodreads.com/book/show/4242' },
      ],
    });
    expect(results[0].reasons).toHaveLength(1);
    expect(results[0].score).toBeGreaterThan(results[1].score);
    expect(results[0].ratings).toBeUndefined();
  });

  it('shows the rating of the site whose cover it is and keeps every site rating', () => {
    const rated = { communityRating: 4.6, communityRatingCount: 2000 };
    const goodreadsRating = { communityRating: 4.1, communityRatingCount: 90000 };
    const rank = (audibleFields: Partial<MetadataCandidate>) =>
      rankSuggestions(
        [
          { seed: seed(1), source: 'audible', candidates: [candidate('Shared', 'B000000010', { ...rated, ...audibleFields })] },
          {
            seed: seed(1),
            source: 'goodreads',
            candidates: [
              goodreads('Shared', '4242', {
                ...goodreadsRating,
                coverUrl: 'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1601959039i/4242._SY180_.jpg',
              }),
            ],
          },
        ],
        new Set(),
        config,
      )[0];
    const both = [
      { source: 'audible', rating: 4.6, count: 2000 },
      { source: 'goodreads', rating: 4.1, count: 90000 },
    ];
    expect(rank({ coverUrl: 'https://m.media-amazon.com/images/I/51abc._SL500_.jpg' })).toMatchObject({
      coverShape: 'square',
      rating: 4.6,
      ratingCount: 2000,
      ratingSource: 'audible',
      ratings: both,
    });
    expect(rank({})).toMatchObject({ coverShape: 'portrait', rating: 4.1, ratingCount: 90000, ratingSource: 'goodreads', ratings: both });
  });

  it('counts a Goodreads title named for several seeds once and keeps ids apart per site', () => {
    const popular = goodreads('Everywhere', '7', {
      coverUrl: 'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1601959039i/7.jpg',
    });
    const agreed = candidate('Agreed', 'B000000020');
    const results = rankSuggestions(
      [
        { seed: seed(1), source: 'audible', candidates: [agreed, candidate('Owned here', '7')] },
        { seed: seed(2), source: 'audible', candidates: [agreed] },
        { seed: seed(1), source: 'goodreads', candidates: [popular, goodreads('Owned', '8')] },
        { seed: seed(2), source: 'goodreads', candidates: [popular] },
        { seed: seed(3), source: 'goodreads', candidates: [popular] },
      ],
      new Set(['goodreads:8']),
      config,
    );
    expect(results.map((item) => item.title)).toEqual(['Agreed', 'Everywhere', 'Owned here']);
    expect(results[1]).toMatchObject({ score: 1, coverShape: 'portrait', coverUrl: '/api/v1/discover/covers/goodreads/1601959039i-7' });
    expect(results[1].reasons).toHaveLength(3);
  });
});
