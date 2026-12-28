import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';

import {
  ALL_ENTITY_TYPES,
  Permission,
  SPLITTABLE_NAME_KINDS,
  VALUE_NAME_KINDS,
  type EntityType,
  type KeptApartPage,
  type LookAlikes,
  type NameDetail,
  type NameFilter,
  type NameId,
  type NameSort,
  type NamesPage,
  type NamesSummary,
  type SameNameGroups,
  type SimilarName,
} from '@bookorbit/types';
import type { RequestUser } from '../../../common/types/request-user';
import { BookCoverStore } from '../../book-cover-store/book-cover-store.service';
import { LibraryService } from '../../library/library.service';
import { NameRulesService } from '../../name-rules/name-rules.service';
import { UserPreferencesService } from '../../user-preferences/user-preferences.service';
import { EntityManagerRepository } from '../entity-manager.repository';
import type { EntityBookScope } from '../strategies/entity-strategy.interface';
import { NameView, toRow, type NameIndex } from './name-index';
import { NameIndexService } from './name-index.service';
import { suggestSortName } from './name-text';
import { NamesRepository, type NameRecord } from './names.repository';

const DETAIL_BOOKS = 20;
/** One answer carries them all, so that "all ticked" means what the page says. */
const MAX_SAME_NAME_GROUPS = 200;

export interface ListNamesParams {
  filter: NameFilter;
  search?: string;
  sort: NameSort;
  order: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

const collator = new Intl.Collator('en', { sensitivity: 'base' });

function sorted(records: NameRecord[], sort: NameSort, order: 'asc' | 'desc'): NameRecord[] {
  if (sort === 'name') return order === 'asc' ? records : [...records].reverse();
  const direction = order === 'asc' ? 1 : -1;
  // The records arrive in name order and the sort is stable, so equal ones stay in it.
  if (sort === 'bookCount') return [...records].sort((a, b) => (a.bookCount - b.bookCount) * direction);
  return [...records].sort((a, b) => {
    if (!a.sortName || !b.sortName) return Number(!a.sortName) - Number(!b.sortName);
    return collator.compare(a.sortName, b.sortName) * direction;
  });
}

export function canManageLibraries(user: RequestUser): boolean {
  return user.isSuperuser || user.permissions.includes(Permission.ManageLibraries);
}

export function canManageBlocklist(user: RequestUser): boolean {
  return user.isSuperuser || user.permissions.includes(Permission.ManageMetadataConfig);
}

/** Checks that the ids are of the sort the kind uses: numbers for stored names, the text itself for values on a book. */
export function checkNameIds(kind: EntityType, ids: readonly NameId[]): NameId[] {
  const type = VALUE_NAME_KINDS.includes(kind) ? 'string' : 'number';
  if (ids.some((id) => typeof id !== type)) throw new BadRequestException(`A ${kind} is named by a ${type}`);
  return [...new Set(ids)];
}

/** What the Name Cleanup page shows: lists, groups and one name in detail. */
@Injectable()
export class NamesService {
  constructor(
    private readonly names: NamesRepository,
    private readonly pairs: EntityManagerRepository,
    private readonly index: NameIndexService,
    private readonly rules: NameRulesService,
    private readonly libraries: LibraryService,
    private readonly covers: BookCoverStore,
    private readonly preferences: UserPreferencesService,
  ) {}

  async scopeFor(user: RequestUser): Promise<EntityBookScope> {
    const [libraryIds, titleOrder] = await Promise.all([this.libraries.findAccessibleLibraryIds(user), this.preferences.getTitleOrderMode(user.id)]);
    return { libraryIds, titleOrder, contentFilters: user.isSuperuser ? undefined : user.contentFilters };
  }

  async indexFor(kind: EntityType, user: RequestUser): Promise<NameIndex> {
    const { titleOrder, ...scope } = await this.scopeFor(user);
    return this.index.get(kind, kind === 'series' ? { ...scope, titleOrder } : scope);
  }

  async viewFor(kind: EntityType, user: RequestUser, search: string | undefined): Promise<NameView> {
    const text = search?.trim();
    const [index, folded] = await Promise.all([this.indexFor(kind, user), text ? this.names.fold(text) : '']);
    return new NameView(index, folded);
  }

  async summary(user: RequestUser): Promise<NamesSummary> {
    const scope = await this.scopeFor(user);
    const [counts, merges, keptApart, blockedGenres] = await Promise.all([
      Promise.all(ALL_ENTITY_TYPES.map(async (kind) => [kind, await this.names.countNames(kind, scope)] as const)),
      canManageLibraries(user) ? this.rules.count() : null,
      this.names.findKeptApart(scope, '', 1, 0),
      canManageBlocklist(user) ? this.rules.countBlocked() : null,
    ]);
    return { kinds: Object.fromEntries(counts) as Record<EntityType, number>, merges, keptApart: keptApart.total, blockedGenres };
  }

  async list(kind: EntityType, user: RequestUser, params: ListNamesParams): Promise<NamesPage> {
    const view = await this.viewFor(kind, user, params.search);
    const records = sorted(view.records(params.filter), params.sort, params.order);
    const pages = Math.max(1, Math.ceil(records.length / params.pageSize));
    // The last page can empty itself, by a merge or a delete.
    const page = Math.min(params.page, pages);
    const start = (page - 1) * params.pageSize;
    return {
      items: records.slice(start, start + params.pageSize).map((record) => toRow(view.index, record.id)),
      total: records.length,
      page,
      pageSize: params.pageSize,
      counts: view.counts(),
      checkedAt: view.index.checkedAt.toISOString(),
    };
  }

