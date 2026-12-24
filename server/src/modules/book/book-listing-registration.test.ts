import { BOOK_LISTING_KINDS, type BookListingRef } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { CollectionModule } from '../collection/collection.module';
import { SmartScopeModule } from '../smart-scope/smart-scope.module';
import { StatisticsModule } from '../statistics/statistics.module';
import { TaxonomyModule } from '../taxonomy/taxonomy.module';
import { BookListingRegistry } from './book-listing.registry';

const user = { id: 7 } as RequestUser;
const query = { sort: [] };

describe('book listing registration', () => {
  it('registers every listing kind with the service behind its page', async () => {
    const registry = new BookListingRegistry();
    const resolveListing = {
      smartScope: vi.fn().mockResolvedValue(null),
      collection: vi.fn().mockResolvedValue(null),
      taxonomy: vi.fn().mockResolvedValue(null),
      statistics: vi.fn().mockResolvedValue(null),
    };
    new SmartScopeModule(registry, { resolveListing: resolveListing.smartScope } as never).onModuleInit();
    new CollectionModule(registry, { resolveListing: resolveListing.collection } as never).onModuleInit();
    new TaxonomyModule(registry, { resolveListing: resolveListing.taxonomy } as never).onModuleInit();
    new StatisticsModule(registry, { resolveListing: resolveListing.statistics } as never).onModuleInit();

    const refs: { [K in BookListingRef['kind']]: Extract<BookListingRef, { kind: K }> } = {
      smartScope: { kind: 'smartScope', id: 1 },
      collection: { kind: 'collection', id: 2 },
      genre: { kind: 'genre', id: 3, libraryId: 30 },
      tag: { kind: 'tag', id: 4 },
      statistics: { kind: 'statistics', lens: 'year:unknown', libraryIds: [5] },
    };
    for (const kind of BOOK_LISTING_KINDS) await registry.resolve(refs[kind], user, query);

    expect(resolveListing.smartScope).toHaveBeenCalledWith(1, user, query);
    expect(resolveListing.collection).toHaveBeenCalledWith(2, user, query);
    expect(resolveListing.taxonomy).toHaveBeenNthCalledWith(1, 'genre', 3, user, query, 30);
    expect(resolveListing.taxonomy).toHaveBeenNthCalledWith(2, 'tag', 4, user, query, undefined);
    expect(resolveListing.statistics).toHaveBeenCalledWith(user, refs.statistics, query);
  });
});
