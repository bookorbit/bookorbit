import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';

import { bookFiles } from './books';
import { bookmarks } from './reader';
import { users } from './auth';

export const koreaderUsers = pgTable(
  'koreader_users',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    username: varchar('username', { length: 100 }).notNull(),
    passwordHash: varchar('password_hash', { length: 255 }).notNull(),
    passwordMd5: varchar('password_md5', { length: 32 }),
    syncEnabled: boolean('sync_enabled').notNull().default(true),
    readAloudDelivery: varchar('read_aloud_delivery', { length: 20 }).$type<'original' | 'audioless_epub'>(),
    // KOReader cannot play audio, so the plugin catalog leaves out books whose only content files are audio.
    hideAudioOnlyBooks: boolean('hide_audio_only_books').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('koreader_users_user_id_uidx').on(t.userId),
    uniqueIndex('koreader_users_username_uidx').on(t.username),
    check('koreader_users_delivery_chk', sql`${t.readAloudDelivery} in ('original', 'audioless_epub')`),
  ],
);

export type KoreaderUser = typeof koreaderUsers.$inferSelect;
export type NewKoreaderUser = typeof koreaderUsers.$inferInsert;

export const koreaderUserSettings = pgTable('koreader_user_settings', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  defaultFileNamingPattern: text('default_file_naming_pattern').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdateFn(() => new Date()),
});

export type KoreaderUserSetting = typeof koreaderUserSettings.$inferSelect;
export type NewKoreaderUserSetting = typeof koreaderUserSettings.$inferInsert;

export const koreaderDeviceProgress = pgTable(
  'koreader_device_progress',
  {
    id: serial('id').primaryKey(),
    bookFileId: integer('book_file_id').references(() => bookFiles.id, { onDelete: 'set null' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    device: varchar('device', { length: 100 }).notNull().default('KOReader'),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    percentage: real('percentage'),
    progress: text('progress'),
    chapterIndex: integer('chapter_index'),
    syncTimestamp: bigint('sync_timestamp', { mode: 'number' }),
    orphaned: boolean('orphaned').notNull().default(false),
    orphanedHash: varchar('orphaned_hash', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('koreader_device_progress_book_user_device_uidx')
      .on(t.bookFileId, t.userId, t.device, t.deviceId)
      .where(sql`${t.orphaned} = false`),
    index('koreader_device_progress_orphaned_hash_idx')
      .on(t.orphanedHash)
      .where(sql`${t.orphaned} = true`),
    index('koreader_device_progress_user_updated_at_idx').on(t.userId, t.updatedAt),
    index('koreader_device_progress_book_file_id_idx')
      .on(t.bookFileId)
      .where(sql`${t.bookFileId} is not null`),
    check('koreader_device_progress_percentage_range_chk', sql`${t.percentage} is null or (${t.percentage} >= 0 and ${t.percentage} <= 1)`),
  ],
);

export type KoreaderDeviceProgress = typeof koreaderDeviceProgress.$inferSelect;
export type NewKoreaderDeviceProgress = typeof koreaderDeviceProgress.$inferInsert;

export const koreaderDeviceSettings = pgTable(
  'koreader_device_settings',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    fileNamingPattern: text('file_naming_pattern').notNull(),
    seriesFileNamingPattern: text('series_file_naming_pattern'),
    standaloneFileNamingPattern: text('standalone_file_naming_pattern'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.deviceId] }), index('koreader_device_settings_user_id_idx').on(t.userId)],
);

export type KoreaderDeviceSetting = typeof koreaderDeviceSettings.$inferSelect;
export type NewKoreaderDeviceSetting = typeof koreaderDeviceSettings.$inferInsert;

// Retiring a device hides it without touching its synced data. A marker table rather than a
// column because device identity is implicit: a device exists because it has progress, sweep
// or settings rows, so there is no single row to carry the flag.
export const koreaderDeviceRetirements = pgTable(
  'koreader_device_retirements',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    retiredAt: timestamp('retired_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.deviceId] }), index('koreader_device_retirements_user_id_idx').on(t.userId)],
);

// The name a user gave a device. Kept apart from the model the device reports, because that
// model is part of how progress rows are keyed and recognised as a device's own.
export const koreaderDeviceNames = pgTable(
  'koreader_device_names',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.userId, t.deviceId] })],
);

export type KoreaderDeviceName = typeof koreaderDeviceNames.$inferSelect;

