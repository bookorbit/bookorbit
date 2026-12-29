import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import type { BlockedGenre, BlockedGenresPage, EntityType, NameRule, NameRulesPage } from '@bookorbit/types';
import { normalizeMetadataText, normalizeMetadataTextKey } from '../../common/utils/metadata-text-normalize.utils';
import type { NameRuleRow, NewNameRuleRow } from '../../db/schema';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { MetadataPreferencesService } from '../metadata-preferences/metadata-preferences.service';
import { cleanRuleNames, NameRuleSet, type ArrivingNames, type ArrivingPerson } from './name-rule-set';
import { NameRulesRepository } from './name-rules.repository';

const REMEMBER_MERGES_KEY = 'names_remember_merges';
/** The most genres the metadata settings accept on their blocklist. */
export const MAX_BLOCKED_GENRES = 500;
const MAX_BLOCKED_GENRE_LENGTH = 120;
/** Imports find these by the name with spaces and capitals evened out, so a rule for "KING" would do nothing. */
const MATCHED_WITHOUT_CASE: ReadonlySet<EntityType> = new Set<EntityType>(['author', 'narrator', 'series']);

/** What `remember` changed, so a merge that is undone also forgets. */
export interface RememberedChange {
  addedIds: number[];
  removed: NameRuleRow[];
}

function toRule(row: NameRuleRow): NameRule {
  return { id: row.id, kind: row.kind, from: row.fromName, to: row.toNames, createdAt: row.createdAt.toISOString() };
}

@Injectable()
export class NameRulesService {
  private loaded: { set: Promise<NameRuleSet>; blocklistRevision: number } | null = null;

  constructor(
    private readonly repo: NameRulesRepository,
    private readonly preferences: MetadataPreferencesService,
    private readonly appSettings: AppSettingsService,
  ) {}

  /** The names a book arrives with, after remembered merges and splits and without blocked genres. */
  async apply<TNames extends ArrivingNames<ArrivingPerson>>(names: TNames): Promise<TNames> {
    return (await this.current()).apply(names);
  }

  current(): Promise<NameRuleSet> {
    const revision = this.preferences.revision;
    if (this.loaded?.blocklistRevision !== revision) {
      const set = this.load();
      const loaded = { set, blocklistRevision: revision };
      this.loaded = loaded;
      set.catch(() => {
        if (this.loaded === loaded) this.loaded = null;
      });
    }
    return this.loaded!.set;
  }

  async remembersMerges(): Promise<boolean> {
    return (await this.appSettings.getValue(REMEMBER_MERGES_KEY)) !== 'false';
  }

  async setRemembersMerges(on: boolean): Promise<void> {
    await this.appSettings.setValue(REMEMBER_MERGES_KEY, String(on));
  }

  async list(search: string | undefined, page: number, pageSize: number): Promise<NameRulesPage> {
    const [{ rows, total }, rememberMerges] = await Promise.all([this.repo.findPage(search, page, pageSize), this.remembersMerges()]);
    return { items: rows.map(toRule), total, page, pageSize, rememberMerges };
  }

  count(): Promise<number> {
    return this.repo.count();
  }

  /**
   * Remembers that these names became others. What was remembered before keeps leading to a name that
   * exists: after "Steve King" became "Stephen King", renaming that to "S. King" moves both.
   */
  async remember(kind: EntityType, changes: { from: string; to: string[] }[], userId: number): Promise<RememberedChange> {
    const wanted = new Map<string, { from: string; to: string[] }>();
    const replacedBy = new Map<string, string[]>();
    for (const change of changes) {
      const from = normalizeMetadataText(change.from);
      const key = normalizeMetadataTextKey(change.from);
      const to = cleanRuleNames(change.to);
      if (!from || !key || to.length === 0) continue;
      if (to.length === 1 && to[0] === from) continue;
      replacedBy.set(from, to);
      if (to.length === 1 && this.isSameArrival(kind, from, to[0]!)) continue;
      wanted.set(key, { from, to });
    }
    if (replacedBy.size === 0) return { addedIds: [], removed: [] };

    const kept = new Set([...replacedBy.values()].flat());
    const keptKeys = [...kept].map((name) => normalizeMetadataTextKey(name)!);
    const touching = await this.repo.findTouching(kind, [...wanted.keys(), ...keptKeys], [...replacedBy.keys()]);

    const removed: NameRuleRow[] = [];
    const add = new Map<string, Omit<NameRuleRow, 'id'>>();
    for (const rule of touching) {
      const becomes = cleanRuleNames(rule.toNames.flatMap((name) => replacedBy.get(name) ?? [name]));
      const changed = becomes.join('\u0000') !== rule.toNames.join('\u0000');
      // A name that was kept must not lead away from itself.
      const leadsAway = keptKeys.includes(rule.fromKey) && !(becomes.length === 1 && normalizeMetadataTextKey(becomes[0]) === rule.fromKey);
      if (!changed && !leadsAway && !wanted.has(rule.fromKey)) continue;
      removed.push(rule);
      // Merged back the other way, the older rule would turn the name into itself.
      const pointless = becomes.length === 1 && this.isSameArrival(kind, rule.fromName, becomes[0]!);
      if (!leadsAway && !pointless && !wanted.has(rule.fromKey)) {
        add.set(rule.fromKey, {
          kind,
          fromName: rule.fromName,
          fromKey: rule.fromKey,
          toNames: becomes,
          createdBy: rule.createdBy,
          createdAt: rule.createdAt,
        });
      }
    }
    for (const [key, { from, to }] of wanted) {
      add.set(key, { kind, fromName: from, fromKey: key, toNames: to, createdBy: userId, createdAt: new Date() });
    }
    const added = await this.repo.replace(
      removed.map((rule) => rule.id),
      [...add.values()],
    );
    this.loaded = null;
    return { addedIds: added.map((rule) => rule.id), removed };
  }

