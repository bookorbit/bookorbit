import type { SeriesUnit } from '@bookorbit/types';
import { describe, expect, it } from 'vitest';

import type { SeriesMemberRow } from '../series.repository';
import { computeSeriesGaps, resolveLadderRange } from './series-gaps.utils';
import { buildVolumeLadder, countSeriesVolumes } from './series-ladder.utils';

function member(
  bookId: number,
  seriesIndex: string | null,
  status: string | null = null,
  title = `Book ${bookId}`,
  unit: SeriesUnit | null = null,
): SeriesMemberRow {
  return { bookId, seriesIndex, unit, title, status };
}

function chapter(bookId: number, seriesIndex: string, status: string | null = null): SeriesMemberRow {
  return member(bookId, seriesIndex, status, `Chapter ${seriesIndex}`, 'chapter');
}

function volume(bookId: number, seriesIndex: string, status: string | null = null): SeriesMemberRow {
  return member(bookId, seriesIndex, status, `Volume ${seriesIndex}`, 'volume');
}

function build(members: SeriesMemberRow[], opts: { expected?: number | null; truncated?: boolean; bookCount?: number } = {}) {
  return buildVolumeLadder({
    members,
    truncated: opts.truncated ?? false,
    bookCount: opts.bookCount ?? members.length,
    expectedBookCount: opts.expected ?? null,
  });
}

const marks = (ladder: ReturnType<typeof build>) => ladder.volumes.map((v) => v.status).join(',');
const positions = (ladder: ReturnType<typeof build>) => ladder.volumes.map((v) => (v.index === null ? (v.seriesIndex ?? null) : String(v.index)));

