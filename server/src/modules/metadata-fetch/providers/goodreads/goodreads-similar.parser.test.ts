import { MetadataProviderKey } from '@bookorbit/types';
import { parseGoodreadsSimilarPage } from './goodreads-similar.parser';

function book(bookId: number, workId: number, fields: Record<string, unknown> = {}) {
  return {
    book: {
      bookId: String(bookId),
      workId: String(workId),
      title: `Title ${bookId} (Series, #1)`,
      bookTitleBare: `Title ${bookId}`,
      author: { name: `Author ${bookId}` },
      imageUrl: `https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1601959039i/${bookId}._SY180_.jpg`,
      avgRating: 4.25,
      ratingsCount: 1200,
      description: { truncatedHtml: '<b>Bold</b> &amp; plain…' },
      ...fields,
    },
  };
}

function list(books: unknown[]) {
  const props = JSON.stringify({ similarBooks: books }).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  return `<div data-react-class="ReactComponents.SimilarBooksList" data-react-props="${props}"></div>`;
}

describe('parseGoodreadsSimilarPage', () => {
  it('reads every list after the source work, once per work', () => {
    const html = [
      list([book(1, 100)]),
      list([book(2, 200), book(3, 100), book(4, 200, { bookTitleBare: 'Other edition' })]),
      '<div data-react-class="ReactComponents.ResponsivePageAdContainer" data-react-props="{}"></div>',
      list([book(5, 500, { author: {} }), book(6, 600, { avgRating: 9, ratingsCount: -1, description: null, imageUrl: 7 })]),
    ].join('');
    const page = parseGoodreadsSimilarPage(html, '100');
    expect(page?.malformed).toBe(1);
    expect(page?.candidates).toEqual([
      {
        provider: MetadataProviderKey.GOODREADS,
        providerId: '2',
        title: 'Title 2',
        authors: ['Author 2'],
        sourceUrl: 'https://www.goodreads.com/book/show/2',
        seriesName: 'Series',
        seriesIndex: '1',
        coverUrl: 'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1601959039i/2._SY180_.jpg',
        communityRating: 4.25,
        communityRatingCount: 1200,
        description: 'Bold & plain…',
      },
      {
        provider: MetadataProviderKey.GOODREADS,
        providerId: '6',
        title: 'Title 6',
        authors: ['Author 6'],
        sourceUrl: 'https://www.goodreads.com/book/show/6',
        seriesName: 'Series',
        seriesIndex: '1',
      },
    ]);
  });

  it('reads the series Goodreads prints after the bare title, and nothing that only looks like one', () => {
    const titled = (title: string, bookTitleBare: string) => book(2, 200, { title, bookTitleBare });
    const read = (entry: ReturnType<typeof book>) => {
      const [candidate] = parseGoodreadsSimilarPage(list([entry]), '1')!.candidates;
      return { seriesName: candidate.seriesName, seriesIndex: candidate.seriesIndex };
    };
    expect(read(titled('The Way of Kings (The Stormlight Archive, #1)', 'The Way of Kings'))).toEqual({
      seriesName: 'The Stormlight Archive',
      seriesIndex: '1',
    });
    expect(read(titled('Tales (Collected, #2.5)', 'Tales'))).toEqual({ seriesName: 'Collected', seriesIndex: '2.5' });
    expect(read(titled('Dune (Special Edition)', 'Dune'))).toEqual({ seriesName: undefined, seriesIndex: undefined });
    expect(read(titled('Other (Series, #1)', 'Dune'))).toEqual({ seriesName: undefined, seriesIndex: undefined });
  });

  it('keeps at most 25 books', () => {
    const html = list(Array.from({ length: 30 }, (_, index) => book(index + 1, index + 1000)));
    expect(parseGoodreadsSimilarPage(html, '1')?.candidates).toHaveLength(25);
  });

  it('tells a changed page apart from an empty list', () => {
    expect(parseGoodreadsSimilarPage('<html><h1>Readers who enjoyed</h1></html>', '1')).toBeNull();
    expect(parseGoodreadsSimilarPage('<div data-react-class="ReactComponents.SimilarBooksList" data-react-props="{broken"></div>', '1')).toBeNull();
    expect(parseGoodreadsSimilarPage(list([book(1, 1)]), '1')).toEqual({ candidates: [], malformed: 0 });
  });
});
