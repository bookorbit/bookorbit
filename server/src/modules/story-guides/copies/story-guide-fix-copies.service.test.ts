import type { StoryGuideFixRow } from '../../../db/schema';
import type { StoryGuideFixCopy, StoryGuideFixesRepository } from '../fixes/story-guide-fixes.repository';
import { packPlaces, PlaceTranslator, type GuidePlaces } from './carried-guide';
import type { StoryGuideCopiesRepository } from './story-guide-copies.repository';
import { StoryGuideFixCopies, translateFix } from './story-guide-fix-copies.service';

const places: GuidePlaces = {
  places: [
    [
      { s: 2, o: 10, q: 'some words here' },
      { s: 5, o: 12, q: 'some words here' },
    ],
    [
      { s: 2, end: true },
      { s: 5, end: true },
    ],
    [{ s: 3, end: true }, null],
  ],
  sourceSections: [2, 3],
  copySections: [5, 6],
};

function fix(overrides: Partial<StoryGuideFixRow> = {}): StoryGuideFixRow {
  return {
    id: '1',
    textKey: 'source',
    kind: 'hide',
    target: { key: 'someone', names: [] },
    data: {},
    fromSection: null,
    fromOffset: null,
    clientUpdatedAt: new Date('2026-12-01T10:00:00Z'),
    madeAt: new Date('2026-12-01T10:00:00Z'),
    deleted: false,
    updatedBy: 7,
    revision: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as StoryGuideFixRow;
}

const later = new Date('2026-12-01T11:00:00Z');

describe('translateFix', () => {
  const toCopy = new PlaceTranslator(places, 'to-copy');

  it('keeps who and when, and takes its places along', () => {
    expect(translateFix(fix({ fromSection: 3, fromOffset: 0 }), toCopy)).toEqual({
      id: '1',
      kind: 'hide',
      target: { key: 'someone', names: [] },
      data: {},
      fromSection: 6,
      fromOffset: 0,
      clientUpdatedAt: fix().clientUpdatedAt,
      madeAt: fix().madeAt,
      deleted: false,
      updatedBy: 7,
    });
    expect(translateFix(fix({ kind: 'line', data: { through: { s: 2, o: 10, q: 'some words here' } } }), toCopy)?.data).toEqual({
      through: { s: 5, o: 12, q: 'some words here' },
    });
  });

  it('leaves out a line with no place there, but still takes its delete', () => {
    const line = { kind: 'line', data: { through: { s: 3, end: true } } } as const;
    expect(translateFix(fix(line), toCopy)).toBeNull();
    expect(translateFix(fix({ ...line, deleted: true }), toCopy)).toMatchObject({ deleted: true });
  });
});

describe('StoryGuideFixCopies', () => {
  function setup(
    rows: Record<string, StoryGuideFixRow[]>,
    family: { sourceKey: string; copies: string[] } | null = { sourceKey: 'source', copies: ['copy', 'other'] },
  ) {
    const written: Record<string, StoryGuideFixCopy[]> = {};
    const fixes = {
      listAll: vi.fn((key: string) => Promise.resolve(rows[key] ?? [])),
      copyIn: vi.fn((key: string, copies: StoryGuideFixCopy[]) => {
        (written[key] ??= []).push(...copies);
        rows[key] = [
          ...(rows[key] ?? []).filter((row) => !copies.some((copy) => copy.id === row.id)),
          ...copies.map((copy) => fix({ ...copy, textKey: key })),
        ];
        return Promise.resolve(copies.length);
      }),
    };
    const copies = {
      family: vi.fn().mockResolvedValue(family),
      findMatch: vi.fn().mockResolvedValue({ places: packPlaces(places) }),
    };
    const service = new StoryGuideFixCopies(fixes as unknown as StoryGuideFixesRepository, copies as unknown as StoryGuideCopiesRepository);
    return { service, fixes, copies, written, rows };
  }

  const ids = (rows: { id: string }[] | undefined) => (rows ?? []).map((row) => row.id).sort();

  it('takes a fix made on the guide to every copy, and one made on a copy to the guide and the others', async () => {
    const onSource = setup({ source: [fix()] });
    await onSource.service.spread('source');
    expect(ids(onSource.written.copy)).toEqual(['1']);
    expect(ids(onSource.written.other)).toEqual(['1']);

    const onCopy = setup({ copy: [fix({ id: '2' })] });
    await onCopy.service.spread('copy');
    expect(ids(onCopy.written.source)).toEqual(['2']);
    expect(ids(onCopy.written.other)).toEqual(['2']);
    expect(onCopy.written.copy).toBeUndefined();
  });

  it('lets the newer change win on both sides and does nothing the second time', async () => {
    const { service, fixes, rows } = setup({
      source: [fix({ id: '1', clientUpdatedAt: later, target: { key: 'newer', names: [] } }), fix({ id: '2', target: { key: 'older', names: [] } })],
      copy: [fix({ id: '1', target: { key: 'older', names: [] } }), fix({ id: '2', clientUpdatedAt: later, deleted: true })],
    });
    await service.sync('source', 'copy');
    expect(rows.copy.find((row) => row.id === '1')?.target.key).toBe('newer');
    expect(rows.source.find((row) => row.id === '2')?.deleted).toBe(true);
    fixes.copyIn.mockClear();
    await service.sync('source', 'copy');
    expect(fixes.copyIn).not.toHaveBeenCalled();
  });

  it('does not take the delete of something the other text never had', async () => {
    const { service, fixes } = setup({ source: [fix({ deleted: true })] });
    await service.sync('source', 'copy');
    expect(fixes.copyIn).not.toHaveBeenCalled();
  });

  it('brings back a fix that left with the guide, only when the guide has just arrived', async () => {
    const rows = () => ({ source: [fix()], copy: [fix({ deleted: true })] });
    const later = setup(rows());
    await later.service.sync('source', 'copy');
    expect(later.fixes.copyIn).not.toHaveBeenCalled();
    const arrived = setup(rows());
    await arrived.service.sync('source', 'copy', true);
    expect(arrived.rows.copy[0].deleted).toBe(false);
  });

  it('never fails the write that started it', async () => {
    const { service, copies } = setup({ source: [fix()] });
    copies.family.mockRejectedValue(new Error('gone'));
    await expect(service.spread('source')).resolves.toBeUndefined();
  });

  it('does nothing for a guide without copies', async () => {
    const { service, fixes } = setup({ source: [fix()] }, { sourceKey: 'source', copies: [] });
    await service.spread('source');
    expect(fixes.listAll).not.toHaveBeenCalled();
  });
});
