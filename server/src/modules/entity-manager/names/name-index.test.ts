import type { EntityType, NameId } from '@bookorbit/types';

import { buildNameIndex, NameView, pairKey, toRow } from './name-index';
import type { NameRecord } from './names.repository';

function record(id: NameId, name: string, bookCount = 1, extra: Partial<NameRecord> = {}): NameRecord {
  return { id, name, fold: name.toLowerCase(), bookCount, sortName: null, hasPhoto: false, group: '', ...extra };
}

function build(
  kind: EntityType,
  records: NameRecord[],
  options: { apart?: [NameId, NameId][]; books?: Record<string, number[]> } = {},
): ReturnType<typeof buildNameIndex> {
  const apart = new Set((options.apart ?? []).map(([a, b]) => pairKey(a, b)));
  return buildNameIndex(kind, records, apart, (ids) =>
    Promise.resolve(ids.flatMap((id) => (options.books?.[String(id)] ?? []).map((bookId) => ({ nameId: id, bookId })))),
  );
}

describe('pairKey', () => {
  it('does not depend on which name comes first', () => {
    expect(pairKey(2, 11)).toBe(pairKey(11, 2));
    expect(pairKey('b', 'a')).toBe(pairKey('a', 'b'));
    expect(pairKey(1, 2)).not.toBe(pairKey(1, 3));
  });
});

describe('buildNameIndex', () => {
  describe('names that are the same words', () => {
    it('groups them with the best written first and counts a shared book once', async () => {
      const index = await build('author', [record(1, 'STEPHEN KING', 3), record(2, 'Stephen King', 2), record(3, 'King Stephen', 1)], {
        books: { 1: [10, 11, 12], 2: [12, 13], 3: [13] },
      });

      expect(index.sameGroups).toEqual([{ ids: [2, 3, 1], bookCount: 4 }]);
      expect(index.states.get(1)).toContain('same');
      expect(index.lookAlikes).toEqual([]);
    });

    it('puts the group on the most books first', async () => {
      const index = await build('tag', [record(1, 'Space'), record(2, 'space'), record(3, 'War'), record(4, 'war')], {
        books: { 1: [1], 3: [2, 3] },
      });

      expect(index.sameGroups.map((group) => group.ids)).toEqual([
        [3, 4],
        [1, 2],
      ]);
    });

    it('leaves a name out of a group that holds a name it was told apart from', async () => {
      const index = await build('author', [record(1, 'Anne Rice', 5), record(2, 'ANNE RICE', 2), record(3, 'Rice Anne', 1)], {
        apart: [[1, 2]],
      });

      expect(index.sameGroups.map((group) => group.ids)).toEqual([[1, 3]]);
      expect(index.states.get(2)).toBeUndefined();
      expect(index.lookAlikes).toEqual([]);
    });

    it('never matches a magazine with the book series of the same name', async () => {
      const index = await build('series', [record(1, 'Analog', 1, { group: 'books' }), record(2, 'Analog', 1, { group: 'magazines' })]);

      expect(index.sameGroups).toEqual([]);
      expect(index.lookAlikes).toEqual([]);
    });
  });

  describe('names that look alike', () => {
    it('pairs them both ways', async () => {
      const index = await build('author', [record(1, 'Brandon Sanderson', 9), record(2, 'Brandon Sandersonn', 1)]);

      expect(index.lookAlikes).toEqual([[1, 2]]);
      expect(index.near.get(2)).toEqual([1]);
      expect(index.states.get(2)).toEqual(['similar']);
    });

    it('does not offer two names that were told apart', async () => {
      const index = await build('author', [record(1, 'Brandon Sanderson'), record(2, 'Brandon Sandersonn')], { apart: [[2, 1]] });

      expect(index.lookAlikes).toEqual([]);
      expect(index.near.size).toBe(0);
    });

    it('does not chain from one name to the next', async () => {
      const index = await build('author', [
        record(1, 'Katherine Blackwood', 9),
        record(2, 'Catherine Blackwood', 5),
        record(3, 'Catherine Blackwoods', 1),
      ]);

      expect(index.lookAlikes).toEqual([[1, 2]]);
      expect(index.states.get(3)).toBeUndefined();
      expect(index.near.get(3)).toEqual([2]);
    });

    it('keeps names that differ only in their numbers apart, leading zeros aside', async () => {
      const numbered = await build('series', [record(1, 'Space Opera Volume 1'), record(2, 'Space Opera Volume 2')]);
      const padded = await build('series', [record(1, 'Space Opera Volume 1'), record(2, 'Space Opera Volume 01')]);

      expect(numbered.lookAlikes).toEqual([]);
      expect(padded.lookAlikes).toHaveLength(1);
    });

    it('skips genres without a book but keeps authors without one', async () => {
      const genres = await build('genre', [record(1, 'Historical Fiction', 4), record(2, 'Historical Fictions', 0)]);
      const authors = await build('author', [record(1, 'Brandon Sanderson', 4), record(2, 'Brandon Sandersonn', 0)]);

      expect(genres.lookAlikes).toEqual([]);
      expect(authors.lookAlikes).toEqual([[1, 2]]);
    });
  });

  it('marks names that hold several names and names without a book, in a fixed order', async () => {
    const index = await build('tag', [record(1, 'Magic; Dragons', 0), record(2, 'Dragons Magic', 0)]);

    expect(index.states.get(1)).toEqual(['same', 'several', 'empty']);
    expect(index.splits.get(1)).toEqual({ pieces: ['Magic', 'Dragons'], separators: [';'] });
  });
});

describe('toRow', () => {
  it('gives an author a sort name and a photo flag', async () => {
    const index = await build('author', [record(1, 'Ann Leckie', 2, { sortName: 'Leckie, Ann', hasPhoto: true })]);

    expect(toRow(index, 1)).toEqual({ id: 1, name: 'Ann Leckie', bookCount: 2, states: [], sortName: 'Leckie, Ann', hasPhoto: true });
  });

  it('gives the pieces only to a name that holds several', async () => {
    const index = await build('genre', [record(1, 'War / Peace'), record(2, 'Poetry')]);

    expect(toRow(index, 1)).toMatchObject({ pieces: ['War', 'Peace'], separators: ['/'] });
    expect(toRow(index, 2)).not.toHaveProperty('pieces');
    expect(toRow(index, 2)).not.toHaveProperty('sortName');
  });
});

describe('NameView', () => {
  const records = [
    record(1, 'Brandon Sanderson', 9),
    record(2, 'Brandon Sandersonn', 1),
    record(3, 'Ann Leckie', 2),
    record(4, 'ANN LECKIE', 1),
    record(5, 'Nobody Yet', 0),
    record(6, 'Iain Banks & Ken MacLeod', 1),
  ];

  it('counts names, groups and pairs for the whole kind', async () => {
    const view = new NameView(await build('author', records), '');

    expect(view.counts()).toEqual({ all: 6, same: 1, similar: 1, several: 1, empty: 1 });
    expect(view.records('same').map((entry) => entry.id)).toEqual([3, 4]);
    expect(view.records('similar').map((entry) => entry.id)).toEqual([1, 2]);
  });

  it('counts only what a search matches, keeping a pair or group when one side matches', async () => {
    const view = new NameView(await build('author', records), 'sandersonn');

    expect(view.counts()).toEqual({ all: 1, same: 0, similar: 1, several: 0, empty: 0 });
    expect(view.lookAlikes()).toEqual([[1, 2]]);
    expect(view.records('all').map((entry) => entry.id)).toEqual([2]);
  });
});
