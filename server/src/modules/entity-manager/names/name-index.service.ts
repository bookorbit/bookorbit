import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { INLINE_ENTITY_TYPES, type EntityType } from '@bookorbit/types';
import { BookChangesService } from '../../../common/book-changes/book-changes.service';
import { EntityManagerRepository } from '../entity-manager.repository';
import type { EntityBookScope } from '../strategies/entity-strategy.interface';
import { buildNameIndex, pairKey, type NameIndex } from './name-index';
import { NamesRepository } from './names.repository';

/** A scan changes books many times a second. Between two checks an answer may be this old. */
export const INDEX_REUSE_WHILE_CHANGING_MS = 10_000;
/** For what changes a name without telling anyone. */
const INDEX_MAX_AGE_MS = 5 * 60_000;
/** One entry holds every name of a kind as one group of accounts sees them, so only a few are kept. */
const MAX_INDEXES = 12;

interface Entry {
  kind: EntityType;
  index: Promise<NameIndex>;
  startedAt: number;
  changedAt: number | null;
}

/**
 * Keeps the names of each kind compared with each other. The comparison needs all of them at once,
 * so it is made once and paging, searching and filtering read from it.
 */
@Injectable()
export class NameIndexService implements OnModuleInit, OnModuleDestroy {
  private readonly entries = new Map<string, Entry>();
  private stop: (() => void) | null = null;

  constructor(
    private readonly names: NamesRepository,
    private readonly pairs: EntityManagerRepository,
    private readonly bookChanges: BookChangesService,
  ) {}

  onModuleInit(): void {
    this.stop = this.bookChanges.listen((change) => {
      if ('userId' in change) return;
      const now = Date.now();
      for (const entry of this.entries.values()) entry.changedAt ??= now;
    });
  }

  onModuleDestroy(): void {
    this.stop?.();
    this.stop = null;
  }

  get(kind: EntityType, scope: EntityBookScope): Promise<NameIndex> {
    const key = JSON.stringify([kind, [...scope.libraryIds].sort((a, b) => a - b), scope.contentFilters ?? null, scope.titleOrder ?? null]);
    const now = Date.now();
    const known = this.entries.get(key);
    if (known && this.isFresh(known, now)) {
      this.entries.delete(key);
      this.entries.set(key, known);
      return known.index;
    }
    const entry: Entry = { kind, index: this.build(kind, scope), startedAt: now, changedAt: null };
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.index.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    while (this.entries.size > MAX_INDEXES) this.entries.delete(this.entries.keys().next().value!);
    return entry.index;
  }

  /** Names of this kind were changed here, so the next answer must not be an old one. */
  forget(kind: EntityType): void {
    for (const [key, entry] of this.entries) if (entry.kind === kind) this.entries.delete(key);
  }

  private isFresh(entry: Entry, now: number): boolean {
    const age = now - entry.startedAt;
    if (age > INDEX_MAX_AGE_MS) return false;
    return entry.changedAt === null || age < INDEX_REUSE_WHILE_CHANGING_MS;
  }

  private async build(kind: EntityType, scope: EntityBookScope): Promise<NameIndex> {
    const [records, keptApart] = await Promise.all([this.names.listNames(kind, scope), this.keptApart(kind)]);
    return buildNameIndex(kind, records, keptApart, (ids) => this.names.findBookLinks(kind, ids, scope));
  }

  private async keptApart(kind: EntityType): Promise<Set<string>> {
    if ((INLINE_ENTITY_TYPES as readonly EntityType[]).includes(kind)) {
      const pairs = await this.pairs.findInlineDismissedPairs(kind);
      return new Set(pairs.map((pair) => pairKey(pair.valueA, pair.valueB)));
    }
    const pairs = await this.pairs.findDismissedPairs(kind);
    return new Set(pairs.map((pair) => pairKey(pair.entityIdA, pair.entityIdB)));
  }
}
