import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';

import {
  VALUE_NAME_KINDS,
  isWrittenBetter,
  type EntityType,
  type NameChangeResult,
  type NameDeletePreview,
  type NameDeleteRequest,
  type NameDeleteResult,
  type NameId,
  type NameMergeGroup,
  type NameMergePreview,
  type NameMergeRequest,
  type NameSelection,
  type NameSplitGroup,
  type NameSplitPreview,
  type NameSplitRequest,
  type NameSplitResult,
  type NameUndoResult,
} from '@bookorbit/types';
import { BookChangesService } from '../../../common/book-changes/book-changes.service';
import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { normalizeMetadataText, normalizeMetadataTextKey } from '../../../common/utils/metadata-text-normalize.utils';
import { AuthorImageStorageService } from '../../authors/author-image-storage.service';
import { AuthorsRepository } from '../../authors/authors.repository';
import { BookCoverStore } from '../../book-cover-store/book-cover-store.service';
import { FileWriteService } from '../../file-write/file-write.service';
import { LibraryService } from '../../library/library.service';
import { MetadataScoreService } from '../../metadata-score/metadata-score.service';
import { NameRulesService } from '../../name-rules/name-rules.service';
import { DuplicateComputeService } from '../duplicate-compute.service';
import { EntityManagerRepository } from '../entity-manager.repository';
import { EntityManagerService } from '../entity-manager.service';
import { SeriesStrategy } from '../strategies/series.strategy';
import { NameIndexService } from './name-index.service';
import { compareForKeeping } from './name-text';
import { NameUndoRepository, type NameUndoGroup } from './name-undo.repository';
import { canManageBlocklist, canManageLibraries, checkNameIds, NamesService } from './names.service';
import { NamesRepository, type SplitNameSnapshot } from './names.repository';

export const UNDO_LIFETIME_MS = 24 * 60 * 60_000;
const EXPIRED_UNDO_BATCH = 100;
const DELETE_BATCH_SIZE = 500;
/** The width of the name columns. */
const MAX_NAME_LENGTH = 500;

/** One name after the merge, and what makes way for it. */
interface MergePlan {
  target: { id: NameId; name: string };
  /** The name the kept one gets, when it is neither its own nor one that exists. */
  rename: string | null;
  sources: { id: NameId; name: string }[];
  /** The kept name was not among the ones picked: it is the one that already has the typed name. */
  joinsExisting: boolean;
}

interface MergeOutcome {
  kept: { id: NameId; name: string };
  gone: string[];
  bookIds: number[];
  undo: NameUndoGroup | null;
}

interface SplitOutcome {
  original: string;
  names: { id: number; name: string }[];
  bookIds: number[];
  undo: NameUndoGroup;
}

const isValueKind = (kind: EntityType) => VALUE_NAME_KINDS.includes(kind);

function errorFields(err: unknown): string {
  const error = err instanceof Error ? err : new Error(String(err));
  return `errorClass=${error.name} error="${sanitizeLogValue(error.message)}"`;
}

/** Merging, renaming, splitting and deleting names, with a way back for merges and splits. */
@Injectable()
export class NameChangesService implements OnModuleInit {
  private readonly logger = new Logger(NameChangesService.name);

  constructor(
    private readonly names: NamesRepository,
    private readonly undos: NameUndoRepository,
    private readonly pairs: EntityManagerRepository,
    private readonly reads: NamesService,
    private readonly index: NameIndexService,
    private readonly entities: EntityManagerService,
    private readonly duplicates: DuplicateComputeService,
    private readonly rules: NameRulesService,
    private readonly libraries: LibraryService,
    private readonly files: FileWriteService,
    private readonly scores: MetadataScoreService,
    private readonly covers: BookCoverStore,
    private readonly authors: AuthorsRepository,
    private readonly authorImages: AuthorImageStorageService,
    private readonly bookChanges: BookChangesService,
    private readonly series: SeriesStrategy,
  ) {}

  onModuleInit(): void {
    void this.dropExpiredUndos();
  }

