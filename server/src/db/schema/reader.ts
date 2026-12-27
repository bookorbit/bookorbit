import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  serial,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  AnnotationOrigin,
  AudiobookClientKind,
  CawpileVariant,
  ReadStatus,
  ReadStatusSource,
  ReadingAttemptOrigin,
  ReadingAttemptOutcome,
  ReadingSessionSource,
} from '@bookorbit/types';

import { bookFiles, books } from './books';
import { timestamptz } from './columns';
import { libraries } from './libraries';
import { users } from './auth';

/**
 * A CAWPILE rating: its kind and seven 1-10 scores, all present or all absent. The score is the
 * mean in whole tenths (84 for 8.4), kept so it can be sorted and filtered on.
 */
const cawpileColumns = () => ({
  cawpileVariant: varchar('cawpile_variant', { length: 20 }).$type<CawpileVariant>(),
  cawpileC: smallint('cawpile_c'),
  cawpileA: smallint('cawpile_a'),
  cawpileW: smallint('cawpile_w'),
  cawpileP: smallint('cawpile_p'),
  cawpileI: smallint('cawpile_i'),
  cawpileL: smallint('cawpile_l'),
  cawpileE: smallint('cawpile_e'),
  cawpileScoreTenths: smallint('cawpile_score_tenths').generatedAlwaysAs(
    sql`round((cawpile_c + cawpile_a + cawpile_w + cawpile_p + cawpile_i + cawpile_l + cawpile_e) * 10 / 7.0)::smallint`,
  ),
});

type CawpileColumnSet = Record<
  'cawpileVariant' | 'cawpileC' | 'cawpileA' | 'cawpileW' | 'cawpileP' | 'cawpileI' | 'cawpileL' | 'cawpileE',
  AnyPgColumn
>;

const cawpileChecks = (table: string, t: CawpileColumnSet) => {
  const scores = sql.join([t.cawpileC, t.cawpileA, t.cawpileW, t.cawpileP, t.cawpileI, t.cawpileL, t.cawpileE], sql`, `);
  return [
    check(`${table}_cawpile_variant_chk`, sql`${t.cawpileVariant} is null or ${t.cawpileVariant} in ('fiction', 'nonfiction')`),
    check(`${table}_cawpile_complete_chk`, sql`num_nulls(${t.cawpileVariant}, ${scores}) in (0, 8)`),
    check(`${table}_cawpile_range_chk`, sql`least(${scores}) >= 1 and greatest(${scores}) <= 10`),
  ];
};

export const userBookStatus = pgTable(
  'user_book_status',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    // 'unread' | 'want_to_read' | 'reading' | 'on_hold' | 'rereading' | 'read' | 'skimmed' | 'abandoned'
    status: varchar('status', { length: 20 }).$type<ReadStatus>().notNull().default('unread'),
    // 'auto' (derived from progress) | 'manual' (user-set/imported; protected from progress updates except want_to_read)
    source: varchar('source', { length: 10 }).$type<ReadStatusSource>().notNull().default('auto'),
    startedAt: timestamptz('started_at'),
    finishedAt: timestamptz('finished_at'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId] }),
    index('ubs_user_id_idx').on(t.userId),
    index('ubs_user_status_idx').on(t.userId, t.status),
    index('ubs_book_user_idx').on(t.bookId, t.userId),
    check(
      'user_book_status_status_chk',
      sql`${t.status} in ('unread', 'want_to_read', 'reading', 'on_hold', 'rereading', 'read', 'skimmed', 'abandoned')`,
    ),
    check('user_book_status_source_chk', sql`${t.source} in ('auto', 'manual')`),
    check('user_book_status_finished_after_started_chk', sql`${t.finishedAt} is null or ${t.startedAt} is null or ${t.finishedAt} >= ${t.startedAt}`),
  ],
);

export type UserBookStatusRow = typeof userBookStatus.$inferSelect;
export type NewUserBookStatus = typeof userBookStatus.$inferInsert;

