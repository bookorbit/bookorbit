import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { Permission, type EntityType, type NameId } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { NameChangesService, UNDO_LIFETIME_MS } from './name-changes.service';
import { buildNameIndex, NameView } from './name-index';
import type { NameUndo, NameUndoSnapshot } from './name-undo.repository';
import type { NameRecord } from './names.repository';

interface Stored {
  id: NameId;
  name: string;
  group?: string;
  books?: number[];
  /** Used in a library the user cannot edit. */
  elsewhere?: boolean;
  /** Named by an account's content filter. */
  filtered?: boolean;
}

const key = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();

function makeUser(overrides: Partial<RequestUser> = {}): RequestUser {
  return { id: 7, isSuperuser: false, permissions: [Permission.LibraryEditMetadata], ...overrides } as never;
}

function makeService(stored: Stored[] = []) {
  const byId = new Map(stored.map((entry) => [entry.id, entry]));
  const pick = (ids: readonly NameId[]) => ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const names = {
    findNamesById: vi.fn((_kind: EntityType, ids: readonly NameId[]) =>
      Promise.resolve(new Map(pick(ids).map((entry) => [entry.id, { id: entry.id, name: entry.name, group: entry.group ?? '' }]))),
    ),
    findByName: vi.fn((_kind: EntityType, name: string, group = '') =>
      Promise.resolve(
        stored.filter((entry) => key(entry.name) === key(name) && (entry.group ?? '') === group).map(({ id, name: n }) => ({ id, name: n })),
      ),
    ),
    findByNames: vi.fn((_kind: EntityType, wanted: readonly string[]) =>
      Promise.resolve(
        new Map(
          wanted.map((name) => [key(name), stored.filter((entry) => key(entry.name) === key(name)).map(({ id, name: n }) => ({ id, name: n }))]),
        ),
      ),
    ),
    findBookLinks: vi.fn((_kind: EntityType, ids: readonly NameId[]) =>
      Promise.resolve(pick(ids).flatMap((entry) => (entry.books ?? []).map((bookId) => ({ nameId: entry.id, bookId })))),
    ),
    findBooks: vi.fn().mockResolvedValue([]),
    findUsedOutside: vi.fn((_kind: EntityType, ids: readonly NameId[]) =>
      Promise.resolve(
        new Set(
          pick(ids)
            .filter((entry) => entry.elsewhere)
            .map((entry) => entry.id),
        ),
      ),
    ),
    findUsedInFilters: vi.fn((_kind: EntityType, ids: readonly NameId[]) =>
      Promise.resolve(
        new Set(
          pick(ids)
            .filter((entry) => entry.filtered)
            .map((entry) => entry.id),
        ),
      ),
    ),
    captureStored: vi.fn().mockResolvedValue({ target: {}, sources: [], relations: [] }),
    captureValues: vi.fn().mockResolvedValue([{ value: 'Tor Books', bookIds: [8] }]),
    readRow: vi.fn().mockResolvedValue({ name: 'after' }),
    deleteUnused: vi.fn((_kind: EntityType, ids: readonly NameId[]) => Promise.resolve([...ids])),
    transaction: vi.fn((run: (tx: unknown) => Promise<unknown>) => run('tx')),
    lockName: vi.fn().mockResolvedValue(true),
    restoreStored: vi.fn().mockResolvedValue([20]),
    restoreSeries: vi.fn().mockResolvedValue([30]),
    restoreValues: vi.fn().mockResolvedValue([8]),
    captureSplit: vi.fn((_kind: EntityType, id: number) => Promise.resolve({ source: { id }, relations: [], filters: [], apart: [] })),
    restoreSplit: vi.fn().mockResolvedValue({ bookIds: [40], removedIds: [100] }),
    isAnyBookOutside: vi.fn().mockResolvedValue(false),
  };
  const undos = {
    create: vi.fn().mockResolvedValue('undo-1'),
    take: vi.fn<(ids: string[], userId: number) => Promise<NameUndo[]>>().mockResolvedValue([]),
    takeExpired: vi.fn<(limit: number) => Promise<NameUndo[]>>().mockResolvedValue([]),
  };
  const pairs = { deletePairsOfNames: vi.fn() };
  const index = async (kind: EntityType) => {
    const records: NameRecord[] = stored.map((entry) => ({
      id: entry.id,
      name: entry.name,
      fold: key(entry.name),
      bookCount: entry.books?.length ?? 0,
      sortName: null,
      hasPhoto: false,
      group: entry.group ?? '',
    }));
    return buildNameIndex(kind, records, new Set(), () => Promise.resolve([]));
  };
  const reads = {
    scopeFor: vi.fn().mockResolvedValue({ libraryIds: [1, 2] }),
    indexFor: vi.fn((kind: EntityType) => index(kind)),
    viewFor: vi.fn(async (kind: EntityType, _user: RequestUser, search: string | undefined) => new NameView(await index(kind), search ?? '')),
    assertSplittable: vi.fn(),
  };
  const nameIndex = { forget: vi.fn() };
  const strategy = {
    merge: vi.fn().mockResolvedValue({ affectedBookIds: [11], imagePromoted: true }),
    rename: vi.fn().mockResolvedValue({ affectedBookIds: [12] }),
    split: vi.fn(({ newNames }: { newNames: string[] }) =>
      Promise.resolve({
        newEntities: newNames.map((name, position) => ({ id: Number(stored.find((entry) => entry.name === name)?.id ?? 100 + position), name })),
        affectedBookIds: [13],
      }),
    ),
    deleteMany: vi.fn((ids: NameId[]) => Promise.resolve(pick(ids).flatMap((entry) => entry.books ?? []))),
  };
  const entities = { getStrategy: vi.fn().mockReturnValue(strategy) };
  const duplicates = { invalidateCandidatesForEntities: vi.fn() };
  const rules = {
    remembersMerges: vi.fn().mockResolvedValue(true),
    remember: vi.fn().mockResolvedValue({ addedIds: [1], removed: [] }),
    restore: vi.fn(),
    block: vi.fn().mockResolvedValue(undefined),
  };
  const libraries = { findEditableLibraryIds: vi.fn().mockResolvedValue([1]) };
  const files = { countWritableFiles: vi.fn((ids: number[]) => Promise.resolve(ids.length)), scheduleWrite: vi.fn() };
  const scores = { calculateAndSaveMany: vi.fn() };
  const covers = { versionsFor: vi.fn().mockResolvedValue(new Map([[5, 'v1']])) };
  const authors = { updateAuthorById: vi.fn().mockResolvedValue({ id: 1 }) };
  const authorImages = { deleteAuthorDir: vi.fn() };
  const bookChanges = { notify: vi.fn() };
  const series = { renameRow: vi.fn().mockResolvedValue([14]), refreshBooks: vi.fn() };
  const service = new NameChangesService(
    names as never,
    undos as never,
    pairs as never,
    reads as never,
    nameIndex as never,
    entities as never,
    duplicates as never,
    rules as never,
    libraries as never,
    files as never,
    scores as never,
    covers as never,
    authors as never,
    authorImages as never,
    bookChanges as never,
    series as never,
  );
  return {
    service,
    names,
    undos,
    pairs,
    reads,
    nameIndex,
    strategy,
    entities,
    duplicates,
    rules,
    libraries,
    files,
    scores,
    covers,
    authors,
    authorImages,
    bookChanges,
    series,
  };
}