export type KoreaderDeviceRetirement = typeof koreaderDeviceRetirements.$inferSelect;
export type NewKoreaderDeviceRetirement = typeof koreaderDeviceRetirements.$inferInsert;

export const bookFileHashHistory = pgTable(
  'book_file_hash_history',
  {
    id: serial('id').primaryKey(),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    fileHash: varchar('file_hash', { length: 32 }).notNull(),
    reason: varchar('reason', { length: 30 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('book_file_hash_history_book_file_id_file_hash_idx').on(t.bookFileId, t.fileHash),
    index('book_file_hash_history_file_hash_idx').on(t.fileHash),
    check(
      'book_file_hash_history_reason_chk',
      sql`${t.reason} in ('file_write', 'external_change', 'rescan', 'kobo_download', 'read_aloud_replace')`,
    ),
  ],
);

export type BookFileHashHistory = typeof bookFileHashHistory.$inferSelect;
export type NewBookFileHashHistory = typeof bookFileHashHistory.$inferInsert;

export const koreaderBookHashLinks = pgTable(
  'koreader_book_hash_links',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    hash: varchar('hash', { length: 32 }).notNull(),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    koreaderTitle: varchar('koreader_title', { length: 500 }),
    koreaderAuthors: text('koreader_authors'),
    koreaderLastOpen: bigint('koreader_last_open', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('koreader_book_hash_links_user_hash_uidx').on(t.userId, t.hash),
    index('koreader_book_hash_links_user_updated_idx').on(t.userId, sql`${t.updatedAt} desc`),
    index('koreader_book_hash_links_book_file_id_idx').on(t.bookFileId),
    check('koreader_book_hash_links_hash_chk', sql`${t.hash} ~ '^[0-9a-f]{32}$'`),
  ],
);

export type KoreaderBookHashLink = typeof koreaderBookHashLinks.$inferSelect;
export type NewKoreaderBookHashLink = typeof koreaderBookHashLinks.$inferInsert;

export const koreaderUnmatchedBooks = pgTable(
  'koreader_unmatched_books',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    hash: varchar('hash', { length: 32 }).notNull(),
    title: varchar('title', { length: 500 }),
    authors: text('authors'),
    lastOpen: bigint('last_open', { mode: 'number' }),
    source: varchar('source', { length: 20 }).notNull().default('statistics'),
    metadataAmbiguous: boolean('metadata_ambiguous').notNull().default(false),
    manualLinkRequested: boolean('manual_link_requested').notNull().default(false),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.hash] }),
    index('koreader_unmatched_books_user_seen_idx').on(t.userId, sql`${t.lastSeenAt} desc`),
    check('koreader_unmatched_books_hash_chk', sql`${t.hash} ~ '^[0-9a-f]{32}$'`),
    check('koreader_unmatched_books_source_chk', sql`${t.source} in ('current_file', 'file', 'statistics')`),
  ],
);

export type KoreaderUnmatchedBook = typeof koreaderUnmatchedBooks.$inferSelect;
export type NewKoreaderUnmatchedBook = typeof koreaderUnmatchedBooks.$inferInsert;

// Tracks which devices have reported a given unmatched hash. Modeled as a proper many-to-many
// join (rather than a single "last device" column) so a hash shared across multiple devices
// isn't incorrectly dropped when only one of those devices is removed.
export const koreaderUnmatchedBookDevices = pgTable(
  'koreader_unmatched_book_devices',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    hash: varchar('hash', { length: 32 }).notNull(),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.hash, t.deviceId] }),
    index('koreader_unmatched_book_devices_user_device_idx').on(t.userId, t.deviceId),
    foreignKey({
      columns: [t.userId, t.hash],
      foreignColumns: [koreaderUnmatchedBooks.userId, koreaderUnmatchedBooks.hash],
      name: 'koreader_unmatched_book_devices_user_hash_fk',
    }).onDelete('cascade'),
    check('koreader_unmatched_book_devices_hash_chk', sql`${t.hash} ~ '^[0-9a-f]{32}$'`),
  ],
);

export type KoreaderUnmatchedBookDevice = typeof koreaderUnmatchedBookDevices.$inferSelect;
export type NewKoreaderUnmatchedBookDevice = typeof koreaderUnmatchedBookDevices.$inferInsert;

