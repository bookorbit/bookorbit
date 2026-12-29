import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

const DATABASE_PING_QUERY = sql`SELECT 1`;

@Injectable()
export class HealthRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async pingDatabase(): Promise<void> {
    await this.db.execute(DATABASE_PING_QUERY);
  }

  async readDatabaseCollation() {
    const { rows } = await this.db.execute<{ stored: string | null; actual: string | null }>(sql`
      SELECT datcollversion AS stored, pg_catalog.pg_database_collation_actual_version(oid) AS actual
      FROM pg_catalog.pg_database
      WHERE datname = current_database()
    `);
    return rows[0];
  }
}
