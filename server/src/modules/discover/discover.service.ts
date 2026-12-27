import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  isContentFilterEmpty,
  type DiscoverResponse,
  type DiscoverSuggestion,
  type DiscoveryConfig,
  type DiscoveryDismissal,
  type DiscoveryExcludedSeed,
  type DiscoveryHiddenPage,
  type DiscoveryMute,
  type DiscoveryMuteChange,
  type DiscoverySave,
  type DiscoverySavedCount,
  type DiscoverySavedPage,
  type DiscoverySeedExclusion,
  type DiscoverySource,
  type DiscoveryStatus,
} from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { discoveryWorkKey } from '../../common/text-match/discovery-work';
import { normalizeTitleText } from '../../common/text-match/title-match';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { BookService } from '../book/book.service';
import { CollectionService } from '../collection/collection.service';
import { DashboardService } from '../dashboard/dashboard.service';
import { LibraryService } from '../library/library.service';
import { AudibleDiscoveryService } from '../metadata-fetch/audible-discovery.service';
import type { DiscoveryLookup, DiscoverySourceService } from '../metadata-fetch/discovery-source';
import { GoodreadsDiscoveryService } from '../metadata-fetch/goodreads-discovery.service';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { SmartScopeService } from '../smart-scope/smart-scope.service';
import { coverSourceUrl } from './discover-covers';
import { DiscoverRepository } from './discover.repository';
import { restoreWork, storeWork } from './discover-works';
import type { StoredDiscoveryWork } from '../../db/schema';
import {
  authorSeeds,
  byRelease,
  dashboardSeeds,
  isRelease,
  marketplaceLanguage,
  rankSuggestions,
  selectSeeds,
  type Answer,
  type Seed,
} from './discover-ranking';
import { ownedKey, type DiscoveryBook } from './discover.repository';

function workHash(key: string) {
  return createHash('sha256').update(key).digest('hex');
}

const PAGE = 50;
/** Saved books checked against the library at a time when only their number is wanted. */
const COUNT_BATCH = 500;
/** Books read from a collection or smart scope before the most varied dozen are kept as seeds. */
const SEED_POOL = 48;
/** How far back Coming soon still shows a release. */
const RECENT_DAYS = 60;

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** One spelling for a muted name, so "Brandon Sanderson" and "brandon sanderson." are one mute. */
function muteKey(name: string) {
  return normalizeTitleText(name).slice(0, 500);
}

function isMuted(item: DiscoverSuggestion, mutes: Array<DiscoveryMute & { key: string }>) {
  if (!mutes.length) return false;
  const authors = new Set(item.authors.map(muteKey));
  const series = item.seriesName ? muteKey(item.seriesName) : '';
  return mutes.some((mute) => (mute.kind === 'author' ? authors.has(mute.key) : !!series && mute.key === series));
}

/** One seed asked of one site. `bit` is its place in the continuation cursor. */
type Task = {
  seed: Seed;
  source: DiscoverySourceService;
  bit: number;
  lookup: (cacheOnly: boolean, signal: AbortSignal) => Promise<DiscoveryLookup>;
};

/** What one request gathered: the answers, and what is left for "More". */
type Gathered = { answers: Answer[]; failed: boolean; nextCursor?: string; retryAfterSeconds?: number };

@Injectable()
export class DiscoverService {
  constructor(
    private readonly repo: DiscoverRepository,
    private readonly settings: AppSettingsService,
    private readonly audible: AudibleDiscoveryService,
    private readonly goodreads: GoodreadsDiscoveryService,
    private readonly libraries: LibraryService,
    private readonly books: BookService,
    private readonly dashboard: DashboardService,
    private readonly collections: CollectionService,
    private readonly scopes: SmartScopeService,
  ) {}

  /** Enabled sites in `DISCOVERY_SOURCES` order. */
  private sources(config: DiscoveryConfig): DiscoverySourceService[] {
    return [this.audible, this.goodreads].filter((source) => source.enabledIn(config));
  }