  async previewMerge(kind: EntityType, user: RequestUser, groups: NameMergeGroup[]): Promise<NameMergePreview> {
    const scope = await this.reads.scopeFor(user);
    const plans = (await Promise.all(groups.map((group) => this.plan(kind, group)))).filter((plan) => plan !== null);
    if (plans.length === 0) throw new NotFoundException('Name not found');
    const links = await this.names.findBookLinks(
      kind,
      plans.flatMap((plan) => [plan.target.id, ...plan.sources.map((source) => source.id)]),
      scope,
    );
    const booksOf = new Map<NameId, number[]>();
    for (const { nameId, bookId } of links) {
      const own = booksOf.get(nameId);
      if (own) own.push(bookId);
      else booksOf.set(nameId, [bookId]);
    }
    const books = new Set<number>();
    const changed = new Set<number>();
    for (const plan of plans) {
      for (const bookId of booksOf.get(plan.target.id) ?? []) {
        books.add(bookId);
        if (plan.rename) changed.add(bookId);
      }
      for (const source of plan.sources) {
        for (const bookId of booksOf.get(source.id) ?? []) {
          books.add(bookId);
          changed.add(bookId);
        }
      }
    }
    const [only] = plans;
    return {
      books: books.size,
      booksChanged: changed.size,
      namesGone: plans.reduce((total, plan) => total + plan.sources.length, 0),
      files: await this.files.countWritableFiles([...changed]),
      existing: plans.length === 1 && only!.joinsExisting ? { ...only!.target, bookCount: booksOf.get(only!.target.id)?.length ?? 0 } : null,
    };
  }

  async merge(kind: EntityType, user: RequestUser, request: NameMergeRequest): Promise<NameChangeResult> {
    const startedAt = Date.now();
    this.logger.log(`[names.merge] [start] userId=${user.id} kind=${kind} groupCount=${request.groups.length} - merge started`);
    const libraryIds = await this.libraries.findEditableLibraryIds(user);
    const outcomes: MergeOutcome[] = [];
    let skipped = 0;
    for (const group of request.groups) {
      try {
        const plan = await this.plan(kind, group);
        if (!plan) throw new NotFoundException('Name not found');
        if (plan.sources.length === 0 && !plan.rename) continue;
        await this.assertEditable(kind, [plan.target.id, ...plan.sources.map((source) => source.id)], libraryIds);
        outcomes.push(await this.run(kind, plan, user, libraryIds));
      } catch (err) {
        // One group is one answer. In a longer list the others still go through, and the result says how many did not.
        if (request.groups.length === 1) {
          this.logger.warn(
            `[names.merge] [fail] userId=${user.id} kind=${kind} groupCount=1 durationMs=${Date.now() - startedAt} ${errorFields(err)} - merge failed`,
          );
          throw err;
        }
        this.logger.warn(
          `[names.merge_group] [fail] userId=${user.id} kind=${kind} keepId="${sanitizeLogValue(String(group.keepId))}" ${errorFields(err)} - group left alone`,
        );
        skipped += group.ids.length;
      }
    }
    const result = await this.finish(kind, user, outcomes, request.updateFiles ?? false, request.remember);
    this.logger.log(
      `[names.merge] [end] userId=${user.id} kind=${kind} groupCount=${request.groups.length} durationMs=${Date.now() - startedAt} merged=${result.groups} namesGone=${result.namesGone} booksChanged=${result.booksChanged} skipped=${skipped} - merge completed`,
    );
    return { ...result, skipped };
  }

  /** A rename to a name that already exists is a merge, and can be undone like one. */
  rename(kind: EntityType, user: RequestUser, id: NameId, name: string, updateFiles: boolean): Promise<NameChangeResult> {
    return this.merge(kind, user, { groups: [{ ids: [id], keepId: id, finalName: name }], updateFiles });
  }

