import { boolean, index, integer, jsonb, pgTable, real, serial, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';

import type { EntityType } from '@bookorbit/types';

import { users } from './auth';

export const dismissedDuplicatePairs = pgTable(
  'dismissed_duplicate_pairs',
  {
    id: serial('id').primaryKey(),
    entityType: varchar('entity_type', { length: 50 }).notNull(),
    entityIdA: integer('entity_id_a').notNull(),
    entityIdB: integer('entity_id_b').notNull(),
    reason: text('reason'),
    dismissedBy: integer('dismissed_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('dismissed_duplicate_pairs_unique').on(t.entityType, t.entityIdA, t.entityIdB),
    index('dismissed_duplicate_pairs_entity_a_idx').on(t.entityType, t.entityIdA),
    index('dismissed_duplicate_pairs_entity_b_idx').on(t.entityType, t.entityIdB),
  ],
);

export type DismissedDuplicatePair = typeof dismissedDuplicatePairs.$inferSelect;
export type NewDismissedDuplicatePair = typeof dismissedDuplicatePairs.$inferInsert;

export const dismissedInlineDuplicatePairs = pgTable(
  'dismissed_inline_duplicate_pairs',
  {
    id: serial('id').primaryKey(),
    entityType: varchar('entity_type', { length: 50 }).notNull(),
    valueA: varchar('value_a', { length: 500 }).notNull(),
    valueB: varchar('value_b', { length: 500 }).notNull(),
    reason: text('reason'),
    dismissedBy: integer('dismissed_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('dismissed_inline_duplicate_pairs_unique').on(t.entityType, t.valueA, t.valueB),
    index('dismissed_inline_pairs_entity_a_idx').on(t.entityType, t.valueA),
    index('dismissed_inline_pairs_entity_b_idx').on(t.entityType, t.valueB),
  ],
);

export type DismissedInlineDuplicatePair = typeof dismissedInlineDuplicatePairs.$inferSelect;
export type NewDismissedInlineDuplicatePair = typeof dismissedInlineDuplicatePairs.$inferInsert;

export const entityDuplicateCandidates = pgTable(
  'entity_duplicate_candidates',
  {
    id: serial('id').primaryKey(),
    entityType: varchar('entity_type', { length: 50 }).notNull(),
    entityIdA: integer('entity_id_a').notNull(),
    entityIdB: integer('entity_id_b').notNull(),
    simScore: real('sim_score').notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('entity_duplicate_candidates_unique').on(t.entityType, t.entityIdA, t.entityIdB),
    index('entity_dup_candidates_type_sim_idx').on(t.entityType, t.simScore),
    index('entity_dup_candidates_entity_a_idx').on(t.entityType, t.entityIdA),
    index('entity_dup_candidates_entity_b_idx').on(t.entityType, t.entityIdB),
  ],
);

export type EntityDuplicateCandidate = typeof entityDuplicateCandidates.$inferSelect;
export type NewEntityDuplicateCandidate = typeof entityDuplicateCandidates.$inferInsert;

export const entityDuplicateScanStatus = pgTable('entity_duplicate_scan_status', {
  entityType: varchar('entity_type', { length: 50 }).primaryKey(),
  isComputing: boolean('is_computing').notNull().default(false),
  computedAt: timestamp('computed_at', { withTimezone: true }),
  totalPairs: integer('total_pairs'),
  threshold: real('threshold'),
  processedCount: integer('processed_count'),
  totalCount: integer('total_count'),
  errorMessage: text('error_message'),
});

export type EntityDuplicateScanStatus = typeof entityDuplicateScanStatus.$inferSelect;

/** A name that arrives with a book and what it becomes: one name after a merge, several after a split. */
export const nameRules = pgTable(
  'name_rules',
  {
    id: serial('id').primaryKey(),
    kind: varchar('kind', { length: 50 }).$type<EntityType>().notNull(),
    fromName: varchar('from_name', { length: 500 }).notNull(),
    /** `fromName` with spaces and capitals evened out, which is how arriving names are matched. */
    fromKey: varchar('from_key', { length: 500 }).notNull(),
    toNames: text('to_names').array().notNull(),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('name_rules_kind_from_key_unique').on(t.kind, t.fromKey),
    index('name_rules_created_at_idx').on(t.createdAt, t.id),
    index('name_rules_created_by_idx').on(t.createdBy),
  ],
);

export type NameRuleRow = typeof nameRules.$inferSelect;
export type NewNameRuleRow = typeof nameRules.$inferInsert;

/** What a merge took away, kept for a day so it can be put back. */
export const nameUndos = pgTable(
  'name_undos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: varchar('kind', { length: 50 }).$type<EntityType>().notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    snapshot: jsonb('snapshot').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('name_undos_expires_at_idx').on(t.expiresAt), index('name_undos_user_id_idx').on(t.userId)],
);

export type NameUndoRow = typeof nameUndos.$inferSelect;

/** When a genre on the metadata blocklist was blocked. The blocklist itself stays in the metadata settings. */
export const genreBlocks = pgTable(
  'genre_blocks',
  {
    /** The genre in lower case, as the blocklist compares it. */
    token: varchar('token', { length: 200 }).primaryKey(),
    booksChanged: integer('books_changed').notNull().default(0),
    blockedBy: integer('blocked_by').references(() => users.id, { onDelete: 'set null' }),
    blockedAt: timestamp('blocked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('genre_blocks_blocked_by_idx').on(t.blockedBy)],
);

export type GenreBlockRow = typeof genreBlocks.$inferSelect;
