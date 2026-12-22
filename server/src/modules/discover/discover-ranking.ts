import {
  DISCOVERY_SOURCES,
  combineDiscoveryScores,
  languageSubtagOf,
  type DiscoverReason,
  type DiscoverSuggestion,
  type DiscoveryConfig,
  type DiscoverySource,
  type MetadataCandidate,
} from '@bookorbit/types';
import { authorsAgree } from '../../common/text-match/author-match';
import { discoveryWorkKey } from '../../common/text-match/discovery-work';
import { normalizeTitleText } from '../../common/text-match/title-match';
import { normalizeAudibleDomain } from '../../common/utils/metadata-provider-hosts.utils';
import { coverPath, coverShape } from './discover-covers';
import { ownedKey, type DiscoveryBook } from './discover.repository';

/** A book outside the library can be a seed too ("More like this" on a suggestion), and has no library. */
type SeedBook = Omit<DiscoveryBook, 'libraryId'> & { libraryId: number | null };
export type Seed = SeedBook & { kind: DiscoverReason['kind'] };
export type Answer = { seed: Seed; source: DiscoverySource; candidates: MetadataCandidate[] };

type Work = {
  reasons: DiscoverReason[];
  picks: Partial<Record<DiscoverySource, MetadataCandidate>>;
  /** Each seed's best rank score, per site. */
  seeds: Partial<Record<DiscoverySource, Map<number, number>>>;
};

export function selectSeeds(groups: Array<{ kind: Seed['kind']; books: SeedBook[] }>): Seed[] {
  const selected: Seed[] = [];
  const links = new Set<number>();
  const works = new Set<string>();
  const authors = new Map<string, number>();
  const series = new Set<string>();
  for (const group of groups) {
    for (const book of group.books) {
      if (selected.length >= 12) return selected;
      if (!book.title.trim() || (!book.author && !book.asin)) continue;
      const work = discoveryWorkKey(book.title, book.author ?? '');
      const author = normalizeTitleText(book.author ?? '');
      const count = authors.get(author) ?? 0;
      const run = normalizeTitleText(book.series ?? '');
      if (works.has(work) || (book.groupId && links.has(book.groupId))) continue;
      if ((author && count >= 2) || (run && series.has(run))) continue;
      works.add(work);
      if (book.groupId) links.add(book.groupId);
      if (run) series.add(run);
      authors.set(author, count + 1);
      selected.push({ ...book, kind: group.kind });
    }
  }
  return selected;
}

export function dashboardSeeds(favorites: DiscoveryBook[], finished: DiscoveryBook[], library: DiscoveryBook[]) {
  // Reserve half the places for each signal, then fill gaps before considering recent additions.
  const favoriteGroup = { kind: 'favorite', books: favorites } as const;
  const finishedGroup = { kind: 'finished', books: finished } as const;
  const first = selectSeeds([favoriteGroup]).slice(0, 6);
  const ordered = selectSeeds([{ kind: 'favorite', books: first }, finishedGroup, favoriteGroup, { kind: 'library', books: library }]);
  const liked = ordered.filter((book) => book.kind === 'favorite');
  const read = ordered.filter((book) => book.kind === 'finished');
  const result: Seed[] = [];
  for (let i = 0; i < Math.max(liked.length, read.length); i++) {
    if (liked[i]) result.push(liked[i]);
    if (read[i]) result.push(read[i]);
  }
  return [...result, ...ordered.filter((book) => book.kind === 'library')];
}

export function storefront(source: DiscoverySource, id: string, config: DiscoveryConfig) {
  if (source === 'audible') return `https://www.audible.${normalizeAudibleDomain(config.audible.domain)}/pd/${encodeURIComponent(id)}`;
  return `https://www.goodreads.com/book/show/${encodeURIComponent(id)}`;
}

function sourceScores(work: Work) {
  const scores: Partial<Record<DiscoverySource, number>> = {};
  for (const source of DISCOVERY_SOURCES) {
    const seeds = [...(work.seeds[source]?.values() ?? [])];
    if (seeds.length) scores[source] = combineDiscoveryScores(source, seeds);
  }
  return scores;
}

