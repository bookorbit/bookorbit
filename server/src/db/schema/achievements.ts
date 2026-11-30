import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgTable, serial, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { users } from './auth';

export const achievements = pgTable(
  'achievements',
  {
    key: varchar('key', { length: 64 }).primaryKey(),
    groupKey: varchar('group_key', { length: 64 }),
    tier: integer('tier'),
    category: varchar('category', { length: 20 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    description: varchar('description', { length: 500 }).notNull(),
    iconName: varchar('icon_name', { length: 50 }).notNull(),
    rarity: varchar('rarity', { length: 20 }).notNull(),
    threshold: integer('threshold'),
    hidden: boolean('hidden').notNull().default(false),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    index('achievements_category_sort_idx').on(t.category, t.sortOrder),
    index('achievements_group_key_idx').on(t.groupKey),
    check('achievements_category_chk', sql`${t.category} in ('reading', 'library', 'exploration', 'dedication', 'devices')`),
    check('achievements_rarity_chk', sql`${t.rarity} in ('common', 'rare', 'epic', 'legendary')`),
    check('achievements_tier_chk', sql`${t.tier} is null or (${t.tier} >= 1 and ${t.tier} <= 4)`),
  ],
);

export type AchievementRow = typeof achievements.$inferSelect;
export type NewAchievement = typeof achievements.$inferInsert;

export const userAchievements = pgTable(
  'user_achievements',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    achievementKey: varchar('achievement_key', { length: 64 })
      .notNull()
      .references(() => achievements.key, { onDelete: 'cascade' }),
    awardedAt: timestamp('awarded_at', { withTimezone: true }).notNull().defaultNow(),
    contextJson: jsonb('context_json'),
    celebrationClaimId: uuid('celebration_claim_id'),
    celebrationClaimedAt: timestamp('celebration_claimed_at', { withTimezone: true }),
    celebratedAt: timestamp('celebrated_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('user_achievements_user_key_uidx').on(t.userId, t.achievementKey),
    index('user_achievements_user_id_idx').on(t.userId),
    index('user_achievements_user_awarded_at_idx').on(t.userId, t.awardedAt),
    index('user_achievements_pending_celebration_idx').on(t.userId, t.celebratedAt, t.awardedAt),
    uniqueIndex('user_achievements_celebration_claim_uidx').on(t.celebrationClaimId),
  ],
);

export type UserAchievementRow = typeof userAchievements.$inferSelect;
export type NewUserAchievement = typeof userAchievements.$inferInsert;

/** A user's latest achievement reset. Reading before `countFrom` no longer counts toward any achievement. */
export const userAchievementResets = pgTable(
  'user_achievement_resets',
  {
    userId: integer('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    // The first day, in the user's own calendar, whose reading counts.
    countFrom: date('count_from', { mode: 'string' }).notNull(),
    // Bumped by every reset, so an evaluation that began before one cannot award after it.
    generation: integer('generation').notNull().default(1),
    resetAt: timestamp('reset_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('user_achievement_resets_generation_chk', sql`${t.generation} >= 1`)],
);

export type UserAchievementResetRow = typeof userAchievementResets.$inferSelect;
