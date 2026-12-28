import type { EntityType } from '@bookorbit/types';

import { normalizeMetadataText, normalizeMetadataTextKey } from '../../common/utils/metadata-text-normalize.utils';

/** A name as it arrives: from a file, or from a metadata provider that also gives a sort name. */
export type ArrivingPerson = string | { name: string; sortName?: string | null };

/** The names a book arrives with. What is left out stays left out. */
export interface ArrivingNames<TPerson extends ArrivingPerson = string> {
  authors?: TPerson[];
  narrators?: string[];
  genres?: string[];
  tags?: string[];
  seriesName?: string | null;
  seriesMemberships?: { seriesName: string }[] | null;
  publisher?: string | null;
  language?: string | null;
}

export interface StoredNameRule {
  kind: EntityType;
  fromKey: string;
  toNames: readonly string[];
}

const ruleKey = (kind: EntityType, key: string) => `${kind}\u0000${key}`;

/**
 * The merges and splits people asked to have remembered, and the genres they blocked, ready to use
 * on the names a book arrives with. Only for names that arrive by themselves: what a person types
 * stays as typed.
 */
export class NameRuleSet {
  private readonly rules: ReadonlyMap<string, readonly string[]>;

  constructor(
    rules: readonly StoredNameRule[],
    private readonly blockedGenres: ReadonlySet<string>,
  ) {
    this.rules = new Map(rules.map((rule) => [ruleKey(rule.kind, rule.fromKey), rule.toNames]));
  }

  get isEmpty(): boolean {
    return this.rules.size === 0 && this.blockedGenres.size === 0;
  }

  isBlockedGenre(name: string): boolean {
    return this.blockedGenres.has(normalizeMetadataTextKey(name) ?? '');
  }

  /** Null when nothing is remembered for the name. */
  private lookUp(kind: EntityType, name: string): readonly string[] | null {
    const key = normalizeMetadataTextKey(name);
    return key ? (this.rules.get(ruleKey(kind, key)) ?? null) : null;
  }

  list(kind: EntityType, names: readonly string[]): string[] {
    return this.people(kind, names).map(String);
  }

  people<TPerson extends ArrivingPerson>(kind: EntityType, arriving: readonly TPerson[]): TPerson[] {
    const result: TPerson[] = [];
    const seen = new Set<string>();
    let changed = false;
    for (const person of arriving) {
      const name = typeof person === 'string' ? person : person.name;
      const becomes = this.lookUp(kind, name);
      if (!becomes) {
        result.push(person);
        seen.add(normalizeMetadataTextKey(name) ?? name);
        continue;
      }
      changed = true;
      for (const to of becomes) result.push((typeof person === 'string' ? to : { name: to, sortName: null }) as TPerson);
    }
    if (!changed) return result;
    // Only once something was rewritten: two spellings of one person may now be the same name.
    const kept = new Set<string>();
    return result.filter((person) => {
      const key = normalizeMetadataTextKey(typeof person === 'string' ? person : person.name) ?? '';
      if (kept.has(key)) return false;
      kept.add(key);
      return true;
    });
  }

  /** For a field that holds one name, a split cannot apply. */
  single(kind: EntityType, name: string): string {
    const becomes = this.lookUp(kind, name);
    return becomes?.length === 1 ? becomes[0]! : name;
  }

  private memberships<TMembership extends { seriesName: string }>(memberships: readonly TMembership[]): TMembership[] {
    const named = memberships.map((membership) => ({ ...membership, seriesName: this.single('series', membership.seriesName) }));
    if (named.every((membership, index) => membership.seriesName === memberships[index]!.seriesName)) return named;
    const kept = new Set<string>();
    return named.filter(({ seriesName }) => {
      const key = normalizeMetadataTextKey(seriesName) ?? '';
      if (kept.has(key)) return false;
      kept.add(key);
      return true;
    });
  }

  genres(names: readonly string[]): string[] {
    return this.list(
      'genre',
      names.filter((name) => !this.isBlockedGenre(name)),
    ).filter((name) => !this.isBlockedGenre(name));
  }

  apply<TNames extends ArrivingNames<ArrivingPerson>>(names: TNames): TNames {
    if (this.isEmpty) return names;
    const result = { ...names };
    if (names.authors) result.authors = this.people('author', names.authors);
    if (names.narrators) result.narrators = this.list('narrator', names.narrators);
    if (names.genres) result.genres = this.genres(names.genres);
    if (names.tags) result.tags = this.list('tag', names.tags);
    if (names.seriesName) result.seriesName = this.single('series', names.seriesName);
    if (names.seriesMemberships) result.seriesMemberships = this.memberships(names.seriesMemberships);
    if (names.publisher) result.publisher = this.single('publisher', names.publisher);
    if (names.language) result.language = this.single('language', names.language);
    return result;
  }
}

/** Trims and evens out the spaces of the names a rule gives, and drops repeats. */
export function cleanRuleNames(names: readonly string[]): string[] {
  const result = new Map<string, string>();
  for (const raw of names) {
    const name = normalizeMetadataText(raw);
    if (name && !result.has(name.toLowerCase())) result.set(name.toLowerCase(), name);
  }
  return [...result.values()];
}
