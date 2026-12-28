import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { EntityType } from '@bookorbit/types';
import { accentInsensitiveIlike, buildSearchPattern } from '../../common/utils/accent-insensitive-search.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { genreBlocks, nameRules, type GenreBlockRow, type NameRuleRow, type NewNameRuleRow } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

@Injectable()
export class NameRulesRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  findAll(): Promise<Pick<NameRuleRow, 'kind' | 'fromKey' | 'toNames'>[]> {
    return this.db.select({ kind: nameRules.kind, fromKey: nameRules.fromKey, toNames: nameRules.toNames }).from(nameRules);
  }

  async findPage(search: string | undefined, page: number, pageSize: number): Promise<{ rows: NameRuleRow[]; total: number }> {
    const pattern = search?.trim() ? buildSearchPattern(search) : null;
    const where: SQL | undefined = pattern
      ? or(accentInsensitiveIlike(nameRules.fromName, pattern), accentInsensitiveIlike(sql`array_to_string(${nameRules.toNames}, ' ')`, pattern))
      : undefined;
    const [rows, [totals]] = await Promise.all([
      this.db
        .select()
        .from(nameRules)
        .where(where)
        .orderBy(desc(nameRules.createdAt), desc(nameRules.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ total: count() }).from(nameRules).where(where),
    ]);
    return { rows, total: totals?.total ?? 0 };
  }

  async count(): Promise<number> {
    const [row] = await this.db.select({ total: count() }).from(nameRules);
    return row?.total ?? 0;
  }

  async findById(id: number): Promise<NameRuleRow | null> {
    const [row] = await this.db.select().from(nameRules).where(eq(nameRules.id, id)).limit(1);
    return row ?? null;
  }

  findOfKind(kind: EntityType): Promise<NameRuleRow[]> {
    return this.db.select().from(nameRules).where(eq(nameRules.kind, kind));
  }

  /** The rules for these arriving names, and the ones that lead to them. */
  findTouching(kind: EntityType, keys: string[], names: string[]): Promise<NameRuleRow[]> {
    if (keys.length === 0 && names.length === 0) return Promise.resolve([]);
    return this.db
      .select()
      .from(nameRules)
      .where(and(eq(nameRules.kind, kind), or(inArray(nameRules.fromKey, keys), sql`${nameRules.toNames} && ${sql.param(names)}::text[]`)));
  }

  /** Removes and writes in one go, so no import sees half of a change. */
  async replace(removeIds: number[], add: NewNameRuleRow[]): Promise<NameRuleRow[]> {
    return this.db.transaction(async (tx) => {
      if (removeIds.length > 0) await tx.delete(nameRules).where(inArray(nameRules.id, removeIds));
      if (add.length === 0) return [];
      return tx
        .insert(nameRules)
        .values(add)
        .onConflictDoUpdate({
          target: [nameRules.kind, nameRules.fromKey],
          set: {
            fromName: sql`excluded.from_name`,
            toNames: sql`excluded.to_names`,
            createdBy: sql`excluded.created_by`,
            createdAt: sql`excluded.created_at`,
          },
        })
        .returning();
    });
  }

  async delete(id: number): Promise<boolean> {
    const rows = await this.db.delete(nameRules).where(eq(nameRules.id, id)).returning({ id: nameRules.id });
    return rows.length > 0;
  }

  findBlocks(tokens: string[]): Promise<GenreBlockRow[]> {
    if (tokens.length === 0) return Promise.resolve([]);
    return this.db.select().from(genreBlocks).where(inArray(genreBlocks.token, tokens));
  }

  async recordBlocks(rows: { token: string; booksChanged: number }[], blockedBy: number): Promise<void> {
    if (rows.length === 0) return;
    await this.db
      .insert(genreBlocks)
      .values(rows.map((row) => ({ ...row, blockedBy })))
      .onConflictDoUpdate({
        target: genreBlocks.token,
        set: { booksChanged: sql`excluded.books_changed`, blockedBy: sql`excluded.blocked_by`, blockedAt: sql`now()` },
      });
  }

  async deleteBlock(token: string): Promise<void> {
    await this.db.delete(genreBlocks).where(eq(genreBlocks.token, token));
  }
}