  async undo(user: RequestUser, undoIds: string[]): Promise<NameUndoResult> {
    const startedAt = Date.now();
    this.logger.log(`[names.undo] [start] userId=${user.id} undoCount=${undoIds.length} - undo started`);
    const libraryIds = await this.libraries.findEditableLibraryIds(user);
    const undos = await this.undos.take(undoIds, user.id);
    if (undos.length === 0) throw new NotFoundException({ message: 'This can no longer be undone', errorCode: 'NAME_UNDO_GONE' });

    let restored = 0;
    let skipped = 0;
    const changed = new Set<number>();
    const toWrite = new Set<number>();
    for (const { kind, snapshot } of undos) {
      for (const group of [...snapshot.groups].reverse()) {
        try {
          if (!group.split) await this.assertEditable(kind, [group.targetId], libraryIds);
          else if (await this.names.isAnyBookOutside(group.bookIds, libraryIds)) this.refuseOutside();
          const { names, bookIds } = await this.putBack(kind, group, libraryIds);
          restored += names;
          for (const bookId of bookIds) {
            changed.add(bookId);
            if (snapshot.updateFiles) toWrite.add(bookId);
          }
        } catch (err) {
          skipped++;
          this.logger.warn(`[names.undo_group] [fail] userId=${user.id} kind=${kind} ${errorFields(err)} - group not restored`);
        }
      }
      if (snapshot.rules) await this.rules.restore(snapshot.rules);
      this.index.forget(kind);
    }
    await this.afterBooksChanged([...changed], user, false);
    this.scheduleWrites([...toWrite], user);
    this.logger.log(
      `[names.undo] [end] userId=${user.id} undoCount=${undos.length} durationMs=${Date.now() - startedAt} restored=${restored} skipped=${skipped} booksChanged=${changed.size} - undo completed`,
    );
    return { restored, skipped, booksChanged: changed.size };
  }

  async setSortName(user: RequestUser, id: number, sortName: string | null): Promise<void> {
    const libraryIds = await this.libraries.findEditableLibraryIds(user);
    await this.assertEditable('author', [id], libraryIds);
    const updated = await this.authors.updateAuthorById(id, { sortName: normalizeMetadataText(sortName) });
    if (!updated) throw new NotFoundException('Name not found');
    this.index.forget('author');
    const links = await this.names.findBookLinks('author', [id], { libraryIds });
    this.bookChanges.notify({ bookIds: links.map((link) => link.bookId) });
  }

  async previewSplit(kind: EntityType, user: RequestUser, splits: NameSplitGroup[]): Promise<NameSplitPreview> {
    this.reads.assertSplittable(kind);
    const splitIds = checkNameIds(
      kind,
      splits.map((split) => split.id),
    );
    const names = [...new Set(splits.flatMap((split) => split.names))];
    const [scope, index, found] = await Promise.all([
      this.reads.scopeFor(user),
      this.reads.indexFor(kind, user),
      this.names.findByNames(kind, names),
    ]);
    const [links, books] = await Promise.all([
      this.names.findBookLinks(kind, splitIds, scope),
      splitIds.length === 1 ? this.names.findBooks(kind, splitIds[0]!, scope, 1) : [],
    ]);
    const bookIds = [...new Set(links.map((link) => link.bookId))];
    const versions = await this.covers.versionsFor(books.map((book) => book.id));
    return {
      names: names.map((name) => {
        const match = this.pickForText(kind, name, found.get(normalizeMetadataTextKey(name) ?? '') ?? [], splitIds);
        return { name, existing: match && { ...match, bookCount: index.byId.get(match.id)?.bookCount ?? 0 } };
      }),
      booksChanged: bookIds.length,
      files: await this.files.countWritableFiles(bookIds),
      book: books[0] ? { ...books[0], coverVersion: versions.get(books[0].id) ?? null } : null,
    };
  }

