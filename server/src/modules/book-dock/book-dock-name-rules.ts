import type { BookDockMetadata, EntityType, MetadataSeriesMembership } from '@bookorbit/types';

import { normalizeMetadataTextKey } from '../../common/utils/metadata-text-normalize.utils';
import type { NameRuleSet } from '../name-rules/name-rule-set';

interface DockedNames {
  embeddedMetadata: BookDockMetadata | null;
  fetchedMetadata: BookDockMetadata | null;
  selectedMetadata: BookDockMetadata | null;
}

const LIST_FIELDS: readonly { field: 'authors' | 'narrators' | 'genres' | 'tags'; kind: EntityType }[] = [
  { field: 'authors', kind: 'author' },
  { field: 'narrators', kind: 'narrator' },
  { field: 'genres', kind: 'genre' },
  { field: 'tags', kind: 'tag' },
];

const SINGLE_FIELDS: readonly { field: 'seriesName' | 'publisher' | 'language'; kind: EntityType }[] = [
  { field: 'seriesName', kind: 'series' },
  { field: 'publisher', kind: 'publisher' },
  { field: 'language', kind: 'language' },
];

/**
 * What a docked file is filed under once remembered merges and blocked genres are applied, or null
 * when that changes nothing. Only names the file or a lookup brought are touched: one that is in
 * neither was typed in the dock, and stays as typed.
 */
export function applyNameRulesToDock(rules: NameRuleSet, row: DockedNames): BookDockMetadata | null {
  if (rules.isEmpty) return null;
  const { embeddedMetadata: embedded, fetchedMetadata: fetched } = row;
  const metadata = row.selectedMetadata ?? embedded;
  if (!metadata) return null;
  const changes: Partial<BookDockMetadata> = {};

  for (const { field, kind } of LIST_FIELDS) {
    // Narrators nobody picked are read from the file when the book is filed.
    const names = metadata[field] ?? (field === 'narrators' ? embedded?.narrators : undefined);
    if (!Array.isArray(names) || names.length === 0) continue;
    const arrived = keysOf([...(embedded?.[field] ?? []), ...(fetched?.[field] ?? [])]);
    const named = dropRepeats(
      names.flatMap((name) => {
        if (!arrived.has(keyOf(name))) return [name];
        return kind === 'genre' ? rules.genres([name]) : rules.list(kind, [name]);
      }),
    );
    if (named.join('\u0000') !== names.join('\u0000')) changes[field] = named;
  }

  for (const { field, kind } of SINGLE_FIELDS) {
    const name = metadata[field];
    if (!name || !keysOf([embedded?.[field], fetched?.[field]]).has(keyOf(name))) continue;
    const named = rules.single(kind, name);
    if (named !== name) changes[field] = named;
  }

  const memberships = metadata.seriesMemberships;
  if (memberships?.length) {
    const arrived = keysOf([
      embedded?.seriesName,
      fetched?.seriesName,
      ...[...(embedded?.seriesMemberships ?? []), ...(fetched?.seriesMemberships ?? [])].map((membership) => membership.seriesName),
    ]);
    const named = memberships.map((membership): MetadataSeriesMembership =>
      arrived.has(keyOf(membership.seriesName)) ? { ...membership, seriesName: rules.single('series', membership.seriesName) } : membership,
    );
    if (named.some((membership, index) => membership.seriesName !== memberships[index]!.seriesName)) {
      const kept = new Set<string>();
      changes.seriesMemberships = named.filter(({ seriesName }) => !kept.has(keyOf(seriesName)) && kept.add(keyOf(seriesName)));
    }
  }

  return Object.keys(changes).length > 0 ? { ...metadata, ...changes } : null;
}

function keyOf(name: string): string {
  return normalizeMetadataTextKey(name) ?? '';
}

function keysOf(names: readonly (string | null | undefined)[]): Set<string> {
  return new Set(names.filter((name): name is string => typeof name === 'string').map(keyOf));
}

function dropRepeats(names: readonly string[]): string[] {
  const kept = new Set<string>();
  return names.filter((name) => {
    const key = name.trim().toLowerCase();
    if (kept.has(key)) return false;
    kept.add(key);
    return true;
  });
}
