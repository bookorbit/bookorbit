import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { EntityType } from '@bookorbit/types';

import { normalizeGenreBlocklist } from '../../common/utils/genre-fetch-options.utils';
import type { NameRuleRow, NewNameRuleRow } from '../../db/schema';
import { MAX_BLOCKED_GENRES, NameRulesService } from './name-rules.service';

/** Holds rules the way the table does: one per kind and arriving name. */
function makeRepo() {
  let nextId = 1;
  let rows: NameRuleRow[] = [];
  return {
    rows: () => rows,
    findAll: vi.fn(() => Promise.resolve(rows.map(({ kind, fromKey, toNames }) => ({ kind, fromKey, toNames })))),
    findTouching: vi.fn((kind: EntityType, keys: string[], names: string[]) =>
      Promise.resolve(rows.filter((row) => row.kind === kind && (keys.includes(row.fromKey) || row.toNames.some((name) => names.includes(name))))),
    ),
    replace: vi.fn((removeIds: number[], add: NewNameRuleRow[]) => {
      rows = rows.filter((row) => !removeIds.includes(row.id));
      const added = add.map((entry) => {
        rows = rows.filter((row) => row.kind !== entry.kind || row.fromKey !== entry.fromKey);
        const row = { createdAt: new Date(), ...entry, id: nextId++ } as NameRuleRow;
        rows.push(row);
        return row;
      });
      return Promise.resolve(added);
    }),
    findById: vi.fn((id: number) => Promise.resolve(rows.find((row) => row.id === id) ?? null)),
    findOfKind: vi.fn((kind: EntityType) => Promise.resolve(rows.filter((row) => row.kind === kind))),
    delete: vi.fn((id: number) => {
      const before = rows.length;
      rows = rows.filter((row) => row.id !== id);
      return Promise.resolve(rows.length < before);
    }),
    findPage: vi.fn(() => Promise.resolve({ rows, total: rows.length })),
    count: vi.fn(() => Promise.resolve(rows.length)),
    findBlocks: vi.fn().mockResolvedValue([]),
    recordBlocks: vi.fn().mockResolvedValue(undefined),
    deleteBlock: vi.fn().mockResolvedValue(undefined),
  };
}

function makeService(initialBlocklist: string[] = []) {
  const repo = makeRepo();
  let blocklist = initialBlocklist;
  let revision = 0;
  const preferences = {
    get revision() {
      return revision;
    },
    getGlobal: vi.fn(() => Promise.resolve({ fields: {}, options: { genres: { mode: 'overwrite', blocklist, maxCount: null } } })),
    setGlobal: vi.fn((next: { options: { genres: { blocklist: string[] } } }) => {
      blocklist = normalizeGenreBlocklist(next.options.genres.blocklist);
      revision++;
      return Promise.resolve();
    }),
  };
  const settings = new Map<string, string>();
  const appSettings = {
    getValue: vi.fn((key: string) => Promise.resolve(settings.get(key) ?? null)),
    setValue: vi.fn((key: string, value: string) => {
      settings.set(key, value);
      return Promise.resolve();
    }),
  };
  const service = new NameRulesService(repo as never, preferences as never, appSettings as never);
  const authors = async (...names: string[]) => (await service.apply({ authors: names })).authors;
  const genres = async (...names: string[]) => (await service.apply({ genres: names })).genres;
  return { service, repo, preferences, authors, genres, blocklist: () => blocklist };
}

const errorCode = (code: string) => ({ response: { errorCode: code } });
const listed = (repo: ReturnType<typeof makeRepo>) => Object.fromEntries(repo.rows().map((row) => [row.fromName, row.toNames]));

