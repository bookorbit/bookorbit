import type { IssueNameAnswer, IssueNameShape } from '@bookorbit/types';
import { eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { bookSeries, type MagazineNaming } from './schema';
import type * as schema from './schema';

type Executor = Pick<NodePgDatabase<typeof schema>, 'select' | 'update'>;

/** Folder names kept per magazine. One folder rename a year for a century fits; a runaway import does not. */
const MAX_FOLDER_NAMES = 100;

/**
 * Hands what magazines remember about their file names to the one that takes over their issues: the
 * answers a person gave, and the names their folders go by, so the next issue to arrive joins the
 * renamed magazine instead of starting the old one again.
 */
export async function carryMagazineNaming(executor: Executor, fromSeriesIds: readonly number[], toSeriesId: number): Promise<void> {
  const rows = await executor
    .select({ id: bookSeries.id, kind: bookSeries.kind, normalizedName: bookSeries.normalizedName, issueNaming: bookSeries.issueNaming })
    .from(bookSeries)
    .where(inArray(bookSeries.id, [toSeriesId, ...fromSeriesIds]));
  const target = rows.find((row) => row.id === toSeriesId);
  const sources = rows.filter((row) => row.id !== toSeriesId && row.kind === 'periodical');
  if (target?.kind !== 'periodical' || sources.length === 0) return;

  const merged: MagazineNaming = { ...target.issueNaming };
  for (const { issueNaming } of sources) {
    if (issueNaming?.answers) merged.answers = { ...issueNaming.answers, ...merged.answers };
    for (const [shape, answer] of Object.entries(issueNaming?.read ?? {}) as [IssueNameShape, IssueNameAnswer | null][]) {
      merged.read = { ...merged.read, [shape]: merged.read?.[shape] ?? answer };
    }
    if (issueNaming?.pending) merged.pending = true;
  }
  const names = new Set([...(merged.folderNames ?? []), ...sources.flatMap((row) => [row.normalizedName, ...(row.issueNaming?.folderNames ?? [])])]);
  names.delete(target.normalizedName);
  merged.folderNames = [...names].slice(-MAX_FOLDER_NAMES);
  await executor.update(bookSeries).set({ issueNaming: merged }).where(eq(bookSeries.id, toSeriesId));
}
