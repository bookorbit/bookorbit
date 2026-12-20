import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import { carryMagazineNaming } from './magazine-naming-sql';
import { bookSeries, type MagazineNaming } from './schema';

type SeriesRow = { id: number; kind: 'books' | 'periodical'; normalizedName: string; issueNaming: MagazineNaming | null };

const TARGET = 1;
const target = (issueNaming: MagazineNaming | null = null): SeriesRow => ({ id: TARGET, kind: 'periodical', normalizedName: 'edge uk', issueNaming });
const source = (id: number, issueNaming: MagazineNaming | null = null): SeriesRow => ({
  id,
  kind: 'periodical',
  normalizedName: `edge ${id}`,
  issueNaming,
});

async function carry(rows: SeriesRow[]) {
  const where = vi.fn().mockResolvedValue(rows);
  const updateWhere = vi.fn().mockResolvedValue(undefined);
  const set = vi.fn().mockReturnValue({ where: updateWhere });
  const update = vi.fn().mockReturnValue({ set });
  const executor = { select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where }) }), update };
  await carryMagazineNaming(
    executor as never,
    rows.filter((row) => row.id !== TARGET).map((row) => row.id),
    TARGET,
  );
  return { written: set.mock.calls[0]?.[0] as { issueNaming: MagazineNaming } | undefined, update, updateWhere };
}

describe('carryMagazineNaming', () => {
  it('makes the old name one its folders go by, so the next issue joins the renamed magazine', async () => {
    const { written, update, updateWhere } = await carry([target(), source(2)]);

    expect(written).toEqual({ issueNaming: { folderNames: ['edge 2'] } });
    expect(update).toHaveBeenCalledExactlyOnceWith(bookSeries);
    expect(new PgDialect().sqlToQuery(updateWhere.mock.calls[0]![0] as SQL)).toMatchObject({ sql: '"book_series"."id" = $1', params: [TARGET] });
  });

  it('keeps the names of every rename before it', async () => {
    const { written } = await carry([target({ folderNames: ['edge old'] }), source(2, { folderNames: ['edge older', 'edge old'] })]);

    expect(written!.issueNaming.folderNames).toEqual(['edge old', 'edge 2', 'edge older']);
  });

  it('drops the name a magazine is renamed back to, which is its own again', async () => {
    const { written } = await carry([target(), source(2, { folderNames: ['edge uk'] })]);

    expect(written!.issueNaming.folderNames).toEqual(['edge 2']);
  });

  it('keeps the latest hundred names', async () => {
    const folderNames = Array.from({ length: 100 }, (_, index) => `old ${index}`);
    const { written } = await carry([target({ folderNames }), source(2)]);

    expect(written!.issueNaming.folderNames).toHaveLength(100);
    expect(written!.issueNaming.folderNames![0]).toBe('old 1');
    expect(written!.issueNaming.folderNames!.at(-1)).toBe('edge 2');
  });

  it('hands over the answers of a person, and never over one already given', async () => {
    const { written } = await carry([
      target({ answers: { 'NN-YYYY': 'issue' } }),
      source(2, { answers: { 'NN-YYYY': 'month', 'YYYY-NN': 'month' } }),
    ]);

    expect(written!.issueNaming.answers).toEqual({ 'NN-YYYY': 'issue', 'YYYY-NN': 'month' });
  });

  it('hands over how names are read where the target has no reading of its own', async () => {
    const { written } = await carry([
      target({ read: { 'NN-YYYY': 'issue', 'YYYY-NN': null } }),
      source(2, { read: { 'NN-YYYY': 'month', 'YYYY-NN': 'month', 'YYYY/NN': null } }),
    ]);

    expect(written!.issueNaming.read).toEqual({ 'NN-YYYY': 'issue', 'YYYY-NN': 'month', 'YYYY/NN': null });
  });

  it('leaves the target waiting for a pass when an issue it takes over waits for one', async () => {
    expect((await carry([target(), source(2, { pending: true })])).written!.issueNaming.pending).toBe(true);
    expect((await carry([target({ pending: false }), source(2, { pending: false })])).written!.issueNaming.pending).toBe(false);
  });

  it('writes nothing for a book series on either side, or with nothing to take over', async () => {
    expect((await carry([{ ...target(), kind: 'books' }, source(2)])).update).not.toHaveBeenCalled();
    expect((await carry([target(), { ...source(2, { answers: { 'NN-YYYY': 'month' } }), kind: 'books' }])).update).not.toHaveBeenCalled();
    expect((await carry([target()])).update).not.toHaveBeenCalled();
    expect((await carry([source(2)])).update).not.toHaveBeenCalled();
  });
});
