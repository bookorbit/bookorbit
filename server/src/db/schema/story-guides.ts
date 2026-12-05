import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  smallint,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { AiJobModels, StoryGuideCompare, StoryGuideFacts, StoryGuideImportFit } from '@bookorbit/types';

import { aiJobs } from './ai-jobs';
import { users } from './auth';
import { bookFiles, books } from './books';
import { bytea } from './columns';

/** A story section as the text key covers it, for the guide's content check and the build's limits. */
export interface BookFileTextSection {
  /** Index in the reader's `book.sections`. */
  s: number;
  title: string | null;
  /** The section's raw text length, in UTF-16 code units. */
  chars: number;
  /** First 8 hex characters of the SHA-256 of the section's flattened text. */
  h: string;
  /** The story's range in the raw text. */
  start: number;
  end: number;
  words: number;
}

/**
 * What a book file's text is, read once per (size, mtime, extraction version) by the key job, so
 * status and builds never open the file. A metadata write-back changes the bytes and the row is
 * read again, but the text and so the key stay the same.
 */
export const bookFileTexts = pgTable(
  'book_file_texts',
  {
    fileId: integer('file_id')
      .primaryKey()
      .references(() => bookFiles.id, { onDelete: 'cascade' }),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    mtime: timestamp('mtime', { withTimezone: true }),
    extractionVersion: smallint('extraction_version').notNull(),
    /** `ready`, `unreadable` or `too-large`. */
    outcome: varchar('outcome', { length: 16 }).notNull(),
    textKey: varchar('text_key', { length: 64 }),
    /** The key under the previous extraction version, while its guide moves to this one. */
    previousKey: varchar('previous_key', { length: 64 }),
    /** Two-letter code, supported or not; `und` when undetermined. Null on rows read before every language was kept. */
    language: varchar('language', { length: 16 }),
    words: integer('words').notNull().default(0),
    sections: jsonb('sections').$type<BookFileTextSection[]>().notNull().default([]),
    /**
     * The smallest window hashes of the whole text, which find other copies of it, and the version of
     * the rules that made them. Null on rows read before sketches; filled in the background.
     */
    sketch: bigint('sketch', { mode: 'number' }).array(),
    sketchVersion: smallint('sketch_version'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('book_file_texts_text_key_idx').on(t.textKey),
    index('book_file_texts_extraction_version_idx').on(t.extractionVersion),
    index('book_file_texts_sketch_idx').using('gin', t.sketch),
    check('book_file_texts_outcome_chk', sql`${t.outcome} in ('ready', 'unreadable', 'too-large')`),
    check('book_file_texts_ready_key_chk', sql`${t.outcome} <> 'ready' or ${t.textKey} is not null`),
  ],
);

export type BookFileTextRow = typeof bookFileTexts.$inferSelect;
export type NewBookFileTextRow = typeof bookFileTexts.$inferInsert;

/** A story section's title and its letters in the whole text, to say which chapters a copy lacks. */
export interface StoryGuidePrintSection {
  s: number;
  title: string | null;
  from: number;
  to: number;
}

/** What the book was called when its guide's print was made. */
export interface StoryGuideBookHints {
  title: string | null;
  authors: string[];
  isbns: string[];
  series: { name: string; index: string | null } | null;
}

/**
 * What a guide needs to be matched with another copy of its book and placed in it, with no words of
 * the book, so it outlives the file it was built from. One row per guide that is not a copy itself.
 */
export const storyGuidePrints = pgTable(
  'story_guide_prints',
  {
    textKey: varchar('text_key', { length: 64 }).primaryKey(),
    /** `PRINT_VERSION`: the folding and hashes everything here was made with. */
    version: smallint('version').notNull(),
    /** The guide `spots` belongs to; another guide of the same text needs a new print. */
    artifactSha256: varchar('artifact_sha256', { length: 64 }).notNull(),
    language: varchar('language', { length: 16 }),
    words: integer('words').notNull(),
    letters: integer('letters').notNull(),
    sketch: bigint('sketch', { mode: 'number' }).array().notNull(),
    landmarks: bytea('landmarks').notNull(),
    spots: bytea('spots').notNull(),
    sections: jsonb('sections').$type<StoryGuidePrintSection[]>().notNull(),
    hints: jsonb('hints').$type<StoryGuideBookHints>().notNull(),
    /** When other copies were last looked for; null when that is due. */
    candidatesAt: timestamp('candidates_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('story_guide_prints_sketch_idx').using('gin', t.sketch),
    index('story_guide_prints_candidates_idx').on(t.candidatesAt),
    check('story_guide_prints_letters_chk', sql`${t.letters} > 0 and ${t.words} >= 0`),
  ],
);

export type StoryGuidePrintRow = typeof storyGuidePrints.$inferSelect;
export type NewStoryGuidePrintRow = typeof storyGuidePrints.$inferInsert;

/**
 * How a guide fits another text. Both sides are exact texts, so a verdict holds until the matching
 * rules change. A row without one is work to do, and a copy whose `carriedSha256` is not its source's
 * guide is out of date, so the rows are the queue and a restart loses nothing.
 */
export const storyGuideMatches = pgTable(
  'story_guide_matches',
  {
    textKey: varchar('text_key', { length: 64 }).notNull(),
    /** The text the guide was built for. */
    sourceKey: varchar('source_key', { length: 64 }).notNull(),
    version: smallint('version').notNull(),
    /** `accept`, `ask` or `refuse`; null until compared. */
    verdict: varchar('verdict', { length: 8 }),
    /** Why it is not `accept`: `no-match`, `box-set`, `gap` or `close`. */
    reason: varchar('reason', { length: 16 }),
    located: doublePrecision('located'),
    covers: doublePrecision('covers'),
    /** Titles of the source's chapters that are not in the text. */
    missing: jsonb('missing').$type<string[]>(),
    /** What a person decided: `use` a guide that only partly fits, or `skip` it on this copy. */
    choice: varchar('choice', { length: 4 }),
    chosenBy: integer('chosen_by').references(() => users.id, { onDelete: 'set null' }),
    /** The guide that was last carried over, and where each of its places went (gzipped JSON). */
    carriedSha256: varchar('carried_sha256', { length: 64 }),
    places: bytea('places'),
    /** Failed tries in a row, and when the next one may start. */
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastError: varchar('last_error', { length: 200 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.textKey, t.sourceKey] }),
    index('story_guide_matches_source_idx').on(t.sourceKey),
    index('story_guide_matches_chosen_by_idx').on(t.chosenBy),
    check('story_guide_matches_self_chk', sql`${t.textKey} <> ${t.sourceKey}`),
    check('story_guide_matches_verdict_chk', sql`${t.verdict} in ('accept', 'ask', 'refuse')`),
    check('story_guide_matches_choice_chk', sql`${t.choice} in ('use', 'skip')`),
  ],
);

export type StoryGuideMatchRow = typeof storyGuideMatches.$inferSelect;
export type NewStoryGuideMatchRow = typeof storyGuideMatches.$inferInsert;

/**
 * The guide an import replaced, whole, until it is put back or its time is up. One a text: a guide
 * that was itself only imported is not kept in the place of the one it replaced.
 */
export const storyGuidePrevious = pgTable(
  'story_guide_previous',
  {
    textKey: varchar('text_key', { length: 64 }).primaryKey(),
    format: smallint('format').notNull(),
    pipeline: varchar('pipeline', { length: 100 }).notNull(),
    generation: integer('generation').notNull(),
    /** Gzipped, as in `ai_artifacts`. */
    payload: bytea('payload').notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    size: integer('size').notNull(),
    coverage: doublePrecision('coverage').notNull(),
    models: jsonb('models').$type<AiJobModels>(),
    costMicros: bigint('cost_micros', { mode: 'number' }),
    jobId: uuid('job_id').references(() => aiJobs.id, { onDelete: 'set null' }),
    builtAt: timestamp('built_at', { withTimezone: true }).notNull(),
    copyOf: varchar('copy_of', { length: 128 }),
    origin: jsonb('origin').$type<Record<string, unknown>>(),
    /** The guide that took its place. It can only be put back while that one is still there. */
    replacedBy: varchar('replaced_by', { length: 64 }).notNull(),
    /** Fixes for everyone that were taken away with it, to come back with it. */
    fixIds: jsonb('fix_ids').$type<string[]>().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    replacedAt: timestamp('replaced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('story_guide_previous_expires_idx').on(t.expiresAt),
    index('story_guide_previous_job_idx').on(t.jobId),
    check('story_guide_previous_coverage_chk', sql`${t.coverage} >= 0 and ${t.coverage} <= 1`),
  ],
);

export type StoryGuidePreviousRow = typeof storyGuidePrevious.$inferSelect;
export type NewStoryGuidePreviousRow = typeof storyGuidePrevious.$inferInsert;

/** What comparing an imported guide with its book found, for the person who decides. */
export interface StoryGuideImportDetails {
  /** What a reason names, such as a version or a language. */
  detail?: string;
  fit?: StoryGuideImportFit;
  guide?: StoryGuideFacts;
  compare?: StoryGuideCompare;
  suggestion?: { bookId: number; fileId: number | null };
  fixesAdded?: number;
  /** Somebody decided to use it in place of the guide with this hash, or where there is none. */
  accepted?: { tag: string | null };
  /** The book had another guide by the time of that decision, so it is asked again. */
  moved?: boolean;
  /** Files of books here that the guide was compared with and is not for, as `bookId:fileId:size:mtime`. */
  tried?: string[];
  /** The book somebody picked by hand that did not take it. */
  picked?: number;
}

/** Files sent together, for how far they are and for telling whoever sent them once. The id is the sender's. */
export const storyGuideImportBatches = pgTable(
  'story_guide_import_batches',
  {
    id: uuid('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** How many files there are to come, as the sender said, and how many did. */
    files: integer('files').notNull(),
    received: integer('received').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastFileAt: timestamp('last_file_at', { withTimezone: true }).notNull().defaultNow(),
    /** When the last one was checked, or when it was stopped. */
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('story_guide_import_batches_user_idx').on(t.userId),
    index('story_guide_import_batches_open_idx')
      .on(t.createdAt)
      .where(sql`${t.finishedAt} is null`),
  ],
);

export type StoryGuideImportBatchRow = typeof storyGuideImportBatches.$inferSelect;

/**
 * An imported guide file and what became of it. `checking` rows are the queue, and `waiting` ones join
 * it when their time comes, so an import goes on after a restart. The file is kept only while something
 * can still be done with it.
 */
export const storyGuideImports = pgTable(
  'story_guide_imports',
  {
    id: serial('id').primaryKey(),
    /** Whose access it runs on. */
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    batchId: uuid('batch_id').references(() => storyGuideImportBatches.id, { onDelete: 'set null' }),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    fileSha256: varchar('file_sha256', { length: 64 }).notNull(),
    size: integer('size').notNull(),
    file: bytea('file'),
    /** The book as the file names it; null when the file could not be read. */
    hints: jsonb('hints').$type<StoryGuideBookHints>(),
    /** The sketch of the guide's text, for a book that arrives while it waits. */
    sketch: bigint('sketch', { mode: 'number' }).array(),
    /** It is for whichever book it fits, and waits while there is none. Otherwise for the one it was imported for. */
    anyBook: boolean('any_book').notNull().default(false),
    /** The book and file it was imported for, or that was found for it. */
    bookId: integer('book_id').references(() => books.id, { onDelete: 'set null' }),
    fileId: integer('file_id').references(() => bookFiles.id, { onDelete: 'set null' }),
    /** One of `StoryGuideImportStatus`. */
    status: varchar('status', { length: 16 }).notNull(),
    reason: varchar('reason', { length: 16 }),
    /** The text the guide was compared with or written for. */
    textKey: varchar('text_key', { length: 64 }),
    details: jsonb('details').$type<StoryGuideImportDetails>().notNull().default({}),
    /** Tries that ended in an error, and when the next one may start: also the claim on a row being worked on. */
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastError: varchar('last_error', { length: 200 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('story_guide_imports_open_uidx')
      .on(t.userId, t.fileSha256, t.bookId)
      .where(sql`${t.status} in ('checking', 'choose')`),
    uniqueIndex('story_guide_imports_any_book_uidx')
      .on(t.userId, t.fileSha256)
      .where(sql`${t.anyBook} and ${t.status} in ('checking', 'choose', 'waiting')`),
    index('story_guide_imports_status_idx').on(t.status, t.id),
    index('story_guide_imports_user_idx').on(t.userId, t.status, t.id),
    index('story_guide_imports_batch_idx').on(t.batchId),
    index('story_guide_imports_book_idx').on(t.bookId),
    index('story_guide_imports_file_idx').on(t.fileId),
    index('story_guide_imports_text_idx').on(t.textKey),
    check('story_guide_imports_status_chk', sql`${t.status} in ('checking', 'choose', 'attached', 'unchanged', 'kept', 'refused', 'waiting')`),
    check('story_guide_imports_file_chk', sql`${t.status} not in ('checking', 'choose', 'waiting') or ${t.file} is not null`),
  ],
);

export type StoryGuideImportRow = typeof storyGuideImports.$inferSelect;
export type NewStoryGuideImportRow = typeof storyGuideImports.$inferInsert;