describe('buildVolumeLadder', () => {
  it('draws one rung per number between the lowest and highest it holds', () => {
    const ladder = build([member(1, '1', 'read'), member(2, '2', 'reading'), member(3, '4')]);

    expect(marks(ladder)).toBe('read,reading,missing,unread');
    expect(ladder.volumes.map((v) => v.index)).toEqual([1, 2, 3, 4]);
    expect(ladder.gaps).toEqual([3]);
  });

  it('never names a rung the gap finder would not name', () => {
    const cases: { members: SeriesMemberRow[]; expected: number | null }[] = [
      { members: [member(1, '1'), member(2, '3')], expected: null },
      { members: [member(1, '2')], expected: 4 },
      { members: [member(1, '1'), member(2, '2')], expected: 5 },
      { members: [member(1, '1'), member(2, 'x')], expected: 3 },
      { members: [member(1, '0'), member(2, '2')], expected: null },
      { members: [member(1, '1'), member(2, '1.5'), member(3, '2')], expected: null },
    ];

    for (const { members, expected } of cases) {
      const ladder = build(members, { expected });
      const gapsFromLadder = ladder.volumes.filter((v) => v.status === 'missing').map((v) => v.index);
      const indices = members.map((m) => m.seriesIndex).filter((i): i is string => i !== null);
      expect(gapsFromLadder).toEqual(computeSeriesGaps(indices, members.length, expected));
      expect(ladder.gaps).toEqual(computeSeriesGaps(indices, members.length, expected));
    }
  });

  it('runs the ladder from one when a provider total can be trusted', () => {
    const ladder = build([member(1, '2', 'read'), member(2, '3')], { expected: 4 });

    expect(marks(ladder)).toBe('missing,read,unread,missing');
    expect(ladder.gaps).toEqual([1, 4]);
  });

  it('ignores a provider total that the shelf itself contradicts', () => {
    const ladder = build([member(1, '5'), member(2, '6')], { expected: 3 });

    expect(marks(ladder)).toBe('unread,unread');
    expect(ladder.gaps).toEqual([]);
  });

  it('collapses two copies of a volume onto one rung and keeps the furthest read', () => {
    const ladder = build([member(1, '1'), member(2, '1', 'read'), member(3, '2', 'reading'), member(4, '2')]);

    expect(marks(ladder)).toBe('read,reading');
    expect(ladder.volumes[0]!.bookId).toBe(2);
  });

  it('puts books with no number after the numbered ones', () => {
    const ladder = build([member(1, '1', 'read'), member(2, null), member(3, '2.5', 'reading')]);

    expect(positions(ladder)).toEqual(['1', '2.5', null]);
    expect(marks(ladder)).toBe('read,reading,unread');
  });

  it('puts a decimal between the whole numbers around it, as the series page does', () => {
    const ladder = build([
      member(1, '1', 'read'),
      member(2, '2', 'read'),
      member(3, '3', 'read'),
      member(4, '3.1', 'read'),
      member(5, '3.2'),
      member(6, '4'),
    ]);

    expect(positions(ladder)).toEqual(['1', '2', '3', '3.1', '3.2', '4']);
    expect(marks(ladder)).toBe('read,read,read,read,unread,unread');
    expect(ladder.volumes[3]).toEqual({ index: null, seriesIndex: '3.1', bookId: 4, title: 'Book 4', status: 'read' });
    expect(ladder.volumes[5]).toEqual({ index: 4, bookId: 6, title: 'Book 6', status: 'unread' });
  });

  it('keeps decimals in place before the first number, beside a missing one and after the last', () => {
    const ladder = build([member(1, '0.5'), member(2, '1'), member(3, '2.5'), member(4, '4'), member(5, '4.5')]);

    expect(positions(ladder)).toEqual(['0.5', '1', '2', '2.5', '3', '4', '4.5']);
    expect(marks(ladder)).toBe('unread,unread,missing,unread,missing,unread,unread');
  });

  it('reads the part after the point as a number of its own, so 3.10 follows 3.9', () => {
    const ladder = build([member(1, '3'), member(2, '3.10'), member(3, '3.9'), member(4, '3.1'), member(5, '4')]);

    expect(positions(ladder)).toEqual(['3', '3.1', '3.9', '3.10', '4']);
  });

  it('gives a number to every book of a series no range can be drawn for', () => {
    const ladder = build([member(1, '0', 'read'), member(2, '1'), member(3, '1.5'), member(4, '2')]);

    expect(positions(ladder)).toEqual(['0', '1', '1.5', '2']);
    expect(ladder.gaps).toEqual([]);
  });

  it('draws no ladder at all when nothing carries a usable number', () => {
    const ladder = build([member(1, null, 'read'), member(2, null)]);

    expect(ladder.volumes.map((v) => v.index)).toEqual([null, null]);
    expect(ladder.gaps).toEqual([]);
    expect(resolveLadderRange([], 2, null)).toBeUndefined();
  });

  it('refuses to draw a ladder for a series it could not read in full', () => {
    const ladder = build([member(1, '1'), member(2, '9')], { truncated: true, bookCount: 900 });

    expect(ladder.volumes).toEqual([]);
    expect(ladder.truncated).toBe(true);
    expect(ladder.gaps).toEqual([]);
    expect(ladder.next?.bookId).toBe(1);
    expect(ladder.counts).toBeNull();
  });

  it('caps a very long ladder and says so', () => {
    const members = Array.from({ length: 80 }, (_, i) => member(i + 1, String(i + 1)));
    const ladder = build(members);

    expect(ladder.volumes).toHaveLength(60);
    expect(ladder.truncated).toBe(true);
  });

  it('caps a ladder in series order, decimals included', () => {
    const members = Array.from({ length: 80 }, (_, i) => member(i + 1, String(i + 1)));
    const ladder = build([...members, member(81, '1.5'), member(82, '79.5')]);

    expect(ladder.volumes).toHaveLength(60);
    expect(positions(ladder).slice(0, 3)).toEqual(['1', '1.5', '2']);
    expect(positions(ladder).at(-1)).toBe('59');
    expect(ladder.truncated).toBe(true);
  });

  it('counts every volume of a capped ladder, not just the drawn rungs', () => {
    const members = Array.from({ length: 80 }, (_, i) => member(i + 1, String(i + 1), i < 60 ? 'read' : i === 60 ? 'reading' : null));
    members.push(member(81, '1'), member(82, null, 'read'));
    const ladder = build(members);

    expect(ladder.counts).toEqual({ ownedVolumeCount: 81, readVolumeCount: 61, readingVolumeCount: 1 });
    expect(ladder.counts).toEqual(countSeriesVolumes({ members, bookCount: members.length, expectedBookCount: null }));
  });

  describe('next volume', () => {
    it('prefers the one already in progress over an earlier unread one', () => {
      const ladder = build([member(1, '1'), member(2, '2', 'reading')]);
      expect(ladder.next).toEqual({ bookId: 2, index: '2', title: 'Book 2', unit: null, volumeIndex: null });
    });

    it('falls back to the first unread in series order', () => {
      const ladder = build([member(1, '1', 'read'), member(2, '2'), member(3, '3')]);
      expect(ladder.next?.bookId).toBe(2);
    });

    it('offers an unread decimal before the whole number after it', () => {
      const ladder = build([member(1, '1', 'read'), member(2, '1.5'), member(3, '2'), member(4, '3')]);
      expect(ladder.next).toEqual({ bookId: 2, index: '1.5', title: 'Book 2', unit: null, volumeIndex: null });
    });

    it('keeps a half number rather than rounding it onto a rung', () => {
      const ladder = build([member(1, '1', 'read'), member(2, '1.5')]);
      expect(ladder.next).toEqual({ bookId: 2, index: '1.5', title: 'Book 2', unit: null, volumeIndex: null });
    });

    it('is null once every volume is read', () => {
      const ladder = build([member(1, '1', 'read'), member(2, '2', 'read')]);
      expect(ladder.next).toBeNull();
    });
  });
});