  async split(kind: EntityType, user: RequestUser, request: NameSplitRequest): Promise<NameSplitResult> {
    this.reads.assertSplittable(kind);
    const startedAt = Date.now();
    const { splits, updateFiles = false } = request;
    this.logger.log(`[names.split] [start] userId=${user.id} kind=${kind} splitCount=${splits.length} - split started`);
    const libraryIds = await this.libraries.findEditableLibraryIds(user);
    const outcomes: SplitOutcome[] = [];
    let skipped = 0;
    for (const split of splits) {
      try {
        outcomes.push(await this.runSplit(kind, split, libraryIds));
      } catch (err) {
        if (splits.length === 1) {
          this.logger.warn(
            `[names.split] [fail] userId=${user.id} kind=${kind} splitCount=1 durationMs=${Date.now() - startedAt} ${errorFields(err)} - split failed`,
          );
          throw err;
        }
        this.logger.warn(`[names.split_name] [fail] userId=${user.id} kind=${kind} id=${split.id} ${errorFields(err)} - name left alone`);
        skipped++;
      }
    }
    this.index.forget(kind);
    const undoId = await this.keepUndo(
      kind,
      user,
      outcomes.map((outcome) => outcome.undo),
      outcomes.map((outcome) => ({ from: outcome.original, to: outcome.names.map((name) => name.name) })),
      { updateFiles, remember: request.remember },
    );
    const bookIds = [...new Set(outcomes.flatMap((outcome) => outcome.bookIds))];
    await this.afterBooksChanged(bookIds, user, updateFiles);
    this.logger.log(
      `[names.split] [end] userId=${user.id} kind=${kind} splitCount=${splits.length} durationMs=${Date.now() - startedAt} split=${outcomes.length} booksChanged=${bookIds.length} skipped=${skipped} - split completed`,
    );
    return {
      splits: outcomes.length,
      names: [...new Map(outcomes.flatMap((outcome) => outcome.names).map((name) => [name.id, name])).values()],
      booksChanged: bookIds.length,
      skipped,
      undoId,
    };
  }

  async previewDelete(kind: EntityType, user: RequestUser, selection: NameSelection): Promise<NameDeletePreview> {
    const [ids, scope] = await Promise.all([this.select(kind, user, selection), this.reads.scopeFor(user)]);
    const links = await this.names.findBookLinks(kind, ids, scope);
    const bookIds = [...new Set(links.map((link) => link.bookId))];
    return { names: ids.length, booksChanged: bookIds.length, files: await this.files.countWritableFiles(bookIds) };
  }

  async delete(kind: EntityType, user: RequestUser, request: NameDeleteRequest): Promise<NameDeleteResult> {
    const startedAt = Date.now();
    if (request.block && kind !== 'genre') throw new BadRequestException('Only genres can be blocked');
    if (request.block && !canManageBlocklist(user)) throw new ForbiddenException('Blocking genres needs access to the metadata settings');
    const ids = await this.select(kind, user, request);
    this.logger.log(`[names.delete] [start] userId=${user.id} kind=${kind} nameCount=${ids.length} block=${request.block ?? false} - delete started`);
    try {
      const libraryIds = await this.libraries.findEditableLibraryIds(user);
      const [outside, filtered] = await Promise.all([this.names.findUsedOutside(kind, ids, libraryIds), this.names.findUsedInFilters(kind, ids)]);
      const allowed = ids.filter((id) => !outside.has(id) && !filtered.has(id));
      if (allowed.length === 0) {
        if (outside.size > 0) this.refuseOutside();
        if (filtered.size > 0) {
          throw new ConflictException({ message: 'An account uses this in its content filter', errorCode: 'NAME_IN_CONTENT_FILTER' });
        }
        throw new NotFoundException('Name not found');
      }

      const blocked = request.block ? await this.block(allowed, user, libraryIds) : 0;
      const bookIds = new Set<number>();
      let deleted = 0;
      // What was picked as "no books" must not take a name off a book that got it a moment ago.
      const onlyUnused = request.match?.filter === 'empty';
      for (let offset = 0; offset < allowed.length; offset += DELETE_BATCH_SIZE) {
        const batch = allowed.slice(offset, offset + DELETE_BATCH_SIZE);
        const gone = onlyUnused ? await this.names.deleteUnused(kind, batch) : batch;
        if (!onlyUnused) for (const bookId of await this.entities.getStrategy(kind).deleteMany(batch, libraryIds)) bookIds.add(bookId);
        else if (kind === 'author') for (const id of gone) await this.authorImages.deleteAuthorDir(Number(id));
        deleted += gone.length;
        await this.forgetIds(kind, gone);
      }
      this.index.forget(kind);
      await this.afterBooksChanged([...bookIds], user, request.updateFiles ?? false);
      this.logger.log(
        `[names.delete] [end] userId=${user.id} kind=${kind} nameCount=${ids.length} durationMs=${Date.now() - startedAt} deleted=${deleted} booksChanged=${bookIds.size} blocked=${blocked} - delete completed`,
      );
      return { deleted, booksChanged: bookIds.size, skipped: ids.length - deleted, blocked };
    } catch (err) {
      this.index.forget(kind);
      this.logger.warn(
        `[names.delete] [fail] userId=${user.id} kind=${kind} nameCount=${ids.length} durationMs=${Date.now() - startedAt} ${errorFields(err)} - delete failed`,
      );
      throw err;
    }
  }

