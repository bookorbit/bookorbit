import type { Pool, PoolClient } from 'pg';

import { postgresErrorCode } from '../common/utils/db-error.utils';

const MAX_ATTEMPTS = 30;
const RETRY_DELAY_MS = 2_000;
const CANNOT_CONNECT_NOW = '57P03';

export async function waitForMigrationDatabase(pool: Pick<Pool, 'connect'>): Promise<void> {
  // Docker can restart the app before Postgres is ready. Only retry the handshake, never migration SQL.
  for (let attempt = 1; ; attempt++) {
    let client: PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || postgresErrorCode(error) !== CANNOT_CONNECT_NOW) throw error;
      if (attempt === 1) {
        console.warn(
          `[db.migration-connect] [start] sqlState=${CANNOT_CONNECT_NOW} maxAttempts=${MAX_ATTEMPTS} retryDelayMs=${RETRY_DELAY_MS} - waiting for PostgreSQL to accept connections`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      continue;
    }

    client.release();
    return;
  }
}
