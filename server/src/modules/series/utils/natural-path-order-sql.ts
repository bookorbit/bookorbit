import { sql } from 'drizzle-orm';

import { bookFiles } from '../../../db/schema';

/**
 * File order as a person reads it, "scan 2" before "scan 10": every run of digits is padded to ten.
 * Longer runs keep their last ten digits for the order only.
 */
export const NATURAL_PATH_ORDER_SQL = sql`regexp_replace(
  regexp_replace(lower(coalesce(${bookFiles.relPath}, '')), '([0-9]+)', '0000000000\\1', 'g'),
  '[0-9]*([0-9]{10})', '\\1', 'g'
) ASC`;
