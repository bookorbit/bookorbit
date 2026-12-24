import { languagesAgree } from '@bookorbit/types';

import { spellOutUmlauts, toPlainLatin } from '../../../common/text-match/latin-spelling';
import type { ReleaseQuery } from './indexer-adapter';

/**
 * The text handed to an indexer's keyword search.
 *
 * A request's title comes from a metadata provider, which routinely appends an edition qualifier
 * in brackets: "Project Hail Mary (Unabridged)", "Dune (Deluxe Edition)". Release names on a
 * tracker carry no such thing, and a tracker that ANDs its terms answers with nothing at all
 * rather than a worse match. Measured against MyAnonaMouse: "Project Hail Mary Andy Weir" finds
 * six releases, and the same query with "(Unabridged)" finds zero.
 *
 * The author is included because scene names carry it and it narrows hard; a tracker that
 * tokenizes loosely simply ranks it lower rather than dropping it.
 */
export function buildSearchText(query: ReleaseQuery): string {
  return [stripEditionQualifiers(query.title), query.author].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * The query spelled the way a release name spells it, or null where that leaves the title as it was.
 *
 * Release names are written in plain letters, and most Newznab backends match them literally: a
 * request for "Die Heiligtümer des Todes" finds nothing on an indexer that holds the same book as
 * "Die.Heiligtuemer.des.Todes". German replaces an umlaut with two letters where other languages
 * only drop the mark, so the language decides. A request that names none is read as German.
 */
export function respellQuery(query: ReleaseQuery): ReleaseQuery | null {
  const german = !query.language || languagesAgree(query.language, 'de');
  const respell = (text: string) => toPlainLatin(german ? spellOutUmlauts(text) : text);
  const respelled = { ...query, title: respell(query.title), author: query.author && respell(query.author) };

  // Compared as sent: "(Ungekürzt)" is stripped from both, and is no reason to ask twice.
  const changesTitle = buildSearchText({ ...respelled, author: null }) !== buildSearchText({ ...query, author: null });
  return changesTitle ? respelled : null;
}

/** Falls back to the original title, so a wholly bracketed one does not search for nothing. */
function stripEditionQualifiers(title: string): string {
  const stripped = title
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length > 0 ? stripped : title.trim();
}
