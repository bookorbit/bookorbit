import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ALL_ENTITY_TYPES, Permission, type EntityType, type NameId } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { buildNameIndex } from './name-index';
import { checkNameIds, NamesService, type ListNamesParams } from './names.service';
import type { NameRecord } from './names.repository';

function record(id: NameId, name: string, bookCount = 1, extra: Partial<NameRecord> = {}): NameRecord {
  return { id, name, fold: name.toLowerCase(), bookCount, sortName: null, hasPhoto: false, group: '', ...extra };
}

function makeUser(overrides: Partial<RequestUser> = {}): RequestUser {
  return { id: 7, isSuperuser: false, permissions: [Permission.LibraryEditMetadata], contentFilters: { rules: 'own' }, ...overrides } as never;
}

const AUTHORS = [
  record(1, 'Ann Leckie', 3, { sortName: 'Leckie, Ann' }),
  record(2, 'Brandon Sanderson', 9),
  record(3, 'Brandon Sandersonn', 1, { sortName: 'Sandersonn, Brandon' }),
  record(4, 'N.K. Jemisin', 5),
];

function makeService(records: NameRecord[] = AUTHORS) {
  const names = {
    fold: vi.fn((text: string) => Promise.resolve(text.toLowerCase())),
    countNames: vi.fn((kind: EntityType) => Promise.resolve(ALL_ENTITY_TYPES.indexOf(kind))),
    findKeptApart: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
    findBooks: vi.fn().mockResolvedValue([]),
  };
  const pairs = {
    insertDismissedPair: vi.fn(),
    insertInlineDismissedPair: vi.fn(),
    deleteDismissedPair: vi.fn(),
    deleteInlineDismissedPair: vi.fn(),
  };
  const index = {
    get: vi.fn((kind: EntityType) => buildNameIndex(kind, records, new Set(), () => Promise.resolve([]))),
    forget: vi.fn(),
  };
  const rules = { count: vi.fn().mockResolvedValue(12), countBlocked: vi.fn().mockResolvedValue(3) };
  const libraries = { findAccessibleLibraryIds: vi.fn().mockResolvedValue([4, 5]) };
  const covers = { versionsFor: vi.fn().mockResolvedValue(new Map()) };
  const preferences = { getTitleOrderMode: vi.fn().mockResolvedValue('natural') };
  const service = new NamesService(
    names as never,
    pairs as never,
    index as never,
    rules as never,
    libraries as never,
    covers as never,
    preferences as never,
  );
  return { service, names, pairs, index, rules, libraries, covers };
}

const page = (overrides: Partial<ListNamesParams> = {}): ListNamesParams => ({
  filter: 'all',
  sort: 'name',
  order: 'asc',
  page: 1,
  pageSize: 50,
  ...overrides,
});

