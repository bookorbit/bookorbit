import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, notExists, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { STORY_GUIDE_FEATURE, STORY_GUIDE_PREVIOUS_DAYS, type StoryGuideImportGroup, type StoryGuideImportStatus } from '@bookorbit/types';

import { booksByIsbn, booksByTitle, openableBooks, type BookAccessScope, type BookTitleHit } from '../../../common/book-clues/book-clues';
import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import {
  aiArtifacts,
  bookFiles,
  books,
  readingProgress,
  storyGuideImportBatches,
  storyGuideImports,
  storyGuidePrevious,
  users,
  type AiArtifactRow,
  type NewStoryGuideImportRow,
  type StoryGuideBookHints,
  type StoryGuideImportBatchRow,
  type StoryGuideImportRow,
  type StoryGuidePreviousRow,
} from '../../../db/schema';
import type { AiArtifactTx } from '../../ai-jobs/ai-artifact.repository';
import { sqlBigintArray } from '../copies/story-guide-copies.repository';
import { PRINT_VERSION } from '../print/print-rules';

type Db = NodePgDatabase<typeof schema>;

/**
 * An import being worked on is left alone for this long, in case the server that took it stops. Its end
 * names the try that took it, so it has to survive the trip through a JavaScript date.
 */
const LEASE = sql`date_trunc('milliseconds', now() + interval '15 minutes')`;
/** Imports still to be settled, of which one account has at most one for the same file and book. */
const OPEN = ['checking', 'choose'];
/** Those whose file nobody has decided about yet, of which one account has at most one that is for any book. */
const UNSETTLED = [...OPEN, 'waiting'];
/** Files of a batch that stops coming are not waited for any longer than this. */
const BATCH_QUIET = sql`interval '5 minutes'`;

const GROUPS: Record<StoryGuideImportGroup, readonly StoryGuideImportStatus[]> = {
  checking: ['checking'],
  choose: ['choose'],
  waiting: ['waiting'],
  refused: ['refused'],
  done: ['attached', 'unchanged', 'kept'],
};

/** What an import becomes. Everything but a decision and another try lets go of the file. */
export type StoryGuideImportChange = Partial<
  Pick<
    StoryGuideImportRow,
    'status' | 'reason' | 'textKey' | 'details' | 'file' | 'attempts' | 'nextAttemptAt' | 'lastError' | 'anyBook' | 'bookId' | 'fileId' | 'sketch'
  >
>;

/** An import as lists and pages need it, without the file. */
export type StoryGuideImportInfo = Omit<StoryGuideImportRow, 'file' | 'sketch'> & { hasFile: boolean };

/** A batch and how many of its files are still to be checked. */
export interface StoryGuideImportBatch extends StoryGuideImportBatchRow {
  checking: number;
  userName: string;
}

/** A guide that a file can be made of. */
export interface ExportableGuide {
  key: string;
  /** The book it is asked for with, or a book that has it. */
  bookId: number | null;
  title: string | null;
  /** Roughly, what its file takes. */
  bytes: number;
  /** False when nothing is left to make the file from. */
  readable: boolean;
}

/** An import that waits for its book, as far as its name goes. */
export interface WaitingGuide {
  id: number;
  userId: number;
  hints: StoryGuideBookHints;
  tried: readonly string[];
}

/** A guide an import replaced. It can only be put back in the place of `replacedBy`, with the fixes that went with it. */
export interface KeptGuide extends Pick<StoryGuidePreviousRow, 'replacedBy' | 'fixIds'> {
  artifact: Omit<AiArtifactRow, 'id' | 'feature' | 'subjectKey'>;
}

/** A guide an import replaced, without the guide itself, which can be large. */
export type StoryGuidePreviousInfo = Pick<StoryGuidePreviousRow, 'sha256' | 'builtAt' | 'origin' | 'copyOf' | 'replacedBy' | 'expiresAt'>;