  /**
   * Blocks a genre by name and takes it off the books that carry it, however it is written there. The
   * block is for every library, so it holds even where the genre itself has to stay: on books this
   * account cannot change, or in an account's content filter.
   */
  async blockGenre(user: RequestUser, rawName: string): Promise<NameDeleteResult> {
    const name = this.checkText(rawName);
    await this.rules.block([{ name, booksChanged: 0 }], user.id);
    const matches = await this.names.findByName('genre', name);
    const ids = await this.select('genre', user, { ids: matches.map((match) => match.id) });
    const nothing = { deleted: 0, booksChanged: 0, skipped: matches.length, blocked: 1 };
    if (ids.length === 0) return nothing;
    try {
      const result = await this.delete('genre', user, { ids });
      await this.rules.block([{ name, booksChanged: result.booksChanged }], user.id);
      return { ...result, skipped: matches.length - result.deleted, blocked: 1 };
    } catch (err) {
      if (err instanceof ConflictException || err instanceof ForbiddenException) return nothing;
      throw err;
    }
  }

  private async plan(kind: EntityType, group: NameMergeGroup): Promise<MergePlan | null> {
    const ids = checkNameIds(kind, [...group.ids, group.keepId]);
    const found = await this.names.findNamesById(kind, ids);
    const keep = found.get(group.keepId);
    if (!keep) return null;
    const members = [...found.values()];
    if (members.some((member) => member.group !== keep.group)) throw new BadRequestException('A magazine and a book series cannot become one');

    let target: { id: NameId; name: string } = keep;
    let rename: string | null = null;
    const typed = group.finalName === undefined ? keep.name : this.checkText(group.finalName);
    if (typed !== keep.name) {
      const existing = await this.findForText(
        kind,
        typed,
        members.map((member) => member.id),
        keep.group,
      );
      if (existing) target = existing;
      if (!existing || isWrittenBetter(typed, existing.name, kind)) rename = typed;
    }
    return {
      target: { id: target.id, name: target.name },
      rename,
      sources: members.filter((member) => member.id !== target.id).map(({ id, name }) => ({ id, name })),
      joinsExisting: !found.has(target.id),
    };
  }

  /**
   * The name that already stands for this text: written exactly so, or else only differing in capitals
   * and spaces. One of `members` counts only when it is written exactly so, or a name could never have
   * its capitals changed.
   */
  private async findForText(kind: EntityType, text: string, members: NameId[], group = ''): Promise<{ id: NameId; name: string } | null> {
    return this.pickForText(kind, text, await this.names.findByName(kind, this.checkText(text), group), members);
  }

  private pickForText(
    kind: EntityType,
    text: string,
    matches: { id: NameId; name: string }[],
    members: NameId[],
  ): { id: NameId; name: string } | null {
    const exact = matches.find((match) => match.name === normalizeMetadataText(text));
    if (exact) return exact;
    const others = matches.filter((match) => !members.includes(match.id));
    return others.sort((a, b) => compareForKeeping({ ...a, bookCount: 0 }, { ...b, bookCount: 0 }, kind))[0] ?? null;
  }

  private async run(kind: EntityType, plan: MergePlan, user: RequestUser, libraryIds: number[]): Promise<MergeOutcome> {
    const outcome = isValueKind(kind) ? await this.runValues(kind, plan, user, libraryIds) : await this.runStored(kind, plan, user, libraryIds);
    await this.forgetIds(
      kind,
      plan.sources.map((source) => source.id),
    );
    return outcome;
  }