function suggestion(workKey: string, work: Work, config: DiscoveryConfig): DiscoverSuggestion {
  const sources = DISCOVERY_SOURCES.filter((source) => work.picks[source]);
  const picks = sources.map((source) => work.picks[source]!);
  const primary = picks[0];
  const first = <T>(read: (item: MetadataCandidate) => T | undefined) => picks.map(read).find((value) => value !== undefined);
  const cover = sources.map((source, index) => ({ source, path: coverPath(source, picks[index].coverUrl) })).find((entry) => entry.path);
  const coverSource = cover?.source ?? sources[0];
  const ratings = sources.flatMap((source, index) => {
    const { communityRating: rating, communityRatingCount: count } = picks[index];
    return rating === undefined ? [] : [{ source, rating, ...(count !== undefined ? { count } : {}) }];
  });
  // The cover shows one site's book, so its rating is the one beside it; the other site's stands in for none.
  const rated = ratings.find((entry) => entry.source === coverSource) ?? ratings[0];
  const placed = picks.find((item) => item.seriesName?.trim());
  const scores = sourceScores(work);
  return {
    workKey,
    score: Object.values(scores).reduce((sum, value) => sum + value, 0),
    sourceScores: scores,
    reasons: work.reasons,
    title: primary.title!,
    authors: primary.authors!,
    coverUrl: cover?.path ?? null,
    coverShape: coverShape(coverSource),
    links: sources.map((source, index) => ({ source, id: picks[index].providerId, url: storefront(source, picks[index].providerId, config) })),
    rating: rated?.rating,
    ratingCount: rated?.count,
    ...(rated ? { ratingSource: rated.source } : {}),
    ...(ratings.length > 1 ? { ratings } : {}),
    description: first((item) => item.description)?.slice(0, 4000),
    narrators: first((item) => (item.narrators?.length ? item.narrators : undefined)) ?? [],
    ...(placed ? { seriesName: placed.seriesName!.trim().slice(0, 300) } : {}),
    ...(placed?.seriesIndex ? { seriesIndex: placed.seriesIndex } : {}),
    durationSeconds: first((item) => item.durationSeconds),
    ...(first((item) => item.publishedDate) ? { releaseDate: first((item) => item.publishedDate) } : {}),
  };
}

/** Merges every site's answers by work. Each card keeps the richest site's details and links to all. */
export function rankSuggestions(answers: Answer[], owned: Set<string>, config: DiscoveryConfig): DiscoverSuggestion[] {
  const ownedWorks = new Set(
    answers.flatMap(({ candidates }) =>
      candidates.flatMap((item) =>
        owned.has(ownedKey(item)) && item.title && item.authors?.length ? [discoveryWorkKey(item.title, item.authors[0])] : [],
      ),
    ),
  );
  const works = new Map<string, Work>();
  for (const { seed, source, candidates } of answers) {
    for (const [rank, item] of candidates.entries()) {
      if (!item.title || !item.authors?.length || owned.has(ownedKey(item))) continue;
      const workKey = discoveryWorkKey(item.title, item.authors[0]);
      if (ownedWorks.has(workKey)) continue;
      const work = works.get(workKey) ?? { reasons: [], picks: {}, seeds: {} };
      works.set(workKey, work);
      work.picks[source] ??= item;
      const seeds = (work.seeds[source] ??= new Map());
      if (!seeds.has(seed.bookId)) seeds.set(seed.bookId, (25 - rank) / 25);
      if (!work.reasons.some((entry) => entry.bookId === seed.bookId)) {
        work.reasons.push({
          bookId: seed.bookId,
          title: seed.title,
          kind: seed.kind,
          ...(seed.libraryId === null ? {} : { libraryId: seed.libraryId }),
        });
      }
    }
  }
  return [...works].map(([workKey, work]) => suggestion(workKey, work, config)).sort((a, b) => b.score - a.score);
}

/** Who Coming soon asks about: up to 12 distinct authors, favorites and recent finishes taking turns. */
export function authorSeeds(favorites: DiscoveryBook[], finished: DiscoveryBook[]): Seed[] {
  const seen = new Set<string>();
  const seeds: Seed[] = [];
  for (let i = 0; i < Math.max(favorites.length, finished.length) && seeds.length < 12; i++) {
    for (const [kind, book] of [
      ['favorite', favorites[i]],
      ['finished', finished[i]],
    ] as const) {
      const key = book?.author ? normalizeTitleText(book.author) : '';
      if (!key || seen.has(key) || seeds.length >= 12) continue;
      seen.add(key);
      seeds.push({ ...book, kind });
    }
  }
  return seeds;
}

const MARKETPLACE_LANGUAGES: Partial<Record<string, string>> = {
  'audible.de': 'de',
  'audible.fr': 'fr',
  'audible.it': 'it',
  'audible.es': 'es',
  'audible.co.jp': 'ja',
};

/** The language a storefront mostly sells, for seed books that state none. */
export function marketplaceLanguage(domain: string) {
  return MARKETPLACE_LANGUAGES[domain] ?? 'en';
}

/**
 * Whether a book from an author's catalog belongs on Coming soon: released since `since` or not yet,
 * really by that author (the catalog also matches narrators and co-writers), and in the language the
 * reader reads them in, so translations stay off.
 */
export function isRelease(item: MetadataCandidate, seed: Seed, since: string, fallbackLanguage: string) {
  if (!item.publishedDate || item.publishedDate < since) return false;
  if (authorsAgree(seed.author, item.authors ?? []) !== true) return false;
  const wanted = languageSubtagOf(seed.language) ?? fallbackLanguage;
  const given = languageSubtagOf(item.language);
  return !given || wanted === given;
}

/** Books still to come, soonest first, then recent releases, newest first. */
export function byRelease(items: DiscoverSuggestion[], today: string) {
  const date = (item: DiscoverSuggestion) => item.releaseDate ?? '';
  const upcoming = items.filter((item) => date(item) > today).sort((a, b) => date(a).localeCompare(date(b)));
  const out = items.filter((item) => date(item) <= today).sort((a, b) => date(b).localeCompare(date(a)));
  return [...upcoming, ...out];
}