export const readingAttempts = pgTable(
  'reading_attempts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Null once the book is deleted: a finished read outlives it, described by the snapshot below.
    bookId: integer('book_id').references(() => books.id, { onDelete: 'set null' }),
    startedOn: date('started_on', { mode: 'string' }),
    // Whether the start was taken from reading activity. Such a start follows its sessions when the
    // reader changes them; one a person or another service gave never moves.
    startInferred: boolean('start_inferred').notNull().default(false),
    endedOn: date('ended_on', { mode: 'string' }),
    outcome: varchar('outcome', { length: 20 }).$type<ReadingAttemptOutcome>(),
    origin: varchar('origin', { length: 20 }).$type<ReadingAttemptOrigin>().notNull(),
    externalProvider: varchar('external_provider', { length: 40 }),
    externalId: varchar('external_id', { length: 255 }),
    // This read's own 1-5 stars. The book's rating follows its latest finished read.
    rating: smallint('rating'),
    ratingExact: real('rating_exact'),
    ...cawpileColumns(),
    // Written just before the book is deleted, so the read can still be named afterwards.
    bookTitleSnapshot: varchar('book_title_snapshot', { length: 1000 }),
    // A JSON array of names: author names can contain commas.
    bookAuthorsSnapshot: text('book_authors_snapshot'),
    bookFormatSnapshot: varchar('book_format_snapshot', { length: 20 }),
    bookPageCountSnapshot: integer('book_page_count_snapshot'),
    bookLibraryIdSnapshot: integer('book_library_id_snapshot'),
    bookRemovedAt: timestamp('book_removed_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('reading_attempts_user_book_idx').on(t.userId, t.bookId, t.id),
    index('reading_attempts_book_id_idx').on(t.bookId),
    index('reading_attempts_user_outcome_ended_idx').on(t.userId, t.outcome, t.endedOn),
    uniqueIndex('reading_attempts_one_active_uidx')
      .on(t.userId, t.bookId)
      .where(sql`${t.outcome} is null and ${t.deletedAt} is null`),
    uniqueIndex('reading_attempts_external_uidx')
      .on(t.userId, t.externalProvider, t.externalId)
      .where(sql`${t.externalProvider} is not null and ${t.externalId} is not null`),
    check('reading_attempts_outcome_chk', sql`${t.outcome} is null or ${t.outcome} in ('completed', 'skimmed', 'abandoned')`),
    check('reading_attempts_origin_chk', sql`${t.origin} in ('manual', 'bookorbit', 'kobo', 'koreader', 'hardcover', 'migration')`),
    check('reading_attempts_end_after_start_chk', sql`${t.endedOn} is null or ${t.startedOn} is null or ${t.endedOn} >= ${t.startedOn}`),
    check('reading_attempts_closed_has_outcome_chk', sql`${t.endedOn} is null or ${t.outcome} is not null`),
    check('reading_attempts_rating_range_chk', sql`${t.rating} is null or (${t.rating} >= 1 and ${t.rating} <= 5)`),
    check(
      'reading_attempts_rating_exact_chk',
      sql`${t.ratingExact} is null or (${t.ratingExact} in (0.5, 1.5, 2.5, 3.5, 4.5) and ${t.rating} is not null and ${t.rating} = ceil(${t.ratingExact}))`,
    ),
    ...cawpileChecks('reading_attempts', t),
  ],
);

export type ReadingAttemptRow = typeof readingAttempts.$inferSelect;
export type NewReadingAttempt = typeof readingAttempts.$inferInsert;

export const userBookRatings = pgTable(
  'user_book_ratings',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    rating: integer('rating'),
    ratingExact: real('rating_exact'),
    ...cawpileColumns(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId] }),
    index('ubr_user_id_idx').on(t.userId),
    index('ubr_book_id_idx').on(t.bookId),
    index('ubr_book_user_rating_idx').on(t.bookId, t.userId),
    check('user_book_ratings_rating_range_chk', sql`${t.rating} is null or (${t.rating} >= 1 and ${t.rating} <= 5)`),
    check(
      'user_book_ratings_rating_exact_chk',
      sql`${t.ratingExact} is null or (${t.ratingExact} in (0.5, 1.5, 2.5, 3.5, 4.5) and ${t.rating} is not null and ${t.rating} = ceil(${t.ratingExact}))`,
    ),
    ...cawpileChecks('user_book_ratings', t),
  ],
);

export type UserBookRatingRow = typeof userBookRatings.$inferSelect;
export type NewUserBookRating = typeof userBookRatings.$inferInsert;

export const userBookNotes = pgTable(
  'user_book_notes',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    note: text('note'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId] }),
    index('ubn_user_id_idx').on(t.userId),
    index('ubn_book_id_idx').on(t.bookId),
    index('ubn_book_user_idx').on(t.bookId, t.userId),
    check('user_book_notes_note_length_chk', sql`${t.note} is null or char_length(${t.note}) <= 10000`),
  ],
);

