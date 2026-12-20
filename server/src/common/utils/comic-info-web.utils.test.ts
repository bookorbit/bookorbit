import { identifyComicInfoLink, splitComicInfoWeb } from './comic-info-web.utils';

describe('comic-info-web utils', () => {
  it('splits Web on any whitespace', () => {
    expect(splitComicInfoWeb(' https://a.example/1\n https://b.example/2 ')).toEqual(['https://a.example/1', 'https://b.example/2']);
    expect(splitComicInfoWeb('')).toEqual([]);
    expect(splitComicInfoWeb(null)).toEqual([]);
  });

  it.each([
    ['https://www.goodreads.com/book/show/111', { key: 'goodreadsId', id: '111' }],
    ['https://www.amazon.com/dp/B00TEST123', { key: 'amazonId', id: 'B00TEST123' }],
    ['https://hardcover.app/books/bone', { key: 'hardcoverId', id: 'bone' }],
    ['https://books.google.com/books?id=abc', { key: 'googleBooksId', id: 'abc' }],
    ['https://openlibrary.org/works/OL1W', { key: 'openLibraryId', id: 'OL1W' }],
    ['https://www.kobo.com/us/en/ebook/bone', { key: 'koboId', id: 'bone' }],
    ['https://comicvine.gamespot.com/bone-39/4000-140529/', { key: 'comicvineId', id: '140529' }],
  ])('names the record behind %s', (link, expected) => {
    expect(identifyComicInfoLink(link)).toEqual(expected);
  });

  it.each([
    'https://metron.cloud/issue/1/',
    'https://www.goodreads.com/book/show/',
    'https://comicvine.gamespot.com/bone/4050-2345/',
    'https://comicvine.gamespot.com/bone/14000-777/',
  ])('names none for %s', (link) => {
    expect(identifyComicInfoLink(link)).toBeNull();
  });
});
