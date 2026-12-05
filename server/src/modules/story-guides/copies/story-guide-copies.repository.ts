import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { STORY_GUIDE_FEATURE, STORY_GUIDE_TEXT_FORMATS } from '@bookorbit/types';

import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import {
  authors,
  bookAuthors,
  bookFiles,
  bookFileTexts,
  bookMetadata,
  storyGuideMatches,
  storyGuidePrints,
  type NewStoryGuidePrintRow,
  type StoryGuideBookHints,
  type StoryGuideMatchRow,
  type StoryGuidePrintRow,
} from '../../../db/schema';
import type { AiArtifactTx } from '../../ai-jobs/ai-artifact.repository';
import { PRINT_VERSION, SKETCH_CANDIDATES, SKETCH_MIN_SHARED } from '../print/print-rules';
import type { StoryTextFile } from '../story-text.types';

type Db = NodePgDatabase<typeof schema>;

const FEATURE = STORY_GUIDE_FEATURE;
/** A claimed text is left alone for this long, in case the server that took it stops. */
const LEASE = sql`interval '15 minutes'`;
/** A pair that failed this often in a row is left alone until the file or the guide changes. */
export const MATCH_MAX_ATTEMPTS = 10;
/** Files one text or one book is looked up in at most. */
const FILES_MAX = 50;
/** How much more likely a text with a guide is taken: of two copies of a book, a guide belongs where there is one to compare with. */
const WITH_GUIDE = 1.1;

/** A guide to carry to a text, or to compare with it first. */
export interface CarryWorkSource {
  sourceKey: string;
  /** The guide as it is now. */
  sha256: string;
  attempts: number;
  letters: number;
  landmarks: Buffer;
  spots: Buffer;
  sections: StoryGuidePrintRow['sections'];
  version: number;
  choice: string | null;
}

export interface CarryWork {
  textKey: string;
  sources: CarryWorkSource[];
}

/** What a comparison found. */
export type MatchVerdict = Pick<StoryGuideMatchRow, 'verdict' | 'reason' | 'located' | 'covers' | 'missing'>;

/** A guide of another text that fits this one, whether or not it is here now. */
export type GuideOffer = Pick<StoryGuideMatchRow, 'sourceKey' | 'reason' | 'located' | 'missing' | 'choice'>;

/** A stored guide that is not a copy: `a`. */
const IS_SOURCE = sql`a.feature = ${FEATURE} and a.copy_of is null and a.format = 1`;

/**
 * What another copy of a book needs to get its guide: the prints of guides, how each fits other
 * texts, and the copies made. The tables are the queue, so nothing is lost when the server stops.
 */
