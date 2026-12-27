import { Inject, Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import { findRewrittenFileHashes } from '../../db/book-file-hash-history';
import * as schema from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

const alignments = schema.readAloudAlignments;
const alignedAudio = schema.readAloudAlignmentAudioFiles;

export type AlignedAudioFile = Pick<schema.ReadAloudAlignmentAudioFileRow, 'audioFileId' | 'fileHash' | 'durationSeconds'>;

export type SavedAlignment = Pick<schema.ReadAloudAlignmentRow, 'id' | 'epubFileId' | 'epubHash' | 'audioFileCount' | 'createdAt'> & {
  /** In the order the timings number them, short of any whose file has been deleted. */
  audio: Array<AlignedAudioFile & { position: number }>;
};

@Injectable()
export class ReadAloudAlignmentRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findByBook(bookId: number): Promise<SavedAlignment[]> {
    const rows = await this.db
      .select({
        id: alignments.id,
        epubFileId: alignments.epubFileId,
        epubHash: alignments.epubHash,
        audioFileCount: alignments.audioFileCount,
        createdAt: alignments.createdAt,
        position: alignedAudio.position,
        audioFileId: alignedAudio.audioFileId,
        fileHash: alignedAudio.fileHash,
        durationSeconds: alignedAudio.durationSeconds,
      })
      .from(alignments)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, alignments.epubFileId))
      .leftJoin(alignedAudio, eq(alignedAudio.alignmentId, alignments.id))
      .where(eq(schema.bookFiles.bookId, bookId))
      .orderBy(asc(alignments.id), asc(alignedAudio.position));

    const byId = new Map<number, SavedAlignment>();
    for (const { position, audioFileId, fileHash, durationSeconds, ...row } of rows) {
      const saved = byId.get(row.id) ?? { ...row, audio: [] };
      byId.set(row.id, saved);
      if (position !== null && audioFileId !== null && fileHash !== null && durationSeconds !== null) {
        saved.audio.push({ position, audioFileId, fileHash, durationSeconds });
      }
    }
    return [...byId.values()];
  }

  async findChapters(id: number): Promise<Buffer | null> {
    const [row] = await this.db.select({ chapters: alignments.chapters }).from(alignments).where(eq(alignments.id, id)).limit(1);
    return row?.chapters ?? null;
  }

  /** A new alignment gets a new id, so nothing remembered about the one it replaces can be mistaken for it. */
  async replace(values: {
    epubFileId: number;
    epubHash: string;
    jobId: string;
    chapters: Buffer;
    audio: readonly AlignedAudioFile[];
  }): Promise<void> {
    const { audio, ...alignment } = values;
    await this.db.transaction(async (tx) => {
      await tx.delete(alignments).where(eq(alignments.epubFileId, values.epubFileId));
      const [row] = await tx
        .insert(alignments)
        .values({ ...alignment, audioFileCount: audio.length })
        .returning({ id: alignments.id });
      await tx.insert(alignedAudio).values(audio.map((file, position) => ({ ...file, position, alignmentId: row!.id })));
    });
  }

  async findRewrittenHashes(fileIds: readonly number[]): Promise<Map<number, Set<string>>> {
    return findRewrittenFileHashes(this.db, fileIds);
  }
}
