import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import * as schema from './schema';

type Db = NodePgDatabase<typeof schema>;
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Postgres logs every cancelled statement in full, about 14 KB for a book listing, so its text is left
 * out of the log for this transaction. Only a superuser may change that setting.
 */
const BEGIN_CANCELLABLE = sql`
  SELECT
    pg_backend_pid() AS pid,
    CASE WHEN current_setting('is_superuser') = 'on' THEN set_config('log_min_error_statement', 'fatal', true) END
`;

/**
 * Runs a read so that aborting `signal` also stops it inside Postgres, which otherwise finishes work
 * nobody is waiting for. Rejects with the signal's reason once it has aborted.
 *
 * Postgres cancels whatever a connection is running, not a given query. So the read holds its
 * connection in a transaction until any cancel request has been answered: one that comes too late
 * finds the connection idle and does nothing, instead of hitting the next query to use it.
 */
export async function runCancellable<T>(db: Db, signal: AbortSignal | undefined, read: (executor: Db | DbTransaction) => Promise<T>): Promise<T> {
  if (!signal) return read(db);
  signal.throwIfAborted();
  try {
    const result = await db.transaction(async (tx) => {
      const backend = await tx.execute<{ pid: number }>(BEGIN_CANCELLABLE);
      signal.throwIfAborted();

      let cancelling: Promise<unknown> | undefined;
      const cancel = () => {
        // Without an answer the read just runs to its end, as it would have anyway.
        cancelling = db.execute(sql`SELECT pg_cancel_backend(${backend.rows[0]!.pid})`).catch(() => undefined);
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        return await read(tx);
      } finally {
        signal.removeEventListener('abort', cancel);
        await cancelling;
      }
    });
    signal.throwIfAborted();
    return result;
  } catch (error) {
    throw signal.aborted ? signal.reason : error;
  }
}
