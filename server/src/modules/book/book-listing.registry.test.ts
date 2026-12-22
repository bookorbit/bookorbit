import { sql } from 'drizzle-orm';

import type { RequestUser } from '../../common/types/request-user';
import { BookListingRegistry } from './book-listing.registry';

const user = { id: 7 } as RequestUser;
const query = { sort: [{ field: 'title' as const, dir: 'asc' as const }] };

describe('BookListingRegistry', () => {
  it('hands a listing to the resolver its kind was registered with', async () => {
    const registry = new BookListingRegistry();
    const resolved = { where: sql`genre`, sort: query.sort };
    const genre = vi.fn().mockResolvedValue(resolved);
    const tag = vi.fn();
    registry.register('genre', genre);
    registry.register('tag', tag);

    await expect(registry.resolve({ kind: 'genre', id: 3, libraryId: 2 }, user, query)).resolves.toBe(resolved);

    expect(genre).toHaveBeenCalledWith({ kind: 'genre', id: 3, libraryId: 2 }, user, query);
    expect(tag).not.toHaveBeenCalled();
  });

  it('fails on a kind nobody registered rather than answering without its books', async () => {
    await expect(new BookListingRegistry().resolve({ kind: 'collection', id: 1 }, user, query)).rejects.toThrow('collection is not registered');
  });

  it('refuses a second resolver for one kind', () => {
    const registry = new BookListingRegistry();
    registry.register('tag', vi.fn());

    expect(() => registry.register('tag', vi.fn())).toThrow('registered twice');
  });
});