  /** Takes back what `remember` did. */
  async restore(change: RememberedChange): Promise<void> {
    if (change.addedIds.length === 0 && change.removed.length === 0) return;
    await this.repo.replace(
      change.addedIds,
      change.removed.map(({ kind, fromName, fromKey, toNames, createdBy, createdAt }) => ({
        kind,
        fromName,
        fromKey,
        toNames,
        createdBy,
        createdAt: new Date(createdAt),
      })),
    );
    this.loaded = null;
  }

  async create(kind: EntityType, from: string, to: string[], userId: number, createdAt = new Date()): Promise<NameRule> {
    return this.write(null, kind, from, to, { createdBy: userId, createdAt });
  }

  async update(id: number, from: string, to: string[], userId: number): Promise<NameRule> {
    const rule = await this.repo.findById(id);
    if (!rule) throw new NotFoundException('Remembered merge not found');
    return this.write(rule, rule.kind, from, to, { createdBy: userId, createdAt: rule.createdAt });
  }

  /**
   * An arriving name is looked up once, so every rule has to lead straight to a name that stays. With
   * "A" to "B" in the list, adding "B" to "C" turns the first into "A" to "C".
   */
  private async write(
    replaced: NameRuleRow | null,
    kind: EntityType,
    from: string,
    to: string[],
    stamp: Pick<NameRuleRow, 'createdBy' | 'createdAt'>,
  ): Promise<NameRule> {
    const { fromName, fromKey, toNames } = this.checkRule(kind, from, to);
    const others = (await this.repo.findOfKind(kind)).filter((rule) => rule.id !== replaced?.id);
    if (others.some((rule) => rule.fromKey === fromKey)) {
      throw new ConflictException({ message: 'This name is already remembered', errorCode: 'NAME_RULE_EXISTS' });
    }
    const keyOf = (name: string) => normalizeMetadataTextKey(name);
    const targetKeys = new Set(toNames.map(keyOf));
    const onward = new Map(others.filter((rule) => targetKeys.has(rule.fromKey)).map((rule) => [rule.fromKey, rule]));
    // The opposite of a rule in the list: what was just asked for wins.
    const opposite = [...onward.values()].filter((rule) => rule.toNames.some((name) => keyOf(name) === fromKey));
    for (const rule of opposite) onward.delete(rule.fromKey);
    const becomes = cleanRuleNames(toNames.flatMap((name) => onward.get(keyOf(name)!)?.toNames ?? [name]));

    const removeIds = [...(replaced ? [replaced.id] : []), ...opposite.map((rule) => rule.id)];
    const moved: NewNameRuleRow[] = [];
    for (const rule of others) {
      if (removeIds.includes(rule.id) || !rule.toNames.some((name) => keyOf(name) === fromKey)) continue;
      removeIds.push(rule.id);
      const names = cleanRuleNames(rule.toNames.flatMap((name) => (keyOf(name) === fromKey ? becomes : [name])));
      if (names.length === 1 && this.isSameArrival(kind, rule.fromName, names[0]!)) continue;
      const { fromName: movedFrom, fromKey: movedKey, createdBy, createdAt } = rule;
      moved.push({ kind, fromName: movedFrom, fromKey: movedKey, toNames: names, createdBy, createdAt });
    }
    const rows = await this.repo.replace(removeIds, [{ kind, fromName, fromKey, toNames: becomes, ...stamp }, ...moved]);
    this.loaded = null;
    return toRule(rows.find((row) => row.fromKey === fromKey)!);
  }

  /** Whether an import would find the kept name by the arriving one anyway. */
  private isSameArrival(kind: EntityType, from: string, to: string): boolean {
    return from === to || (MATCHED_WITHOUT_CASE.has(kind) && normalizeMetadataTextKey(from) === normalizeMetadataTextKey(to));
  }

