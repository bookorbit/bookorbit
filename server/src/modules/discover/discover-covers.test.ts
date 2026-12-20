import { coverPath, coverSourceUrl } from './discover-covers';

describe('discovery covers', () => {
  it('turns each site image into a token and back to that site only', () => {
    const audible = coverPath('audible', 'https://m.media-amazon.com/images/I/51MPd+vtujL._SL500_.jpg');
    const goodreads = coverPath('goodreads', 'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1565909496i/35959740._SY75_.jpg');
    expect(audible).toBe('/api/v1/discover/covers/audible/51MPd%2BvtujL');
    expect(goodreads).toBe('/api/v1/discover/covers/goodreads/1565909496i-35959740');
    expect(coverSourceUrl('audible', '51MPd+vtujL')).toBe('https://m.media-amazon.com/images/I/51MPd+vtujL._SL500_.jpg');
    expect(coverSourceUrl('goodreads', '1565909496i-35959740')).toBe(
      'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1565909496i/35959740._SY475_.jpg',
    );
  });

  it('rejects other hosts, paths and tokens', () => {
    expect(coverPath('audible', 'https://example.org/images/I/51MPd.jpg')).toBeNull();
    expect(coverPath('goodreads', 'https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/nophoto/book/111x148._SX50_.png')).toBeNull();
    expect(coverPath('goodreads', 'https://m.media-amazon.com/images/I/51MPd._SL500_.jpg')).toBeNull();
    expect(coverPath('audible', undefined)).toBeNull();
    expect(coverSourceUrl('goodreads', '51MPd+vtujL')).toBeNull();
    expect(coverSourceUrl('audible', '../secret')).toBeNull();
    expect(coverSourceUrl('goodreads', '1565909496i-35959740/../x')).toBeNull();
  });
});