export const bookFileChapters = pgTable(
  'book_file_chapters',
  {
    id: serial('id').primaryKey(),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    chapterIndex: integer('chapter_index').notNull(),
    title: varchar('title', { length: 500 }),
    href: varchar('href', { length: 1000 }),
    spineIndex: integer('spine_index'),
    extractorVersion: integer('extractor_version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('book_file_chapters_book_file_id_chapter_index_uidx').on(t.bookFileId, t.chapterIndex),
    index('book_file_chapters_book_file_id_idx').on(t.bookFileId),
  ],
);

export type BookFileChapter = typeof bookFileChapters.$inferSelect;
export type NewBookFileChapter = typeof bookFileChapters.$inferInsert;

export const koreaderPageStats = pgTable(
  'koreader_page_stats',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    page: integer('page').notNull(),
    // Device-reported unix seconds; part of the dedup key, stored verbatim (device clock accepted as-is).
    startTime: bigint('start_time', { mode: 'number' }).notNull(),
    durationSeconds: integer('duration_seconds').notNull(),
    totalPages: integer('total_pages').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('kps_user_file_device_page_start_uidx').on(t.userId, t.bookFileId, t.deviceId, t.page, t.startTime),
    index('kps_user_file_device_start_idx').on(t.userId, t.bookFileId, t.deviceId, t.startTime),
    // Serves the device-agnostic lookup that decides which device's row owns an event one
    // device-to-device statistics copy left on several devices.
    index('kps_user_file_page_start_idx').on(t.userId, t.bookFileId, t.page, t.startTime),
    index('kps_user_id_idx').on(t.userId),
    index('koreader_page_stats_book_file_id_idx').on(t.bookFileId),
    check('koreader_page_stats_duration_nonnegative_chk', sql`${t.durationSeconds} >= 0`),
    check('koreader_page_stats_page_nonnegative_chk', sql`${t.page} >= 0`),
    check('koreader_page_stats_total_pages_positive_chk', sql`${t.totalPages} > 0`),
    check('koreader_page_stats_start_time_positive_chk', sql`${t.startTime} > 0`),
  ],
);

export type KoreaderPageStat = typeof koreaderPageStats.$inferSelect;
export type NewKoreaderPageStat = typeof koreaderPageStats.$inferInsert;

/**
 * Spans of page events whose derived session the reader deleted. Sessions are re-derived from the
 * stored page events whenever a nearby event arrives, and a plugin can upload its history again,
 * so deleting the session row alone does not stick: derivation skips events inside these spans.
 *
 * Keyed on the device key a KOReader session id carries rather than the full device id, because
 * that is all a deleted session row records about the device that produced it.
 *
 * Read but no longer written: deletions of every source now go to `reading_session_deletions`.
 */
export const koreaderSessionTombstones = pgTable(
  'koreader_session_tombstones',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    deviceKey: varchar('device_key', { length: 100 }).notNull(),
    // Unix seconds on the device clock, half-open: [startTime, endTime).
    startTime: bigint('start_time', { mode: 'number' }).notNull(),
    endTime: bigint('end_time', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('kst_user_file_device_start_idx').on(t.userId, t.bookFileId, t.deviceKey, t.startTime),
    index('koreader_session_tombstones_book_file_id_idx').on(t.bookFileId),
    check('koreader_session_tombstones_range_chk', sql`${t.endTime} > ${t.startTime}`),
  ],
);

export const koreaderDeviceSweeps = pgTable(
  'koreader_device_sweeps',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    deviceModel: varchar('device_model', { length: 100 }).notNull().default('KOReader'),
    pluginVersion: varchar('plugin_version', { length: 20 }),
    lastSweepAt: timestamp('last_sweep_at', { withTimezone: true }).notNull(),
    lastSweepBooksMatched: integer('last_sweep_books_matched').notNull().default(0),
    lastSweepPageStats: integer('last_sweep_page_stats').notNull().default(0),
    lastSweepAnnotations: integer('last_sweep_annotations').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.deviceId] }), index('kds_user_id_idx').on(t.userId)],
);

export type KoreaderDeviceSweep = typeof koreaderDeviceSweeps.$inferSelect;
export type NewKoreaderDeviceSweep = typeof koreaderDeviceSweeps.$inferInsert;

/**
 * One row per (bookmark, device): what a KOReader device holds locally, and under
 * which local identity. It is what lets a bookmark absent from a device's key set
 * be recognised as a device-side deletion, and what stops an already-delivered
 * bookmark from being pushed again.
 */