export type UserBookNoteRow = typeof userBookNotes.$inferSelect;
export type NewUserBookNote = typeof userBookNotes.$inferInsert;

export const bookJournalEntries = pgTable(
  'book_journal_entries',
  {
    id: serial('id').primaryKey(),
    // Client-generated, so an entry written offline can be retried without duplicating it.
    clientId: uuid('client_id').notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    quote: text('quote'),
    chapterTitle: varchar('chapter_title', { length: 500 }),
    positionPercent: real('position_percent'),
    cfi: varchar('cfi', { length: 2000 }),
    positionSeconds: real('position_seconds'),
    // Client-supplied for an entry captured offline, so it gets the decoder that reads any year.
    createdAt: timestamptz('created_at')
      .default(sql`now()`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    // Trash. Restorable until permanently deleted.
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('book_journal_entries_user_client_id_uidx').on(t.userId, t.clientId),
    index('book_journal_entries_user_book_created_active_idx')
      .on(t.userId, t.bookId, t.createdAt)
      .where(sql`${t.deletedAt} is null`),
    index('book_journal_entries_user_created_active_idx')
      .on(t.userId, t.createdAt)
      .where(sql`${t.deletedAt} is null`),
    index('book_journal_entries_book_id_idx').on(t.bookId),
    check('book_journal_entries_body_length_chk', sql`char_length(${t.body}) between 1 and 10000`),
    check('book_journal_entries_quote_length_chk', sql`${t.quote} is null or char_length(${t.quote}) <= 5000`),
    check(
      'book_journal_entries_position_percent_range_chk',
      sql`${t.positionPercent} is null or (${t.positionPercent} >= 0 and ${t.positionPercent} <= 100)`,
    ),
    check('book_journal_entries_position_seconds_nonnegative_chk', sql`${t.positionSeconds} is null or ${t.positionSeconds} >= 0`),
  ],
);

export type BookJournalEntryRow = typeof bookJournalEntries.$inferSelect;
export type NewBookJournalEntry = typeof bookJournalEntries.$inferInsert;

export const readingProgress = pgTable(
  'reading_progress',
  {
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    percentage: real('percentage').notNull().default(0),
    // EPUB: CFI string pinpoints exact location
    cfi: varchar('cfi', { length: 2000 }),
    // PDF / CBX / CBR: 1-based page number
    pageNumber: integer('page_number'),
    // Audio: playback position in seconds
    positionSeconds: real('position_seconds'),
    // EPUB3 media overlay: SMIL text fragment and spine section for exact narration resume
    mediaOverlayFragment: varchar('media_overlay_fragment', { length: 4096 }),
    mediaOverlaySectionIndex: integer('media_overlay_section_index'),
    // Kobo: spine XHTML resource used as Location.Source
    koboLocationSource: varchar('kobo_location_source', { length: 4096 }),
    // Kobo: exact bookmark location kind/value, usually KoboSpan + kobo.x.y for KEPUB
    koboLocationType: varchar('kobo_location_type', { length: 64 }),
    koboLocationValue: varchar('kobo_location_value', { length: 255 }),
    // Kobo: progress within Location.Source
    koboContentSourceProgressPercent: real('kobo_content_source_progress_percent'),
    // KOReader: XPointer progress string generated from the EPUB DOM
    koreaderProgress: text('koreader_progress'),
    // The device, app or browser the position above came from, as KOReader names it when it offers
    // to jump there. Every write that moves the position sets it, to null when it cannot tell, so
    // it never names a client that was not the last one there.
    savedFrom: varchar('saved_from', { length: 100 }),
    // EPUB3 narration keeps its own progress beside the text position above, because the two move
    // independently: a reader can be at 32% by eye and a minute into the narration. They shared
    // `percentage` and `cfi` until a read-along resume wrote the narration marker over a page the
    // reader had actually reached.
    narrationPercentage: real('narration_percentage'),
    narrationUpdatedAt: timestamp('narration_updated_at', { withTimezone: true }),
    // When the text position last moved, as distinct from `last_read_at`, which advances for
    // narration writes too. The pair is what tells a client which of the two is the fresher.
    textUpdatedAt: timestamp('text_updated_at', { withTimezone: true }),
    // Last time this row was written by the web reader or Kobo. The KOReader sync path
    // deliberately freezes it so it stays a reliable "last local write" marker to compare
    // against koreader_device_progress.updatedAt, so it is NOT a last-read timestamp.
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    // Last time the user actually read this file, from any client. Advances on every write
    // unless a path opts out, because some writes (Kobo location stamping) are bookkeeping
    // rather than reading. This is the column "last read" ordering must use.
    lastReadAt: timestamp('last_read_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.bookFileId, t.userId] }),
    index('reading_progress_user_id_idx').on(t.userId),
    index('reading_progress_user_last_read_at_idx').on(t.userId, t.lastReadAt),
    check('reading_progress_percentage_range_chk', sql`${t.percentage} >= 0 and ${t.percentage} <= 100`),
    check('reading_progress_page_number_nonnegative_chk', sql`${t.pageNumber} is null or ${t.pageNumber} >= 0`),
    check('reading_progress_position_seconds_nonnegative_chk', sql`${t.positionSeconds} is null or ${t.positionSeconds} >= 0`),
    check(
      'reading_progress_media_overlay_section_index_nonnegative_chk',
      sql`${t.mediaOverlaySectionIndex} is null or ${t.mediaOverlaySectionIndex} >= 0`,
    ),
    check(
      'reading_progress_kobo_content_source_progress_range_chk',
      sql`${t.koboContentSourceProgressPercent} is null or (${t.koboContentSourceProgressPercent} >= 0 and ${t.koboContentSourceProgressPercent} <= 100)`,
    ),
    check(
      'reading_progress_narration_percentage_range_chk',
      sql`${t.narrationPercentage} is null or (${t.narrationPercentage} >= 0 and ${t.narrationPercentage} <= 100)`,
    ),
  ],
);

export type ReadingProgress = typeof readingProgress.$inferSelect;
export type NewReadingProgress = typeof readingProgress.$inferInsert;

export const readingSessions = pgTable(
  'reading_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Nullable: manual sessions are book-level and have no file, and a deleted file's sessions are
    // kept book-level when its delete retains them (see `deleteBookFilesWithHashInvalidation`).
    bookFileId: integer('book_file_id').references(() => bookFiles.id, { onDelete: 'cascade' }),
    // The deleted file's format, written when the session outlives its file.
    fileFormatSnapshot: varchar('file_format_snapshot', { length: 20 }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    attemptId: integer('attempt_id').references(() => readingAttempts.id, { onDelete: 'set null' }),
    // Client-generated UUID; used for idempotent retries.
    sessionId: varchar('session_id', { length: 64 }).notNull(),
    // Browser, native iOS, watchOS and Android clients, external readers, or a user-entered session.
    source: varchar('source', { length: 10 }).$type<ReadingSessionSource>(),
    sourceDeviceKey: varchar('source_device_key', { length: 128 }),
    // 'read' (default, manual reading), 'tts' (text-to-speech), or 'listen' (audiobook playback)
    sessionType: varchar('session_type', { length: 20 }).notNull().default('read'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
    // Server-computed from endedAt - startedAt; client-provided timestamps are untrusted for duration.
    durationSeconds: integer('duration_seconds').notNull(),
    // Nullable: CBX with no percentage tracking may omit these.
    progressDelta: real('progress_delta'),
    endProgress: real('end_progress'),
    // Counter-derived sync estimates only: the previous counter push, where the interval the estimate stands for begins.
    syncIntervalStartedAt: timestamp('sync_interval_started_at', { withTimezone: true }),
    // Set once the reader changes the session. No later sync or import may touch the row then, and the
    // three below keep what was first recorded, which device totals are still compared with.
    editedAt: timestamp('edited_at', { withTimezone: true }),
    originalStartedAt: timestamp('original_started_at', { withTimezone: true }),
    originalEndedAt: timestamp('original_ended_at', { withTimezone: true }),
    originalDurationSeconds: integer('original_duration_seconds'),
  },
  (t) => [
    uniqueIndex('rs_user_session_id_uidx').on(t.userId, t.sessionId),
    index('rs_user_started_at_idx').on(t.userId, t.startedAt),
    index('rs_book_file_started_at_idx').on(t.bookFileId, t.startedAt),
    index('rs_user_book_file_idx').on(t.userId, t.bookFileId),
    index('rs_user_book_started_at_idx').on(t.userId, t.bookId, t.startedAt),
    index('rs_user_book_source_device_started_idx').on(t.userId, t.bookId, t.source, t.sourceDeviceKey, t.startedAt),
    index('reading_sessions_book_id_idx').on(t.bookId),
    index('rs_attempt_started_at_idx').on(t.attemptId, t.startedAt),
    check('reading_sessions_source_chk', sql`${t.source} in ('web', 'ios', 'watchos', 'android', 'koreader', 'manual', 'kobo')`),
    check('reading_sessions_duration_seconds_nonnegative_chk', sql`${t.durationSeconds} >= 0`),
    check('reading_sessions_end_progress_range_chk', sql`${t.endProgress} is null or (${t.endProgress} >= 0 and ${t.endProgress} <= 100)`),
    check('reading_sessions_ended_after_started_chk', sql`${t.endedAt} >= ${t.startedAt}`),
    check(
      'reading_sessions_edited_keeps_original_chk',
      sql`${t.editedAt} is null or (${t.originalStartedAt} is not null and ${t.originalEndedAt} is not null and ${t.originalDurationSeconds} is not null)`,
    ),
  ],
);

export type ReadingSession = typeof readingSessions.$inferSelect;
export type NewReadingSession = typeof readingSessions.$inferInsert;

/**
 * Sessions a reader deleted that something could send again: an app retrying an upload, a Kobo or
 * KOReader repeating its history, an import run twice. Each keeps the session as it was first
 * recorded, so the same id is refused and a device total does not bring the time back.
 *
 * Kept by book and not by file: a deleted file can come back, and its history with it.
 */
export const readingSessionDeletions = pgTable(
  'reading_session_deletions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    sessionId: varchar('session_id', { length: 64 }).notNull(),
    source: varchar('source', { length: 10 }).$type<ReadingSessionSource>(),
    sourceDeviceKey: varchar('source_device_key', { length: 128 }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
    durationSeconds: integer('duration_seconds').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('rsd_user_session_id_uidx').on(t.userId, t.sessionId),
    index('rsd_user_book_started_at_idx').on(t.userId, t.bookId, t.startedAt),
    index('rsd_book_id_idx').on(t.bookId),
  ],
);

export type ReadingSessionDeletion = typeof readingSessionDeletions.$inferSelect;

export const readingSessionSyncCursors = pgTable(
  'reading_session_sync_cursors',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    source: varchar('source', { length: 32 }).notNull(),
    sourceDeviceKey: varchar('source_device_key', { length: 128 }).notNull(),
    counter: integer('counter').notNull(),
    generation: integer('generation').notNull().default(0),
    lastModified: timestamp('last_modified', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId, t.source, t.sourceDeviceKey] }),
    index('rssc_book_id_idx').on(t.bookId),
    check('rssc_counter_nonnegative_chk', sql`${t.counter} >= 0`),
    check('rssc_generation_nonnegative_chk', sql`${t.generation} >= 0`),
  ],
);