describe('countSeriesVolumes', () => {
  it('counts ebook and audiobook copies at the same indexes once', () => {
    const members = [member(1, '1'), member(2, '1', 'read'), member(3, '2', 'reading'), member(4, '2')];

    expect(countSeriesVolumes({ members, bookCount: 4, expectedBookCount: 7 })).toEqual({
      ownedVolumeCount: 2,
      readVolumeCount: 1,
      readingVolumeCount: 1,
    });
  });

  it('uses the furthest status of every numbered volume', () => {
    const members = [member(1, '1', 'reading'), member(2, '1', 'read'), member(3, '2'), member(4, '2', 'read'), member(5, '3', 'reading')];

    expect(countSeriesVolumes({ members, bookCount: 5, expectedBookCount: null })).toEqual({
      ownedVolumeCount: 3,
      readVolumeCount: 2,
      readingVolumeCount: 1,
    });
  });

  it('keeps unnumbered and fractional books independent', () => {
    const members = [member(1, '1', 'read'), member(2, null, 'read'), member(3, null), member(4, '1.5', 'read'), member(5, '1.5')];

    expect(countSeriesVolumes({ members, bookCount: 5, expectedBookCount: null })).toEqual({
      ownedVolumeCount: 5,
      readVolumeCount: 3,
      readingVolumeCount: 0,
    });
  });

  it('matches the ladder fallback when a zero index invalidates its numbered range', () => {
    const members = [member(1, '0', 'read'), member(2, '1'), member(3, '1', 'read')];

    expect(countSeriesVolumes({ members, bookCount: 3, expectedBookCount: null })).toEqual({
      ownedVolumeCount: 3,
      readVolumeCount: 2,
      readingVolumeCount: 0,
    });
  });

  it('returns zero counts for an empty series', () => {
    expect(countSeriesVolumes({ members: [], bookCount: 0, expectedBookCount: null })).toEqual({
      ownedVolumeCount: 0,
      readVolumeCount: 0,
      readingVolumeCount: 0,
    });
  });
});