@Injectable()
export class StoryGuideCopiesRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  // Prints

  /** Guides with no print of their own yet, or one of an earlier guide or version, whose text is in a file. */
  async guidesWithoutPrint(except: readonly string[], limit: number): Promise<{ textKey: string; sha256: string }[]> {
    const skip = except.length > 0 ? sql`and not (a.subject_key = any(${sqlTextArray(except)}))` : sql``;
    const result = await this.db.execute<{ text_key: string; sha256: string }>(sql`
      select a.subject_key as text_key, a.sha256
      from ai_artifacts a
      left join story_guide_prints p on p.text_key = a.subject_key
      where ${IS_SOURCE}
        and (p.text_key is null or p.artifact_sha256 <> a.sha256 or p.version < ${PRINT_VERSION})
        and exists (select 1 from book_file_texts t where t.text_key = a.subject_key and t.outcome = 'ready')
        ${skip}
      order by a.built_at desc
      limit ${limit}`);
    return result.rows.map((row) => ({ textKey: row.text_key, sha256: row.sha256 }));
  }

  /** Saves a guide's print and makes its other copies due, tries that failed before included. */
  async savePrint(row: NewStoryGuidePrintRow): Promise<void> {
    await this.db.transaction(async (tx) => {
      const values = { ...row, candidatesAt: null };
      await tx
        .insert(storyGuidePrints)
        .values(values)
        .onConflictDoUpdate({ target: storyGuidePrints.textKey, set: { ...values, updatedAt: new Date() } });
      await tx.update(storyGuideMatches).set({ attempts: 0, nextAttemptAt: null }).where(eq(storyGuideMatches.sourceKey, row.textKey));
    });
  }

  async findPrint(textKey: string): Promise<StoryGuidePrintRow | null> {
    const [row] = await this.db.select().from(storyGuidePrints).where(eq(storyGuidePrints.textKey, textKey)).limit(1);
    return row ?? null;
  }

  /** Prints whose other copies were not looked for since `before`, the oldest first. */
  async printsToLookAround(before: Date, limit: number): Promise<{ textKey: string; sketch: number[] }[]> {
    return await this.db
      .select({ textKey: storyGuidePrints.textKey, sketch: storyGuidePrints.sketch })
      .from(storyGuidePrints)
      .where(or(isNull(storyGuidePrints.candidatesAt), lt(storyGuidePrints.candidatesAt, before)))
      .orderBy(sql`${storyGuidePrints.candidatesAt} asc nulls first`)
      .limit(limit);
  }

  async lookedAround(textKey: string): Promise<void> {
    await this.db.update(storyGuidePrints).set({ candidatesAt: new Date() }).where(eq(storyGuidePrints.textKey, textKey));
  }

  // Files and books

  /** Files that hold a text, the lowest id first. */
  async filesOfText(textKey: string): Promise<StoryTextFile[]> {
    return await this.db
      .select(FILE_COLUMNS)
      .from(bookFileTexts)
      .innerJoin(bookFiles, eq(bookFiles.id, bookFileTexts.fileId))
      .where(and(eq(bookFileTexts.textKey, textKey), eq(bookFileTexts.outcome, 'ready')))
      .orderBy(asc(bookFiles.id))
      .limit(FILES_MAX);
  }

  /** Files a guide can read in the books that hold a text and the books linked with those, without those that hold it. */
  async filesBeside(textKey: string): Promise<(StoryTextFile & { textKey: string | null; read: boolean })[]> {
    const rows = await this.db
      .select({ ...FILE_COLUMNS, textKey: bookFileTexts.textKey, readId: bookFileTexts.fileId })
      .from(bookFiles)
      .leftJoin(bookFileTexts, eq(bookFileTexts.fileId, bookFiles.id))
      .where(
        and(
          sql`${bookFiles.bookId} in (${booksAround(textKey)})`,
          inArray(sql`lower(${bookFiles.format})`, [...STORY_GUIDE_TEXT_FORMATS]),
          eq(bookFiles.role, 'content'),
          sql`${bookFileTexts.textKey} is distinct from ${textKey}`,
        ),
      )
      .orderBy(asc(bookFiles.id))
      .limit(FILES_MAX);
    return rows.map(({ readId, ...row }) => ({ ...row, read: readId !== null }));
  }

  async bookIdsOfTexts(textKeys: readonly string[]): Promise<number[]> {
    if (textKeys.length === 0) return [];
    const rows = await this.db
      .selectDistinct({ bookId: bookFiles.bookId })
      .from(bookFileTexts)
      .innerJoin(bookFiles, eq(bookFiles.id, bookFileTexts.fileId))
      .where(inArray(bookFileTexts.textKey, [...textKeys]));
    return rows.map((row) => row.bookId);
  }

  /** Books that hold a copy of a guide built for one of these books. */
  async booksWithCopiesFrom(bookIds: readonly number[]): Promise<number[]> {
    if (bookIds.length === 0) return [];
    const result = await this.db.execute<{ book_id: number }>(sql`
      select distinct cf.book_id
      from book_files f
      join book_file_texts t on t.file_id = f.id
      join ai_artifacts a on a.feature = ${FEATURE} and a.copy_of = t.text_key
      join book_file_texts ct on ct.text_key = a.subject_key
      join book_files cf on cf.id = ct.file_id
      where f.book_id = any(${sqlIntArray(bookIds)})`);
    return result.rows.map((row) => row.book_id);
  }

  async hints(bookId: number): Promise<StoryGuideBookHints> {
    const [meta] = await this.db
      .select({
        title: bookMetadata.title,
        isbn13: bookMetadata.isbn13,
        isbn10: bookMetadata.isbn10,
        seriesName: bookMetadata.seriesName,
        seriesIndex: bookMetadata.seriesIndex,
      })
      .from(bookMetadata)
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    const names = await this.db
      .select({ name: authors.name })
      .from(bookAuthors)
      .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
      .where(eq(bookAuthors.bookId, bookId))
      .orderBy(asc(bookAuthors.displayOrder))
      .limit(20);
    return {
      title: meta?.title ?? null,
      authors: names.map((row) => row.name),
      isbns: [meta?.isbn13, meta?.isbn10].filter((isbn): isbn is string => !!isbn),
      series: meta?.seriesName ? { name: meta.seriesName, index: meta.seriesIndex } : null,
    };
  }

  // Pairs to compare

  /** Texts that may be copies of a print's text, by what their sketches share, the likeliest first. Of copies alike, those with a guide are. */
  async textsLike(textKey: string, sketch: readonly number[]): Promise<string[]> {
    const result = await this.db.execute<{ text_key: string }>(sql`
      select text_key from (
        select distinct on (t.text_key) t.text_key,
          (select count(*) from unnest(t.sketch) h where h = any(${sqlBigintArray(sketch)})) as shared
        from book_file_texts t
        where t.sketch && ${sqlBigintArray(sketch)} and t.sketch_version = ${PRINT_VERSION} and t.outcome = 'ready' and t.text_key <> ${textKey}
        order by t.text_key
      ) found
      left join ai_artifacts g on g.feature = ${FEATURE} and g.subject_key = found.text_key
      where shared >= ${SKETCH_MIN_SHARED}
      order by shared * (case when g.id is null then 1 else ${WITH_GUIDE}::real end) desc, text_key
      limit ${SKETCH_CANDIDATES}`);
    return result.rows.map((row) => row.text_key);
  }

  /** Guides that may be for a copy of this text: by sketch, and those of the books it is in and the books linked with them. */
  async guidesFor(textKey: string, sketch: readonly number[] | null): Promise<string[]> {
    const bySketch = sketch?.length
      ? sql`
        select text_key from (
          select p.text_key, (select count(*) from unnest(p.sketch) h where h = any(${sqlBigintArray(sketch)})) as shared
          from story_guide_prints p
          where p.sketch && ${sqlBigintArray(sketch)} and p.version = ${PRINT_VERSION}
        ) found
        where shared >= ${SKETCH_MIN_SHARED}
        order by shared desc, text_key
        limit ${SKETCH_CANDIDATES}`
      : sql`select null::varchar as text_key where false`;
    const result = await this.db.execute<{ text_key: string }>(sql`
      select text_key from (${bySketch}) likely
      union
      select p.text_key
      from story_guide_prints p
      join book_file_texts t on t.text_key = p.text_key
      join book_files f on f.id = t.file_id
      where f.book_id in (${booksAround(textKey)})`);
    return result.rows.map((row) => row.text_key).filter((key) => key !== textKey);
  }

  async sketchOf(textKey: string): Promise<number[] | null> {
    const [row] = await this.db
      .select({ sketch: bookFileTexts.sketch })
      .from(bookFileTexts)
      .where(and(eq(bookFileTexts.textKey, textKey), eq(bookFileTexts.sketchVersion, PRINT_VERSION), isNotNull(bookFileTexts.sketch)))
      .limit(1);
    return row?.sketch ?? null;
  }

  /** Adds pairs to compare; a pair that is known keeps its verdict and what a person chose. */
  async addPairs(pairs: readonly { textKey: string; sourceKey: string }[]): Promise<number> {
    const wanted = pairs.filter((pair) => pair.textKey !== pair.sourceKey);
    if (wanted.length === 0) return 0;
    const rows = await this.db
      .insert(storyGuideMatches)
      .values(wanted.map((pair) => ({ ...pair, version: PRINT_VERSION })))
      .onConflictDoNothing()
      .returning({ textKey: storyGuideMatches.textKey });
    return rows.length;
  }

  /** The text was read again, so tries that failed on its file may start over. */
  async resetAttempts(textKey: string): Promise<void> {
    await this.db
      .update(storyGuideMatches)
      .set({ attempts: 0, nextAttemptAt: null })
      .where(and(eq(storyGuideMatches.textKey, textKey), sql`${storyGuideMatches.attempts} > 0`));
  }

  /** Whether a guide may arrive for this text in a moment: a pair not compared yet, or one a person just chose. */
  async comparing(textKey: string, since: Date): Promise<boolean> {
    const result = await this.db.execute(sql`
      select 1 from story_guide_matches m
      join story_guide_prints p on p.text_key = m.source_key
      where m.text_key = ${textKey}
        and (m.verdict is null or (m.choice = 'use' and m.carried_sha256 is null))
        and m.attempts <= 1
        and m.updated_at > ${since.toISOString()}
      limit 1`);
    return result.rows.length > 0;
  }

  // Work

  /**
   * Takes the next text with work: guides to compare with it, and a guide to carry to it for the
   * first time or again. A text with a guide of its own is left alone, and so is one being built.
   */
  async claim(onlyText?: string): Promise<CarryWork | null> {
    const result = await this.db.execute<{
      text_key: string;
      source_key: string;
      sha256: string;
      attempts: number;
      letters: number;
      landmarks: Buffer;
      spots: Buffer;
      sections: StoryGuidePrintRow['sections'];
      version: number;
      choice: string | null;
    }>(sql`
      with due as (
        select m.text_key, m.source_key
        from story_guide_matches m
        join ai_artifacts a on ${IS_SOURCE} and a.subject_key = m.source_key
        join story_guide_prints p on p.text_key = m.source_key and p.artifact_sha256 = a.sha256 and p.version = ${PRINT_VERSION}
        left join ai_artifacts t on t.feature = ${FEATURE} and t.subject_key = m.text_key
        where (m.next_attempt_at is null or m.next_attempt_at <= now())
          ${onlyText === undefined ? sql`` : sql`and m.text_key = ${onlyText}`}
          and m.attempts < ${MATCH_MAX_ATTEMPTS}
          and (t.id is null or t.copy_of is not null)
          and (
            m.verdict is null
            or m.version < ${PRINT_VERSION}
            or (
              m.choice is distinct from 'skip'
              and (m.verdict = 'accept' or (m.verdict = 'ask' and m.choice = 'use'))
              and (t.id is null or (t.copy_of = m.source_key and t.origin ->> 'sourceSha256' is distinct from a.sha256))
            )
          )
          and not exists (
            select 1 from ai_jobs j
            where j.feature = ${FEATURE} and j.subject_key = m.text_key and j.status in ('queued', 'running', 'paused')
          )
          and exists (select 1 from book_file_texts f where f.text_key = m.text_key and f.outcome = 'ready')
      ),
      next as (select text_key from due order by text_key limit 1),
      taken as (
        update story_guide_matches m
        set next_attempt_at = now() + ${LEASE}, attempts = m.attempts + 1, updated_at = now()
        from due
        where m.text_key = due.text_key and m.source_key = due.source_key and due.text_key = (select text_key from next)
          and (m.next_attempt_at is null or m.next_attempt_at <= now())
        returning m.text_key, m.source_key, m.attempts, m.choice
      )
      select taken.*, p.artifact_sha256 as sha256, p.letters, p.landmarks, p.spots, p.sections, p.version
      from taken
      join story_guide_prints p on p.text_key = taken.source_key`);
    const first = result.rows[0];
    if (!first) return null;
    return {
      textKey: first.text_key,
      sources: result.rows.map((row) => ({
        sourceKey: row.source_key,
        sha256: row.sha256,
        attempts: row.attempts,
        letters: row.letters,
        landmarks: row.landmarks,
        spots: row.spots,
        sections: row.sections,
        version: row.version,
        choice: row.choice,
      })),
    };
  }

  /** What a server that went down was working on is due again now, and its tries stay counted. */
  async letGo(): Promise<void> {
    await this.db
      .update(storyGuideMatches)
      .set({ nextAttemptAt: null, updatedAt: sql`${storyGuideMatches.updatedAt}` })
      .where(and(sql`${storyGuideMatches.attempts} > 0`, sql`${storyGuideMatches.nextAttemptAt} > now()`));
  }

  /** `settled` when nothing more is to be done for the pair now; otherwise it stays claimed. */
  async saveVerdict(textKey: string, sourceKey: string, verdict: MatchVerdict, settled: boolean): Promise<void> {
    await this.db
      .update(storyGuideMatches)
      .set({ ...verdict, version: PRINT_VERSION, ...(settled ? { attempts: 0, nextAttemptAt: null, lastError: null } : {}) })
      .where(pair(textKey, sourceKey));
  }

  /** After a failure: when to try again, and what went wrong. */
  async postpone(textKey: string, sourceKeys: readonly string[], until: Date, error: string): Promise<void> {
    if (sourceKeys.length === 0) return;
    await this.db
      .update(storyGuideMatches)
      .set({ nextAttemptAt: until, lastError: error.slice(0, 200) })
      .where(and(eq(storyGuideMatches.textKey, textKey), inArray(storyGuideMatches.sourceKey, [...sourceKeys])));
  }

  /** In the transaction that writes the copy. */
  async markCarried(tx: AiArtifactTx, textKey: string, sourceKey: string, sha256: string, places: Buffer): Promise<void> {
    await tx
      .update(storyGuideMatches)
      .set({ carriedSha256: sha256, places, attempts: 0, nextAttemptAt: null, lastError: null })
      .where(pair(textKey, sourceKey));
  }

  async findMatch(textKey: string, sourceKey: string): Promise<StoryGuideMatchRow | null> {
    const [row] = await this.db.select().from(storyGuideMatches).where(pair(textKey, sourceKey)).limit(1);
    return row ?? null;
  }

  // Choices

  /** Guides that fit a text and are not there: those a person has to decide about, and those turned down. */
  async offers(textKey: string): Promise<GuideOffer[]> {
    return await this.db
      .select({
        sourceKey: storyGuideMatches.sourceKey,
        reason: storyGuideMatches.reason,
        located: storyGuideMatches.located,
        missing: storyGuideMatches.missing,
        choice: storyGuideMatches.choice,
      })
      .from(storyGuideMatches)
      .where(
        and(
          eq(storyGuideMatches.textKey, textKey),
          inArray(storyGuideMatches.verdict, ['accept', 'ask']),
          or(eq(storyGuideMatches.choice, 'skip'), and(isNull(storyGuideMatches.choice), eq(storyGuideMatches.verdict, 'ask'))),
          sql`exists (select 1 from ai_artifacts a where ${IS_SOURCE} and a.subject_key = ${storyGuideMatches.sourceKey})`,
        ),
      )
      .orderBy(sql`${storyGuideMatches.choice} is not null`, sql`${storyGuideMatches.located} desc`)
      .limit(FILES_MAX);
  }

  async choose(textKey: string, sourceKey: string, choice: 'use' | 'skip', userId: number): Promise<boolean> {
    const rows = await this.db
      .update(storyGuideMatches)
      .set({ choice, chosenBy: userId, attempts: 0, nextAttemptAt: null })
      .where(pair(textKey, sourceKey))
      .returning({ textKey: storyGuideMatches.textKey });
    return rows.length > 0;
  }

  /** These texts keep no guide: every guide that could be carried to them, other than from one another, is turned down. */
  async turnDown(textKeys: readonly string[], userId: number): Promise<void> {
    if (textKeys.length === 0) return;
    await this.db
      .update(storyGuideMatches)
      .set({ choice: 'skip', chosenBy: userId })
      .where(and(inArray(storyGuideMatches.textKey, [...textKeys]), notInArray(storyGuideMatches.sourceKey, [...textKeys])));
  }

  // Copies

  /** The copies of a guide whose text is in a file, so deleting can say how many it takes with it. */
  async countCopies(sourceKey: string): Promise<number> {
    const result = await this.db.execute<{ value: number }>(sql`
      select count(*)::int as value from ai_artifacts a
      where a.feature = ${FEATURE} and a.copy_of = ${sourceKey}
        and exists (select 1 from book_file_texts t where t.text_key = a.subject_key)`);
    return result.rows[0]?.value ?? 0;
  }

  /** Every text a guide is on, itself first: what a fix made on one of them belongs to. */
  async family(textKey: string): Promise<{ sourceKey: string; copies: string[] } | null> {
    const result = await this.db.execute<{ source_key: string; copies: string[] }>(sql`
      with own as (select coalesce(a.copy_of, a.subject_key) as source_key from ai_artifacts a where a.feature = ${FEATURE} and a.subject_key = ${textKey})
      select own.source_key,
        coalesce((select array_agg(c.subject_key order by c.subject_key) from ai_artifacts c where c.feature = ${FEATURE} and c.copy_of = own.source_key), '{}') as copies
      from own`);
    const row = result.rows[0];
    return row ? { sourceKey: row.source_key, copies: row.copies } : null;
  }

  /** Copies whose fixes or whose source's fixes are live or were deleted, for the daily check that they agree. */
  async copiesWithFixes(): Promise<{ textKey: string; sourceKey: string }[]> {
    const result = await this.db.execute<{ text_key: string; source_key: string }>(sql`
      select a.subject_key as text_key, a.copy_of as source_key
      from ai_artifacts a
      where a.feature = ${FEATURE} and a.copy_of is not null
        and exists (select 1 from story_guide_fixes f where f.text_key in (a.subject_key, a.copy_of))`);
    return result.rows.map((row) => ({ textKey: row.text_key, sourceKey: row.source_key }));
  }

  // Housekeeping

  /**
   * A text has a new key, as when its file is read by other rules. Pairs are compared again and keep
   * what a person chose; the print is made anew from the guide.
   */
  async moveText(fromKey: string, toKey: string): Promise<void> {
    if (fromKey === toKey) return;
    await this.db.transaction(async (tx) => {
      await tx.delete(storyGuidePrints).where(eq(storyGuidePrints.textKey, fromKey));
      for (const [own, other] of [
        [storyGuideMatches.textKey, storyGuideMatches.sourceKey],
        [storyGuideMatches.sourceKey, storyGuideMatches.textKey],
      ] as const) {
        const taken = tx.select({ key: other }).from(storyGuideMatches).where(eq(own, toKey));
        const again = { verdict: null, reason: null, attempts: 0, nextAttemptAt: null };
        await tx
          .update(storyGuideMatches)
          .set(own === storyGuideMatches.textKey ? { ...again, textKey: toKey } : { ...again, sourceKey: toKey })
          .where(and(eq(own, fromKey), ne(other, toKey), notInArray(other, taken)));
        await tx.delete(storyGuideMatches).where(eq(own, fromKey));
      }
    });
  }

  /** Removes copies nobody can open any more, prints without a guide, and pairs without a print or without their text. */
  async sweep(): Promise<number> {
    const copies = await this.db.execute(sql`
      delete from ai_artifacts c
      where c.feature = ${FEATURE} and c.copy_of is not null
        and (
          not exists (select 1 from book_file_texts t where t.text_key = c.subject_key)
          or not exists (select 1 from ai_artifacts a where ${IS_SOURCE} and a.subject_key = c.copy_of)
        )`);
    const prints = await this.db.execute(sql`
      delete from story_guide_prints p
      where not exists (select 1 from ai_artifacts a where ${IS_SOURCE} and a.subject_key = p.text_key)`);
    const matches = await this.db.execute(sql`
      delete from story_guide_matches m
      where not exists (select 1 from ai_artifacts a where ${IS_SOURCE} and a.subject_key = m.source_key)
        or (
          not exists (select 1 from book_file_texts t where t.text_key = m.text_key)
          and not exists (select 1 from ai_artifacts a where a.feature = ${FEATURE} and a.subject_key = m.text_key)
        )`);
    return (copies.rowCount ?? 0) + (prints.rowCount ?? 0) + (matches.rowCount ?? 0);
  }

  /** With every guide gone. */
  async clear(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.delete(storyGuideMatches);
      await tx.delete(storyGuidePrints);
    });
  }
}

const FILE_COLUMNS = {
  id: bookFiles.id,
  bookId: bookFiles.bookId,
  absolutePath: bookFiles.absolutePath,
  sizeBytes: bookFiles.sizeBytes,
  mtime: bookFiles.mtime,
  format: bookFiles.format,
};

function pair(textKey: string, sourceKey: string) {
  return and(eq(storyGuideMatches.textKey, textKey), eq(storyGuideMatches.sourceKey, sourceKey));
}

/** The books that hold a text, and the books linked with them. */
function booksAround(textKey: string) {
  return sql`
    with holding as (
      select hf.book_id from book_file_texts ht join book_files hf on hf.id = ht.file_id where ht.text_key = ${textKey}
    )
    select book_id from holding
    union
    select other.book_id from holding join book_links own on own.book_id = holding.book_id join book_links other on other.group_id = own.group_id`;
}

function sqlTextArray(values: readonly string[]) {
  return sql`${`{${values.join(',')}}`}::text[]`;
}

function sqlIntArray(values: readonly number[]) {
  return sql`${`{${values.join(',')}}`}::int[]`;
}

export function sqlBigintArray(values: readonly number[]) {
  return sql`${`{${values.join(',')}}`}::bigint[]`;
}