  private async runStored(kind: EntityType, plan: MergePlan, user: RequestUser, libraryIds: number[]): Promise<MergeOutcome> {
    const strategy = this.entities.getStrategy(kind);
    const targetId = Number(plan.target.id);
    const sourceIds = plan.sources.map((source) => Number(source.id));
    const bookIds = new Set<number>();
    let undo: NameUndoGroup | null = null;

    if (sourceIds.length > 0) {
      const stored = await this.names.captureStored(kind, targetId, sourceIds);
      if (!stored) throw new NotFoundException('Name not found');
      const merged = await strategy.merge({ targetId, sourceIds, userId: user.id, libraryIds, keepImages: true });
      for (const bookId of merged.affectedBookIds) bookIds.add(bookId);
      undo = { targetId, imagePromoted: merged.imagePromoted ?? false, bookIds: [], stored };
    }
    if (plan.rename) {
      const renamed =
        kind === 'series'
          ? await this.series.renameRow(targetId, plan.rename, libraryIds)
          : (await strategy.rename({ entityId: targetId, newName: plan.rename, userId: user.id, libraryIds })).affectedBookIds;
      for (const bookId of renamed) bookIds.add(bookId);
    }
    if (undo?.stored) {
      undo.stored.targetAfter = (await this.names.readRow(kind, targetId)) ?? undefined;
      undo.bookIds = [...bookIds];
    }
    return {
      kept: { id: targetId, name: plan.rename ?? plan.target.name },
      gone: [...plan.sources.map((source) => source.name), ...(plan.rename && sourceIds.length > 0 ? [plan.target.name] : [])],
      bookIds: [...bookIds],
      undo,
    };
  }

  private async runValues(kind: EntityType, plan: MergePlan, user: RequestUser, libraryIds: number[]): Promise<MergeOutcome> {
    const current = plan.rename ?? plan.target.name;
    const sources = [...plan.sources.map((source) => source.name), ...(plan.rename ? [plan.target.name] : [])];
    const was = await this.names.captureValues(kind, sources, libraryIds);
    const merged = await this.entities.getStrategy(kind).merge({ targetId: current, sourceIds: sources, userId: user.id, libraryIds });
    return {
      kept: { id: current, name: current },
      gone: plan.sources.length > 0 ? sources : [],
      bookIds: merged.affectedBookIds,
      undo: plan.sources.length > 0 ? { targetId: current, imagePromoted: false, bookIds: merged.affectedBookIds, values: { current, was } } : null,
    };
  }

  private async runSplit(kind: EntityType, { id, names: typed }: NameSplitGroup, libraryIds: number[]): Promise<SplitOutcome> {
    const [checkedId] = checkNameIds(kind, [id]);
    const original = (await this.names.findNamesById(kind, [checkedId!])).get(checkedId!);
    if (!original) throw new NotFoundException('Name not found');
    // Two spellings of one name would become two names.
    const byKey = new Map<string | null, string>();
    for (const name of typed.map((text) => this.checkText(text))) {
      const key = normalizeMetadataTextKey(name);
      if (!byKey.has(key)) byKey.set(key, name);
    }
    if (byKey.has(normalizeMetadataTextKey(original.name))) {
      throw new BadRequestException({ message: 'A split cannot keep the name it splits', errorCode: 'NAME_SPLIT_KEEPS_ORIGINAL' });
    }
    const names = [...byKey.values()];
    await this.assertEditable(kind, [id], libraryIds);
    const existing = await Promise.all(names.map((name) => this.findForText(kind, name, [id])));
    const existingIds = existing.flatMap((name) => (name ? [Number(name.id)] : []));
    const before = await this.names.captureSplit(kind, id, existingIds);
    if (!before) throw new NotFoundException('Name not found');
    const result = await this.entities
      .getStrategy(kind)
      .split({ entityId: id, newNames: names.map((name, i) => existing[i]?.name ?? name), libraryIds, keepImages: true });
    await this.forgetIds(kind, [id]);
    const pieces = result.newEntities.map((entity) => ({ id: entity.id, created: !existingIds.includes(entity.id) }));
    return {
      original: original.name,
      names: result.newEntities,
      bookIds: result.affectedBookIds,
      undo: { targetId: id, imagePromoted: false, bookIds: result.affectedBookIds, split: { ...before, pieces } },
    };
  }