const AUTHORS: Stored[] = [
  { id: 1, name: 'Stephen King', books: [1, 2] },
  { id: 2, name: 'Steve King', books: [2, 3] },
  { id: 3, name: 'S. King', books: [4] },
  { id: 4, name: 'Peter Straub', books: [5] },
];

const errorCode = (code: string) => ({ response: { errorCode: code } });

/** May also manage libraries, which is what remembering a merge takes. */
const librarian = makeUser({ permissions: [Permission.LibraryEditMetadata, Permission.ManageLibraries] });

const undoOf = (kind: EntityType, snapshot: Partial<NameUndoSnapshot>): NameUndo => ({
  id: 'undo-1',
  kind,
  snapshot: { groups: [], rules: null, updateFiles: false, ...snapshot },
});

describe('NameChangesService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  describe('previewMerge', () => {
    it('counts the books that will carry the kept name and those that change', async () => {
      const { service } = makeService(AUTHORS);

      await expect(service.previewMerge('author', makeUser(), [{ ids: [1, 2, 3], keepId: 1 }])).resolves.toEqual({
        books: 4,
        booksChanged: 3,
        namesGone: 2,
        files: 3,
        existing: null,
      });
    });

    it('counts the kept books as changed when the kept name is renamed', async () => {
      const { service } = makeService(AUTHORS);

      await expect(service.previewMerge('author', makeUser(), [{ ids: [1, 2], keepId: 1, finalName: 'Richard Bachman' }])).resolves.toMatchObject({
        books: 3,
        booksChanged: 3,
      });
    });

    it('names the entry that already has a typed name, which then takes part and is kept', async () => {
      const { service } = makeService(AUTHORS);

      await expect(service.previewMerge('author', makeUser(), [{ ids: [2], keepId: 2, finalName: 'Stephen King' }])).resolves.toMatchObject({
        namesGone: 1,
        existing: { id: 1, name: 'Stephen King', bookCount: 2 },
      });
    });

    it('does not find a merge whose kept name is gone', async () => {
      const { service } = makeService(AUTHORS);

      await expect(service.previewMerge('author', makeUser(), [{ ids: [1, 99], keepId: 99 }])).rejects.toBeInstanceOf(NotFoundException);
    });

    it('never joins a magazine with a book series', async () => {
      const { service } = makeService([
        { id: 1, name: 'Analog', group: 'books' },
        { id: 2, name: 'Analog', group: 'magazines' },
      ]);

      await expect(service.previewMerge('series', makeUser(), [{ ids: [1, 2], keepId: 1 }])).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses ids of the wrong sort', async () => {
      const { service } = makeService(AUTHORS);

      await expect(service.previewMerge('author', makeUser(), [{ ids: ['1'], keepId: 1 }])).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('merge', () => {
    it('merges into the kept name, remembers it and keeps a way back for a day', async () => {
      const { service, strategy, rules, undos, scores, files, pairs, duplicates, nameIndex } = makeService(AUTHORS);
      const before = Date.now();

      const result = await service.merge('author', librarian, { groups: [{ ids: [1, 2], keepId: 1 }] });

      expect(strategy.merge).toHaveBeenCalledWith({ targetId: 1, sourceIds: [2], userId: 7, libraryIds: [1], keepImages: true });
      expect(result).toEqual({
        groups: 1,
        namesGone: 1,
        booksChanged: 1,
        kept: [{ id: 1, name: 'Stephen King' }],
        skipped: 0,
        undoId: 'undo-1',
      });
      expect(rules.remember).toHaveBeenCalledWith('author', [{ from: 'Steve King', to: ['Stephen King'] }], 7);
      const [kind, userId, snapshot, expiresAt] = undos.create.mock.calls[0]!;
      expect([kind, userId]).toEqual(['author', 7]);
      expect(snapshot).toMatchObject({ rules: { addedIds: [1] }, updateFiles: false, groups: [{ targetId: 1, imagePromoted: true }] });
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + UNDO_LIFETIME_MS);
      expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + UNDO_LIFETIME_MS);
      expect(scores.calculateAndSaveMany).toHaveBeenCalledWith([11]);
      expect(files.scheduleWrite).not.toHaveBeenCalled();
      expect(pairs.deletePairsOfNames).toHaveBeenCalledWith('author', [2]);
      expect(duplicates.invalidateCandidatesForEntities).toHaveBeenCalledWith('author', [2]);
      expect(nameIndex.forget).toHaveBeenCalledWith('author');
    });

    it('writes the files of the changed books when asked to', async () => {
      const { service, files } = makeService(AUTHORS);

      await service.merge('author', makeUser(), { groups: [{ ids: [1, 2], keepId: 1 }], updateFiles: true });

      expect(files.scheduleWrite.mock.calls).toEqual([[11, 'auto', 7]]);
    });

    it.each([
      ['the request says no', false, true],
      ['the setting is off', undefined, false],
    ])('remembers nothing when %s', async (_label, remember, setting) => {
      const { service, rules, undos } = makeService(AUTHORS);
      rules.remembersMerges.mockResolvedValue(setting);

      await service.merge('author', librarian, { groups: [{ ids: [1, 2], keepId: 1 }], remember });

      expect(rules.remember).not.toHaveBeenCalled();
      expect(undos.create.mock.calls[0]![2]).toMatchObject({ rules: null });
    });

    it.each([
      ['left to the setting', undefined],
      ['asked for', true],
    ])('merges without remembering for someone who cannot manage libraries, with it %s', async (_label, remember) => {
      const { service, rules, strategy, undos } = makeService(AUTHORS);

      const result = await service.merge('author', makeUser(), { groups: [{ ids: [1, 2], keepId: 1 }], remember });

      expect(result).toMatchObject({ groups: 1, undoId: 'undo-1' });
      expect(strategy.merge).toHaveBeenCalled();
      expect(rules.remember).not.toHaveBeenCalled();
      expect(undos.create.mock.calls[0]![2]).toMatchObject({ rules: null });
    });

    it.each([
      ['a superuser when the setting is on', makeUser({ isSuperuser: true, permissions: [] }), true, undefined],
      ['a librarian who asks while the setting is off', librarian, false, true],
    ])('remembers for %s', async (_label, user, setting, remember) => {
      const { service, rules } = makeService(AUTHORS);
      rules.remembersMerges.mockResolvedValue(setting);

      await service.merge('author', user, { groups: [{ ids: [1, 2], keepId: 1 }], remember });

      expect(rules.remember).toHaveBeenCalledTimes(1);
    });

    it('renames to a new name without recording a merge', async () => {
      const { service, strategy, rules, undos } = makeService(AUTHORS);

      const result = await service.rename('author', librarian, 4, '  Peter   F. Straub ', false);

      expect(strategy.rename).toHaveBeenCalledWith({ entityId: 4, newName: 'Peter F. Straub', userId: 7, libraryIds: [1] });
      expect(strategy.merge).not.toHaveBeenCalled();
      expect(result).toMatchObject({ groups: 0, namesGone: 0, booksChanged: 1, undoId: null, kept: [{ id: 4, name: 'Peter F. Straub' }] });
      expect(rules.remember).not.toHaveBeenCalled();
      expect(undos.create).not.toHaveBeenCalled();
    });

    it('turns a rename onto an existing name into a merge that can be undone', async () => {
      const { service, strategy, rules, undos } = makeService(AUTHORS);

      const result = await service.rename('author', librarian, 2, 'stephen king', false);

      expect(strategy.merge).toHaveBeenCalledWith(expect.objectContaining({ targetId: 1, sourceIds: [2] }));
      expect(strategy.rename).not.toHaveBeenCalled();
      expect(result).toMatchObject({ groups: 1, undoId: 'undo-1', kept: [{ id: 1, name: 'Stephen King' }] });
      expect(rules.remember).toHaveBeenCalledWith('author', [{ from: 'Steve King', to: ['Stephen King'] }], 7);
      expect(undos.create).toHaveBeenCalledTimes(1);
    });

    it('changes only the capitals of a name that nothing else has', async () => {
      const { service, strategy } = makeService(AUTHORS);

      await service.rename('author', makeUser(), 4, 'PETER STRAUB', false);

      expect(strategy.rename).toHaveBeenCalledWith(expect.objectContaining({ entityId: 4, newName: 'PETER STRAUB' }));
      expect(strategy.merge).not.toHaveBeenCalled();
    });

    it('merges and renames in one step, remembering both old names', async () => {
      const { service, strategy, rules } = makeService(AUTHORS);

      const result = await service.merge('author', librarian, { groups: [{ ids: [1, 2], keepId: 1, finalName: 'S. E. King' }] });

      expect(strategy.merge).toHaveBeenCalled();
      expect(strategy.rename).toHaveBeenCalledWith(expect.objectContaining({ entityId: 1, newName: 'S. E. King' }));
      expect(result).toMatchObject({ namesGone: 2, kept: [{ id: 1, name: 'S. E. King' }] });
      expect(rules.remember).toHaveBeenCalledWith(
        'author',
        [
          { from: 'Steve King', to: ['S. E. King'] },
          { from: 'Stephen King', to: ['S. E. King'] },
        ],
        7,
      );
    });

    it.each([
      ['takes the typed spelling when it is the better written one', 'thriller', 'Thriller', 'Thriller'],
      ['keeps the spelling in use when the typed one is worse', 'Thriller', 'thriller', 'Thriller'],
      ['keeps the spelling in use when both are written well', 'Science Fiction', 'Science fiction', 'Science Fiction'],
    ])('%s', async (_, existing, typed, kept) => {
      const { service, strategy } = makeService([
        { id: 1, name: existing },
        { id: 2, name: 'Something else' },
      ]);

      const result = await service.rename('genre', makeUser(), 2, typed, false);

      expect(strategy.merge).toHaveBeenCalledWith(expect.objectContaining({ targetId: 1, sourceIds: [2] }));
      expect(strategy.rename.mock.calls.map(([call]) => (call as { newName: string }).newName)).toEqual(kept === existing ? [] : [kept]);
      expect(result.kept).toEqual([{ id: 1, name: kept }]);
    });

    it('renames the series row itself, so the series keeps its page', async () => {
      const { service, series, strategy } = makeService([{ id: 5, name: 'Dark Tower', group: 'books' }]);

      await service.rename('series', makeUser(), 5, 'The Dark Tower', false);

      expect(series.renameRow).toHaveBeenCalledWith(5, 'The Dark Tower', [1]);
      expect(strategy.rename).not.toHaveBeenCalled();
    });

    it('merges values on books by their text, within the editable libraries', async () => {
      const { service, names, strategy, duplicates, undos } = makeService([
        { id: 'Tor', name: 'Tor' },
        { id: 'Tor Books', name: 'Tor Books' },
      ]);

      await service.merge('publisher', makeUser(), { groups: [{ ids: ['Tor', 'Tor Books'], keepId: 'Tor' }] });

      expect(names.captureValues).toHaveBeenCalledWith('publisher', ['Tor Books'], [1]);
      expect(strategy.merge).toHaveBeenCalledWith({ targetId: 'Tor', sourceIds: ['Tor Books'], userId: 7, libraryIds: [1] });
      expect(duplicates.invalidateCandidatesForEntities).not.toHaveBeenCalled();
      expect(undos.create.mock.calls[0]![2]).toMatchObject({
        groups: [{ targetId: 'Tor', values: { current: 'Tor', was: [{ value: 'Tor Books', bookIds: [8] }] } }],
      });
    });

    it.each([
      ['NAME_EMPTY', '   '],
      ['NAME_TOO_LONG', 'x'.repeat(501)],
    ])('refuses a typed name with %s', async (code, finalName) => {
      const { service, strategy } = makeService(AUTHORS);

      await expect(service.merge('author', makeUser(), { groups: [{ ids: [1], keepId: 1, finalName }] })).rejects.toMatchObject(errorCode(code));
      expect(strategy.rename).not.toHaveBeenCalled();
    });

    it('refuses to touch a name used in a library the user cannot edit', async () => {
      const { service, strategy, undos } = makeService([...AUTHORS.slice(0, 1), { id: 2, name: 'Steve King', elsewhere: true }]);

      const merge = service.merge('author', makeUser(), { groups: [{ ids: [1, 2], keepId: 1 }] });

      await expect(merge).rejects.toBeInstanceOf(ForbiddenException);
      await expect(merge).rejects.toMatchObject(errorCode('NAME_USED_ELSEWHERE'));
      expect(strategy.merge).not.toHaveBeenCalled();
      expect(undos.create).not.toHaveBeenCalled();
    });

    it('leaves out a refused group of several and says how many names it skipped', async () => {
      const { service, strategy } = makeService([...AUTHORS, { id: 9, name: 'Far Away', elsewhere: true }]);

      const result = await service.merge('author', makeUser(), {
        groups: [
          { ids: [4, 9], keepId: 4 },
          { ids: [1, 2], keepId: 1 },
        ],
      });

      expect(strategy.merge).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetId: 1 }));
      expect(result).toMatchObject({ groups: 1, skipped: 2 });
    });
  });

  describe('undo', () => {
    const storedGroup = { targetId: 1, imagePromoted: false, bookIds: [21], stored: { sources: [{ id: 2 }] } as never };

    it('takes only the caller own undos', async () => {
      const { service, undos, names } = makeService();

      const attempt = service.undo(makeUser({ id: 8 }), ['undo-1']);

      await expect(attempt).rejects.toMatchObject(errorCode('NAME_UNDO_GONE'));
      expect(undos.take).toHaveBeenCalledWith(['undo-1'], 8);
      expect(names.restoreStored).not.toHaveBeenCalled();
    });

    it('works once', async () => {
      const { service, undos, names } = makeService();
      undos.take.mockResolvedValueOnce([undoOf('author', { groups: [storedGroup] })]);

      await service.undo(makeUser(), ['undo-1']);

      await expect(service.undo(makeUser(), ['undo-1'])).rejects.toBeInstanceOf(NotFoundException);
      expect(names.restoreStored).toHaveBeenCalledTimes(1);
    });

    it('puts the names back, forgets what was remembered and writes the files again', async () => {
      const { service, undos, names, rules, scores, files, nameIndex } = makeService();
      const remembered = { addedIds: [1], removed: [] };
      undos.take.mockResolvedValue([undoOf('author', { groups: [storedGroup], rules: remembered, updateFiles: true })]);

      await expect(service.undo(makeUser(), ['undo-1'])).resolves.toEqual({ restored: 1, skipped: 0, booksChanged: 2 });

      expect(names.restoreStored).toHaveBeenCalledWith('author', 1, storedGroup.stored, 'tx');
      expect(rules.restore).toHaveBeenCalledWith(remembered);
      expect(nameIndex.forget).toHaveBeenCalledWith('author');
      expect(scores.calculateAndSaveMany).toHaveBeenCalledWith([20, 21]);
      expect(files.scheduleWrite.mock.calls.map(([bookId]) => bookId)).toEqual([20, 21]);
    });

    it('removes the picture the merge gave the kept author', async () => {
      const { service, undos, authorImages } = makeService();
      undos.take.mockResolvedValue([undoOf('author', { groups: [{ ...storedGroup, imagePromoted: true }] })]);

      await service.undo(makeUser(), ['undo-1']);

      expect(authorImages.deleteAuthorDir).toHaveBeenCalledExactlyOnceWith(1);
    });

    it('restores a series through its memberships and brings the books in line', async () => {
      const { service, undos, names, series } = makeService();
      undos.take.mockResolvedValue([undoOf('series', { groups: [storedGroup] })]);

      await service.undo(makeUser(), ['undo-1']);

      expect(names.restoreSeries).toHaveBeenCalledWith(1, storedGroup.stored, 'tx');
      expect(series.refreshBooks).toHaveBeenCalledWith([30], [1, 2], 'tx');
      expect(names.restoreStored).not.toHaveBeenCalled();
    });

    it('gives books their value back', async () => {
      const { service, undos, names } = makeService();
      const was = [{ value: 'Tor Books', bookIds: [8] }];
      undos.take.mockResolvedValue([
        undoOf('publisher', { groups: [{ targetId: 'Tor', imagePromoted: false, bookIds: [8], values: { current: 'Tor', was } }] }),
      ]);

      await expect(service.undo(makeUser(), ['undo-1'])).resolves.toEqual({ restored: 1, skipped: 0, booksChanged: 1 });

      expect(names.restoreValues).toHaveBeenCalledWith('publisher', 'Tor', was, [1], 'tx');
    });

    describe('of a split', () => {
      const splitGroup = {
        targetId: 1,
        imagePromoted: false,
        bookIds: [40],
        split: { source: { id: 1 }, relations: [], filters: [], apart: [], pieces: [{ id: 100, created: true }] },
      };

      it('puts the long name back and clears up after the names the split made', async () => {
        const { service, undos, names, rules, pairs, authorImages, files } = makeService();
        const remembered = { addedIds: [1], removed: [] };
        undos.take.mockResolvedValue([undoOf('author', { groups: [splitGroup], rules: remembered, updateFiles: true })]);

        await expect(service.undo(makeUser(), ['undo-1'])).resolves.toEqual({ restored: 1, skipped: 0, booksChanged: 1 });

        expect(names.restoreSplit).toHaveBeenCalledWith('author', splitGroup.split, 'tx');
        expect(rules.restore).toHaveBeenCalledWith(remembered);
        expect(pairs.deletePairsOfNames).toHaveBeenCalledWith('author', [100]);
        expect(authorImages.deleteAuthorDir).toHaveBeenCalledExactlyOnceWith(100);
        expect(files.scheduleWrite.mock.calls.map(([bookId]) => bookId)).toEqual([40]);
      });

      it('takes a list back in the opposite order', async () => {
        const { service, undos, names } = makeService();
        const second = { ...splitGroup, split: { ...splitGroup.split, source: { id: 2 } } };
        undos.take.mockResolvedValue([undoOf('genre', { groups: [splitGroup, second] })]);

        await expect(service.undo(makeUser(), ['undo-1'])).resolves.toMatchObject({ restored: 2 });

        expect(names.restoreSplit.mock.calls.map(([, split]) => split.source.id)).toEqual([2, 1]);
      });

      it('leaves it alone when a book has moved to a library the user cannot edit', async () => {
        const { service, undos, names } = makeService();
        names.isAnyBookOutside.mockResolvedValue(true);
        undos.take.mockResolvedValue([undoOf('genre', { groups: [splitGroup] })]);

        await expect(service.undo(makeUser(), ['undo-1'])).resolves.toEqual({ restored: 0, skipped: 1, booksChanged: 0 });

        expect(names.isAnyBookOutside).toHaveBeenCalledWith([40], [1]);
        expect(names.restoreSplit).not.toHaveBeenCalled();
      });

      it('says it was skipped when the names it became are gone', async () => {
        const { service, undos, names } = makeService();
        names.restoreSplit.mockResolvedValue(null);
        undos.take.mockResolvedValue([undoOf('genre', { groups: [splitGroup] })]);

        await expect(service.undo(makeUser(), ['undo-1'])).resolves.toEqual({ restored: 0, skipped: 1, booksChanged: 0 });
      });
    });

    it('says a group was skipped when the kept name is gone', async () => {
      const { service, undos, names } = makeService();
      names.lockName.mockResolvedValue(false);
      undos.take.mockResolvedValue([undoOf('author', { groups: [storedGroup] })]);

      await expect(service.undo(makeUser(), ['undo-1'])).resolves.toEqual({ restored: 0, skipped: 1, booksChanged: 0 });

      expect(names.restoreStored).not.toHaveBeenCalled();
    });
  });

  describe('split', () => {
    const PAIR: Stored[] = [
      { id: 1, name: 'Terry Pratchett & Neil Gaiman', books: [1, 2] },
      { id: 2, name: 'Neil Gaiman', books: [3] },
    ];
    const LABELS: Stored[] = [
      { id: 1, name: 'Fiction / Crime', books: [1, 2] },
      { id: 2, name: 'Fiction / Horror', books: [2, 3] },
      { id: 3, name: 'fiction', books: [4] },
    ];
    const one = (id: number, ...splitNames: string[]) => ({ splits: [{ id, names: splitNames }] });

    it('previews which of the names exist and how many books change', async () => {
      const { service, names } = makeService(PAIR);
      names.findBooks.mockResolvedValue([{ id: 5, title: 'Good Omens', detail: null }]);

      await expect(service.previewSplit('author', makeUser(), one(1, 'Terry Pratchett', 'neil gaiman').splits)).resolves.toEqual({
        names: [
          { name: 'Terry Pratchett', existing: null },
          { name: 'neil gaiman', existing: { id: 2, name: 'Neil Gaiman', bookCount: 1 } },
        ],
        booksChanged: 2,
        files: 2,
        book: { id: 5, title: 'Good Omens', detail: null, coverVersion: 'v1' },
      });
    });

    it('previews a list with every name and every book once', async () => {
      const { service, names } = makeService(LABELS);

      await expect(
        service.previewSplit('genre', makeUser(), [
          { id: 1, names: ['Fiction', 'Crime'] },
          { id: 2, names: ['Fiction', 'Horror'] },
        ]),
      ).resolves.toEqual({
        names: [
          { name: 'Fiction', existing: { id: 3, name: 'fiction', bookCount: 1 } },
          { name: 'Crime', existing: null },
          { name: 'Horror', existing: null },
        ],
        booksChanged: 3,
        files: 3,
        book: null,
      });
      expect(names.findBooks).not.toHaveBeenCalled();
    });

    it('splits into the existing spellings and remembers the split', async () => {
      const { service, strategy, rules, pairs } = makeService(PAIR);

      const result = await service.split('author', librarian, one(1, 'Terry Pratchett', 'neil gaiman'));

      expect(strategy.split).toHaveBeenCalledWith({
        entityId: 1,
        newNames: ['Terry Pratchett', 'Neil Gaiman'],
        libraryIds: [1],
        keepImages: true,
      });
      expect(result).toEqual({
        splits: 1,
        names: [
          { id: 100, name: 'Terry Pratchett' },
          { id: 2, name: 'Neil Gaiman' },
        ],
        booksChanged: 1,
        skipped: 0,
        undoId: 'undo-1',
      });
      expect(rules.remember).toHaveBeenCalledWith('author', [{ from: 'Terry Pratchett & Neil Gaiman', to: ['Terry Pratchett', 'Neil Gaiman'] }], 7);
      expect(pairs.deletePairsOfNames).toHaveBeenCalledWith('author', [1]);
    });

    it('keeps what an undo needs, and which of the names are new', async () => {
      const { service, names, undos } = makeService(PAIR);

      await service.split('author', librarian, { ...one(1, 'Terry Pratchett', 'neil gaiman'), updateFiles: true });

      expect(names.captureSplit).toHaveBeenCalledWith('author', 1, [2]);
      const split = {
        source: { id: 1 },
        relations: [],
        filters: [],
        apart: [],
        pieces: [
          { id: 100, created: true },
          { id: 2, created: false },
        ],
      };
      expect(undos.create).toHaveBeenCalledExactlyOnceWith(
        'author',
        7,
        { groups: [{ targetId: 1, imagePromoted: false, bookIds: [13], split }], rules: { addedIds: [1], removed: [] }, updateFiles: true },
        expect.any(Date),
      );
    });

    it('splits a list with one undo and one entry each in what is remembered', async () => {
      const { service, undos, rules, scores } = makeService(LABELS);

      const result = await service.split('genre', librarian, {
        splits: [
          { id: 1, names: ['Fiction', 'Crime'] },
          { id: 2, names: ['Fiction', 'Horror'] },
        ],
      });

      expect(result).toMatchObject({ splits: 2, booksChanged: 1, skipped: 0, undoId: 'undo-1' });
      expect(undos.create).toHaveBeenCalledTimes(1);
      expect(undos.create.mock.calls[0]![2].groups).toHaveLength(2);
      expect(rules.remember).toHaveBeenCalledExactlyOnceWith(
        'genre',
        [
          { from: 'Fiction / Crime', to: ['fiction', 'Crime'] },
          { from: 'Fiction / Horror', to: ['fiction', 'Horror'] },
        ],
        7,
      );
      expect(scores.calculateAndSaveMany).toHaveBeenCalledExactlyOnceWith([13]);
    });

    it('goes on past a name in a list that cannot be split, and says how many were', async () => {
      const { service, strategy } = makeService([{ ...LABELS[0]!, elsewhere: true }, LABELS[1]!, LABELS[2]!]);

      const result = await service.split('genre', makeUser(), {
        splits: [
          { id: 1, names: ['Fiction', 'Crime'] },
          { id: 9, names: ['Gone', 'Too'] },
          { id: 2, names: ['Fiction', 'Horror'] },
        ],
      });

      expect(result).toMatchObject({ splits: 1, skipped: 2 });
      expect(strategy.split).toHaveBeenCalledTimes(1);
    });

    it('keeps no undo when nothing in a list could be split', async () => {
      const { service, undos, rules } = makeService(LABELS.map((label) => ({ ...label, elsewhere: true })));

      const splits = [1, 2].map((id) => ({ id, names: ['A', 'B'] }));
      await expect(service.split('genre', librarian, { splits })).resolves.toEqual({
        splits: 0,
        names: [],
        booksChanged: 0,
        skipped: 2,
        undoId: null,
      });
      expect(undos.create).not.toHaveBeenCalled();
      expect(rules.remember).not.toHaveBeenCalled();
    });

    it('remembers nothing when the request says no', async () => {
      const { service, rules } = makeService(PAIR);

      await service.split('author', librarian, { ...one(1, 'Terry Pratchett', 'Neil Gaiman'), remember: false });

      expect(rules.remember).not.toHaveBeenCalled();
    });

    it('splits without remembering for someone who cannot manage libraries, even when asked', async () => {
      const { service, rules, strategy } = makeService(PAIR);

      await service.split('author', makeUser(), { ...one(1, 'Terry Pratchett', 'Neil Gaiman'), remember: true });

      expect(strategy.split).toHaveBeenCalled();
      expect(rules.remember).not.toHaveBeenCalled();
    });

    it('does not let a split keep the name it splits', async () => {
      const { service, strategy } = makeService(PAIR);

      await expect(service.split('author', makeUser(), one(2, 'neil  gaiman', 'Someone Else'))).rejects.toMatchObject(
        errorCode('NAME_SPLIT_KEEPS_ORIGINAL'),
      );
      expect(strategy.split).not.toHaveBeenCalled();
    });

    it('takes a name once, however often it is typed, and leaves a single one in place of the long name', async () => {
      const { service, strategy } = makeService(LABELS);

      await service.split('genre', makeUser(), one(1, 'Crime', ' crime '));

      expect(strategy.split).toHaveBeenCalledWith(expect.objectContaining({ entityId: 1, newNames: ['Crime'] }));
    });

    it('refuses a name used in a library the user cannot edit', async () => {
      const { service, strategy } = makeService([{ ...PAIR[0]!, elsewhere: true }]);

      await expect(service.split('author', makeUser(), one(1, 'A', 'B'))).rejects.toMatchObject(errorCode('NAME_USED_ELSEWHERE'));
      expect(strategy.split).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    const GENRES: Stored[] = [
      { id: 1, name: 'Ebooks', books: [1, 2] },
      { id: 2, name: 'Novel', books: [3], elsewhere: true },
      { id: 3, name: 'Adult', books: [4], filtered: true },
      { id: 4, name: 'Unused', books: [] },
    ];
    const blocker = makeUser({ permissions: [Permission.LibraryEditMetadata, Permission.ManageMetadataConfig] });

    it('previews the names the user can see among those picked', async () => {
      const { service } = makeService(GENRES);

      await expect(service.previewDelete('genre', makeUser(), { ids: [1, 4, 99] })).resolves.toEqual({ names: 2, booksChanged: 2, files: 2 });
    });

    it.each([
      ['both a list and a filter', { ids: [1], match: { filter: 'all' as const } }],
      ['neither', {}],
    ])('refuses %s', async (_label, selection) => {
      const { service, strategy } = makeService(GENRES);

      await expect(service.delete('genre', makeUser(), selection)).rejects.toBeInstanceOf(BadRequestException);
      expect(strategy.deleteMany).not.toHaveBeenCalled();
    });

    it('leaves alone what is used outside the editable libraries or in a content filter', async () => {
      const { service, strategy, scores, pairs } = makeService(GENRES);

      await expect(service.delete('genre', makeUser(), { ids: [1, 2, 3, 99] })).resolves.toEqual({
        deleted: 1,
        booksChanged: 2,
        skipped: 2,
        blocked: 0,
      });

      expect(strategy.deleteMany).toHaveBeenCalledExactlyOnceWith([1], [1]);
      expect(scores.calculateAndSaveMany).toHaveBeenCalledWith([1, 2]);
      expect(pairs.deletePairsOfNames).toHaveBeenCalledWith('genre', [1]);
    });

    it.each([
      ['a name used elsewhere', [2], ForbiddenException, 'NAME_USED_ELSEWHERE'],
      ['a name in a content filter', [3], ConflictException, 'NAME_IN_CONTENT_FILTER'],
    ] as const)('says why when all that was picked is %s', async (_label, ids, type, code) => {
      const { service, strategy } = makeService(GENRES);

      const attempt = service.delete('genre', makeUser(), { ids: [...ids] });

      await expect(attempt).rejects.toBeInstanceOf(type);
      await expect(attempt).rejects.toMatchObject(errorCode(code));
      expect(strategy.deleteMany).not.toHaveBeenCalled();
    });

    it('does not find names that are gone', async () => {
      const { service } = makeService(GENRES);

      await expect(service.delete('genre', makeUser(), { ids: [99] })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('blocks genres only, and only for someone who may change the metadata settings', async () => {
      const { service, rules, strategy } = makeService(GENRES);

      await expect(service.delete('tag', blocker, { ids: [1], block: true })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.delete('genre', makeUser(), { ids: [1], block: true })).rejects.toBeInstanceOf(ForbiddenException);

      expect(rules.block).not.toHaveBeenCalled();
      expect(strategy.deleteMany).not.toHaveBeenCalled();
    });

    it('blocks before it deletes, with the books each genre was taken off', async () => {
      const { service, rules, strategy } = makeService(GENRES);

      await expect(service.delete('genre', blocker, { ids: [1], block: true })).resolves.toMatchObject({ deleted: 1, blocked: 1 });

      expect(rules.block).toHaveBeenCalledWith([{ name: 'Ebooks', booksChanged: 2 }], 7);
      expect(rules.block.mock.invocationCallOrder[0]!).toBeLessThan(strategy.deleteMany.mock.invocationCallOrder[0]!);
    });

    it('deletes nothing when the genres cannot be blocked', async () => {
      const { service, rules, strategy, nameIndex } = makeService(GENRES);
      rules.block.mockRejectedValue(new BadRequestException('full'));

      await expect(service.delete('genre', blocker, { ids: [1], block: true })).rejects.toThrow('full');

      expect(strategy.deleteMany).not.toHaveBeenCalled();
      expect(nameIndex.forget).toHaveBeenCalledWith('genre');
    });

    it('checks again as it goes when names without books were picked', async () => {
      const { service, names, strategy, authorImages } = makeService([
        { id: 1, name: 'Read', books: [1] },
        { id: 2, name: 'Unused One' },
        { id: 3, name: 'Unused Two' },
      ]);
      names.deleteUnused.mockResolvedValue([3]);

      await expect(service.delete('author', makeUser(), { match: { filter: 'empty' } })).resolves.toEqual({
        deleted: 1,
        booksChanged: 0,
        skipped: 1,
        blocked: 0,
      });

      expect(names.deleteUnused).toHaveBeenCalledWith('author', [2, 3]);
      expect(strategy.deleteMany).not.toHaveBeenCalled();
      expect(authorImages.deleteAuthorDir).toHaveBeenCalledExactlyOnceWith(3);
    });

    it('works through a long selection in batches', async () => {
      const many = Array.from({ length: 1200 }, (_, position) => ({ id: position + 1, name: `t${position}`, books: [] }));
      const { service, strategy } = makeService(many);

      await expect(service.delete('tag', makeUser(), { match: { filter: 'all' } })).resolves.toMatchObject({ deleted: 1200 });

      expect(strategy.deleteMany.mock.calls.map(([ids]) => ids.length)).toEqual([500, 500, 200]);
    });
  });

  describe('blockGenre', () => {
    const user = makeUser({ permissions: [Permission.LibraryEditMetadata, Permission.ManageMetadataConfig] });

    it('blocks a name no book has', async () => {
      const { service, rules, strategy } = makeService();

      await expect(service.blockGenre(user, ' Ebooks ')).resolves.toEqual({ deleted: 0, booksChanged: 0, skipped: 0, blocked: 1 });

      expect(rules.block).toHaveBeenCalledWith([{ name: 'Ebooks', booksChanged: 0 }], 7);
      expect(strategy.deleteMany).not.toHaveBeenCalled();
    });

    it('takes the genre off its books however it is written there', async () => {
      const { service, rules, strategy } = makeService([
        { id: 1, name: 'ebooks', books: [1] },
        { id: 2, name: 'EBooks', books: [2] },
      ]);

      await expect(service.blockGenre(user, 'Ebooks')).resolves.toMatchObject({ deleted: 2, booksChanged: 2 });

      expect(strategy.deleteMany).toHaveBeenCalledWith([1, 2], [1]);
      expect(rules.block).toHaveBeenLastCalledWith([{ name: 'Ebooks', booksChanged: 2 }], 7);
    });

    it('blocks before it takes the genre off', async () => {
      const { service, rules, strategy } = makeService([{ id: 1, name: 'Ebooks', books: [1] }]);

      await service.blockGenre(user, 'Ebooks');

      expect(rules.block.mock.invocationCallOrder[0]!).toBeLessThan(strategy.deleteMany.mock.invocationCallOrder[0]!);
    });

    it.each([
      ['used in a library the user cannot edit', { elsewhere: true }],
      ['named by a content filter', { filtered: true }],
    ])('still blocks a genre %s, and says it stayed on its books', async (_label, held) => {
      const { service, rules, strategy } = makeService([{ id: 1, name: 'Ebooks', books: [1], ...held }]);

      await expect(service.blockGenre(user, 'Ebooks')).resolves.toEqual({ deleted: 0, booksChanged: 0, skipped: 1, blocked: 1 });

      expect(rules.block).toHaveBeenCalledExactlyOnceWith([{ name: 'Ebooks', booksChanged: 0 }], 7);
      expect(strategy.deleteMany).not.toHaveBeenCalled();
    });

    it('still blocks a genre that is only on books the user cannot see', async () => {
      const { service, names, rules, strategy } = makeService();
      names.findByName.mockResolvedValue([{ id: 99, name: 'Ebooks' }]);

      await expect(service.blockGenre(user, 'Ebooks')).resolves.toEqual({ deleted: 0, booksChanged: 0, skipped: 1, blocked: 1 });

      expect(rules.block).toHaveBeenCalledTimes(1);
      expect(strategy.deleteMany).not.toHaveBeenCalled();
    });

    it('takes off the spellings it may and counts the others as skipped', async () => {
      const { service, rules, strategy } = makeService([
        { id: 1, name: 'ebooks', books: [1, 2] },
        { id: 2, name: 'EBooks', books: [3], elsewhere: true },
      ]);

      await expect(service.blockGenre(user, 'Ebooks')).resolves.toEqual({ deleted: 1, booksChanged: 2, skipped: 1, blocked: 1 });

      expect(strategy.deleteMany).toHaveBeenCalledExactlyOnceWith([1], [1]);
      expect(rules.block).toHaveBeenLastCalledWith([{ name: 'Ebooks', booksChanged: 2 }], 7);
    });

    it('passes on a failure that is not a refusal', async () => {
      const { service, strategy } = makeService([{ id: 1, name: 'Ebooks', books: [1] }]);
      strategy.deleteMany.mockRejectedValue(new Error('database away'));

      await expect(service.blockGenre(user, 'Ebooks')).rejects.toThrow('database away');
    });

    it('takes nothing off when the genre cannot be blocked', async () => {
      const { service, rules, strategy } = makeService([{ id: 1, name: 'Ebooks', books: [1] }]);
      rules.block.mockRejectedValue(new BadRequestException('full'));

      await expect(service.blockGenre(user, 'Ebooks')).rejects.toThrow('full');

      expect(strategy.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('setSortName', () => {
    it('saves the evened out sort name and says which books changed', async () => {
      const { service, authors, bookChanges, nameIndex } = makeService(AUTHORS);

      await service.setSortName(makeUser(), 1, ' King,  Stephen ');

      expect(authors.updateAuthorById).toHaveBeenCalledWith(1, { sortName: 'King, Stephen' });
      expect(bookChanges.notify).toHaveBeenCalledWith({ bookIds: [1, 2] });
      expect(nameIndex.forget).toHaveBeenCalledWith('author');
    });

    it('refuses an author used in a library the user cannot edit', async () => {
      const { service, authors } = makeService([{ id: 1, name: 'Far', elsewhere: true }]);

      await expect(service.setSortName(makeUser(), 1, 'Far')).rejects.toBeInstanceOf(ForbiddenException);
      expect(authors.updateAuthorById).not.toHaveBeenCalled();
    });

    it('does not find an author that is gone', async () => {
      const { service, authors } = makeService();
      authors.updateAuthorById.mockResolvedValue(undefined);

      await expect(service.setSortName(makeUser(), 9, null)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('removes the pictures of authors whose merge can no longer be undone, unless they are back', async () => {
    const { service, undos, authorImages } = makeService([{ id: 3, name: 'Came Back' }]);
    undos.takeExpired.mockResolvedValue([
      undoOf('author', { groups: [{ targetId: 1, imagePromoted: false, bookIds: [], stored: { sources: [{ id: 2 }, { id: 3 }] } as never }] }),
      undoOf('tag', { groups: [{ targetId: 1, imagePromoted: false, bookIds: [], stored: { sources: [{ id: 4 }] } as never }] }),
    ]);

    service.onModuleInit();

    await vi.waitFor(() => expect(authorImages.deleteAuthorDir).toHaveBeenCalled());
    expect(authorImages.deleteAuthorDir.mock.calls).toEqual([[2]]);
  });
});