export type ReadingSessionSyncCursor = typeof readingSessionSyncCursors.$inferSelect;

export const userReadingDailyStats = pgTable(
  'user_reading_daily_stats',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    readingSeconds: integer('reading_seconds').notNull().default(0),
    progressDelta: real('progress_delta').notNull().default(0),
    sessionsCount: integer('sessions_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.libraryId, t.day] }),
    index('urds_user_day_idx').on(t.userId, t.day),
    index('user_reading_daily_stats_library_id_idx').on(t.libraryId),
    check('user_reading_daily_stats_reading_seconds_nonnegative_chk', sql`${t.readingSeconds} >= 0`),
    check('user_reading_daily_stats_sessions_count_nonnegative_chk', sql`${t.sessionsCount} >= 0`),
  ],
);

export type UserReadingDailyStat = typeof userReadingDailyStats.$inferSelect;
export type NewUserReadingDailyStat = typeof userReadingDailyStats.$inferInsert;

export const audiobookProgress = pgTable(
  'audiobook_progress',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    percentage: real('percentage').notNull().default(0),
    currentFileId: integer('current_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    positionSeconds: real('position_seconds').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    operationId: uuid('operation_id'),
    manifestRevision: varchar('manifest_revision', { length: 64 }),
    /** What kind of client saved the position, read from its User-Agent. Null when not known. */
    clientKind: text('client_kind').$type<AudiobookClientKind>(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId] }),
    index('abp_user_id_idx').on(t.userId),
    index('audiobook_progress_book_id_idx').on(t.bookId),
    index('audiobook_progress_current_file_id_idx').on(t.currentFileId),
    check('audiobook_progress_percentage_range_chk', sql`${t.percentage} >= 0 and ${t.percentage} <= 100`),
    check('audiobook_progress_position_seconds_nonnegative_chk', sql`${t.positionSeconds} >= 0`),
    check('audiobook_progress_revision_positive_chk', sql`${t.revision} >= 1`),
  ],
);