const PREVIOUS_INFO = {
  sha256: storyGuidePrevious.sha256,
  builtAt: storyGuidePrevious.builtAt,
  origin: storyGuidePrevious.origin,
  copyOf: storyGuidePrevious.copyOf,
  replacedBy: storyGuidePrevious.replacedBy,
  expiresAt: storyGuidePrevious.expiresAt,
};

const INFO = {
  id: storyGuideImports.id,
  userId: storyGuideImports.userId,
  batchId: storyGuideImports.batchId,
  fileName: storyGuideImports.fileName,
  fileSha256: storyGuideImports.fileSha256,
  size: storyGuideImports.size,
  hints: storyGuideImports.hints,
  anyBook: storyGuideImports.anyBook,
  bookId: storyGuideImports.bookId,
  fileId: storyGuideImports.fileId,
  status: storyGuideImports.status,
  reason: storyGuideImports.reason,
  textKey: storyGuideImports.textKey,
  details: storyGuideImports.details,
  attempts: storyGuideImports.attempts,
  nextAttemptAt: storyGuideImports.nextAttemptAt,
  lastError: storyGuideImports.lastError,
  createdAt: storyGuideImports.createdAt,
  updatedAt: storyGuideImports.updatedAt,
  hasFile: sql<boolean>`${storyGuideImports.file} is not null`,
};

