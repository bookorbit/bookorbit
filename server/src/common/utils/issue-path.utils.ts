import { basename, dirname, join } from 'path';
import { type IssueNameReading, readIssuePath } from '@bookorbit/types';

import type { PatternTokenMetadata } from './pattern-tokens.utils';

const PRECISION_RANK = { year: 1, month: 2, day: 3 } as const;

/**
 * "Wired/2024/03.pdf" is March 2024 only while it sits in its year's folder, and beside "Wired/2023/03.pdf"
 * it would land on the same name. Where a naming pattern would file an issue without the folders its date
 * is in, it keeps as many of them as the date needs.
 */
export function keepIssueFolders(target: string, current: string, metadata: PatternTokenMetadata): string {
  const magazine = metadata.seriesMemberships?.[0];
  if (magazine?.kind !== 'periodical') return target;
  const datedness = (path: string) => dateRank(readIssuePath(path, { seriesName: magazine.seriesName }));
  const needed = datedness(current);
  if (datedness(target) >= needed) return target;

  let folders = '';
  for (let folder = dirname(current); folder !== dirname(folder); folder = dirname(folder)) {
    folders = join(basename(folder), folders);
    const kept = join(dirname(target), folders, basename(target));
    if (datedness(kept) >= needed) return kept;
  }
  return target;
}

/** How much of a date a name gives, a name with two possible dates counting as a month until it is settled. */
function dateRank({ date, twoWay }: IssueNameReading): number {
  return date ? PRECISION_RANK[date.precision] : twoWay ? PRECISION_RANK.month : 0;
}
