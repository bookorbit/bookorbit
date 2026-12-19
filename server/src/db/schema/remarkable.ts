import { boolean, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

import { users } from './auth';

export const remarkableUserSettings = pgTable('remarkable_user_settings', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  deviceToken: text('device_token'),
  enabled: boolean('enabled').notNull().default(true),
  targetFolder: text('target_folder').notNull().default(''),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdateFn(() => new Date()),
});

export type RemarkableUserSetting = typeof remarkableUserSettings.$inferSelect;
export type NewRemarkableUserSetting = typeof remarkableUserSettings.$inferInsert;