  async sameNames(kind: EntityType, user: RequestUser, search: string | undefined): Promise<SameNameGroups> {
    const view = await this.viewFor(kind, user, search);
    const groups = view.sameGroups();
    return {
      groups: groups.slice(0, MAX_SAME_NAME_GROUPS).map((group) => ({
        names: group.ids.map((id) => toRow(view.index, id)),
        bookCount: group.bookCount,
      })),
      total: groups.length,
      counts: view.counts(),
      checkedAt: view.index.checkedAt.toISOString(),
    };
  }

  async lookAlikes(kind: EntityType, user: RequestUser, search: string | undefined, page: number, pageSize: number): Promise<LookAlikes> {
    const view = await this.viewFor(kind, user, search);
    const pairs = view.lookAlikes();
    const current = Math.min(page, Math.max(1, Math.ceil(pairs.length / pageSize)));
    return {
      pairs: pairs
        .slice((current - 1) * pageSize, current * pageSize)
        .map(([name, other]) => ({ name: toRow(view.index, name), other: toRow(view.index, other) })),
      total: pairs.length,
      page: current,
      pageSize,
      counts: view.counts(),
      checkedAt: view.index.checkedAt.toISOString(),
    };
  }

  async detail(kind: EntityType, user: RequestUser, rawId: string): Promise<NameDetail> {
    const id = VALUE_NAME_KINDS.includes(kind) ? rawId : Number(rawId);
    const index = await this.indexFor(kind, user);
    const record = index.byId.get(id);
    if (!record) throw new NotFoundException('Name not found');
    const books = await this.names.findBooks(kind, id, await this.scopeFor(user), DETAIL_BOOKS);
    const versions = await this.covers.versionsFor(books.map((book) => book.id));
    const similar = (ids: readonly NameId[], state: SimilarName['state']): SimilarName[] =>
      ids.flatMap((other) => {
        const found = other === id ? undefined : index.byId.get(other);
        return found ? [{ id: found.id, name: found.name, bookCount: found.bookCount, state }] : [];
      });
    return {
      ...toRow(index, id),
      similar: [...similar(index.sameGroupOf.get(id) ?? [], 'same'), ...similar(index.near.get(id) ?? [], 'similar')],
      books: books.map((book) => ({ ...book, coverVersion: versions.get(book.id) ?? null })),
      suggestedSortName: kind === 'author' && !record.sortName ? suggestSortName(record.name) : null,
    };
  }

  async keepApart(kind: EntityType, user: RequestUser, pairs: { a: NameId; b: NameId }[]): Promise<void> {
    const index = await this.indexFor(kind, user);
    for (const { a, b } of pairs) {
      checkNameIds(kind, [a, b]);
      if (a === b || !index.byId.has(a) || !index.byId.has(b)) throw new NotFoundException('Name not found');
    }
    for (const { a, b } of pairs) {
      if (typeof a === 'string') await this.pairs.insertInlineDismissedPair(kind, a, String(b), undefined, user.id);
      else await this.pairs.insertDismissedPair(kind, a, Number(b), undefined, user.id);
    }
    this.index.forget(kind);
  }

  async matchAgain(kind: EntityType, user: RequestUser, a: NameId, b: NameId): Promise<void> {
    checkNameIds(kind, [a, b]);
    const index = await this.indexFor(kind, user);
    if (!index.byId.has(a) || !index.byId.has(b)) throw new NotFoundException('Name not found');
    if (typeof a === 'string') await this.pairs.deleteInlineDismissedPair(kind, a, String(b));
    else await this.pairs.deleteDismissedPair(kind, a, Number(b));
    this.index.forget(kind);
  }

  async listKeptApart(user: RequestUser, search: string | undefined, wantedPage: number, pageSize: number): Promise<KeptApartPage> {
    const [scope, folded] = await Promise.all([this.scopeFor(user), search?.trim() ? this.names.fold(search.trim()) : '']);
    let page = wantedPage;
    let { rows, total } = await this.names.findKeptApart(scope, folded, pageSize, (page - 1) * pageSize);
    if (rows.length === 0 && page > 1) {
      // The last page can empty itself, and past the end there is no row to carry the total.
      ({ total } = await this.names.findKeptApart(scope, folded, 1, 0));
      page = Math.max(1, Math.ceil(total / pageSize));
      ({ rows } = await this.names.findKeptApart(scope, folded, pageSize, (page - 1) * pageSize));
    }
    return {
      items: rows.map((row) => {
        const value = VALUE_NAME_KINDS.includes(row.kind);
        return {
          kind: row.kind,
          idA: value ? row.idA : Number(row.idA),
          idB: value ? row.idB : Number(row.idB),
          nameA: row.nameA,
          nameB: row.nameB,
          since: new Date(row.since).toISOString(),
        };
      }),
      total,
      page,
      pageSize,
    };
  }

  assertSplittable(kind: EntityType): void {
    if (!SPLITTABLE_NAME_KINDS.includes(kind)) throw new BadRequestException(`A ${kind} cannot be split`);
  }
}
