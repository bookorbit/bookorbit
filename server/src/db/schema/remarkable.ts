import { boolean, integer, pgTable, real, serial, text, timestamp, unique } from 'drizzle-orm/pg-core';

import { users } from './auth';
import { bookFiles, books } from './books';

export const remarkableUserSettings = pgTable('remarkable_user_settings', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  deviceToken: text('device_token'),
  transportMode: text('transport_mode').notNull().default('cloud'),
  sshHost: text('ssh_host'),
  sshPort: integer('ssh_port').notNull().default(22),
  sshUsername: text('ssh_username').notNull().default('root'),
  sshPassword: text('ssh_password'),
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

export const remarkableSyncedBooks = pgTable(
  'remarkable_synced_books',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    fileId: integer('file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    remoteId: text('remote_id').notNull(),
    visibleName: text('visible_name').notNull(),
    transportMode: text('transport_mode').notNull().default('ssh'),
    lastSyncedPage: integer('last_synced_page'),
    lastSyncedPercentage: real('last_synced_percentage'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    unique('remarkable_synced_books_user_file_unique').on(t.userId, t.fileId),
    unique('remarkable_synced_books_user_remote_unique').on(t.userId, t.remoteId),
  ],
);

export type RemarkableUserSetting = typeof remarkableUserSettings.$inferSelect;
export type NewRemarkableUserSetting = typeof remarkableUserSettings.$inferInsert;
export type RemarkableSyncedBook = typeof remarkableSyncedBooks.$inferSelect;
export type NewRemarkableSyncedBook = typeof remarkableSyncedBooks.$inferInsert;
