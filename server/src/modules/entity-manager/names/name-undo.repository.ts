import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, lte } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { EntityType, NameId } from '@bookorbit/types';
import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import { nameUndos } from '../../../db/schema';
import type { RememberedChange } from '../../name-rules/name-rules.service';
import type { SplitNameSnapshot, StoredNameSnapshot } from './names.repository';

type Db = NodePgDatabase<typeof schema>;

export interface NameUndoGroup {
  /** The name a merge kept, or the one a split took away. */
  targetId: NameId;
  imagePromoted: boolean;
  /** Every book the change touched, those of the kept name too when it was renamed. */
  bookIds: number[];
  split?: SplitNameSnapshot;
  /** For kinds that are rows of their own. */
  stored?: StoredNameSnapshot;
  /** For values on a book: the value the books carry now, and which book had which one. */
  values?: { current: string; was: { value: string; bookIds: number[] }[] };
}

export interface NameUndoSnapshot {
  groups: NameUndoGroup[];
  rules: RememberedChange | null;
  updateFiles: boolean;
}

export interface NameUndo {
  id: string;
  kind: EntityType;
  snapshot: NameUndoSnapshot;
}

@Injectable()
export class NameUndoRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async create(kind: EntityType, userId: number, snapshot: NameUndoSnapshot, expiresAt: Date): Promise<string> {
    const [row] = await this.db.insert(nameUndos).values({ kind, userId, snapshot, expiresAt }).returning({ id: nameUndos.id });
    return row!.id;
  }

  /** Takes the undos out, newest first, so none can run twice. */
  async take(ids: string[], userId: number): Promise<NameUndo[]> {
    const rows = await this.db
      .delete(nameUndos)
      .where(and(inArray(nameUndos.id, ids), eq(nameUndos.userId, userId), gt(nameUndos.expiresAt, new Date())))
      .returning();
    return rows
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((row) => ({ id: row.id, kind: row.kind, snapshot: row.snapshot as NameUndoSnapshot }));
  }

  async takeExpired(limit: number): Promise<NameUndo[]> {
    const expired = this.db.select({ id: nameUndos.id }).from(nameUndos).where(lte(nameUndos.expiresAt, new Date())).limit(limit);
    const rows = await this.db.delete(nameUndos).where(inArray(nameUndos.id, expired)).returning();
    return rows.map((row) => ({ id: row.id, kind: row.kind, snapshot: row.snapshot as NameUndoSnapshot }));
  }
}