describe('NameRulesService', () => {
  describe('remember', () => {
    it('applies a remembered merge to the names that arrive next', async () => {
      const { service, repo, authors } = makeService();
      await expect(authors('Steve King')).resolves.toEqual(['Steve King']);

      const change = await service.remember('author', [{ from: 'Steve  King', to: ['Stephen King'] }], 4);

      await expect(authors('steve king')).resolves.toEqual(['Stephen King']);
      expect(change).toEqual({ addedIds: [1], removed: [] });
      expect(repo.rows()[0]).toMatchObject({ fromName: 'Steve King', fromKey: 'steve king', createdBy: 4 });
    });

    it('collapses a chain, so that one step leads to the name that exists', async () => {
      const { service, repo, authors } = makeService();
      await service.remember('author', [{ from: 'S. King', to: ['Steve King'] }], 4);
      await service.remember('author', [{ from: 'Steve King', to: ['Stephen King'] }], 9);

      await expect(authors('S. King')).resolves.toEqual(['Stephen King']);
      await expect(authors('Steve King')).resolves.toEqual(['Stephen King']);
      expect(repo.rows().find((row) => row.fromKey === 's. king')).toMatchObject({ toNames: ['Stephen King'], createdBy: 4 });
    });

    it('carries a split into what was remembered before', async () => {
      const { service } = makeService();
      await service.remember('tag', [{ from: 'M&D', to: ['Magic; Dragons'] }], 4);
      await service.remember('tag', [{ from: 'Magic; Dragons', to: ['Magic', 'Dragons'] }], 4);

      await expect(service.apply({ tags: ['M&D'] })).resolves.toEqual({ tags: ['Magic', 'Dragons'] });
    });

    it('stops leading a name away once that name is the one kept', async () => {
      const { service, authors } = makeService();
      await service.remember('author', [{ from: 'Ann Leckie', to: ['A. Leckie'] }], 4);

      await service.remember('author', [{ from: 'Anne Leckey', to: ['Ann Leckie'] }], 4);

      await expect(authors('Ann Leckie')).resolves.toEqual(['Ann Leckie']);
      await expect(authors('Anne Leckey')).resolves.toEqual(['Ann Leckie']);
    });

    it('stores no rule for new capitals of a name matched without case, but moves older rules to them', async () => {
      const { service, repo, authors } = makeService();
      await service.remember('author', [{ from: 'Steve King', to: ['stephen king'] }], 4);

      await service.remember('author', [{ from: 'stephen king', to: ['Stephen King'] }], 4);

      expect(repo.rows().map((row) => row.fromKey)).toEqual(['steve king']);
      await expect(authors('Steve King')).resolves.toEqual(['Stephen King']);
    });

    it('stores a rule for new capitals of a genre, which is matched by its exact text', async () => {
      const { service, genres } = makeService();

      await service.remember('genre', [{ from: 'sci-fi', to: ['Sci-Fi'] }], 4);

      await expect(genres('SCI-FI')).resolves.toEqual(['Sci-Fi']);
    });

    it('forgets the older rule when names are merged back the other way, until that is undone', async () => {
      const { service, repo, authors } = makeService();
      await service.remember('author', [{ from: 'Steve King', to: ['Stephen King'] }], 4);

      const change = await service.remember('author', [{ from: 'Stephen King', to: ['Steve King'] }], 9);

      expect(listed(repo)).toEqual({ 'Stephen King': ['Steve King'] });
      await service.restore(change);
      expect(listed(repo)).toEqual({ 'Steve King': ['Stephen King'] });
      await expect(authors('Steve King', 'Stephen King')).resolves.toEqual(['Stephen King']);
    });

    it.each([
      ['the same name', 'Orbit', ['Orbit']],
      ['a blank name', '   ', ['Orbit']],
      ['no new name', 'Orbit', [' ']],
    ])('writes nothing for %s', async (_label, from, to) => {
      const { service, repo } = makeService();

      await expect(service.remember('publisher', [{ from, to }], 4)).resolves.toEqual({ addedIds: [], removed: [] });

      expect(repo.replace).not.toHaveBeenCalled();
    });
  });

  describe('restore', () => {
    it('takes back a merge and returns what it had replaced, also after the change was stored as JSON', async () => {
      const { service, repo, authors } = makeService();
      await service.remember('author', [{ from: 'S. King', to: ['Steve King'] }], 4);
      const change = await service.remember('author', [{ from: 'Steve King', to: ['Stephen King'] }], 9);

      await service.restore(JSON.parse(JSON.stringify(change)));

      await expect(authors('S. King')).resolves.toEqual(['Steve King']);
      await expect(authors('Steve King')).resolves.toEqual(['Steve King']);
      expect(repo.rows()).toHaveLength(1);
      expect(repo.rows()[0]!.createdAt).toBeInstanceOf(Date);
      expect(repo.rows()[0]!.createdBy).toBe(4);
    });

    it('does nothing for a change that changed nothing', async () => {
      const { service, repo } = makeService();

      await service.restore({ addedIds: [], removed: [] });

      expect(repo.replace).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('stores the rule and applies it at once', async () => {
      const { service, authors } = makeService();
      await authors('Steve King');

      const created = await service.create('author', ' Steve King ', ['Stephen  King'], 4);

      expect(created).toEqual({ id: 1, kind: 'author', from: 'Steve King', to: ['Stephen King'], createdAt: expect.any(String) });
      await expect(authors('Steve King')).resolves.toEqual(['Stephen King']);
    });

    it('puts a forgotten rule back with the date it had', async () => {
      const { service } = makeService();
      const since = new Date('2026-03-04T05:06:07.000Z');

      const created = await service.create('author', 'Steve King', ['Stephen King'], 4, since);

      expect(created.createdAt).toBe(since.toISOString());
    });

    it('refuses a name that is already remembered', async () => {
      const { service } = makeService();
      await service.create('author', 'Steve King', ['Stephen King'], 4);

      const second = service.create('author', 'STEVE KING', ['S. King'], 4);

      await expect(second).rejects.toBeInstanceOf(ConflictException);
      await expect(second).rejects.toMatchObject(errorCode('NAME_RULE_EXISTS'));
    });

    it('refuses two names that are the same', async () => {
      const { service } = makeService();

      await expect(service.create('author', 'Ann', ['Ann'], 4)).rejects.toMatchObject(errorCode('NAME_RULE_SAME'));
    });

    it('refuses a blank name, and several names for a kind that holds one', async () => {
      const { service, repo } = makeService();

      await expect(service.create('author', '  ', ['Ann'], 4)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.create('series', 'A / B', ['A', 'B'], 4)).rejects.toBeInstanceOf(BadRequestException);
      expect(repo.replace).not.toHaveBeenCalled();
    });
  });

  describe('rules added by hand lead straight to the name that stays', () => {
    it.each([
      ['the second step added last', ['A', 'B'], ['B', 'C']],
      ['the first step added last', ['B', 'C'], ['A', 'B']],
    ])('with %s', async (_label, first, second) => {
      const { service, repo, authors } = makeService();
      await service.create('author', first[0]!, [first[1]!], 4);

      await service.create('author', second[0]!, [second[1]!], 4);

      expect(listed(repo)).toEqual({ A: ['C'], B: ['C'] });
      await expect(authors('A')).resolves.toEqual(['C']);
      await expect(authors('B')).resolves.toEqual(['C']);
    });

    it('keeps who made a rule and when, when it is moved on', async () => {
      const { service, repo } = makeService();
      await service.create('author', 'A', ['B'], 4);
      const made = repo.rows()[0]!.createdAt;

      await service.create('author', 'B', ['C'], 9);

      expect(repo.rows().find((row) => row.fromName === 'A')).toMatchObject({ toNames: ['C'], createdBy: 4, createdAt: made });
      expect(repo.rows().find((row) => row.fromName === 'B')).toMatchObject({ createdBy: 9 });
    });

    it('replaces the rule that said the opposite', async () => {
      const { service, repo, authors } = makeService();
      await service.create('author', 'A', ['B'], 4);

      const created = await service.create('author', 'B', ['A'], 4);

      expect(created).toMatchObject({ from: 'B', to: ['A'] });
      expect(listed(repo)).toEqual({ B: ['A'] });
      await expect(authors('A', 'B')).resolves.toEqual(['A']);
    });

    it.each([
      ['added after the split', true],
      ['added before the split', false],
    ])('carries a split into a rule %s', async (_label, splitFirst) => {
      const { service } = makeService();
      const split = () => service.create('tag', 'Magic; Dragons', ['Magic', 'Dragons'], 4);
      const leading = () => service.create('tag', 'M&D', ['Magic; Dragons'], 4);

      await (splitFirst ? split() : leading());
      await (splitFirst ? leading() : split());

      await expect(service.apply({ tags: ['M&D'] })).resolves.toEqual({ tags: ['Magic', 'Dragons'] });
    });

    it('leaves the rules of other kinds alone', async () => {
      const { service, repo } = makeService();
      await service.create('tag', 'A', ['B'], 4);

      await service.create('genre', 'B', ['A'], 4);

      expect(repo.rows().map((row) => [row.kind, row.fromName, row.toNames])).toEqual([
        ['tag', 'A', ['B']],
        ['genre', 'B', ['A']],
      ]);
    });

    it('does so for a changed rule too', async () => {
      const { service, repo } = makeService();
      await service.create('author', 'A', ['B'], 4);
      const other = await service.create('author', 'X', ['Y'], 4);

      await service.update(other.id, 'B', ['C'], 4);

      expect(listed(repo)).toEqual({ A: ['C'], B: ['C'] });
    });

    it('turns a rule around', async () => {
      const { service, repo } = makeService();
      const rule = await service.create('author', 'A', ['B'], 4);

      await service.update(rule.id, 'B', ['A'], 4);

      expect(listed(repo)).toEqual({ B: ['A'] });
    });

    it('does not lose a rule that has nothing to do with the opposite one', async () => {
      const { service, repo } = makeService();
      await service.create('author', 'B', ['A'], 4);
      await service.create('author', 'C', ['D'], 4);

      await service.create('author', 'A', ['B', 'C'], 4);

      expect(listed(repo)).toHaveProperty('C', ['D']);
    });

    it('never stores a rule from a name to itself', async () => {
      const { service, repo } = makeService();
      await service.create('genre', 'Magic', ['Fantasy'], 4);

      await service.create('genre', 'Fantasy', ['Fantasy', 'Magic'], 4);

      expect(repo.rows().filter((row) => row.toNames.length === 1 && row.toNames[0] === row.fromName)).toEqual([]);
    });
  });

  describe('update', () => {
    it('changes a rule and keeps when it was made', async () => {
      const { service, repo, authors } = makeService();
      const created = await service.create('author', 'Steve King', ['Stephen King'], 4);
      await authors('Steve King');

      const updated = await service.update(created.id, 'STEVE KING', ['S. King'], 9);

      expect(updated).toMatchObject({ from: 'STEVE KING', to: ['S. King'], createdAt: created.createdAt });
      expect(repo.rows()).toHaveLength(1);
      await expect(authors('Steve King')).resolves.toEqual(['S. King']);
    });

    it('refuses to move a rule onto a name another rule has', async () => {
      const { service } = makeService();
      await service.create('author', 'Steve King', ['Stephen King'], 4);
      const other = await service.create('author', 'S. King', ['Stephen King'], 4);

      await expect(service.update(other.id, 'Steve King', ['Stephen King'], 4)).rejects.toMatchObject(errorCode('NAME_RULE_EXISTS'));
    });

    it('does not know a rule that is gone', async () => {
      const { service } = makeService();

      await expect(service.update(99, 'A', ['B'], 4)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.forget(99)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('stops applying a forgotten rule', async () => {
    const { service, authors } = makeService();
    const created = await service.create('author', 'Steve King', ['Stephen King'], 4);
    await authors('Steve King');

    await service.forget(created.id);

    await expect(authors('Steve King')).resolves.toEqual(['Steve King']);
  });

  it('remembers merges unless that was turned off', async () => {
    const { service } = makeService();

    await expect(service.remembersMerges()).resolves.toBe(true);
    await service.setRemembersMerges(false);

    await expect(service.remembersMerges()).resolves.toBe(false);
    await expect(service.list(undefined, 1, 50)).resolves.toMatchObject({ items: [], total: 0, rememberMerges: false });
  });

  describe('the loaded rules', () => {
    it('are read once until the metadata preferences change', async () => {
      const { repo, preferences, genres } = makeService();
      await genres('Poetry');
      await genres('Poetry');
      expect(repo.findAll).toHaveBeenCalledTimes(1);

      await preferences.setGlobal({ options: { genres: { blocklist: ['Poetry'] } } });

      await expect(genres('Poetry')).resolves.toEqual([]);
      expect(repo.findAll).toHaveBeenCalledTimes(2);
    });

    it('are read again after a read that failed', async () => {
      const { repo, genres } = makeService(['ebooks']);
      repo.findAll.mockRejectedValueOnce(new Error('database away'));

      await expect(genres('Ebooks')).rejects.toThrow('database away');
      await expect(genres('Ebooks')).resolves.toEqual([]);
    });
  });

  describe('blocked genres', () => {
    it('adds to the blocklist, records the books and keeps the genre out from then on', async () => {
      const { service, repo, genres, blocklist } = makeService(['Audiobook']);
      await genres('Ebooks');

      await service.block([{ name: '  Ebooks ', booksChanged: 3 }], 4);

      expect(blocklist()).toEqual(['Audiobook', 'Ebooks']);
      expect(repo.recordBlocks).toHaveBeenCalledWith([{ token: 'ebooks', booksChanged: 3 }], 4);
      await expect(genres('EBOOKS', 'Poetry')).resolves.toEqual(['Poetry']);
    });

    it('counts every spelling of a genre blocked at once', async () => {
      const { service, repo, blocklist } = makeService();

      await service.block(
        [
          { name: 'Ebooks', booksChanged: 40 },
          { name: 'ebooks', booksChanged: 2 },
          { name: 'Novel', booksChanged: 1 },
        ],
        4,
      );

      expect(repo.recordBlocks).toHaveBeenCalledWith(
        [
          { token: 'ebooks', booksChanged: 42 },
          { token: 'novel', booksChanged: 1 },
        ],
        4,
      );
      expect(blocklist()).toEqual(['Ebooks', 'Novel']);
    });

    it('keeps a blocked genre out however the list or the file spaces it', async () => {
      const { genres } = makeService(['Science   Fiction']);

      await expect(genres('Science Fiction', 'science\u00a0fiction', 'Poetry')).resolves.toEqual(['Poetry']);
    });

    it('refuses a name too long to block, changing nothing', async () => {
      const { service, preferences } = makeService();

      await expect(service.block([{ name: 'x'.repeat(121), booksChanged: 0 }], 4)).rejects.toMatchObject(errorCode('BLOCKED_GENRE_TOO_LONG'));

      expect(preferences.setGlobal).not.toHaveBeenCalled();
    });

    it('refuses what would overfill the blocklist, counting only names that are new to it', async () => {
      const full = Array.from({ length: MAX_BLOCKED_GENRES }, (_, index) => `genre ${index}`);
      const { service, preferences } = makeService(full);

      await expect(service.assertCanBlock(['GENRE 0', 'genre 1'])).resolves.toBeUndefined();
      await expect(service.block([{ name: 'One More', booksChanged: 0 }], 4)).rejects.toMatchObject(errorCode('BLOCKLIST_FULL'));
      expect(preferences.setGlobal).not.toHaveBeenCalled();
    });

    it('lets an allowed genre arrive again', async () => {
      const { service, repo, genres, blocklist } = makeService(['Ebooks', 'Audiobook']);
      await genres('Ebooks');

      await service.allow(' EBOOKS ');

      expect(blocklist()).toEqual(['Audiobook']);
      expect(repo.deleteBlock).toHaveBeenCalledWith('ebooks');
      await expect(genres('Ebooks')).resolves.toEqual(['Ebooks']);
    });

    it('lists the latest blocked first, then the unrecorded ones by name, found without accents', async () => {
      const { service, repo } = makeService(['Zines', 'Érotica', 'Audiobook', 'Ebooks']);
      repo.findBlocks.mockResolvedValue([{ token: 'ebooks', booksChanged: 7, blockedAt: new Date('2026-02-01T00:00:00Z') }]);

      const all = await service.listBlocked(undefined, 1, 2);
      const second = await service.listBlocked(undefined, 2, 2);
      const found = await service.listBlocked('erot', 1, 50);

      expect(all).toMatchObject({ total: 4, page: 1, pageSize: 2 });
      expect(all.items).toEqual([
        { name: 'Ebooks', booksChanged: 7, since: '2026-02-01T00:00:00.000Z' },
        { name: 'Audiobook', booksChanged: 0, since: null },
      ]);
      expect(second.items.map((item) => item.name)).toEqual(['Érotica', 'Zines']);
      expect(found.items.map((item) => item.name)).toEqual(['Érotica']);
      await expect(service.countBlocked()).resolves.toBe(4);
    });
  });
});
