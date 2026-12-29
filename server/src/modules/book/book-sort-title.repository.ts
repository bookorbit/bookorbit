import { Inject, Injectable } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { DB } from '../../db';
import {
  hasStaleBookSortTitles,
  hasStaleSeriesSortNames,
  rebuildBookSortTitleBatch,
  rebuildSeriesSortNameBatch,
  resetManualSortTitles,
} from '../../db/book-sort-title';
import * as schema from '../../db/schema';

const BACKFILL_LOCK = 'bookorbit.book-sort-title-backfill';

interface BackfillBatches {
  books(afterId: number, limit: number): ReturnType<typeof rebuildBookSortTitleBatch>;
  series(afterId: number, limit: number): ReturnType<typeof rebuildSeriesSortNameBatch>;
}

@Injectable()
export class BookSortTitleRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema> & { $client: Pool }) {}

  /** Returns each book's manual Sort Title to an automatic one and answers how many were reset. */
  resetManual(bookIds: readonly number[]): Promise<number> {
    return this.db.transaction((tx) => resetManualSortTitles(tx, bookIds));
  }

  /** A connection-scoped lock keeps workers exclusive while each committed batch can survive a restart. */
  async withBackfillBatches(run: (batches: BackfillBatches) => Promise<void>): Promise<void> {
    if (!(await hasStaleBookSortTitles(this.db)) && !(await hasStaleSeriesSortNames(this.db))) return;

    const client = await this.db.$client.connect();
    let discardConnection = true;
    try {
      const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [BACKFILL_LOCK]);
      if (rows[0]?.locked !== true) {
        discardConnection = false;
        return;
      }
      const db = drizzle(client, { schema });
      try {
        await run({
          books: (afterId, limit) => db.transaction((tx) => rebuildBookSortTitleBatch(tx, afterId, limit)),
          series: (afterId, limit) => db.transaction((tx) => rebuildSeriesSortNameBatch(tx, afterId, limit)),
        });
      } finally {
        const result = await client.query<{ released: boolean }>('SELECT pg_advisory_unlock(hashtext($1)) AS released', [BACKFILL_LOCK]);
        discardConnection = result.rows[0]?.released !== true;
      }
    } finally {
      client.release(discardConnection);
    }
  }
}