  private async available(user: RequestUser) {
    if (user.contentFilters && !isContentFilterEmpty(user.contentFilters)) return null;
    const config = await this.settings.getDiscoveryConfig();
    return config.enabled && (config.book || config.dashboard) && this.sources(config).length ? config : null;
  }

  async status(user: RequestUser): Promise<DiscoveryStatus> {
    const config = await this.available(user);
    const sources = config ? this.sources(config).map((source) => source.source) : [];
    return { enabled: !!config, book: !!config?.book, dashboard: !!config?.dashboard, sources };
  }

  async requireAccess(user: RequestUser, surface?: 'book') {
    const config = await this.available(user);
    if (!config || (surface && !config[surface]) || user.settings?.discoveryAcknowledged !== true) throw new ForbiddenException();
    return config;
  }

  /** A cover is fetched only from a site discovery may contact now, never one an admin turned off. */
  async coverUrl(user: RequestUser, source: DiscoverySource, image: string) {
    const config = await this.requireAccess(user);
    if (!this.sources(config).some((service) => service.source === source)) throw new NotFoundException();
    const url = coverSourceUrl(source, image);
    if (!url) throw new BadRequestException();
    return url;
  }

  async setDismissal(user: RequestUser, { workKey, dismissed, reason = 'hidden', work }: DiscoveryDismissal) {
    await this.requireAccess(user);
    if (work && work.workKey !== workKey) throw new BadRequestException();
    const stored = work ? storeWork(work) : null;
    await this.repo.setDismissal(user.id, workHash(workKey), dismissed ? { reason, work: stored } : null);
  }

  async hidden(user: RequestUser, offset = 0): Promise<DiscoveryHiddenPage> {
    const config = await this.requireAccess(user);
    const rows = await this.repo.hiddenWorks(user.id, offset, PAGE + 1);
    return {
      works: rows.slice(0, PAGE).map((row) => ({ ...restoreWork(row.work!, config), reason: row.reason, hiddenAt: row.createdAt.toISOString() })),
      nextOffset: rows.length > PAGE ? offset + PAGE : undefined,
    };
  }

  async clearHidden(user: RequestUser) {
    await this.requireAccess(user);
    await this.repo.clearDismissals(user.id);
  }

  async mutes(user: RequestUser): Promise<DiscoveryMute[]> {
    await this.requireAccess(user);
    return (await this.repo.mutes(user.id)).map(({ kind, name }) => ({ kind, name }));
  }

  async setMute(user: RequestUser, { kind, name, muted }: DiscoveryMuteChange) {
    await this.requireAccess(user);
    const key = muteKey(name);
    if (!key) throw new BadRequestException();
    await this.repo.setMute(user.id, kind, key, name.trim(), muted);
  }

  async forBook(id: number, user: RequestUser) {
    const config = await this.requireAccess(user, 'book');
    await this.books.verifyBookAccess(id, user);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const source = await this.repo.book(id, { libraryIds });
    if (!source) throw new NotFoundException();
    return this.suggest(user.id, [{ ...source, kind: 'book' }], libraryIds, config);
  }

  /**
   * Feeds the dashboard shelf and the Discover page's "Your reading" alike, so the dashboard location
   * does not gate it: clients hide the shelf by `status.dashboard`.
   */
  async forDashboard(user: RequestUser, cursor?: string, cachedOnly = false) {
    const config = await this.requireAccess(user);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const access = { libraryIds: this.dashboard.discoveryLibraryIds(user, libraryIds) };
    const [favorites, finished, recent] = await Promise.all([
      this.repo.dashboard(user.id, access, 'favorite'),
      this.repo.dashboard(user.id, access, 'finished'),
      this.repo.dashboard(user.id, access, 'library'),
    ]);
    return this.suggest(user.id, dashboardSeeds(favorites, finished, recent), libraryIds, config, cursor, cachedOnly);
  }