export type AudiobookProgress = typeof audiobookProgress.$inferSelect;
export type NewAudiobookProgress = typeof audiobookProgress.$inferInsert;

/** Each account's Up Next: the audiobooks waiting to be played, in play order. */
export const audiobookUpNextItems = pgTable(
  'audiobook_up_next_items',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId] }),
    index('audiobook_up_next_items_user_position_idx').on(t.userId, t.position),
    index('audiobook_up_next_items_book_id_idx').on(t.bookId),
  ],
);

export type AudiobookUpNextItemRow = typeof audiobookUpNextItems.$inferSelect;

// Manifest revisions a client may still hold, keyed to the track layout they describe. A playback
// write naming an older revision is accepted when its positions key matches today's, because the
// change (chapters, tags) did not move any audio. Released iOS never recovers from a 412.
export const audiobookManifestRevisions = pgTable(
  'audiobook_manifest_revisions',
  {
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    revision: varchar('revision', { length: 64 }).notNull(),
    positionsKey: varchar('positions_key', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.revision] }), index('amr_book_created_idx').on(t.bookId, t.createdAt)],
);

export type BookmarkOrigin = 'web' | 'koreader' | 'kobo';

export const userBookReadAloudSyncSettings = pgTable(
  'user_book_read_aloud_sync_settings',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    mode: varchar('mode', { length: 20 }).$type<'auto' | 'disabled'>().notNull().default('auto'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bookId] }),
    index('ubrass_user_id_idx').on(t.userId),
    check('user_book_read_aloud_sync_settings_mode_chk', sql`${t.mode} in ('auto', 'disabled')`),
  ],
);

