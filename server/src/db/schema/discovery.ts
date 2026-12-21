import { index, integer, jsonb, pgTable, primaryKey, timestamp, varchar } from 'drizzle-orm/pg-core';
import type { DiscoveryHideReason, DiscoveryMuteKind, DiscoverySource, DiscoveryWork } from '@bookorbit/types';
import { users } from './auth';
import { books } from './books';

/** A suggestion as a reader's lists keep it. Store links are rebuilt from the id on every read, never stored. */
export type StoredDiscoveryWork = Omit<DiscoveryWork, 'links'> & { links: Array<{ source: DiscoverySource; id: string }> };

const reader = () =>
  integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** Suggestions a reader hid. Only rows with a `work` can be listed; the hash alone still hides. */
export const discoveryDismissals = pgTable(
  'discovery_dismissals',
  {
    userId: reader(),
    workHash: varchar('work_hash', { length: 64 }).notNull(),
    reason: varchar('reason', { length: 8 }).$type<DiscoveryHideReason>().notNull().default('hidden'),
    work: jsonb('work').$type<StoredDiscoveryWork>(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workHash] }), index('discovery_dismissals_user_created_idx').on(t.userId, t.createdAt)],
);

/** Suggestions a reader kept for later. A work is never both saved and hidden. */
export const discoverySaved = pgTable(
  'discovery_saved',
  {
    userId: reader(),
    workHash: varchar('work_hash', { length: 64 }).notNull(),
    work: jsonb('work').$type<StoredDiscoveryWork>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workHash] }), index('discovery_saved_user_created_idx').on(t.userId, t.createdAt)],
);

/** Authors and series a reader never wants suggested. `key` is the normalized name. */
export const discoveryMutes = pgTable(
  'discovery_mutes',
  {
    userId: reader(),
    kind: varchar('kind', { length: 8 }).$type<DiscoveryMuteKind>().notNull(),
    key: varchar('key', { length: 500 }).notNull(),
    name: varchar('name', { length: 500 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.key] })],
);

/** Library books a reader does not want Discover to start from. A book they pick by hand still counts. */
export const discoverySeedExclusions = pgTable(
  'discovery_seed_exclusions',
  {
    userId: reader(),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] })],
);