  async forCollection(id: number, user: RequestUser, cursor?: string, cachedOnly = false) {
    const config = await this.requireAccess(user);
    await this.collections.assertReadable(id, user);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const books = await this.repo.collection(id, { libraryIds }, user.id);
    return this.fromBooks(user, config, books, libraryIds, cursor, cachedOnly);
  }

  async forScope(id: number, user: RequestUser, cursor?: string, cachedOnly = false) {
    const config = await this.requireAccess(user);
    const ids = await this.scopes.executeSmartScopeBookIds(id, user, SEED_POOL);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const books = await this.repo.byIds(ids, { libraryIds }, user.id);
    return this.fromBooks(user, config, books, libraryIds, cursor, cachedOnly);
  }

  /** Books the reader chose by hand, so a book they asked Discover not to start from still counts. */
  async forPicked(ids: number[], user: RequestUser, cursor?: string, cachedOnly = false) {
    const config = await this.requireAccess(user);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const books = await this.repo.byIds([...new Set(ids)], { libraryIds });
    return this.fromBooks(user, config, books, libraryIds, cursor, cachedOnly);
  }

  async setSaved(user: RequestUser, { workKey, saved, work }: DiscoverySave) {
    await this.requireAccess(user);
    if (!saved) {
      await this.repo.setSaved(user.id, workHash(workKey), null);
      return;
    }
    const stored = work && work.workKey === workKey ? storeWork(work) : null;
    if (!stored) throw new BadRequestException();
    await this.repo.setSaved(user.id, workHash(workKey), stored);
  }

  /** A saved book leaves the list once the reader can open it in a library, and comes back if it goes. */
  async saved(user: RequestUser, offset = 0): Promise<DiscoverySavedPage> {
    const config = await this.requireAccess(user);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const rows = await this.repo.savedWorks(user.id, offset, PAGE + 1);
    const listed = await this.withoutOwned(rows.slice(0, PAGE), libraryIds);
    return {
      works: listed.map(({ work, createdAt }) => ({ ...restoreWork(work, config), savedAt: createdAt.toISOString() })),
      nextOffset: rows.length > PAGE ? offset + PAGE : undefined,
    };
  }

  /** Counts what `saved` lists, so a book that has arrived since is in neither. */
  async savedCount(user: RequestUser): Promise<DiscoverySavedCount> {
    await this.requireAccess(user);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    let total = 0;
    for (let offset = 0; ; offset += COUNT_BATCH) {
      const rows = await this.repo.savedWorks(user.id, offset, COUNT_BATCH);
      total += (await this.withoutOwned(rows, libraryIds)).length;
      if (rows.length < COUNT_BATCH) return { total };
    }
  }

  private async withoutOwned<T extends { work: StoredDiscoveryWork }>(rows: T[], libraryIds: number[]): Promise<T[]> {
    const candidates = rows.flatMap(({ work }) =>
      work.links.map((link) => ({ provider: link.source, providerId: link.id, title: work.title, authors: work.authors })),
    );
    const owned = await this.repo.owned({ libraryIds }, candidates);
    return rows.filter(({ work }) => !work.links.some((link) => owned.has(ownedKey({ provider: link.source, providerId: link.id }))));
  }

  /** "More like this" for a book outside the library: the site's own id, with the title and author to find it elsewhere. */
  async forSuggestion(user: RequestUser, source: DiscoverySource, id: string, title: string, author?: string) {
    const config = await this.requireAccess(user);
    if (!this.sources(config).some((service) => service.source === source)) throw new NotFoundException();
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const seed: Seed = {
      bookId: 0,
      libraryId: null,
      title,
      author: author ?? null,
      asin: source === 'audible' ? id : null,
      goodreadsId: source === 'goodreads' ? id : null,
      series: null,
      language: null,
      groupId: null,
      kind: 'book',
    };
    const response = await this.suggest(user.id, [seed], libraryIds, config);
    const self = discoveryWorkKey(title, author ?? '');
    return { ...response, suggestions: response.suggestions.filter((item) => item.workKey !== self).map((item) => ({ ...item, reasons: [] })) };
  }