describe('buildVolumeLadder with volumes and chapters', () => {
  const mixed = [volume(1, '1', 'read'), volume(2, '2', 'read'), volume(3, '3'), chapter(10, '80'), chapter(11, '81'), chapter(12, '83')];

  it('draws only the volumes and counts only them as volumes', () => {
    const ladder = build(mixed, { expected: 3 });

    expect(ladder.volumes.map((slot) => slot.index)).toEqual([1, 2, 3]);
    expect(ladder.counts).toEqual({ ownedVolumeCount: 3, readVolumeCount: 2, readingVolumeCount: 0 });
    expect(ladder.gaps).toEqual([]);
  });

  it('names a missing chapter between owned ones, never the volumes in between', () => {
    expect(build(mixed).chapterGaps).toEqual([82]);
  });

  it('never lets a missing volume hide behind a chapter of the same number', () => {
    const ladder = build([volume(1, '1'), volume(3, '3'), chapter(10, '2')]);

    expect(ladder.gaps).toEqual([2]);
    expect(ladder.chapterGaps).toEqual([]);
  });

  it('does not apply the series total to chapters', () => {
    const ladder = build([chapter(10, '3'), chapter(11, '4')], { expected: 10 });

    expect(ladder.volumes.map((slot) => slot.index)).toEqual([3, 4]);
    expect(ladder.gaps).toEqual([]);
  });

  it('offers a chapter in progress before an unread volume', () => {
    const ladder = build([volume(1, '1'), chapter(10, '80', 'reading')]);

    expect(ladder.next).toEqual({ bookId: 10, index: '80', title: 'Chapter 80', unit: 'chapter', volumeIndex: null });
  });

  it('moves on to the first unread chapter once every volume is read', () => {
    const ladder = build([volume(1, '1', 'read'), volume(2, '2', 'read'), chapter(10, '80'), chapter(11, '81')]);

    expect(ladder.next).toMatchObject({ bookId: 10, unit: 'chapter' });
  });
});

describe('buildVolumeLadder with runs whose issue numbers restart', () => {
  function issue(bookId: number, run: string | null, seriesIndex: string, status: string | null = null): SeriesMemberRow {
    return { bookId, seriesIndex, unit: 'issue', volumeIndex: run, title: `Issue ${run ?? '-'}/${seriesIndex}`, status };
  }

  const doomPatrol = [
    issue(1, '2', '1', 'read'),
    issue(2, '2', '2', 'read'),
    issue(3, '3', '1'),
    issue(4, '3', '2'),
    issue(5, '4', '1'),
    issue(6, '4', '2'),
  ];

  it('counts v2 #1 and v3 #1 as two books', () => {
    expect(countSeriesVolumes({ members: doomPatrol, bookCount: 6, expectedBookCount: null })).toEqual({
      ownedVolumeCount: 6,
      readVolumeCount: 2,
      readingVolumeCount: 0,
    });
  });

  it('draws each run in run order, every rung naming its run', () => {
    const ladder = build(doomPatrol);
    expect(ladder.volumes.map((slot) => `${slot.volumeIndex}:${slot.index}`)).toEqual(['2:1', '2:2', '3:1', '3:2', '4:1', '4:2']);
    expect(ladder.next).toMatchObject({ bookId: 3, index: '1', unit: 'issue', volumeIndex: '3' });
  });

  it('keeps the decimals and unnumbered issues of a run inside that run', () => {
    const ladder = build([
      issue(1, '2', '1', 'read'),
      issue(2, '2', '1.5'),
      issue(3, '2', '2'),
      { ...issue(4, '2', '3'), seriesIndex: null },
      issue(5, '3', '1'),
    ]);

    expect(ladder.volumes.map((slot) => `${slot.volumeIndex}:${slot.index ?? slot.seriesIndex ?? '-'}`)).toEqual([
      '2:1',
      '2:1.5',
      '2:2',
      '2:-',
      '3:1',
    ]);
    expect(ladder.next).toMatchObject({ bookId: 2, index: '1.5', volumeIndex: '2' });
  });

  it('names a gap with its run, never by a bare number another run fills', () => {
    const ladder = build([issue(1, '2', '1'), issue(2, '2', '2'), issue(3, '2', '3'), issue(4, '3', '1'), issue(5, '3', '3')]);
    expect(ladder.gaps).toEqual([]);
    expect(ladder.chapterGaps).toEqual([]);
    expect(ladder.chapterGapPositions).toEqual([{ index: 2, volumeIndex: '3' }]);
    expect(ladder.volumes.filter((slot) => slot.status === 'missing')).toEqual([
      { index: 2, volumeIndex: '3', bookId: null, title: null, status: 'missing' },
    ]);
  });

  it('puts chapters that name no volume after every run, as a run of their own', () => {
    const ladder = build([issue(1, null, '7'), issue(2, '2', '1'), issue(3, null, '9')]);
    expect(ladder.volumes.map((slot) => `${slot.volumeIndex ?? '-'}:${slot.index}`)).toEqual(['2:1', '-:7', '-:8', '-:9']);
    expect(ladder.chapterGapPositions).toEqual([{ index: 8, volumeIndex: null }]);
  });

  it('keeps one run exactly as before, its gaps in the bare-number fields too', () => {
    const ladder = build([issue(1, '2', '1'), issue(2, '2', '3')]);
    expect(ladder.gaps).toEqual([2]);
    expect(ladder.chapterGaps).toEqual([2]);
    expect(ladder.chapterGapPositions).toEqual([{ index: 2, volumeIndex: '2' }]);
  });
});

