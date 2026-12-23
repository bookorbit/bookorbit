import type { CawpileColumnValues } from '../../common/utils/cawpile.utils';
import { cawpileColumns, cawpileFromColumns } from '../../common/utils/cawpile.utils';
import type { ReadingAttemptRow } from '../../db/schema';

export type MergeableRead = Pick<
  ReadingAttemptRow,
  'startedOn' | 'startInferred' | 'endedOn' | 'rating' | 'ratingExact' | 'externalProvider' | 'externalId'
> &
  CawpileColumnValues;

/** What changes on the kept read. A field left out stays as it is. */
export type ReadMergeChange = Pick<MergeableRead, 'startedOn' | 'startInferred' | 'endedOn'> & Partial<MergeableRead>;

/**
 * What a read becomes when the one before it was the same read. It keeps its own outcome, so one
 * still in progress stays open, and an end nobody recorded stays unknown. Stars and an external id
 * come from the earlier read only where this one has none.
 */
export function mergeEarlierRead(read: MergeableRead, earlier: MergeableRead): ReadMergeChange {
  const starts = [read, earlier].filter((side) => side.startedOn !== null);
  const startedOn = starts.map((side) => side.startedOn!).sort()[0] ?? null;
  const cawpile = cawpileFromColumns(earlier);
  return {
    startedOn,
    // A start either read states is stated.
    startInferred: startedOn !== null && starts.every((side) => side.startedOn !== startedOn || side.startInferred),
    endedOn: read.endedOn !== null && earlier.endedOn !== null && earlier.endedOn > read.endedOn ? earlier.endedOn : read.endedOn,
    ...(read.rating === null && earlier.rating !== null
      ? { rating: earlier.rating, ratingExact: earlier.ratingExact, ...(cawpile ? cawpileColumns(cawpile) : {}) }
      : {}),
    ...(read.externalId === null && earlier.externalId !== null
      ? { externalProvider: earlier.externalProvider, externalId: earlier.externalId }
      : {}),
  };
}