  async forget(id: number): Promise<void> {
    if (!(await this.repo.delete(id))) throw new NotFoundException('Remembered merge not found');
    this.loaded = null;
  }

  async listBlocked(search: string | undefined, page: number, pageSize: number): Promise<BlockedGenresPage> {
    const blocklist = await this.blocklist();
    const blocks = new Map((await this.repo.findBlocks(blocklist.map((name) => name.toLowerCase()))).map((block) => [block.token, block]));
    const wanted = foldForSearch(search ?? '');
    const items = blocklist
      .filter((name) => foldForSearch(name).includes(wanted))
      .map((name): BlockedGenre => {
        const block = blocks.get(name.toLowerCase());
        return { name, booksChanged: block?.booksChanged ?? 0, since: block?.blockedAt.toISOString() ?? null };
      })
      .sort((a, b) => (b.since ?? '').localeCompare(a.since ?? '') || a.name.localeCompare(b.name));
    return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize };
  }

  async countBlocked(): Promise<number> {
    return (await this.blocklist()).length;
  }

  /** Throws when the list has no room for these, so nothing is deleted that could not be blocked. */
  async assertCanBlock(names: readonly string[]): Promise<void> {
    if (names.some((name) => name.trim().length > MAX_BLOCKED_GENRE_LENGTH)) {
      throw new BadRequestException({ message: 'A blocked genre can have 120 characters at most', errorCode: 'BLOCKED_GENRE_TOO_LONG' });
    }
    const blocklist = await this.blocklist();
    const tokens = new Set(blocklist.map((name) => name.toLowerCase()));
    const added = new Set(names.map((name) => name.trim().toLowerCase()).filter((token) => token && !tokens.has(token)));
    if (tokens.size + added.size > MAX_BLOCKED_GENRES) {
      throw new BadRequestException({ message: `The genre blocklist can hold ${MAX_BLOCKED_GENRES} genres`, errorCode: 'BLOCKLIST_FULL' });
    }
  }

  async block(genres: { name: string; booksChanged: number }[], userId: number): Promise<void> {
    const names = genres.map((genre) => ({ ...genre, name: normalizeMetadataText(genre.name) ?? '' })).filter((genre) => genre.name);
    if (names.length === 0) return;
    await this.assertCanBlock(names.map((genre) => genre.name));
    await this.changeBlocklist((list) => [...list, ...names.map((genre) => genre.name)]);
    const booksOf = new Map<string, number>();
    for (const { name, booksChanged } of names) {
      const token = name.toLowerCase();
      booksOf.set(token, (booksOf.get(token) ?? 0) + booksChanged);
    }
    await this.repo.recordBlocks(
      [...booksOf].map(([token, booksChanged]) => ({ token, booksChanged })),
      userId,
    );
  }

  async allow(name: string): Promise<void> {
    const token = name.trim().toLowerCase();
    await this.changeBlocklist((list) => list.filter((entry) => entry.toLowerCase() !== token));
    await this.repo.deleteBlock(token);
  }

  private checkRule(kind: EntityType, from: string, to: string[]): { fromName: string; fromKey: string; toNames: string[] } {
    const fromName = normalizeMetadataText(from);
    const fromKey = normalizeMetadataTextKey(from);
    const toNames = cleanRuleNames(to);
    if (!fromName || !fromKey || toNames.length === 0) throw new BadRequestException('Both names are required');
    if (toNames.length === 1 && toNames[0] === fromName) {
      throw new BadRequestException({ message: 'The two names are the same', errorCode: 'NAME_RULE_SAME' });
    }
    if (toNames.length > 1 && !['author', 'narrator', 'genre', 'tag'].includes(kind)) {
      throw new BadRequestException('This kind of name cannot become several names');
    }
    return { fromName, fromKey, toNames };
  }

  private async blocklist(): Promise<string[]> {
    return (await this.preferences.getGlobal()).options?.genres.blocklist ?? [];
  }

  private async changeBlocklist(change: (list: string[]) => string[]): Promise<void> {
    const { fields, options } = await this.preferences.getGlobal();
    // Saved preferences always come back with their options; the type only allows for older ones.
    if (!options) return;
    await this.preferences.setGlobal({ fields, options: { ...options, genres: { ...options.genres, blocklist: change(options.genres.blocklist) } } });
  }

  private async load(): Promise<NameRuleSet> {
    const [rules, blocklist] = await Promise.all([this.repo.findAll(), this.blocklist()]);
    return new NameRuleSet(rules, new Set(blocklist.flatMap((name) => normalizeMetadataTextKey(name) ?? [])));
  }
}

const foldForSearch = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .trim()
    .toLowerCase();