export const koreaderBookmarkLinks = pgTable(
  'koreader_bookmark_links',
  {
    id: serial('id').primaryKey(),
    bookmarkId: integer('bookmark_id')
      .notNull()
      .references(() => bookmarks.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    // md5 hex of `${deviceDatetime}|${devicePos}` as the device computed it.
    koreaderKey: varchar('koreader_key', { length: 32 }).notNull(),
    deviceDatetime: varchar('device_datetime', { length: 19 }),
    appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('koreader_bookmark_links_bookmark_device_uidx').on(t.bookmarkId, t.deviceId),
    // Non-unique for the same reason annotation_sync_state's key index is: the same
    // device key can legitimately exist for two books (one file scanned into two
    // libraries), and lookups are book-scoped anyway.
    index('koreader_bookmark_links_user_device_key_idx').on(t.userId, t.deviceId, t.koreaderKey),
    index('koreader_bookmark_links_user_device_idx').on(t.userId, t.deviceId),
    index('koreader_bookmark_links_bookmark_id_idx').on(t.bookmarkId),
  ],
);

export type KoreaderBookmarkLink = typeof koreaderBookmarkLinks.$inferSelect;
export type NewKoreaderBookmarkLink = typeof koreaderBookmarkLinks.$inferInsert;

/**
 * A deliberate server-side progress reset, recorded as a fact rather than as the absence of
 * a reading_progress row. KOReader reads a missing position as "unknown" and answers by
 * pushing its own sidecar back, so a reset that is only a deletion is undone the next time
 * the book is opened on a device.
 *
 * A marker is live until it is retired, and serving it retires nothing: both clients can
 * classify a reset as a backward sync and drop it without saying so, so being handed the
 * position is no evidence the reader ever saw it. What retires a marker is a device that took
 * the reset and then read on, or a web reader write, which is the way out for a device that
 * never pulls.
 *
 * It has to be retired on that signal, and not merely held. The kosync pull carries no device
 * identity, so a marker kept alive past its purpose is answered to every device, and one that
 * already took the reset would be asked to jump back to the start on every sync.
 *
 * While a marker is live a KOReader push still records its per-device row, so nothing the
 * device reports is lost, but it does not move shared progress.
 */
export const koreaderProgressResets = pgTable(
  'koreader_progress_resets',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    resetAt: timestamp('reset_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookFileId] }), index('koreader_progress_resets_book_file_id_idx').on(t.bookFileId)],
);

export type KoreaderProgressReset = typeof koreaderProgressResets.$inferSelect;
export type NewKoreaderProgressReset = typeof koreaderProgressResets.$inferInsert;

/**
 * Which devices have taken a given reset. The kosync pull carries no device identity, so a
 * reset cannot be handed out per device, but the push does carry one and the hold is decided
 * there. That asymmetry is what lets this be per-device without a plugin change: a device is
 * held until its own push shows it at the start, and one device converging says nothing about
 * the others.
 *
 * Rows hang off the marker and cascade with it, so re-arming a reset holds every device again.
 */
export const koreaderProgressResetDevices = pgTable(
  'koreader_progress_reset_devices',
  {
    userId: integer('user_id').notNull(),
    bookFileId: integer('book_file_id').notNull(),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    convergedAt: timestamp('converged_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookFileId, t.deviceId] }),
    foreignKey({
      columns: [t.userId, t.bookFileId],
      foreignColumns: [koreaderProgressResets.userId, koreaderProgressResets.bookFileId],
      name: 'koreader_progress_reset_devices_reset_fk',
    }).onDelete('cascade'),
  ],
);

export type KoreaderProgressResetDevice = typeof koreaderProgressResetDevices.$inferSelect;
export type NewKoreaderProgressResetDevice = typeof koreaderProgressResetDevices.$inferInsert;

export const koreaderDeviceDeliverySettings = pgTable(
  'koreader_device_delivery_settings',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: integer('credential_id')
      .notNull()
      .references(() => koreaderUsers.id, { onDelete: 'cascade' }),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    readAloudDelivery: varchar('read_aloud_delivery', { length: 20 }).$type<'original' | 'audioless_epub'>(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.deviceId] }),
    check('koreader_device_delivery_chk', sql`${t.readAloudDelivery} in ('original', 'audioless_epub')`),
  ],
);