  /** New and upcoming audiobooks by the authors the reader rated highly or finished, Audible only. */
  async releases(user: RequestUser, cursor?: string, cachedOnly = false): Promise<DiscoverResponse> {
    const config = await this.requireAccess(user);
    if (!this.audible.enabledIn(config)) return { suggestions: [], outcome: 'noMatch', partial: false };
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const [favorites, finished] = await Promise.all([
      this.repo.dashboard(user.id, { libraryIds }, 'favorite'),
      this.repo.dashboard(user.id, { libraryIds }, 'finished'),
    ]);
    const seeds = authorSeeds(favorites, finished);
    if (!seeds.length) return { suggestions: [], outcome: 'noMatch', partial: false };
    const tasks: Task[] = seeds.map((seed, bit) => ({
      seed,
      source: this.audible,
      bit,
      lookup: (cacheOnly: boolean, signal: AbortSignal) => this.audible.releases(seed.author!, config, cacheOnly, signal),
    }));
    const key = ['releases', config.audible.domain, seeds.map((seed) => [seed.bookId, seed.author]), [...libraryIds].sort()];
    const gathered = await this.gather(tasks, key, { single: false, cursor, cachedOnly });
    const now = new Date();
    const since = dateKey(new Date(now.getTime() - RECENT_DAYS * 86_400_000));
    const language = marketplaceLanguage(config.audible.domain);
    const answers = gathered.answers.map((answer) => ({
      ...answer,
      candidates: answer.candidates.filter((item) => isRelease(item, answer.seed, since, language)),
    }));
    const candidates = answers.flatMap((answer) => answer.candidates);
    const owned = await this.repo.owned({ libraryIds }, candidates);
    return this.finish(user.id, byRelease(rankSuggestions(answers, owned, config), dateKey(now)), gathered, candidates.length);
  }

  async setSeedExclusion(user: RequestUser, { bookId, excluded }: DiscoverySeedExclusion) {
    await this.requireAccess(user);
    if (excluded) await this.books.verifyBookAccess(bookId, user);
    await this.repo.setSeedExclusion(user.id, bookId, excluded);
  }

  async excludedSeeds(user: RequestUser): Promise<DiscoveryExcludedSeed[]> {
    await this.requireAccess(user);
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const rows = await this.repo.excludedSeeds(user.id, { libraryIds });
    return rows.map(({ bookId, title, author }) => ({ bookId, title, author }));
  }

  private fromBooks(user: RequestUser, config: DiscoveryConfig, books: DiscoveryBook[], libraryIds: number[], cursor?: string, cachedOnly = false) {
    const seeds = selectSeeds([{ kind: 'library', books }]);
    if (!seeds.length) return Promise.resolve<DiscoverResponse>({ suggestions: [], outcome: 'noMatch', partial: false });
    return this.suggest(user.id, seeds, libraryIds, config, cursor, cachedOnly);
  }

  private async suggest(
    userId: number,
    seeds: Seed[],
    libraryIds: number[],
    config: DiscoveryConfig,
    cursor?: string,
    cachedOnly = false,
  ): Promise<DiscoverResponse> {
    const sources = this.sources(config);
    const tasks: Task[] = seeds.flatMap((seed, index) =>
      sources.map((source, offset) => ({
        seed,
        source,
        bit: index * sources.length + offset,
        lookup: (cacheOnly: boolean, signal: AbortSignal) => source.related(seed, config, cacheOnly, signal),
      })),
    );
    const key = [config.audible.domain, sources.map((source) => source.source), seeds, [...libraryIds].sort()];
    const gathered = await this.gather(tasks, key, { single: seeds[0]?.kind === 'book', cursor, cachedOnly });
    const candidates = gathered.answers.flatMap((answer) => answer.candidates);
    const owned = await this.repo.owned({ libraryIds }, candidates);
    return this.finish(userId, rankSuggestions(gathered.answers, owned, config), gathered, candidates.length);
  }

