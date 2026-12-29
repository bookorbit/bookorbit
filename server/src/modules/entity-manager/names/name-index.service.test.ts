import type { EntityType } from '@bookorbit/types';

import { BookChangesService } from '../../../common/book-changes/book-changes.service';
import { INDEX_REUSE_WHILE_CHANGING_MS, NameIndexService } from './name-index.service';

const MINUTE = 60_000;

function makeService() {
  const names = {
    listNames: vi.fn().mockImplementation((kind: EntityType) => {
      const value = kind === 'publisher' || kind === 'language';
      return Promise.resolve(
        ['Space', 'space'].map((name, position) => ({
          id: value ? name : position + 1,
          name,
          fold: name.toLowerCase(),
          bookCount: 1,
          sortName: null,
          hasPhoto: false,
          group: '',
        })),
      );
    }),
    findBookLinks: vi.fn().mockResolvedValue([]),
  };
  const pairs = {
    findDismissedPairs: vi.fn().mockResolvedValue([]),
    findInlineDismissedPairs: vi.fn().mockResolvedValue([]),
  };
  const bookChanges = new BookChangesService();
  const service = new NameIndexService(names as never, pairs as never, bookChanges);
  service.onModuleInit();
  return { service, names, pairs, bookChanges };
}

describe('NameIndexService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => vi.useRealTimers());

  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('compares a kind once for the same libraries, whatever their order', async () => {
    const { service, names } = makeService();

    const first = await service.get('tag', { libraryIds: [2, 1] });
    const second = await service.get('tag', { libraryIds: [1, 2] });

    expect(second).toBe(first);
    expect(names.listNames).toHaveBeenCalledTimes(1);
  });

  it('never shares an answer between different libraries or content filters', async () => {
    const { service, names } = makeService();

    await service.get('tag', { libraryIds: [1] });
    await service.get('tag', { libraryIds: [2] });
    await service.get('tag', { libraryIds: [1], contentFilters: [] as never });

    expect(names.listNames).toHaveBeenCalledTimes(3);
  });

  it('forgets one kind and keeps the others', async () => {
    const { service, names } = makeService();
    await service.get('tag', { libraryIds: [1] });
    await service.get('genre', { libraryIds: [1] });

    service.forget('tag');
    await service.get('tag', { libraryIds: [1] });
    await service.get('genre', { libraryIds: [1] });

    expect(names.listNames.mock.calls.map(([kind]) => kind)).toEqual(['tag', 'genre', 'tag']);
  });

  it('answers from the old comparison for a short while after books change, then compares again', async () => {
    const { service, names, bookChanges } = makeService();
    await service.get('tag', { libraryIds: [1] });
    bookChanges.notify({ bookIds: [5] });

    later(INDEX_REUSE_WHILE_CHANGING_MS - 1);
    await service.get('tag', { libraryIds: [1] });
    expect(names.listNames).toHaveBeenCalledTimes(1);

    later(1);
    await service.get('tag', { libraryIds: [1] });
    expect(names.listNames).toHaveBeenCalledTimes(2);
  });

  it('is not disturbed by one reader changing only their own view', async () => {
    const { service, names, bookChanges } = makeService();
    await service.get('tag', { libraryIds: [1] });
    bookChanges.notify({ userId: 3 });

    later(MINUTE);
    await service.get('tag', { libraryIds: [1] });

    expect(names.listNames).toHaveBeenCalledTimes(1);
  });

  it('stops listening for changes when the module goes away', async () => {
    const { service, names, bookChanges } = makeService();
    await service.get('tag', { libraryIds: [1] });
    service.onModuleDestroy();
    bookChanges.notify({ bookIds: [5] });

    later(MINUTE);
    await service.get('tag', { libraryIds: [1] });

    expect(names.listNames).toHaveBeenCalledTimes(1);
  });

  it('compares again after five minutes even when nothing was said to change', async () => {
    const { service, names } = makeService();
    await service.get('tag', { libraryIds: [1] });

    later(5 * MINUTE);
    await service.get('tag', { libraryIds: [1] });
    expect(names.listNames).toHaveBeenCalledTimes(1);

    later(1);
    await service.get('tag', { libraryIds: [1] });
    expect(names.listNames).toHaveBeenCalledTimes(2);
  });

  it('does not keep a comparison that failed', async () => {
    const { service, names } = makeService();
    names.listNames.mockRejectedValueOnce(new Error('database away'));

    await expect(service.get('tag', { libraryIds: [1] })).rejects.toThrow('database away');
    await expect(service.get('tag', { libraryIds: [1] })).resolves.toMatchObject({ kind: 'tag' });
  });

  it('keeps only the most recently used comparisons', async () => {
    const { service, names } = makeService();
    for (let library = 1; library <= 12; library++) await service.get('tag', { libraryIds: [library] });
    await service.get('tag', { libraryIds: [1] });
    await service.get('tag', { libraryIds: [13] });
    names.listNames.mockClear();

    await service.get('tag', { libraryIds: [1] });
    expect(names.listNames).not.toHaveBeenCalled();

    await service.get('tag', { libraryIds: [2] });
    expect(names.listNames).toHaveBeenCalledTimes(1);
  });

  it('honours pairs that were told apart, by id for stored names and by text for values', async () => {
    const { service, pairs } = makeService();
    pairs.findDismissedPairs.mockResolvedValue([{ entityIdA: 1, entityIdB: 2 }]);
    pairs.findInlineDismissedPairs.mockResolvedValue([{ valueA: 'Space', valueB: 'space' }]);

    const tags = await service.get('tag', { libraryIds: [1] });
    const publishers = await service.get('publisher', { libraryIds: [1] });

    expect(tags.sameGroups).toEqual([]);
    expect(publishers.sameGroups).toEqual([]);
    expect(pairs.findDismissedPairs).toHaveBeenCalledExactlyOnceWith('tag');
    expect(pairs.findInlineDismissedPairs).toHaveBeenCalledExactlyOnceWith('publisher');
  });
});
