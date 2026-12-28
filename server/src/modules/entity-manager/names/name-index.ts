import type { EntityType, NameCounts, NameFilter, NameId, NameRow, NameState } from '@bookorbit/types';

import { comparableText, compareForKeeping, isPersonKind, sameNameKey, splitName, type SplitName } from './name-text';
import { findSimilarPairs } from './name-similarity';
import type { NameRecord } from './names.repository';

/** Measured on real libraries: below this, most pairs are different names that share a word. */
export const LOOK_ALIKE_THRESHOLD = 0.72;

export interface NameIndex {
  kind: EntityType;
  checkedAt: Date;
  /** In the order lists show them by name. */
  records: NameRecord[];
  byId: Map<NameId, NameRecord>;
  states: Map<NameId, NameState[]>;
  splits: Map<NameId, SplitName>;
  /** Best written name first, and the groups on the most books first. */
  sameGroups: { ids: NameId[]; bookCount: number }[];
  sameGroupOf: Map<NameId, NameId[]>;
  /** Each name with the ones it looks like, never chained from one to the next. */
  lookAlikes: [NameId, NameId][];
  near: Map<NameId, NameId[]>;
}

export const pairKey = (a: NameId, b: NameId): string => (String(a) < String(b) ? `${a}\u0000${b}` : `${b}\u0000${a}`);

const numbersIn = (name: string): string =>
  (name.match(/\d+/g) ?? [])
    .map((digits) => digits.replace(/^0+(?=\d)/, ''))
    .sort()
    .join(' ');

/** "Volume 1" and "Volume 2" read alike and are not. */
function differOnlyInNumbers(a: string, b: string): boolean {
  const numbersA = numbersIn(a);
  const numbersB = numbersIn(b);
  return numbersA !== '' && numbersB !== '' && numbersA !== numbersB;
}

/**
 * Compares the names of one kind with each other. Genres and tags without a book are left out of the
 * look-alikes, since deleting them is simpler. People keep theirs: a merge is also how a spelling is
 * remembered for the next import.
 */
