import { demoCacheControl } from './public-demo';

describe('demoCacheControl', () => {
  it('keeps API data out of every cache and images in the browser for one visit at most', () => {
    expect(demoCacheControl('/api/v1/libraries')).toBe('private, no-store');
    expect(demoCacheControl('/api/v1/books/:id/cover')).toBe('private, max-age=7200');
    expect(demoCacheControl('/api/v1/authors/:id/image')).toBe('private, max-age=7200');
    expect(demoCacheControl('/assets/index.js')).toBeUndefined();
    expect(demoCacheControl(undefined)).toBeUndefined();
  });
});