/** Imported guide files, whose rows are the queue, and the guides that imports replaced. */
@Injectable()
export class StoryGuideSharingRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async transaction<T>(work: (tx: AiArtifactTx) => Promise<T>): Promise<T> {
    return await this.db.transaction(work);
  }

  // Imports

  /** Null when the same file is already being imported for the same book by this account. */
  async create(row: NewStoryGuideImportRow): Promise<StoryGuideImportInfo | null> {
    const [created] = await this.db.insert(storyGuideImports).values(row).onConflictDoNothing().returning(INFO);
    return created ?? null;
  }

  async findOpen(userId: number, fileSha256: string, bookId: number): Promise<StoryGuideImportInfo | null> {
    const [row] = await this.db
      .select(INFO)
      .from(storyGuideImports)
      .where(
        and(
          eq(storyGuideImports.userId, userId),
          eq(storyGuideImports.fileSha256, fileSha256),
          eq(storyGuideImports.bookId, bookId),
          inArray(storyGuideImports.status, OPEN),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** The same file, on its way to whichever book it fits. */
  async findOpenForAny(userId: number, fileSha256: string): Promise<StoryGuideImportInfo | null> {
    const [row] = await this.db
      .select(INFO)
      .from(storyGuideImports)
      .where(
        and(
          eq(storyGuideImports.userId, userId),
          eq(storyGuideImports.fileSha256, fileSha256),
          storyGuideImports.anyBook,
          inArray(storyGuideImports.status, UNSETTLED),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async find(id: number, userId: number): Promise<StoryGuideImportInfo | null> {
    const [row] = await this.db.select(INFO).from(storyGuideImports).where(own(id, userId)).limit(1);
    return row ?? null;
  }

  /** The newest import of an account for a book that is being checked or waits for a decision. */
  async pending(userId: number, bookId: number): Promise<Pick<StoryGuideImportRow, 'id' | 'status' | 'fileName'> | null> {
    const [row] = await this.db
      .select({ id: storyGuideImports.id, status: storyGuideImports.status, fileName: storyGuideImports.fileName })
      .from(storyGuideImports)
      .where(and(eq(storyGuideImports.userId, userId), eq(storyGuideImports.bookId, bookId), inArray(storyGuideImports.status, OPEN)))
      .orderBy(desc(storyGuideImports.id))
      .limit(1);
    return row ?? null;
  }

  /** The files kept for an account. */
  async kept(userId: number): Promise<{ files: number; bytes: number }> {
    const [row] = await this.db
      .select({ files: count(), bytes: sql<number>`coalesce(sum(${storyGuideImports.size}), 0)::bigint`.mapWith(Number) })
      .from(storyGuideImports)
      .where(and(eq(storyGuideImports.userId, userId), isNotNull(storyGuideImports.file)));
    return row ?? { files: 0, bytes: 0 };
  }

  /** An account's imports of one group: those to decide about the oldest first, the others the newest first. */
  async list(userId: number, group: StoryGuideImportGroup, offset: number, limit: number): Promise<StoryGuideImportInfo[]> {
    const order = group === 'checking' || group === 'choose' ? asc : desc;
    return await this.db
      .select(INFO)
      .from(storyGuideImports)
      .where(inGroup(userId, group))
      .orderBy(order(storyGuideImports.id))
      .limit(limit)
      .offset(offset);
  }

  async countByStatus(userId: number): Promise<Map<StoryGuideImportStatus, number>> {
    const rows = await this.db
      .select({ status: storyGuideImports.status, value: count() })
      .from(storyGuideImports)
      .where(eq(storyGuideImports.userId, userId))
      .groupBy(storyGuideImports.status);
    return new Map(rows.map((row) => [row.status as StoryGuideImportStatus, row.value]));
  }

  /** One decision about every import that waited for one at `asOf`. */
  async decideAll(userId: number, use: boolean, asOf: Date): Promise<number> {
    const waited = and(inGroup(userId, 'choose'), lte(storyGuideImports.updatedAt, asOf));
    const result = await this.db
      .update(storyGuideImports)
      .set(
        use
          ? {
              status: 'checking',
              details: sql`(${storyGuideImports.details} - 'moved') || jsonb_build_object('accepted', jsonb_build_object('tag', ${storyGuideImports.details} -> 'compare' -> 'tag'))`,
            }
          : { status: 'kept', file: null },
      )
      .where(waited);
    return result.rowCount ?? 0;
  }

  async removeGroup(userId: number, group: StoryGuideImportGroup): Promise<number> {
    const result = await this.db.delete(storyGuideImports).where(inGroup(userId, group));
    return result.rowCount ?? 0;
  }

  /** Changes an import that is still in one of these states and that nobody is working on. Null otherwise. */
  async change(id: number, userId: number, from: readonly string[], change: StoryGuideImportChange): Promise<StoryGuideImportInfo | null> {
    const [row] = await this.db
      .update(storyGuideImports)
      .set(change)
      .where(and(own(id, userId), inArray(storyGuideImports.status, [...from])))
      .returning(INFO);
    return row ?? null;
  }

  /** Takes the next import to check. */
  async claim(): Promise<StoryGuideImportRow | null> {
    const due = this.db
      .select({ id: storyGuideImports.id })
      .from(storyGuideImports)
      .where(isDue())
      .orderBy(...CLAIM_ORDER)
      .limit(1)
      .for('update', { skipLocked: true });
    const [row] = await this.db
      .update(storyGuideImports)
      .set({ nextAttemptAt: LEASE, attempts: sql`${storyGuideImports.attempts} + 1`, updatedAt: sql`${storyGuideImports.updatedAt}` })
      .where(inArray(storyGuideImports.id, due))
      .returning();
    return row ?? null;
  }

  /** What a server that went down was checking is due again now, and its tries stay counted. */
  async letGo(): Promise<number> {
    const rows = await this.db
      .update(storyGuideImports)
      .set({ nextAttemptAt: sql`now()`, updatedAt: sql`${storyGuideImports.updatedAt}` })
      .where(
        and(
          inArray(storyGuideImports.status, ['checking', 'waiting']),
          gt(storyGuideImports.attempts, 0),
          sql`${storyGuideImports.nextAttemptAt} > now()`,
        ),
      )
      .returning({ id: storyGuideImports.id });
    return rows.length;
  }

  /** What the books of this account's next imports are called, as far as no book is known for them. */
  async comingNames(userId: number, limit: number): Promise<StoryGuideBookHints[]> {
    const rows = await this.db
      .select({ hints: storyGuideImports.hints })
      .from(storyGuideImports)
      .where(and(eq(storyGuideImports.userId, userId), eq(storyGuideImports.anyBook, true), isNull(storyGuideImports.bookId), isDue()))
      .orderBy(...CLAIM_ORDER)
      .limit(limit);
    return rows.flatMap(({ hints }) => hints ?? []);
  }

  /** When the next import waiting for another try may have it. */
  async nextDue(): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: storyGuideImports.nextAttemptAt })
      .from(storyGuideImports)
      .where(or(eq(storyGuideImports.status, 'checking'), and(eq(storyGuideImports.status, 'waiting'), isNotNull(storyGuideImports.nextAttemptAt))))
      .orderBy(sql`${storyGuideImports.nextAttemptAt} asc nulls first`)
      .limit(1);
    return row ? (row.at ?? new Date()) : null;
  }

  /** Ends a try at a claimed import. False when it was taken back meanwhile. */
  async settle(claimed: ClaimedImport, change: StoryGuideImportChange, tx: AiArtifactTx | Db = this.db): Promise<boolean> {
    const rows = await tx
      .update(storyGuideImports)
      .set({ nextAttemptAt: null, ...change })
      .where(isClaimed(claimed))
      .returning({ id: storyGuideImports.id });
    return rows.length > 0;
  }

  /** Notes the book that was found for a claimed import. Null when it was taken back meanwhile; throws when another import of the file is open for the book. */
  async bind(claimed: ClaimedImport, bookId: number, fileId: number): Promise<boolean> {
    const rows = await this.db
      .update(storyGuideImports)
      .set({ bookId, fileId, updatedAt: sql`${storyGuideImports.updatedAt}` })
      .where(isClaimed(claimed))
      .returning({ id: storyGuideImports.id });
    return rows.length > 0;
  }

  // Imports that wait for their book

  /** Every import waiting for a book, with what it is called. */
  async waiting(): Promise<WaitingGuide[]> {
    const rows = await this.db
      .select({
        id: storyGuideImports.id,
        userId: storyGuideImports.userId,
        hints: storyGuideImports.hints,
        tried: sql<string[] | null>`${storyGuideImports.details} -> 'tried'`,
      })
      .from(storyGuideImports)
      .where(eq(storyGuideImports.status, 'waiting'))
      .orderBy(asc(storyGuideImports.id));
    return rows.flatMap(({ hints, tried, ...row }) => (hints ? [{ ...row, hints, tried: tried ?? [] }] : []));
  }

  /** Those whose text shares at least this many of these hashes. */
  async waitingLike(sketch: readonly number[], shared: number): Promise<number[]> {
    const hashes = sqlBigintArray(sketch);
    const rows = await this.db
      .select({ id: storyGuideImports.id })
      .from(storyGuideImports)
      .where(
        and(
          eq(storyGuideImports.status, 'waiting'),
          sql`${storyGuideImports.sketch} && ${hashes}`,
          sql`(select count(*) from unnest(${storyGuideImports.sketch}) h where h = any(${hashes})) >= ${shared}`,
        ),
      );
    return rows.map((row) => row.id);
  }

  /** Has these waiting imports looked at now. Those being looked at go on. */
  async lookAgain(ids: readonly number[]): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.db
      .update(storyGuideImports)
      .set({ nextAttemptAt: sql`now()`, updatedAt: sql`${storyGuideImports.updatedAt}` })
      .where(and(inArray(storyGuideImports.id, [...ids]), eq(storyGuideImports.status, 'waiting'), eq(storyGuideImports.attempts, 0)));
    return result.rowCount ?? 0;
  }

  // Files sent together

  /** Counts a file of a batch, which starts with the first one. False when it is somebody else's, or over. */
  async receive(id: string, userId: number, files: number): Promise<boolean> {
    const rows = await this.db
      .insert(storyGuideImportBatches)
      .values({ id, userId, files, received: 1 })
      .onConflictDoUpdate({
        target: storyGuideImportBatches.id,
        set: { received: sql`${storyGuideImportBatches.received} + 1`, lastFileAt: sql`now()` },
        setWhere: and(eq(storyGuideImportBatches.userId, userId), isNull(storyGuideImportBatches.finishedAt)),
      })
      .returning({ id: storyGuideImportBatches.id });
    return rows.length > 0;
  }

  /** Batches that still go on, the newest first: one account's, or with null everybody's. */
  async openBatches(userId: number | null): Promise<StoryGuideImportBatch[]> {
    const checking = this.db.$count(
      storyGuideImports,
      and(eq(storyGuideImports.batchId, storyGuideImportBatches.id), eq(storyGuideImports.status, 'checking')),
    );
    const rows = await this.db
      .select({ batch: storyGuideImportBatches, checking: checking.mapWith(Number), userName: users.name })
      .from(storyGuideImportBatches)
      .innerJoin(users, eq(users.id, storyGuideImportBatches.userId))
      .where(and(isNull(storyGuideImportBatches.finishedAt), userId === null ? undefined : eq(storyGuideImportBatches.userId, userId)))
      .orderBy(desc(storyGuideImportBatches.createdAt), desc(storyGuideImportBatches.id));
    return rows.map(({ batch, ...row }) => ({ ...batch, ...row }));
  }

  /** Ends every batch that has nothing left to check and no more files to come. Each is answered once. */
  async finishBatches(): Promise<StoryGuideImportBatchRow[]> {
    return await this.db
      .update(storyGuideImportBatches)
      .set({ finishedAt: sql`now()` })
      .where(
        and(
          isNull(storyGuideImportBatches.finishedAt),
          or(
            sql`${storyGuideImportBatches.received} >= ${storyGuideImportBatches.files}`,
            sql`${storyGuideImportBatches.lastFileAt} < now() - ${BATCH_QUIET}`,
          ),
          notExists(
            this.db
              .select({ id: storyGuideImports.id })
              .from(storyGuideImports)
              .where(and(eq(storyGuideImports.batchId, storyGuideImportBatches.id), eq(storyGuideImports.status, 'checking'))),
          ),
        ),
      )
      .returning();
  }

  /** Stops a batch: files not checked yet are forgotten and later ones refused. Null when it is over already. */
  async stopBatch(id: string, userId: number | null): Promise<{ userId: number; removed: number } | null> {
    return await this.db.transaction(async (tx) => {
      const [batch] = await tx
        .update(storyGuideImportBatches)
        .set({ finishedAt: sql`now()` })
        .where(
          and(
            eq(storyGuideImportBatches.id, id),
            isNull(storyGuideImportBatches.finishedAt),
            userId === null ? undefined : eq(storyGuideImportBatches.userId, userId),
          ),
        )
        .returning({ userId: storyGuideImportBatches.userId });
      if (!batch) return null;
      const removed = await tx.delete(storyGuideImports).where(and(eq(storyGuideImports.batchId, id), eq(storyGuideImports.status, 'checking')));
      return { userId: batch.userId, removed: removed.rowCount ?? 0 };
    });
  }

  async countBatch(id: string): Promise<Map<StoryGuideImportStatus, number>> {
    const rows = await this.db
      .select({ status: storyGuideImports.status, value: count() })
      .from(storyGuideImports)
      .where(eq(storyGuideImports.batchId, id))
      .groupBy(storyGuideImports.status);
    return new Map(rows.map((row) => [row.status as StoryGuideImportStatus, row.value]));
  }

  /** For each account with something to decide about, how much and since when. */
  async toDecide(userId: number | null): Promise<{ userId: number; userName: string; count: number; since: number }[]> {
    return await this.db
      .select({
        userId: storyGuideImports.userId,
        userName: users.name,
        count: count(),
        since: sql<number>`(extract(epoch from max(${storyGuideImports.updatedAt})) * 1000000)::bigint`.mapWith(Number),
      })
      .from(storyGuideImports)
      .innerJoin(users, eq(users.id, storyGuideImports.userId))
      .where(and(eq(storyGuideImports.status, 'choose'), userId === null ? undefined : eq(storyGuideImports.userId, userId)))
      .groupBy(storyGuideImports.userId, users.name);
  }

  async remove(id: number, userId: number): Promise<boolean> {
    const rows = await this.db.delete(storyGuideImports).where(own(id, userId)).returning({ id: storyGuideImports.id });
    return rows.length > 0;
  }

  /** How far an account has read a book, over all its files, in percent. */
  async percentRead(userId: number, bookId: number): Promise<number> {
    const [row] = await this.db
      .select({ percent: sql<number | null>`max(${readingProgress.percentage})` })
      .from(readingProgress)
      .innerJoin(bookFiles, eq(bookFiles.id, readingProgress.bookFileId))
      .where(and(eq(readingProgress.userId, userId), eq(bookFiles.bookId, bookId)));
    return Number(row?.percent ?? 0);
  }

  // Guides to export

  /**
   * The guides of these books, or with null every guide, by title. Copies of a guide are the guide they
   * were made from. `bookId` is null for a guide whose book is gone.
   */
  async exportable(bookIds: readonly number[] | null): Promise<ExportableGuide[]> {
    if (bookIds?.length === 0) return [];
    const keys = bookIds
      ? sql`
        select distinct on (key) key, book_id from (
          select coalesce(source.subject_key, a.subject_key) as key, f.book_id
          from book_files f
          join book_file_texts t on t.file_id = f.id
          join ai_artifacts a on a.feature = ${STORY_GUIDE_FEATURE} and a.subject_key = t.text_key
          left join ai_artifacts source on source.feature = a.feature and source.subject_key = a.copy_of
          where f.book_id = any(${`{${bookIds.join(',')}}`}::int[])
        ) held
        order by key, book_id`
      : sql`
        select a.subject_key as key, (
          select f.book_id from book_file_texts t join book_files f on f.id = t.file_id
          where t.text_key = a.subject_key order by t.file_id limit 1
        ) as book_id
        from ai_artifacts a
        where a.feature = ${STORY_GUIDE_FEATURE}
          and not exists (select 1 from ai_artifacts source where source.feature = a.feature and source.subject_key = a.copy_of)`;
    const result = await this.db.execute<{
      key: string;
      book_id: number | null;
      title: string | null;
      bytes: string | number;
      readable: boolean;
    }>(sql`
      with guides as (${keys})
      select g.key, g.book_id, coalesce(m.title, p.hints ->> 'title') as title,
        a.size + coalesce(octet_length(p.landmarks) + octet_length(p.spots), 0) as bytes,
        p.text_key is not null or exists (select 1 from book_file_texts t where t.text_key = g.key) as readable
      from guides g
      join ai_artifacts a on a.feature = ${STORY_GUIDE_FEATURE} and a.subject_key = g.key
      left join story_guide_prints p on p.text_key = g.key and p.artifact_sha256 = a.sha256 and p.version = ${PRINT_VERSION}
      left join book_metadata m on m.book_id = g.book_id
      order by lower(coalesce(m.title, p.hints ->> 'title')) nulls last, g.key`);
    return result.rows.map((row) => ({ key: row.key, bookId: row.book_id, title: row.title, bytes: Number(row.bytes), readable: row.readable }));
  }

  // Books a file may be for

  byIsbn(access: BookAccessScope, isbn13s: readonly string[]): Promise<[string, number][]> {
    return booksByIsbn(this.db, access, isbn13s);
  }

  byTitle(access: BookAccessScope, titles: readonly string[]): Promise<BookTitleHit[]> {
    return booksByTitle(this.db, access, titles);
  }

  async openable(access: BookAccessScope, bookIds: readonly number[]): Promise<Set<number>> {
    if (bookIds.length === 0) return new Set();
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(inArray(books.id, [...bookIds]), openableBooks(this.db, access)));
    return new Set(rows.map((row) => row.id));
  }

  // Guides that were replaced

  /** A guide that was replaced, as the artifact it was. */
  async findPrevious(textKey: string): Promise<KeptGuide | null> {
    const [row] = await this.db.select().from(storyGuidePrevious).where(kept(textKey)).limit(1);
    if (!row) return null;
    const { format, pipeline, generation, payload, sha256, size, coverage, models, costMicros, jobId, builtAt, copyOf, origin } = row;
    return {
      artifact: { format, pipeline, generation, payload, sha256, size, coverage, models, costMicros, jobId, builtAt, copyOf, origin },
      replacedBy: row.replacedBy,
      fixIds: row.fixIds,
    };
  }

  async previousInfo(textKey: string, tx: AiArtifactTx | Db = this.db): Promise<StoryGuidePreviousInfo | null> {
    const [row] = await tx.select(PREVIOUS_INFO).from(storyGuidePrevious).where(kept(textKey)).limit(1);
    return row ?? null;
  }

  /** Which of these attached imports their books still use, with the guide each took the place of while that is kept. */
  async inUse(imports: readonly { id: number; textKey: string }[]): Promise<Map<number, StoryGuidePreviousInfo | null>> {
    if (imports.length === 0) return new Map();
    const importId = sql<string | null>`${aiArtifacts.origin} ->> 'importId'`;
    const rows = await this.db
      .select({ importId, ...PREVIOUS_INFO })
      .from(aiArtifacts)
      .leftJoin(
        storyGuidePrevious,
        and(
          eq(storyGuidePrevious.textKey, aiArtifacts.subjectKey),
          eq(storyGuidePrevious.replacedBy, aiArtifacts.sha256),
          gt(storyGuidePrevious.expiresAt, sql`now()`),
        ),
      )
      .where(and(eq(aiArtifacts.feature, STORY_GUIDE_FEATURE), inArray(aiArtifacts.subjectKey, [...new Set(imports.map(({ textKey }) => textKey))])));
    const used = new Map(rows.map(({ importId: id, ...previous }) => [Number(id), previous.sha256 ? (previous as StoryGuidePreviousInfo) : null]));
    return new Map(imports.flatMap(({ id }) => (used.has(id) ? [[id, used.get(id)!]] : [])));
  }

  /** Keeps a replaced guide, in the place of any kept before. */
  async keep(tx: AiArtifactTx, guide: AiArtifactRow, replacedBy: string, fixIds: string[]): Promise<void> {
    const { format, pipeline, generation, payload, sha256, size, coverage, models, costMicros, jobId, builtAt, copyOf, origin } = guide;
    const values = {
      ...{ format, pipeline, generation, payload, sha256, size, coverage, models, costMicros, jobId, builtAt, copyOf, origin },
      ...{ replacedBy, fixIds, expiresAt: expiry(), replacedAt: new Date() },
    };
    await tx
      .insert(storyGuidePrevious)
      .values({ textKey: guide.subjectKey, ...values })
      .onConflictDoUpdate({ target: storyGuidePrevious.textKey, set: values });
  }

  /** The kept guide stays as it is, and can now be put back in the place of another one. */
  async keepFor(tx: AiArtifactTx, textKey: string, replacedBy: string): Promise<void> {
    await tx.update(storyGuidePrevious).set({ replacedBy, expiresAt: expiry() }).where(eq(storyGuidePrevious.textKey, textKey));
  }

  /** In a transaction, so two requests to put a guide back do it once. False when it is not there any more. */
  async takePrevious(tx: AiArtifactTx, textKey: string, sha256: string): Promise<boolean> {
    const rows = await tx
      .delete(storyGuidePrevious)
      .where(and(eq(storyGuidePrevious.textKey, textKey), eq(storyGuidePrevious.sha256, sha256)))
      .returning({ textKey: storyGuidePrevious.textKey });
    return rows.length > 0;
  }

  // Housekeeping

  /** A text has a new key, as when its file is read by other rules. */
  async moveText(fromKey: string, toKey: string): Promise<void> {
    if (fromKey === toKey) return;
    const existing = alias(storyGuidePrevious, 'existing');
    await this.db
      .update(storyGuidePrevious)
      .set({ textKey: toKey })
      .where(
        and(
          eq(storyGuidePrevious.textKey, fromKey),
          notExists(this.db.select({ key: existing.textKey }).from(existing).where(eq(existing.textKey, toKey))),
        ),
      );
    await this.db.update(storyGuidePrevious).set({ copyOf: toKey }).where(eq(storyGuidePrevious.copyOf, fromKey));
    await this.db.update(storyGuideImports).set({ textKey: toKey }).where(eq(storyGuideImports.textKey, fromKey));
  }

  /** Removes kept guides whose time is up and imports last touched before `before`, except those still being checked or waiting for a book. */
  async sweep(before: Date): Promise<{ previous: number; imports: number }> {
    const previous = await this.db.delete(storyGuidePrevious).where(lte(storyGuidePrevious.expiresAt, sql`now()`));
    const imports = await this.db
      .delete(storyGuideImports)
      .where(and(lt(storyGuideImports.updatedAt, before), notInArray(storyGuideImports.status, ['checking', 'waiting'])));
    await this.db.delete(storyGuideImportBatches).where(lt(storyGuideImportBatches.finishedAt, before));
    return { previous: previous.rowCount ?? 0, imports: imports.rowCount ?? 0 };
  }

  /** With every guide gone. */
  async clearPrevious(): Promise<void> {
    await this.db.delete(storyGuidePrevious);
  }
}