export async function buildNameIndex(
  kind: EntityType,
  records: NameRecord[],
  keptApart: ReadonlySet<string>,
  findBooks: (ids: NameId[]) => Promise<{ nameId: NameId; bookId: number }[]>,
): Promise<NameIndex> {
  const byId = new Map(records.map((record) => [record.id, record]));
  const flags = new Map<NameId, Set<NameState>>();
  const flag = (id: NameId, state: NameState) => {
    const own = flags.get(id);
    if (own) own.add(state);
    else flags.set(id, new Set([state]));
  };
  const byBooks = (a: NameRecord, b: NameRecord) => b.bookCount - a.bookCount || a.name.localeCompare(b.name);

  const keys = records.map((record) => `${record.group}\u0000${sameNameKey(record.name)}`);
  const byKey = new Map<string, NameRecord[]>();
  records.forEach((record, index) => {
    const list = byKey.get(keys[index]!);
    if (list) list.push(record);
    else byKey.set(keys[index]!, [record]);
  });

  const sameNames: NameRecord[][] = [];
  for (const matches of byKey.values()) {
    if (matches.length < 2) continue;
    const groups: NameRecord[][] = [];
    for (const record of [...matches].sort((a, b) => compareForKeeping(a, b, kind))) {
      const group = groups.find((members) => members.every((member) => !keptApart.has(pairKey(member.id, record.id))));
      if (group) group.push(record);
      else groups.push([record]);
    }
    sameNames.push(...groups.filter((group) => group.length > 1));
  }
  const sameGroupOf = new Map<NameId, NameId[]>();
  for (const group of sameNames) {
    const members = group.map((record) => record.id);
    for (const id of members) {
      sameGroupOf.set(id, members);
      flag(id, 'same');
    }
  }
  const booksOf = new Map<NameId[], Set<number>>();
  for (const { nameId, bookId } of await findBooks([...sameGroupOf.keys()])) {
    const group = sameGroupOf.get(nameId);
    if (!group) continue;
    const own = booksOf.get(group);
    if (own) own.add(bookId);
    else booksOf.set(group, new Set([bookId]));
  }
  const sameGroups = sameNames
    .map((group) => ({ ids: sameGroupOf.get(group[0]!.id)!, bookCount: booksOf.get(sameGroupOf.get(group[0]!.id)!)?.size ?? 0 }))
    .sort((a, b) => b.bookCount - a.bookCount || byId.get(a.ids[0]!)!.name.localeCompare(byId.get(b.ids[0]!)!.name));

  const compared =
    isPersonKind(kind) || kind === 'series' ? records.map((_, index) => index) : records.flatMap((r, i) => (r.bookCount > 0 ? [i] : []));
  const near = new Map<NameId, NameRecord[]>();
  const alike = await findSimilarPairs(
    compared.map((index) => comparableText(records[index]!.name, kind)),
    LOOK_ALIKE_THRESHOLD,
  );
  for (const [left, right] of alike) {
    const a = records[compared[left]!]!;
    const b = records[compared[right]!]!;
    if (keys[compared[left]!] === keys[compared[right]!] || a.group !== b.group) continue;
    if (keptApart.has(pairKey(a.id, b.id)) || differOnlyInNumbers(a.name, b.name)) continue;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const list = near.get(from.id);
      if (list) list.push(to);
      else near.set(from.id, [to]);
    }
  }
  const lookAlikes: [NameId, NameId][] = [];
  const used = new Set<NameId>();
  for (const record of [...near.keys()].map((id) => byId.get(id)!).sort(byBooks)) {
    if (used.has(record.id)) continue;
    const others = near
      .get(record.id)!
      .filter((other) => !used.has(other.id))
      .sort(byBooks);
    if (others.length === 0) continue;
    for (const member of [record, ...others]) {
      used.add(member.id);
      flag(member.id, 'similar');
    }
    for (const other of others) lookAlikes.push([record.id, other.id]);
  }

  const splits = new Map<NameId, SplitName>();
  for (const record of records) {
    const split = splitName(record.name, kind);
    if (split) {
      splits.set(record.id, split);
      flag(record.id, 'several');
    }
    if (record.bookCount === 0) flag(record.id, 'empty');
  }

  const order: NameState[] = ['same', 'similar', 'several', 'empty'];
  return {
    kind,
    checkedAt: new Date(),
    records,
    byId,
    states: new Map([...flags].map(([id, own]) => [id, order.filter((state) => own.has(state))])),
    splits,
    sameGroups,
    sameGroupOf,
    lookAlikes,
    near: new Map([...near].map(([id, others]) => [id, [...others].sort(byBooks).map((other) => other.id)])),
  };
}

export function toRow(index: NameIndex, id: NameId): NameRow {
  const record = index.byId.get(id)!;
  const split = index.splits.get(id);
  return {
    id: record.id,
    name: record.name,
    bookCount: record.bookCount,
    states: index.states.get(id) ?? [],
    ...(index.kind === 'author' ? { sortName: record.sortName, hasPhoto: record.hasPhoto } : {}),
    ...(split ? { pieces: split.pieces, separators: split.separators } : {}),
  };
}

/** What each filter holds, for the whole kind or for the names a search matches. */
export class NameView {
  readonly matches: (id: NameId) => boolean;

  constructor(
    readonly index: NameIndex,
    foldedSearch: string,
  ) {
    this.matches = foldedSearch ? (id) => index.byId.get(id)?.fold.includes(foldedSearch) ?? false : () => true;
  }

  sameGroups(): NameIndex['sameGroups'] {
    return this.index.sameGroups.filter((group) => group.ids.some(this.matches));
  }

  lookAlikes(): [NameId, NameId][] {
    return this.index.lookAlikes.filter((pair) => pair.some(this.matches));
  }

  records(filter: NameFilter): NameRecord[] {
    return this.index.records.filter(
      (record) => this.matches(record.id) && (filter === 'all' || (this.index.states.get(record.id) ?? []).includes(filter)),
    );
  }

  counts(): NameCounts {
    return {
      all: this.records('all').length,
      same: this.sameGroups().length,
      similar: this.lookAlikes().length,
      several: this.records('several').length,
      empty: this.records('empty').length,
    };
  }
}