describe('buildVolumeLadder with specials that have neither a unit nor a number', () => {
  function issue(bookId: number, run: string | null, seriesIndex: string, status: string | null = null): SeriesMemberRow {
    return { bookId, seriesIndex, unit: 'issue', volumeIndex: run, title: `Issue ${run ?? '-'}/${seriesIndex}`, status };
  }

  function special(bookId: number, status: string | null = null): SeriesMemberRow {
    return member(bookId, null, status, `Special ${bookId}`);
  }

  it('draws a special after the issues instead of as the only volume', () => {
    const ladder = build([issue(1, null, '1', 'read'), issue(2, null, '2', 'read'), issue(3, null, '4'), special(9)]);

    expect(ladder.volumes.map((slot) => `${slot.index}:${slot.status}`)).toEqual(['1:read', '2:read', '3:missing', '4:unread', 'null:unread']);
    expect(ladder.counts).toEqual({ ownedVolumeCount: 4, readVolumeCount: 2, readingVolumeCount: 0 });
    expect(ladder.gaps).toEqual([3]);
    expect(ladder.chapterGaps).toEqual([3]);
    expect(ladder.next).toMatchObject({ bookId: 3, unit: 'issue' });
  });

  it('never turns a single run into two, so its gap keeps its bare number', () => {
    const ladder = build([issue(1, '2', '1'), issue(2, '2', '3'), special(9)]);

    expect(ladder.gaps).toEqual([2]);
    expect(ladder.chapterGaps).toEqual([2]);
    expect(ladder.volumes.at(-1)).toEqual({ index: null, bookId: 9, title: 'Special 9', status: 'unread' });
  });

  it('offers the special once every issue is read', () => {
    const ladder = build([issue(1, '1', '1', 'read'), issue(2, '2', '1', 'read'), special(9)]);

    expect(ladder.next).toEqual({ bookId: 9, index: null, title: 'Special 9', unit: null, volumeIndex: null });
  });

  it('keeps a special on the volume line beside real volumes, but offers the chapters first', () => {
    const members = [member(1, '1', 'read', 'Volume 1', 'volume'), chapter(10, '80'), special(9)];
    const ladder = build(members);

    expect(ladder.volumes.map((slot) => slot.bookId)).toEqual([1, 9]);
    expect(ladder.counts).toMatchObject({ ownedVolumeCount: 2, readVolumeCount: 1 });
    expect(ladder.next).toMatchObject({ bookId: 10, unit: 'chapter' });
  });

  it('leaves a series of plain numbers with a special as it was', () => {
    const ladder = build([member(1, '1', 'read'), member(2, '3'), special(9)]);

    expect(ladder.volumes.map((slot) => slot.index)).toEqual([1, 2, 3, null]);
    expect(ladder.gaps).toEqual([2]);
    expect(ladder.next).toMatchObject({ bookId: 2 });
  });
});
