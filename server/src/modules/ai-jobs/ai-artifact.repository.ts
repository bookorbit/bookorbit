import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, inArray, isNull, notExists, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { aiArtifacts, aiJobs, aiJobSteps, type AiArtifactRow, type NewAiArtifactRow } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;
export type AiArtifactTx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type AiArtifactInfo = Omit<AiArtifactRow, 'payload'>;

/** An artifact that no job made. */
export type AiArtifactReplacement = Pick<
  NewAiArtifactRow,
  'feature' | 'subjectKey' | 'format' | 'pipeline' | 'payload' | 'sha256' | 'size' | 'coverage' | 'copyOf'
> & { origin: Record<string, unknown> };

/** Runs in the transaction of a write, after it, with the artifact that was there before and the hash of the one there now. */
export type AiArtifactWithin = (tx: AiArtifactTx, replaced: AiArtifactRow | null, sha256: string) => Promise<void>;

export type AiArtifactReplaceResult =
  | 'replaced'
  /** The subject's artifact is not the expected one, there is one where none was expected, or what it copies is gone. */
  | 'changed'
  /** The subject has an unfinished job, whose output would replace this one. */
  | 'unfinished-job';

/** Written by a job's completion (`AiJobRepository.complete`) and, for output no job made, by `replace`. */
@Injectable()
export class AiArtifactRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Everything but the payload, which can be large. */
  async findInfo(feature: string, subjectKey: string): Promise<AiArtifactInfo | null> {
    const [row] = await this.db
      .select({
        id: aiArtifacts.id,
        feature: aiArtifacts.feature,
        subjectKey: aiArtifacts.subjectKey,
        format: aiArtifacts.format,
        pipeline: aiArtifacts.pipeline,
        generation: aiArtifacts.generation,
        sha256: aiArtifacts.sha256,
        size: aiArtifacts.size,
        coverage: aiArtifacts.coverage,
        models: aiArtifacts.models,
        costMicros: aiArtifacts.costMicros,
        jobId: aiArtifacts.jobId,
        builtAt: aiArtifacts.builtAt,
        copyOf: aiArtifacts.copyOf,
        origin: aiArtifacts.origin,
      })
      .from(aiArtifacts)
      .where(this.subject(feature, subjectKey))
      .limit(1);
    return row ?? null;
  }

  async findWithPayload(feature: string, subjectKey: string): Promise<AiArtifactRow | null> {
    const [row] = await this.db.select().from(aiArtifacts).where(this.subject(feature, subjectKey)).limit(1);
    return row ?? null;
  }

  /**
   * Writes an artifact no job made, when the subject's artifact still is `expected` (null for none).
   * `within` runs in the same transaction, after the write: if it throws, nothing is kept. The
   * generation is one no job of the subject has used, so no cached unit can ever belong to it.
   */
  async replace(artifact: AiArtifactReplacement, expected: string | null, within?: AiArtifactWithin): Promise<AiArtifactReplaceResult> {
    const { feature, subjectKey } = artifact;
    const used = sql<number>`greatest(
      coalesce((select max(${aiJobs.generation}) from ${aiJobs} where ${aiJobs.feature} = ${feature} and ${aiJobs.subjectKey} = ${subjectKey}), 0),
      coalesce((select max(${aiJobSteps.generation}) from ${aiJobSteps} where ${aiJobSteps.feature} = ${feature} and ${aiJobSteps.subjectKey} = ${subjectKey}), 0),
      coalesce((select max(${aiArtifacts.generation}) from ${aiArtifacts} where ${aiArtifacts.feature} = ${feature} and ${aiArtifacts.subjectKey} = ${subjectKey}), 0)
    ) + 1`;
    const values = {
      ...artifact,
      copyOf: artifact.copyOf ?? null,
      generation: used,
      models: null,
      costMicros: null,
      jobId: null,
      builtAt: new Date(),
    };
    return await this.write(values, expected, within);
  }

  /** Puts back an artifact that was kept, under the same conditions, with the facts and the cached units it had. */
  async restore(kept: Omit<AiArtifactRow, 'id'>, expected: string | null, within?: AiArtifactWithin): Promise<AiArtifactReplaceResult> {
    return await this.write(kept, expected, within);
  }

  private async write(
    values: Omit<AiArtifactRow, 'id' | 'generation'> & { generation: number | SQL<number> },
    expected: string | null,
    within?: AiArtifactWithin,
  ): Promise<AiArtifactReplaceResult> {
    const { feature, subjectKey } = values;
    return await this.db.transaction(async (tx) => {
      const [replaced] =
        expected === null
          ? []
          : await tx
              .select()
              .from(aiArtifacts)
              .where(and(this.subject(feature, subjectKey), eq(aiArtifacts.sha256, expected)))
              .for('update');
      if (expected !== null && !replaced) return 'changed';
      const [unfinished] = await tx
        .select({ id: aiJobs.id })
        .from(aiJobs)
        .where(and(eq(aiJobs.feature, feature), eq(aiJobs.subjectKey, subjectKey), inArray(aiJobs.status, ['queued', 'running', 'paused'])))
        .limit(1);
      if (unfinished) return 'unfinished-job';
      if (values.copyOf) {
        const [source] = await tx
          .select({ id: aiArtifacts.id })
          .from(aiArtifacts)
          .where(and(this.subject(feature, values.copyOf), isNull(aiArtifacts.copyOf)))
          .for('share');
        if (!source) return 'changed';
      }
      if (replaced) {
        await tx.update(aiArtifacts).set(values).where(eq(aiArtifacts.id, replaced.id));
      } else {
        const rows = await tx
          .insert(aiArtifacts)
          .values(values)
          .onConflictDoNothing({ target: [aiArtifacts.feature, aiArtifacts.subjectKey] })
          .returning({ id: aiArtifacts.id });
        if (rows.length === 0) return 'changed';
      }
      await within?.(tx, replaced ?? null, values.sha256);
      return 'replaced';
    });
  }

  /** Removes a subject's artifact and every copy of it. Answers with the subjects that had one. */
  async remove(feature: string, subjectKey: string): Promise<string[]> {
    return await this.db.transaction(async (tx) => {
      // Waits for a copy being written right now, which the delete then sees.
      await tx.select({ id: aiArtifacts.id }).from(aiArtifacts).where(this.subject(feature, subjectKey)).for('update');
      const rows = await tx
        .delete(aiArtifacts)
        .where(and(eq(aiArtifacts.feature, feature), or(eq(aiArtifacts.subjectKey, subjectKey), eq(aiArtifacts.copyOf, subjectKey))))
        .returning({ subjectKey: aiArtifacts.subjectKey });
      return rows.map((row) => row.subjectKey);
    });
  }

  /**
   * Gives a subject's artifact a new key, unless the new key already has one, and has its copies
   * follow. It keeps its pipeline, so a feature whose pipeline names its text rules sees it as outdated.
   */
  async move(feature: string, fromKey: string, toKey: string): Promise<boolean> {
    if (fromKey === toKey) return false;
    const existing = alias(aiArtifacts, 'existing');
    return await this.db.transaction(async (tx) => {
      const rows = await tx
        .update(aiArtifacts)
        .set({ subjectKey: toKey })
        .where(
          and(
            this.subject(feature, fromKey),
            notExists(
              tx
                .select({ id: existing.id })
                .from(existing)
                .where(and(eq(existing.feature, feature), eq(existing.subjectKey, toKey))),
            ),
          ),
        )
        .returning({ id: aiArtifacts.id });
      if (rows.length === 0) return false;
      await tx
        .update(aiArtifacts)
        .set({ copyOf: toKey })
        .where(and(eq(aiArtifacts.feature, feature), eq(aiArtifacts.copyOf, fromKey)));
      return true;
    });
  }

  /** Removes every artifact, copies too, and answers with how many there were without them. */
  async removeAll(feature: string): Promise<number> {
    const rows = await this.db.delete(aiArtifacts).where(eq(aiArtifacts.feature, feature)).returning({ copyOf: aiArtifacts.copyOf });
    return rows.filter((row) => row.copyOf === null).length;
  }

  /** How many artifacts a feature stores, copies not counted, and the size in bytes of all of them. */
  async summary(feature: string): Promise<{ count: number; bytes: number }> {
    const [row] = await this.db
      .select({
        count: sql<number>`count(*) filter (where ${aiArtifacts.copyOf} is null)`.mapWith(Number),
        bytes: sql<string>`coalesce(sum(${aiArtifacts.size}), 0)`,
      })
      .from(aiArtifacts)
      .where(eq(aiArtifacts.feature, feature));
    return { count: row?.count ?? 0, bytes: Number(row?.bytes ?? 0) };
  }

  /** Copies are not counted: they are one output on several subjects. */
  async countForFeature(feature: string): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(aiArtifacts)
      .where(and(eq(aiArtifacts.feature, feature), isNull(aiArtifacts.copyOf)));
    return row?.value ?? 0;
  }

  private subject(feature: string, subjectKey: string) {
    return and(eq(aiArtifacts.feature, feature), eq(aiArtifacts.subjectKey, subjectKey));
  }
}
