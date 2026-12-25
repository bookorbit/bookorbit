import { inferSeriesPositionFromTitle } from './series-position-match';

describe('inferSeriesPositionFromTitle', () => {
  it.each([
    ['Saga v04 (2023) (Digital) (1r0n)', 4, 4],
    ['Sága.V.04-10.Digital', 4, 10],
    ['Saga V4.5', 4.5, 4.5],
    ['[Saga 01-10] Title', 1, 10],
    ['Saga Vol. 3,5 - 5,5', 3.5, 5.5],
    ['Saga - Volume 04', 4, 4],
    ['Saga.Bk_03', 3, 3],
    ['Other Title Part 2-5', 2, 5],
    ['Other Title #03-07', 3, 7],
    ['Other Title V.04 (2023) [Digital]', 4, 4],
    ['Other Title v01-10', 1, 10],
    ['Other Title Vol. 4 v2', 4, 4],
    ['Saga 4 - 2023', 4, 4],
    ['Saga.04.2023.Digital', 4, 4],
    ['Saga v04-10.2023.Digital', 4, 10],
    ['Saga 4 - 978-0-441-01359-3', 4, 4],
    ['Saga 4 - 9780441013593', 4, 4],
    ['Saga 4-2', 4, 4],
  ])('reads %s', (title, from, to) => {
    expect(inferSeriesPositionFromTitle(title, 'Saga')).toEqual({ from, to });
  });

  it.each([
    'V2',
    'Mission v2 Impossible',
    'Mission v2 Impossible (Digital)',
    'Saga v 2',
    'Saga v2a',
    'Saga v2023',
    'Saga 2020-2023',
    'Saga (Complete) [Digital]',
    'Saga version 2',
    'Other Title 01-10',
    'Other Title rev2',
    'Other Title v08 extra',
  ])('does not infer a volume from %s', (title) => {
    expect(inferSeriesPositionFromTitle(title, 'Saga')).toBeNull();
  });

  it('does not read the end of the series name itself as a volume', () => {
    expect(inferSeriesPositionFromTitle('Project V2 (Digital)', 'Project V2')).toBeNull();
  });

  it('needs series context for a short v marker but still recognises explicit markers without it', () => {
    expect(inferSeriesPositionFromTitle('Title v2', null)).toBeNull();
    expect(inferSeriesPositionFromTitle('Title Vol. 4-10', null)).toEqual({ from: 4, to: 10 });
  });
});