/** An import as the try that took it knows it. */
export type ClaimedImport = Pick<StoryGuideImportRow, 'id' | 'nextAttemptAt'>;

function isClaimed({ id, nextAttemptAt }: ClaimedImport): SQL | undefined {
  return and(
    eq(storyGuideImports.id, id),
    inArray(storyGuideImports.status, ['checking', 'waiting']),
    eq(storyGuideImports.nextAttemptAt, nextAttemptAt!),
  );
}

/** One somebody waits for on a book's page, then the others, then those that wait for a book. */
const CLAIM_ORDER = [sql`${storyGuideImports.status} = 'waiting'`, asc(storyGuideImports.anyBook), asc(storyGuideImports.id)];

function isDue(): SQL | undefined {
  return or(
    and(eq(storyGuideImports.status, 'checking'), or(isNull(storyGuideImports.nextAttemptAt), dueNow())),
    and(eq(storyGuideImports.status, 'waiting'), dueNow()),
  );
}

function dueNow(): SQL {
  return lte(storyGuideImports.nextAttemptAt, sql`now()`);
}

function inGroup(userId: number, group: StoryGuideImportGroup): SQL | undefined {
  return and(eq(storyGuideImports.userId, userId), inArray(storyGuideImports.status, [...GROUPS[group]]));
}

function own(id: number, userId: number) {
  return and(eq(storyGuideImports.id, id), eq(storyGuideImports.userId, userId));
}

function kept(textKey: string) {
  return and(eq(storyGuidePrevious.textKey, textKey), sql`${storyGuidePrevious.expiresAt} > now()`);
}

function expiry(): Date {
  return new Date(Date.now() + STORY_GUIDE_PREVIOUS_DAYS * 24 * 60 * 60 * 1000);
}
