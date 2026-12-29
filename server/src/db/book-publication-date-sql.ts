import { sql } from 'drizzle-orm';

import { bookMetadata } from './schema';

export function bookPublicationDateOrderBy(direction: 'ASC' | 'DESC') {
  return sql`coalesce(${bookMetadata.publishedDate}, make_date(${bookMetadata.publishedYear}, 1, 1)) ${sql.raw(direction)} NULLS LAST`;
}