  /**
   * Show saved answers first. A live request can refresh stale releases or, with nothing saved
   * to show, check a few new seeds. The rest wait in the cursor for "More".
   */
  private async gather(
    tasks: Task[],
    key: unknown,
    { single, cursor, cachedOnly }: { single: boolean; cursor?: string; cachedOnly: boolean },
  ): Promise<Gathered> {
    const fingerprint = createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 16);
    const [previous, bits] = cursor?.split('.') ?? [];
    if (cursor && previous !== fingerprint) throw new ConflictException('Discovery sources changed');
    const mask = bits ? Number.parseInt(bits, 16) : (1 << tasks.length) - 1;
    const remaining = tasks.filter((task) => mask & (1 << task.bit));
    const pending = new Set(remaining);
    const sources = [...new Set(tasks.map((task) => task.source))];
    const signal = AbortSignal.timeout(12_000);
    const found = new Map<Task, Answer['candidates']>();
    const failures: Task[] = [];
    const collect = async (batch: Task[], cacheOnly: boolean) => {
      await Promise.all(
        sources.map(async (source) => {
          const own = batch.filter((task) => task.source === source);
          await mapWithConcurrency(own, source.concurrency, async (task) => {
            const result = await task.lookup(cacheOnly, signal);
            if (result === 'miss') return;
            if (result === 'unavailable') failures.push(task);
            else if (typeof result === 'object' && !Array.isArray(result)) {
              found.set(task, result.stale);
              if (!cacheOnly) failures.push(task);
            } else {
              if (Array.isArray(result)) found.set(task, result);
              pending.delete(task);
            }
          });
        }),
      );
    };
    if (cachedOnly || !(single || cursor)) await collect(remaining, true);
    if (!cachedOnly) {
      const live = sources.flatMap((source) => {
        const hasResults = remaining.some((task) => task.source === source && found.get(task)?.length);
        return [...pending].filter((task) => task.source === source && (!hasResults || found.has(task))).slice(0, 3);
      });
      if (live.length) await collect(live, false);
    }
    const nextMask = single ? 0 : [...pending].reduce((value, task) => value | (1 << task.bit), 0);
    const waits = [...new Set(failures.map((task) => task.source))].flatMap((source) => source.retryAfterSeconds ?? []);
    return {
      answers: remaining.flatMap((task) => {
        const candidates = found.get(task);
        return candidates ? [{ seed: task.seed, source: task.source.source, candidates }] : [];
      }),
      failed: failures.length > 0,
      nextCursor: nextMask ? fingerprint + '.' + nextMask.toString(16) : undefined,
      retryAfterSeconds: waits.length ? Math.min(...waits) : undefined,
    };
  }

  /** Applies the reader's mutes, hidden and saved books to ranked suggestions and names the outcome. */
  private async finish(userId: number, ranked: DiscoverSuggestion[], gathered: Gathered, candidateCount: number): Promise<DiscoverResponse> {
    const mutes = await this.repo.mutes(userId);
    const kept = ranked.filter((item) => !isMuted(item, mutes));
    const hashes = kept.map((item) => workHash(item.workKey));
    const [hidden, saved] = await Promise.all([this.repo.dismissedHashes(userId, hashes), this.repo.savedHashes(userId, hashes)]);
    const suggestions = kept
      .flatMap((item, index) => (hidden.has(hashes[index]) ? [] : [saved.has(hashes[index]) ? { ...item, saved: true } : item]))
      .slice(0, 20);
    let outcome: DiscoverResponse['outcome'] = 'ok';
    if (!suggestions.length) {
      if (gathered.failed) outcome = 'unavailable';
      else if (ranked.length) outcome = 'allHidden';
      else if (candidateCount) outcome = 'allOwned';
      else outcome = gathered.answers.length ? 'empty' : 'noMatch';
    }
    return {
      suggestions,
      outcome,
      partial: gathered.failed,
      nextCursor: gathered.nextCursor,
      retryAfterSeconds: gathered.retryAfterSeconds,
    };
  }
}
