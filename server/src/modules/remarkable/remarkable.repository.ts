import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { bookFiles, bookMetadata, books, libraries, remarkableUserSettings, type BookFile, type RemarkableUserSetting } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

export interface UpsertRemarkableUserSettings {
  deviceToken?: string | null;
  transportMode?: string;
  sshHost?: string | null;
  sshPort?: number;
  sshUsername?: string;
  sshPassword?: string | null;
  enabled?: boolean;
  targetFolder?: string;
  lastSentAt?: Date | null;
  lastError?: string | null;
}

@Injectable()
export class RemarkableRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findSettings(userId: number): Promise<RemarkableUserSetting | null> {
    const [row] = await this.db.select().from(remarkableUserSettings).where(eq(remarkableUserSettings.userId, userId)).limit(1);
    return row ?? null;
  }

  async upsertSettings(userId: number, data: UpsertRemarkableUserSettings): Promise<RemarkableUserSetting> {
    const [row] = await this.db
      .insert(remarkableUserSettings)
      .values({ userId, ...data })
      .onConflictDoUpdate({
        target: remarkableUserSettings.userId,
        set: { ...data, updatedAt: new Date() },
      })
      .returning();
    return row;
  }

  async clearDeviceToken(userId: number): Promise<void> {
    const existing = await this.findSettings(userId);
    const keepEnabled = Boolean(existing?.sshHost && existing?.sshPassword && existing?.transportMode === 'ssh');
    await this.db
      .update(remarkableUserSettings)
      .set({
        deviceToken: null,
        enabled: keepEnabled,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(remarkableUserSettings.userId, userId));
  }

  async findBookBasic(bookId: number): Promise<{ id: number; libraryId: number; primaryFileId: number | null; title: string | null } | null> {
    const [row] = await this.db
      .select({
        id: books.id,
        libraryId: books.libraryId,
        primaryFileId: books.primaryFileId,
        title: bookMetadata.title,
      })
      .from(books)
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(eq(books.id, bookId))
      .limit(1);
    return row ?? null;
  }

  async findFileForBook(bookId: number, fileId: number): Promise<BookFile | null> {
    const [file] = await this.db
      .select()
      .from(bookFiles)
      .where(and(eq(bookFiles.id, fileId), eq(bookFiles.bookId, bookId)))
      .limit(1);
    return file ?? null;
  }

  findFilesByBookId(bookId: number): Promise<BookFile[]> {
    return this.db.select().from(bookFiles).where(eq(bookFiles.bookId, bookId)).orderBy(asc(bookFiles.sortOrder), asc(bookFiles.id));
  }

  async findLibraryFormatPriority(libraryId: number): Promise<string[] | null> {
    const [row] = await this.db.select({ formatPriority: libraries.formatPriority }).from(libraries).where(eq(libraries.id, libraryId)).limit(1);
    return (row?.formatPriority as string[] | null | undefined) ?? null;
  }
}