describe('NamesService', () => {
  describe('scope', () => {
    it('limits a user to their libraries and content filter', async () => {
      const { service, libraries } = makeService();
      const user = makeUser();

      await expect(service.scopeFor(user)).resolves.toEqual({ libraryIds: [4, 5], titleOrder: 'natural', contentFilters: user.contentFilters });
      expect(libraries.findAccessibleLibraryIds).toHaveBeenCalledWith(user);
    });

    it('applies no content filter to a superuser', async () => {
      const { service } = makeService();

      await expect(service.scopeFor(makeUser({ isSuperuser: true }))).resolves.toHaveProperty('contentFilters', undefined);
    });

    it('asks for the reader title order only where it sorts anything', async () => {
      const { service, index } = makeService();
      const user = makeUser();

      await service.indexFor('tag', user);
      await service.indexFor('series', user);

      expect(index.get.mock.calls[0]).toEqual(['tag', { libraryIds: [4, 5], contentFilters: user.contentFilters }]);
      expect(index.get.mock.calls[1]).toEqual(['series', { libraryIds: [4, 5], contentFilters: user.contentFilters, titleOrder: 'natural' }]);
    });
  });

  describe('summary', () => {
    it('counts every kind and hides what the user may not manage', async () => {
      const { service, rules } = makeService();

      const summary = await service.summary(makeUser());

      expect(Object.keys(summary.kinds).sort()).toEqual([...ALL_ENTITY_TYPES].sort());
      expect(summary.kinds.genre).toBe(ALL_ENTITY_TYPES.indexOf('genre'));
      expect(summary).toMatchObject({ merges: null, blockedGenres: null, keptApart: 0 });
      expect(rules.count).not.toHaveBeenCalled();
      expect(rules.countBlocked).not.toHaveBeenCalled();
    });

    it.each([
      ['managing libraries', [Permission.ManageLibraries], { merges: 12, blockedGenres: null }],
      ['managing metadata settings', [Permission.ManageMetadataConfig], { merges: null, blockedGenres: 3 }],
    ])('shows what %s allows', async (_label, permissions, expected) => {
      const { service } = makeService();

      await expect(service.summary(makeUser({ permissions }))).resolves.toMatchObject(expected);
    });

    it('shows everything to a superuser', async () => {
      const { service } = makeService();

      await expect(service.summary(makeUser({ isSuperuser: true, permissions: [] }))).resolves.toMatchObject({ merges: 12, blockedGenres: 3 });
    });
  });

  describe('list', () => {
    const ids = async (params: Partial<ListNamesParams>) =>
      (await makeService().service.list('author', makeUser(), page(params))).items.map((item) => item.id);

    it.each([
      ['by name', { sort: 'name', order: 'asc' }, [1, 2, 3, 4]],
      ['by name backwards', { sort: 'name', order: 'desc' }, [4, 3, 2, 1]],
      ['by books', { sort: 'bookCount', order: 'desc' }, [2, 4, 1, 3]],
      ['by sort name, those without one last', { sort: 'sortName', order: 'asc' }, [1, 3, 2, 4]],
      ['by sort name backwards, those without one still last', { sort: 'sortName', order: 'desc' }, [3, 1, 2, 4]],
    ] as const)('orders %s', async (_label, params, expected) => {
      await expect(ids(params)).resolves.toEqual(expected);
    });

    it('answers a page past the end with the last page', async () => {
      const { service } = makeService();

      const result = await service.list('author', makeUser(), page({ page: 9, pageSize: 3 }));

      expect(result).toMatchObject({ total: 4, page: 2, pageSize: 3 });
      expect(result.items.map((item) => item.id)).toEqual([4]);
    });

    it('filters and searches, with counts for what the search matches', async () => {
      const { service, names } = makeService();

      const result = await service.list('author', makeUser(), page({ filter: 'similar', search: '  Brandon ' }));

      expect(names.fold).toHaveBeenCalledWith('Brandon');
      expect(result.items.map((item) => item.id)).toEqual([2, 3]);
      expect(result.counts).toMatchObject({ all: 2, similar: 1 });
    });
  });

  it('caps the groups of one answer and still says how many there are', async () => {
    const records = Array.from({ length: 201 }, (_, index) => [
      record(index * 2 + 1, `writer${index}`),
      record(index * 2 + 2, `Writer${index}`),
    ]).flat();
    const { service } = makeService(records);

    const result = await service.sameNames('publisher', makeUser(), undefined);

    expect(result.groups).toHaveLength(200);
    expect(result.total).toBe(201);
  });

  it('pages the look-alikes and answers a page past the end with the last one', async () => {
    const { service } = makeService();

    const result = await service.lookAlikes('author', makeUser(), undefined, 5, 10);

    expect(result).toMatchObject({ total: 1, page: 1, pageSize: 10 });
    expect(result.pairs[0]).toMatchObject({ name: { id: 2 }, other: { id: 3 } });
  });

  describe('detail', () => {
    it('gives the books within the scope, the similar names and a sort name to start from', async () => {
      const { service, names, covers } = makeService();
      names.findBooks.mockResolvedValue([{ id: 30, title: 'Elantris', detail: null }]);
      covers.versionsFor.mockResolvedValue(new Map([[30, 'v2']]));
      const user = makeUser();

      const detail = await service.detail('author', user, '2');

      expect(names.findBooks).toHaveBeenCalledWith('author', 2, expect.objectContaining({ libraryIds: [4, 5] }), 20);
      expect(detail).toMatchObject({
        id: 2,
        similar: [{ id: 3, name: 'Brandon Sandersonn', bookCount: 1, state: 'similar' }],
        books: [{ id: 30, title: 'Elantris', detail: null, coverVersion: 'v2' }],
        suggestedSortName: 'Sanderson, Brandon',
      });
    });

    it('lists the same-named entries without the name itself, and suggests no second sort name', async () => {
      const { service } = makeService([record(1, 'Ann Leckie', 2, { sortName: 'Leckie, Ann' }), record(2, 'ann leckie')]);

      const detail = await service.detail('author', makeUser(), '1');

      expect(detail.similar).toEqual([{ id: 2, name: 'ann leckie', bookCount: 1, state: 'same' }]);
      expect(detail.suggestedSortName).toBeNull();
    });

    it.each(['99', 'nonsense'])('does not find "%s", which is not a name the user can see', async (id) => {
      const { service, names } = makeService();

      await expect(service.detail('author', makeUser(), id)).rejects.toBeInstanceOf(NotFoundException);
      expect(names.findBooks).not.toHaveBeenCalled();
    });
  });

  describe('keeping apart', () => {
    it('remembers who told the pairs apart and compares again', async () => {
      const { service, pairs, index } = makeService();

      await service.keepApart('author', makeUser(), [{ a: 2, b: 3 }]);

      expect(pairs.insertDismissedPair).toHaveBeenCalledExactlyOnceWith('author', 2, 3, undefined, 7);
      expect(index.forget).toHaveBeenCalledWith('author');
    });

    it('stores values by their text', async () => {
      const { service, pairs } = makeService([record('Tor', 'Tor'), record('Orbit', 'Orbit')]);

      await service.keepApart('publisher', makeUser(), [{ a: 'Tor', b: 'Orbit' }]);

      expect(pairs.insertInlineDismissedPair).toHaveBeenCalledExactlyOnceWith('publisher', 'Tor', 'Orbit', undefined, 7);
      expect(pairs.insertDismissedPair).not.toHaveBeenCalled();
    });

    it.each([
      ['a name the user cannot see', { a: 2, b: 99 }],
      ['a name and itself', { a: 2, b: 2 }],
    ])('stores nothing at all when one pair names %s', async (_label, bad) => {
      const { service, pairs } = makeService();

      await expect(service.keepApart('author', makeUser(), [{ a: 2, b: 3 }, bad])).rejects.toBeInstanceOf(NotFoundException);

      expect(pairs.insertDismissedPair).not.toHaveBeenCalled();
    });

    it('matches two names again', async () => {
      const { service, pairs, index } = makeService();

      await service.matchAgain('author', makeUser(), 2, 3);

      expect(pairs.deleteDismissedPair).toHaveBeenCalledExactlyOnceWith('author', 2, 3);
      expect(index.forget).toHaveBeenCalledWith('author');
    });

    it('matches two values again by their text', async () => {
      const { service, pairs } = makeService([record('en', 'en'), record('eng', 'eng')]);

      await service.matchAgain('language', makeUser(), 'en', 'eng');

      expect(pairs.deleteInlineDismissedPair).toHaveBeenCalledExactlyOnceWith('language', 'en', 'eng');
      expect(pairs.deleteDismissedPair).not.toHaveBeenCalled();
    });

    it.each([
      [2, 99],
      [99, 2],
    ])('does not match %i with %i again when the user cannot see both', async (a, b) => {
      const { service, pairs, index } = makeService();

      await expect(service.matchAgain('author', makeUser(), a, b)).rejects.toBeInstanceOf(NotFoundException);

      expect(pairs.deleteDismissedPair).not.toHaveBeenCalled();
      expect(index.forget).not.toHaveBeenCalled();
    });

    it.each([
      ['the last page when the one asked for is past it', 12, 5, { page: 2, total: 12, ids: [11, 12] }],
      ['the first page when nothing is kept apart', 0, 3, { page: 1, total: 0, ids: [] }],
    ])('answers with %s', async (_label, stored, wanted, expected) => {
      const { service, names } = makeService();
      const rows = Array.from({ length: stored }, (_, position) => ({
        kind: 'author',
        idA: String(position + 1),
        idB: String(position + 101),
        nameA: 'A',
        nameB: 'B',
        since: '2026-01-02T00:00:00.000Z',
      }));
      // Like the query: the total comes with the rows, so a page past the end has none.
      names.findKeptApart.mockImplementation((_scope, _search, limit: number, offset: number) => {
        const page = rows.slice(offset, offset + limit);
        return Promise.resolve({ rows: page, total: page.length > 0 ? rows.length : 0 });
      });

      const result = await service.listKeptApart(makeUser(), undefined, wanted, 10);

      expect({ page: result.page, total: result.total, ids: result.items.map((item) => item.idA) }).toEqual(expected);
    });

    it('lists them with ids of the sort each kind uses', async () => {
      const { service, names } = makeService();
      names.findKeptApart.mockResolvedValue({
        rows: [
          { kind: 'author', idA: '2', idB: '3', nameA: 'A', nameB: 'B', since: '2026-01-02T00:00:00.000Z' },
          { kind: 'publisher', idA: 'Tor', idB: 'Orbit', nameA: 'Tor', nameB: 'Orbit', since: new Date('2026-01-01T00:00:00.000Z') },
        ],
        total: 12,
      });
      const user = makeUser();

      const result = await service.listKeptApart(user, ' To ', 2, 10);

      expect(names.findKeptApart).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [4, 5] }), 'to', 10, 10);
      expect(result).toMatchObject({ total: 12, page: 2, pageSize: 10 });
      expect(result.items.map((item) => [item.idA, item.idB, item.since])).toEqual([
        [2, 3, '2026-01-02T00:00:00.000Z'],
        ['Tor', 'Orbit', '2026-01-01T00:00:00.000Z'],
      ]);
    });
  });

  it.each(['series', 'publisher', 'language'] as const)('says a %s cannot be split', (kind) => {
    expect(() => makeService().service.assertSplittable(kind)).toThrow(BadRequestException);
  });

  it.each(['author', 'narrator', 'genre', 'tag'] as const)('allows splitting a %s', (kind) => {
    expect(() => makeService().service.assertSplittable(kind)).not.toThrow();
  });
});

describe('checkNameIds', () => {
  it('drops repeats', () => {
    expect(checkNameIds('author', [1, 1, 2])).toEqual([1, 2]);
    expect(checkNameIds('publisher', ['Tor', 'Tor'])).toEqual(['Tor']);
  });

  it.each([
    ['author', ['1']],
    ['series', [1, '2']],
    ['language', [1]],
  ] as const)('refuses ids of the wrong sort for a %s', (kind, ids) => {
    expect(() => checkNameIds(kind, ids)).toThrow(BadRequestException);
  });
});