  /** What is remembered changes every library's imports, so it takes the permission that manages the list. */
  private async shouldRemember(user: RequestUser, wanted: boolean | undefined): Promise<boolean> {
    return canManageLibraries(user) && (wanted ?? (await this.rules.remembersMerges()));
  }

  private async finish(
    kind: EntityType,
    user: RequestUser,
    outcomes: MergeOutcome[],
    updateFiles: boolean,
    remember: boolean | undefined,
  ): Promise<Omit<NameChangeResult, 'skipped'>> {
    this.index.forget(kind);
    const merged = outcomes.filter((outcome) => outcome.undo !== null);
    const undoId = await this.keepUndo(
      kind,
      user,
      merged.map((outcome) => outcome.undo!),
      merged.flatMap((outcome) => outcome.gone.map((from) => ({ from, to: [outcome.kept.name] }))),
      { updateFiles, remember },
    );
    const bookIds = [...new Set(outcomes.flatMap((outcome) => outcome.bookIds))];
    await this.afterBooksChanged(bookIds, user, updateFiles);
    return {
      groups: merged.length,
      namesGone: merged.reduce((total, outcome) => total + outcome.gone.length, 0),
      booksChanged: bookIds.length,
      kept: outcomes.map((outcome) => outcome.kept),
      undoId,
    };
  }

  /** Remembers what became of the names, if that is wanted, and keeps what an undo needs. */
  private async keepUndo(
    kind: EntityType,
    user: RequestUser,
    groups: NameUndoGroup[],
    changes: { from: string; to: string[] }[],
    options: { updateFiles: boolean; remember: boolean | undefined },
  ): Promise<string | null> {
    if (groups.length === 0) return null;
    const rules = (await this.shouldRemember(user, options.remember)) ? await this.rules.remember(kind, changes, user.id) : null;
    const undoId = await this.undos.create(
      kind,
      user.id,
      { groups, rules, updateFiles: options.updateFiles },
      new Date(Date.now() + UNDO_LIFETIME_MS),
    );
    void this.dropExpiredUndos();
    return undoId;
  }

  private async putBack(kind: EntityType, group: NameUndoGroup, libraryIds: number[]): Promise<{ names: number; bookIds: number[] }> {
    if (group.split) return this.putBackSplit(kind, group.split);
    if (group.values) {
      const { current, was } = group.values;
      const bookIds = await this.names.transaction((tx) => this.names.restoreValues(kind, current, was, libraryIds, tx));
      if (bookIds.length === 0) throw new ConflictException({ message: 'The kept name is gone', errorCode: 'NAME_UNDO_GONE' });
      return { names: was.length, bookIds };
    }
    const stored = group.stored!;
    const targetId = Number(group.targetId);
    const bookIds = await this.names.transaction(async (tx) => {
      if (!(await this.names.lockName(kind, targetId, tx))) {
        throw new ConflictException({ message: 'The kept name is gone', errorCode: 'NAME_UNDO_GONE' });
      }
      if (kind !== 'series') return this.names.restoreStored(kind as Exclude<EntityType, 'series'>, targetId, stored, tx);
      const changed = await this.names.restoreSeries(targetId, stored, tx);
      await this.series.refreshBooks(changed, [targetId, ...stored.sources.map((row) => Number(row.id))], tx);
      return changed;
    });
    if (kind === 'author' && group.imagePromoted) await this.authorImages.deleteAuthorDir(targetId);
    return { names: stored.sources.length, bookIds: [...new Set([...bookIds, ...group.bookIds])] };
  }

