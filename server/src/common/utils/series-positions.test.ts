import { compareSeriesPositions, compareSeriesRuns, isUnplacedInSeries, seriesRunOf } from '@bookorbit/types';
import { describe, expect, it } from 'vitest';

describe('series positions', () => {
  it('orders issues run by run, then by number', () => {
    const books = [
      { seriesIndex: '2', unit: 'issue', volumeIndex: '3' },
      { seriesIndex: '1', unit: 'issue', volumeIndex: '3' },
      { seriesIndex: '2', unit: 'issue', volumeIndex: '2' },
      { seriesIndex: '1', unit: 'issue', volumeIndex: '2' },
      { seriesIndex: '5', unit: 'issue', volumeIndex: null },
      { seriesIndex: '4', unit: 'volume', volumeIndex: null },
    ];
    expect([...books].sort(compareSeriesPositions).map((book) => `${book.unit}:${book.volumeIndex ?? '-'}:${book.seriesIndex}`)).toEqual([
      'volume:-:4',
      'issue:2:1',
      'issue:2:2',
      'issue:3:1',
      'issue:3:2',
      'issue:-:5',
    ]);
  });

  it('closes the series with books that have neither a unit nor a number', () => {
    const books = [
      { seriesIndex: null, unit: null },
      { seriesIndex: '1', unit: 'issue', volumeIndex: '1' },
      { seriesIndex: null, unit: 'issue', volumeIndex: null },
      { seriesIndex: null, unit: 'volume' },
      { seriesIndex: '3', unit: null },
      { seriesIndex: '2', unit: 'volume' },
    ];
    expect([...books].sort(compareSeriesPositions).map((book) => `${book.unit}:${book.seriesIndex}`)).toEqual([
      'volume:2',
      'null:3',
      'volume:null',
      'issue:1',
      'issue:null',
      'null:null',
    ]);
  });

  it('calls a book unplaced only when it has neither a unit nor a number', () => {
    expect(isUnplacedInSeries({ seriesIndex: null, unit: null })).toBe(true);
    expect(isUnplacedInSeries({ seriesIndex: null })).toBe(true);
    expect(isUnplacedInSeries({ seriesIndex: '0', unit: null })).toBe(false);
    expect(isUnplacedInSeries({ seriesIndex: null, unit: 'issue' })).toBe(false);
  });

  it('never puts a volume or an unclassified book in a run', () => {
    expect(seriesRunOf('volume', '2')).toBeNull();
    expect(seriesRunOf(null, '2')).toBeNull();
    expect(seriesRunOf('chapter', '2')).toBe('2');
  });

  it('orders runs numerically, with no run last', () => {
    expect(['10', null, '2', '2.5'].sort(compareSeriesRuns)).toEqual(['2', '2.5', '10', null]);
  });
});
