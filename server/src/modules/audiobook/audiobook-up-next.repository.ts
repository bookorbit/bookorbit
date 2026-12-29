import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AUDIO_FORMAT_LIST, AUDIOBOOK_UP_NEXT_MAX } from '@bookorbit/types';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { audiobookUpNextItems, authors, bookAuthors, bookFiles, bookMetadata, books } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;
type Executor = Pick<Db, 'select'>;

const AUDIO_FORMATS = [...AUDIO_FORMAT_LIST];
const UP_NEXT_LOCK = 'audiobook_up_next';

/** One audio file of a queued book, with what `audiobookLayout` needs to place it. */
export interface UpNextTrackRow {
  absolutePath: string;
  format: string | null;
  durationSeconds: number | null;
  sortOrder: number | null;
}

/**
 * A book's audio files in sum. `files` is listed only when there are few enough of them to be
 * sibling encodings of one recording, the only case where the layout plays fewer than all of them.
 */
export interface UpNextAudioSummary {
  count: number;
  measuredSeconds: number;
  everyTrackMeasured: boolean;
  files: UpNextTrackRow[] | null;
}

export interface UpNextRow {
  bookId: number;
  addedAt: Date;
  title: string | null;
  folderPath: string;
  author: string;
  coverSource: string | null;
  coverUpdatedAt: Date | null;
  bookUpdatedAt: Date | null;
  bookAddedAt: Date;
  storedDurationSeconds: number | null;
  audio: UpNextAudioSummary;
}

function hasAudioFile(): SQL {
  return sql`exists (select 1 from ${bookFiles} where ${bookFiles.bookId} = ${books.id} and lower(${bookFiles.format}) in ${AUDIO_FORMATS})`;
}

function audioSummary(): SQL<UpNextAudioSummary> {
  return sql<UpNextAudioSummary>`(
    select json_build_object(
      'count', count(*),
      'measuredSeconds', coalesce(sum(${bookFiles.durationSeconds}), 0),
      'everyTrackMeasured', bool_and(coalesce(${bookFiles.durationSeconds} > 0, false)),
      'files', case when count(*) <= ${AUDIO_FORMAT_LIST.length}::int then json_agg(json_build_object(
        'absolutePath', ${bookFiles.absolutePath},
        'format', ${bookFiles.format},
        'durationSeconds', ${bookFiles.durationSeconds},
        'sortOrder', ${bookFiles.sortOrder}
      )) end
    )
    from ${bookFiles}
    where ${bookFiles.bookId} = ${books.id} and lower(${bookFiles.format}) in ${AUDIO_FORMATS}
  )`;
}

function authorNames(): SQL<string> {
  return sql<string>`coalesce((
    select string_agg(${authors.name}, ', ' order by ${bookAuthors.displayOrder}, ${bookAuthors.authorId})
    from ${bookAuthors}
    inner join ${authors} on ${authors.id} = ${bookAuthors.authorId}
    where ${bookAuthors.bookId} = ${books.id}
  ), '')`;
}

@Injectable()
export class AudiobookUpNextRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * The account's queue in play order, with what each row shows. Only books `scope` admits and
   * that still have an audio file are returned.
   */
  findItems(userId: number, scope: SQL | undefined): Promise<UpNextRow[]> {
    return this.db
      .select({
        bookId: audiobookUpNextItems.bookId,
        addedAt: audiobookUpNextItems.addedAt,
        title: bookMetadata.title,
        folderPath: books.folderPath,
        author: authorNames(),
        coverSource: bookMetadata.coverSource,
        coverUpdatedAt: bookMetadata.coverUpdatedAt,
        bookUpdatedAt: books.updatedAt,
        bookAddedAt: books.addedAt,
        storedDurationSeconds: bookMetadata.durationSeconds,
        audio: audioSummary(),
      })
      .from(audiobookUpNextItems)
      .innerJoin(books, eq(books.id, audiobookUpNextItems.bookId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(eq(audiobookUpNextItems.userId, userId), scope, hasAudioFile()))
      .orderBy(asc(audiobookUpNextItems.position), asc(audiobookUpNextItems.addedAt), asc(audiobookUpNextItems.bookId))
      .limit(AUDIOBOOK_UP_NEXT_MAX);
  }

  /** Which of these books exist, `scope` admits, and have an audio file. */
  async findQueueableBookIds(bookIds: readonly number[], scope?: SQL): Promise<Set<number>> {
    if (bookIds.length === 0) return new Set();
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .where(and(inArray(books.id, [...bookIds]), scope, hasAudioFile()));
    return new Set(rows.map((row) => row.id));
  }

  /**
   * Rewrites the account's queue to what `change` makes of it, given the queue as `findItems`
   * would list it. Edits to one account's queue wait for each other, so none is lost. Positions are
   * rewritten from 0, and every row not in the result, including ones no longer listed, is removed.
   * Anything `change` throws rolls the edit back.
   */
  async rewrite(userId: number, scope: SQL | undefined, change: (current: number[]) => number[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${UP_NEXT_LOCK}), ${userId}::int)`);
      const current = await this.listedBookIds(tx, userId, scope);
      const next = change(current);
      if (next.length === current.length && next.every((bookId, index) => bookId === current[index])) return;
      if (next.length === 0) {
        await tx.delete(audiobookUpNextItems).where(eq(audiobookUpNextItems.userId, userId));
        return;
      }
      await tx.delete(audiobookUpNextItems).where(and(eq(audiobookUpNextItems.userId, userId), notInArray(audiobookUpNextItems.bookId, next)));
      await tx
        .insert(audiobookUpNextItems)
        .values(next.map((bookId, position) => ({ userId, bookId, position })))
        .onConflictDoUpdate({
          target: [audiobookUpNextItems.userId, audiobookUpNextItems.bookId],
          set: { position: sql`excluded.position` },
        });
    });
  }

  private async listedBookIds(executor: Executor, userId: number, scope: SQL | undefined): Promise<number[]> {
    const rows = await executor
      .select({ bookId: audiobookUpNextItems.bookId })
      .from(audiobookUpNextItems)
      .innerJoin(books, eq(books.id, audiobookUpNextItems.bookId))
      .where(and(eq(audiobookUpNextItems.userId, userId), scope, hasAudioFile()))
      .orderBy(asc(audiobookUpNextItems.position), asc(audiobookUpNextItems.addedAt), asc(audiobookUpNextItems.bookId))
      .limit(AUDIOBOOK_UP_NEXT_MAX);
    return rows.map((row) => row.bookId);
  }
}