  private async putBackSplit(kind: EntityType, split: SplitNameSnapshot): Promise<{ names: number; bookIds: number[] }> {
    const back = await this.names.transaction((tx) => this.names.restoreSplit(kind, split, tx));
    if (!back) throw new ConflictException({ message: 'The names it was split into are gone', errorCode: 'NAME_UNDO_GONE' });
    await this.forgetIds(kind, back.removedIds);
    if (kind === 'author') for (const id of back.removedIds) await this.authorImages.deleteAuthorDir(id);
    return { names: 1, bookIds: back.bookIds };
  }

  private async select(kind: EntityType, user: RequestUser, selection: NameSelection): Promise<NameId[]> {
    if (selection.ids && selection.match) throw new BadRequestException('Pick names or a filter, not both');
    if (selection.ids) {
      const index = await this.reads.indexFor(kind, user);
      return checkNameIds(kind, selection.ids).filter((id) => index.byId.has(id));
    }
    if (!selection.match) throw new BadRequestException('No names were picked');
    const view = await this.reads.viewFor(kind, user, selection.match.search);
    return view.records(selection.match.filter).map((record) => record.id);
  }

  private async block(ids: NameId[], user: RequestUser, libraryIds: number[]): Promise<number> {
    const [names, links] = await Promise.all([this.names.findNamesById('genre', ids), this.names.findBookLinks('genre', ids, { libraryIds })]);
    const counts = new Map<NameId, number>();
    for (const { nameId } of links) counts.set(nameId, (counts.get(nameId) ?? 0) + 1);
    await this.rules.block(
      [...names.values()].map((genre) => ({ name: genre.name, booksChanged: counts.get(genre.id) ?? 0 })),
      user.id,
    );
    return names.size;
  }

  private checkText(raw: string): string {
    const name = normalizeMetadataText(raw);
    if (!name) throw new BadRequestException({ message: 'A name cannot be empty', errorCode: 'NAME_EMPTY' });
    if (name.length > MAX_NAME_LENGTH) throw new BadRequestException({ message: 'This name is too long', errorCode: 'NAME_TOO_LONG' });
    return name;
  }

  private async assertEditable(kind: EntityType, ids: NameId[], libraryIds: number[]): Promise<void> {
    if ((await this.names.findUsedOutside(kind, ids, libraryIds)).size > 0) this.refuseOutside();
  }

  private refuseOutside(): never {
    throw new ForbiddenException({ message: 'This name is used in a library you cannot edit', errorCode: 'NAME_USED_ELSEWHERE' });
  }

  private async forgetIds(kind: EntityType, ids: NameId[]): Promise<void> {
    await this.pairs.deletePairsOfNames(kind, ids);
    if (!isValueKind(kind)) await this.duplicates.invalidateCandidatesForEntities(kind, ids.map(Number));
  }

  /** Scoring the books also tells open pages that they changed. */
  private async afterBooksChanged(bookIds: number[], user: RequestUser, updateFiles: boolean): Promise<void> {
    if (updateFiles) this.scheduleWrites(bookIds, user);
    if (bookIds.length > 0) await this.scores.calculateAndSaveMany(bookIds);
  }

  private scheduleWrites(bookIds: number[], user: RequestUser): void {
    for (const bookId of bookIds) this.files.scheduleWrite(bookId, 'auto', user.id);
  }

  /** Once a change can no longer be undone, the pictures of the authors it removed can go. */
  private async dropExpiredUndos(): Promise<void> {
    try {
      for (;;) {
        const expired = await this.undos.takeExpired(EXPIRED_UNDO_BATCH);
        const authorIds = expired
          .filter((undo) => undo.kind === 'author')
          .flatMap((undo) => undo.snapshot.groups.flatMap((g) => g.stored?.sources ?? (g.split ? [g.split.source] : [])));
        const candidates = authorIds.map((row) => Number(row.id));
        const present = await this.names.findNamesById('author', candidates);
        for (const id of candidates) if (!present.has(id)) await this.authorImages.deleteAuthorDir(id);
        if (expired.length < EXPIRED_UNDO_BATCH) return;
      }
    } catch (err) {
      this.logger.warn(`[names.undo_cleanup] [fail] ${errorFields(err)} - expired undos not cleaned up`);
    }
  }
}