export type UserBookReadAloudSyncSetting = typeof userBookReadAloudSyncSettings.$inferSelect;
export type NewUserBookReadAloudSyncSetting = typeof userBookReadAloudSyncSettings.$inferInsert;

export const bookmarks = pgTable(
  'bookmarks',
  {
    id: serial('id').primaryKey(),
    clientId: uuid('client_id').notNull().defaultRandom(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    bookFileId: integer('book_file_id').references(() => bookFiles.id, { onDelete: 'set null' }),
    // EPUB: CFI string pinpoints exact location. Null for audio bookmarks.
    cfi: varchar('cfi', { length: 2000 }),
    title: varchar('title', { length: 500 }).notNull(),
    note: text('note'),
    chapterId: varchar('chapter_id', { length: 80 }),
    // Audio: absolute book position in seconds (sum of preceding file durations + offset).
    positionSeconds: real('position_seconds'),
    origin: varchar('origin', { length: 10 }).$type<BookmarkOrigin>().notNull().default('web'),
    // Canonical KOReader xpointer for a device-created bookmark, kept so it returns
    // to devices at its original position instead of surviving a double conversion.
    devicePos: varchar('device_pos', { length: 4000 }),
    // One-based page KOReader/Kobo reported for a device bookmark. Not the PDF anchor below.
    pageno: integer('pageno'),
    // PDF page anchor: zero-based page index within book_file_id. Mutually exclusive with cfi and
    // position_seconds, and never synced to devices.
    pageIndex: integer('page_index'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    // Tombstone. Web reads filter it out; device exchanges need it to propagate
    // a deletion to every other linked device before the row can be purged.
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('bookmarks_user_book_client_id_uidx').on(t.userId, t.bookId, t.clientId),
    index('bookmarks_user_book_idx').on(t.userId, t.bookId),
    index('bookmarks_book_id_idx').on(t.bookId),
    index('bookmarks_deleted_at_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    uniqueIndex('bookmarks_user_book_cfi_uidx')
      .on(t.userId, t.bookId, t.cfi)
      .where(sql`${t.cfi} is not null`),
    uniqueIndex('bookmarks_user_book_pos_uidx')
      .on(t.userId, t.bookId, t.positionSeconds)
      .where(sql`${t.positionSeconds} is not null and ${t.cfi} is null and ${t.deletedAt} is null`),
    uniqueIndex('bookmarks_user_book_file_page_uidx')
      .on(t.userId, t.bookId, t.bookFileId, t.pageIndex)
      .where(sql`${t.pageIndex} is not null and ${t.deletedAt} is null`),
    check('bookmarks_origin_chk', sql`${t.origin} in ('web', 'koreader', 'kobo')`),
    check('bookmarks_page_index_chk', sql`${t.pageIndex} is null or (${t.pageIndex} >= 0 and ${t.cfi} is null and ${t.positionSeconds} is null)`),
  ],
);

export type BookmarkRow = typeof bookmarks.$inferSelect;
export type NewBookmark = typeof bookmarks.$inferInsert;

export const annotations = pgTable(
  'annotations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: integer('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    color: varchar('color', { length: 20 }).notNull().default('yellow'),
    style: varchar('style', { length: 20 }).notNull().default('highlight'),
    note: text('note'),
    chapterTitle: varchar('chapter_title', { length: 500 }),
    origin: varchar('origin', { length: 10 }).$type<AnnotationOrigin>().notNull().default('web'),
    // Bumped on every content mutation (edit, soft delete, restore, device position
    // correction); annotation_sync_state.lastAppliedVersion tracks per-device delivery.
    version: integer('version').notNull().default(1),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    // Device-local "YYYY-MM-DD HH:MM:SS" strings stored verbatim (device has no timezone info).
    // deviceCreatedAt doubles as the KOReader-side identity datetime for synced annotations.
    deviceCreatedAt: varchar('device_created_at', { length: 19 }),
    deviceUpdatedAt: varchar('device_updated_at', { length: 19 }),
    // Real time of the last note, color, style or text change from any client. Device edits are
    // judged against it, since the device strings above mix Kobo UTC with KOReader local time.
    contentUpdatedAt: timestamp('content_updated_at', { withTimezone: true }),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
    // Server-only reader metadata. Deliberately outside `version`, which drives device push-down:
    // no device carries a star, so starring must not re-send the highlight to every device.
    starredAt: timestamp('starred_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('annotations_user_id_idx').on(t.userId),
    index('annotations_user_id_id_idx').on(t.userId, t.id),
    index('annotations_user_book_idx').on(t.userId, t.bookId),
    index('annotations_book_id_idx').on(t.bookId),
    index('annotations_user_book_active_idx')
      .on(t.userId, t.bookId)
      .where(sql`${t.deletedAt} is null`),
    // The annotations hub is an infinite stream ordered newest-first over everything a
    // user owns, so its default query sorts the whole set without this.
    index('annotations_user_created_active_idx')
      .on(t.userId, sql`coalesce(${t.sourceCreatedAt}, ${t.createdAt}) desc`, t.id.desc())
      .where(sql`${t.deletedAt} is null`),
    index('annotations_user_book_created_active_idx')
      .on(t.userId, t.bookId, sql`coalesce(${t.sourceCreatedAt}, ${t.createdAt}) desc`, t.id.desc())
      .where(sql`${t.deletedAt} is null`),
    check('annotations_style_chk', sql`${t.style} in ('highlight', 'underline', 'strikethrough', 'squiggly', 'invert')`),
    check('annotations_origin_chk', sql`${t.origin} in ('web', 'koreader', 'kobo', 'import')`),
  ],
);

export type AnnotationRow = typeof annotations.$inferSelect;
export type NewAnnotation = typeof annotations.$inferInsert;

export const annotationPositions = pgTable(
  'annotation_positions',
  {
    id: serial('id').primaryKey(),
    annotationId: integer('annotation_id')
      .notNull()
      .references(() => annotations.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookFileId: integer('book_file_id').references(() => bookFiles.id, { onDelete: 'set null' }),
    format: varchar('format', { length: 12 }).$type<'cfi' | 'xpointer' | 'pdf' | 'kobo_span' | 'page'>().notNull(),
    pos0: text('pos0'),
    pos1: text('pos1'),
    // exact: structurally resolved and text-verified; repaired: re-anchored via text search;
    // pending: generated but not yet verified by the target renderer; failed: no usable position.
    status: varchar('status', { length: 10 }).$type<'exact' | 'repaired' | 'failed' | 'pending'>().notNull().default('exact'),
    converterVersion: integer('converter_version'),
    extras: jsonb('extras').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('annotation_positions_annotation_format_uidx').on(t.annotationId, t.format),
    index('annotation_positions_user_idx').on(t.userId),
    index('annotation_positions_book_file_id_idx').on(t.bookFileId),
    index('annotation_positions_format_status_idx').on(t.format, t.status),
    check('annotation_positions_format_chk', sql`${t.format} in ('cfi', 'xpointer', 'pdf', 'kobo_span', 'page')`),
    check('annotation_positions_status_chk', sql`${t.status} in ('exact', 'repaired', 'failed', 'pending')`),
    check('annotation_positions_pos0_chk', sql`${t.status} in ('failed', 'pending') or ${t.pos0} is not null`),
  ],
);

export type AnnotationPosition = typeof annotationPositions.$inferSelect;
export type NewAnnotationPosition = typeof annotationPositions.$inferInsert;

export const annotationXpointerFailures = pgTable(
  'annotation_xpointer_failures',
  {
    annotationId: integer('annotation_id')
      .notNull()
      .references(() => annotations.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    annotationVersion: integer('annotation_version').notNull(),
    converterVersion: integer('converter_version').notNull(),
    retryAfter: timestamptz('retry_after').notNull(),
  },
  (t) => [primaryKey({ columns: [t.annotationId, t.bookFileId] }), index('annotation_xpointer_failures_file_idx').on(t.bookFileId)],
);

export type NewAnnotationXpointerFailure = typeof annotationXpointerFailures.$inferInsert;

export interface AnnotationDeviceContent {
  note: string | null;
  color: string | null;
  style: string | null;
}

export const annotationSyncState = pgTable(
  'annotation_sync_state',
  {
    id: serial('id').primaryKey(),
    annotationId: integer('annotation_id')
      .notNull()
      .references(() => annotations.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: varchar('source', { length: 10 }).$type<'koreader' | 'kobo'>().notNull(),
    deviceId: varchar('device_id', { length: 100 }).notNull(),
    // KOReader: md5 hex of `${deviceCreatedAt}|${pos0}` (device-format pos0).
    externalKey: varchar('external_key', { length: 64 }).notNull(),
    externalCreatedAt: varchar('external_created_at', { length: 19 }),
    // 0 = row exists from device upload but nothing pushed yet; otherwise the canonical
    // version this device has acknowledged. Only the exchange ack advances it.
    lastAppliedVersion: integer('last_applied_version').notNull().default(0),
    // What this device last held, in its own terms (palette color, drawer), so an upload can
    // tell the fields it changed from the ones it merely echoes. Null until the first upload or ack.
    deviceContent: jsonb('device_content').$type<AnnotationDeviceContent>(),
    // Kobo only: which clock the served `clientLastModifiedUtc` came from when the device last acked. Before 1 it was a
    // device wall time labelled UTC, which the firmware could rank below its own edit and silently ignore.
    servedClock: smallint('served_clock').notNull().default(0),
    deleteAckedAt: timestamp('delete_acked_at', { withTimezone: true }),
    firstSyncedAt: timestamp('first_synced_at', { withTimezone: true }).defaultNow().notNull(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('annotation_sync_state_annotation_source_device_uidx').on(t.annotationId, t.source, t.deviceId),
    // Non-unique: the same external key can legitimately exist for two different books
    // (the same file scanned into two libraries); lookups are book-scoped.
    index('annotation_sync_state_user_source_device_key_idx').on(t.userId, t.source, t.deviceId, t.externalKey),
    index('annotation_sync_state_user_key_idx').on(t.userId, t.externalKey),
    index('annotation_sync_state_annotation_id_idx').on(t.annotationId),
    check('annotation_sync_state_source_chk', sql`${t.source} in ('koreader', 'kobo')`),
  ],
);

export type AnnotationSyncStateRow = typeof annotationSyncState.$inferSelect;
export type NewAnnotationSyncState = typeof annotationSyncState.$inferInsert;

export const readerDefaultPreferences = pgTable(
  'reader_default_preferences',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    formatGroup: varchar('format_group', { length: 10 }).notNull(),
    settings: jsonb('settings').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('rdp_user_format_idx').on(t.userId, t.formatGroup),
    check('reader_default_preferences_format_group_chk', sql`${t.formatGroup} in ('epub', 'pdf', 'cbx', 'audio')`),
  ],
);

export type ReaderDefaultPreference = typeof readerDefaultPreferences.$inferSelect;
export type NewReaderDefaultPreference = typeof readerDefaultPreferences.$inferInsert;

export const readerPreferences = pgTable(
  'reader_preferences',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookFileId: integer('book_file_id')
      .notNull()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    settings: jsonb('settings').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [uniqueIndex('rp_user_file_idx').on(t.userId, t.bookFileId), index('reader_preferences_book_file_id_idx').on(t.bookFileId)],
);

export type ReaderPreference = typeof readerPreferences.$inferSelect;
export type NewReaderPreference = typeof readerPreferences.$inferInsert;
