import type { DashboardIssueStack } from '@bookorbit/types';

import type { RecentArrival } from './dashboard.repository';

/** Issues added this close to the newest of them arrived together. */
const SAME_ARRIVAL_MS = 24 * 60 * 60 * 1000;

/**
 * The recently added shelf with a magazine's import gathered behind one cover. Without it a run of
 * back issues fills the shelf and hides every book that arrived before them.
 */
export function stackArrivals(arrivals: readonly RecentArrival[], limit: number): { bookIds: number[]; stacks: DashboardIssueStack[] } {
  const bookIds: number[] = [];
  const open = new Map<number, { newest: number; stack: DashboardIssueStack }>();
  const all: DashboardIssueStack[] = [];

  for (const { id, addedAt, seriesId, seriesName } of arrivals) {
    const current = seriesId === null ? undefined : open.get(seriesId);
    if (current && current.newest - addedAt.getTime() <= SAME_ARRIVAL_MS) {
      current.stack.count += 1;
      continue;
    }
    if (bookIds.length >= limit) continue;
    bookIds.push(id);
    if (seriesId === null) continue;
    const stack: DashboardIssueStack = { bookId: id, seriesId, name: seriesName ?? '', count: 1 };
    open.set(seriesId, { newest: addedAt.getTime(), stack });
    all.push(stack);
  }

  return { bookIds, stacks: all.filter((stack) => stack.count > 1) };
}
