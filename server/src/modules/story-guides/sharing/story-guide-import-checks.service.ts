import { isDeepStrictEqual } from 'util';
import { HttpException, Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  AuditAction,
  AuditResource,
  STORY_GUIDE_FEATURE,
  STORY_GUIDE_FIXES_PER_TEXT_MAX,
  STORY_GUIDE_PREVIOUS_DAYS,
  type StoryGuideFacts,
  type StoryGuideImportFit,
  type StoryGuideImportReason,
  type StoryGuideImportStatus,
  type StoryGuidePayloadV1,
} from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { isUniqueViolation, queryFailureReason } from '../../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { StoryGuideImportDetails, StoryGuideImportRow } from '../../../db/schema';
import { mayRun } from '../../ai-jobs/ai-job-checks.service';
import { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import { AuditService } from '../../audit/audit.service';
import { UserService } from '../../user/user.service';
import { STORY_PRINT_READER, type StoryPrintReader } from '../copies/story-guide-copies.service';
import { StoryGuideFixCopies } from '../copies/story-guide-fix-copies.service';
import { StoryGuideFixesRepository, type StoryGuideFixCopy } from '../fixes/story-guide-fixes.repository';
import { StoryGuideFixesService } from '../fixes/story-guide-fixes.service';
import { guideBody } from '../print/guide-body';
import { readStoryPrint, type StoryPrintAnswer } from '../print/story-print-reader';
import { chaptersHere, missingChapters, type PlacedGuide } from '../print/story-print';
import { StoryGuideFeature } from '../story-guide.feature';
import { StoryGuidesService, type StoryGuidePlace } from '../story-guides.service';
import { StoryTextService } from '../story-text.service';
import type { StoryTextFile } from '../story-text.types';
import { BookTextError } from '../text/book-text.types';
import { GuideBookFinder } from './guide-book-finder.service';
import type { GuideFile } from './guide-file';
import { GuideFileError, readGuideFile } from './guide-file-reader';
import { comparePeople, guideFacts, sectionReached } from './guide-facts';
import { builtAtOf, importedFixes, importedGuide } from './imported-guide';
import { StoryGuideImportBatches, type ArrivedGuide } from './story-guide-import-batches.service';
import { StoryGuideSharingRepository, type StoryGuideImportInfo } from './story-guide-sharing.repository';
import { AlreadySettled, StoryGuideSwaps, importOriginOf } from './story-guide-swaps.service';

const DAY = 24 * 60 * 60_000;
const START_DELAY = 30_000;
const CHECK_EVERY = 60 * 60_000;
/** An import that ends in an error this often is given up. */
const ATTEMPTS_MAX = 3;
const RETRY_DELAYS = [5_000, 60_000];
/** Files read to find another book the guide is for. */
const READS_ELSEWHERE = 5;
/** Files read in one try to find the book of a guide that is for any, and how soon the next ones have their turn. */
const READS_A_TRY = 8;
const MORE_TO_READ = 30_000;
/** Imports whose names are looked up together. */
const NAMES_AHEAD = 200;
/** Files that a guide was compared with and is not for are not read again: as many as it remembers. */
const TRIED_MAX = 100;
/** A build takes minutes, and a guide for its book is looked at again after it. */
const AFTER_A_BUILD = 15 * 60_000;
/** Why a book does not take a guide that is for any book: it may still be for another. */
const THIS_BOOK_ONLY: ReadonlySet<StoryGuideImportReason> = new Set(['no-match', 'box-set', 'unreadable', 'no-access']);
/** A guide that names people early in more lines than this does not hold back the story. */
const EARLY_SHARE_MAX = 0.02;
const EARLY_LINES_MIN = 3;

/** An import that ends here, with the reason the page explains. */
class Refused extends Error {
  constructor(
    readonly reason: StoryGuideImportReason,
    readonly details: StoryGuideImportDetails = {},
    /** Something can still be done with the file. */
    readonly keepFile = false,
  ) {
    super(reason);
  }
}

/** The book got another guide between looking and writing: to be looked at again, now. */
class Moved extends Error {}

/** No book here takes it as things are: it waits, with the reason its book did not. */
class Waits extends Error {
  constructor(
    readonly details: StoryGuideImportDetails,
    readonly delay = DAY,
    readonly reason: StoryGuideImportReason | null = null,
  ) {
    super(reason ?? 'waits');
  }
}

/** The guide placed in one file of the book. */
interface FittedGuide {
  file: StoryTextFile;
  answer: StoryPrintAnswer;
  placed: PlacedGuide & { anchors: NonNullable<PlacedGuide['anchors']>; body: NonNullable<PlacedGuide['body']> };
}

interface FoundBook {
  place: StoryGuidePlace;
  fitted: FittedGuide;
}

/** Which version of a file a guide was compared with: another one may be for it. */
function versionOf({ bookId, id, sizeBytes, mtime }: StoryTextFile): string {
  return `${bookId}:${id}:${sizeBytes ?? ''}:${mtime?.getTime() ?? ''}`;
}

function isPlaced(placed: PlacedGuide | null): placed is FittedGuide['placed'] {
  return placed !== null && placed.anchors !== null && placed.body !== null;
}

/**
 * Compares imported guides with their books, one at a time, and writes those nobody has to decide
 * about. The rows are the queue and every step starts from them, so an import goes on after a
 * restart, and trying again is always safe: nothing is written but in the last step, all at once.
 */
@Injectable()
export class StoryGuideImportChecks implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StoryGuideImportChecks.name);
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly listeners = new Set<(bookId: number) => void>();
  private working: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private resumed = false;
  private sweptDay = 0;
  private arrived: ArrivedGuide[] = [];

  constructor(
    private readonly repository: StoryGuideSharingRepository,
    private readonly swaps: StoryGuideSwaps,
    private readonly finder: GuideBookFinder,
    private readonly guides: StoryGuidesService,
    private readonly feature: StoryGuideFeature,
    private readonly jobs: AiJobsService,
    private readonly texts: StoryTextService,
    private readonly fixes: StoryGuideFixesService,
    private readonly fixRows: StoryGuideFixesRepository,
    private readonly fixCopies: StoryGuideFixCopies,
    private readonly users: UserService,
    private readonly audit: AuditService,
    private readonly batches: StoryGuideImportBatches,
    @Optional() @Inject(STORY_PRINT_READER) private readonly reader: StoryPrintReader = (path, request) => readStoryPrint(path, request),
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.later(START_DELAY, () => this.wake());
    const interval = setInterval(() => this.wake(), CHECK_EVERY);
    interval.unref?.();
    this.timers.add(interval);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
  }

  /** Told the book of every import that was checked, whatever came of it. */
  onChecked(listener: (bookId: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts on whatever is due, or has the work under way look again before it ends. */
  wake(): void {
    if (this.stopped) return;
    this.again = true;
    this.working ??= this.work().finally(() => {
      this.working = null;
    });
  }

  /** Resolves when nothing is under way. */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  private later(delay: number, callback: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, delay);
    timer.unref?.();
    this.timers.add(timer);
  }

  private async work(): Promise<void> {
    while (this.again && !this.stopped) {
      this.again = false;
      try {
        // Nothing is claimed by this server yet, so whatever is was left by one that went down.
        if (!this.resumed) await this.repository.letGo();
        this.resumed = true;
        await this.daily();
        for (let row = await this.repository.claim(); row && !this.stopped; row = await this.repository.claim()) {
          await this.check(row);
          if (row.bookId !== null) for (const listener of this.listeners) listener(row.bookId);
          this.batches.changed(row.userId);
          if (row.batchId) await this.batches.finish();
        }
        await this.batches.finish();
        await this.batches.arrived(this.arrived.splice(0));
        const next = await this.repository.nextDue();
        if (next) this.later(Math.min(CHECK_EVERY, Math.max(1_000, next.getTime() - Date.now())), () => this.wake());
      } catch (error) {
        // What was due stays due; the hourly check comes back to it.
        this.failed('work', '', error);
      }
    }
  }

  private async daily(): Promise<void> {
    const day = Math.floor(Date.now() / DAY);
    if (day === this.sweptDay) return;
    this.sweptDay = day;
    const { previous, imports } = await this.repository.sweep(new Date(Date.now() - STORY_GUIDE_PREVIOUS_DAYS * DAY));
    if (previous + imports > 0)
      this.logger.log(`[story_guide_import.sweep] [end] previous=${previous} imports=${imports} - replaced guides and old imports removed`);
  }

  private async check(row: StoryGuideImportRow): Promise<void> {
    const started = Date.now();
    const waited = row.status === 'waiting';
    const context = `importId=${row.id} userId=${row.userId} bookId=${row.bookId ?? 'any'}`;
    try {
      // The server went down during each try before this one, so it may be the book that does it.
      if (row.attempts > ATTEMPTS_MAX) throw new Refused('failed', {}, true);
      await this.run(row);
      const now = await this.repository.find(row.id, row.userId);
      if (waited && now && row.bookId !== null) this.noteArrival(now, row.bookId);
      this.logger.log(
        `[story_guide_import.check] [end] ${context} status=${now?.status ?? 'gone'} durationMs=${Date.now() - started} - guide file compared with its book`,
      );
    } catch (error) {
      if (error instanceof AlreadySettled) return;
      if (error instanceof Moved) {
        await this.repository.settle(row, { attempts: row.attempts - 1, nextAttemptAt: new Date(0) });
        return;
      }
      if (isUniqueViolation(error)) {
        await this.repository.remove(row.id, row.userId);
        this.logger.log(`[story_guide_import.check] [end] ${context} status=gone - the same file is imported for this book already`);
        return;
      }
      const waits = error instanceof Waits ? error : error instanceof Refused ? this.waitsInstead(row, error) : null;
      if (waits) {
        const { details, delay, reason } = waits;
        await this.repository.settle(row, {
          status: 'waiting',
          reason,
          details,
          sketch: row.sketch,
          attempts: 0,
          nextAttemptAt: new Date(Date.now() + delay),
          ...(reason === 'building' ? {} : { bookId: null, fileId: null }),
        });
        this.logger.log(
          `[story_guide_import.check] [end] ${context} status=waiting reason=${reason ?? 'none'} tried=${details.tried?.length ?? 0} durationMs=${Date.now() - started} - guide file waits for its book`,
        );
        return;
      }
      if (error instanceof Refused) {
        const { reason, details, keepFile } = error;
        await this.repository.settle(row, { status: 'refused', reason, details, attempts: 0, ...(keepFile ? {} : { file: null }) });
        this.logger.log(
          `[story_guide_import.check] [end] ${context} status=refused reason=${reason} located=${details.fit?.located.toFixed(3) ?? 'none'} durationMs=${Date.now() - started} - guide file cannot be used`,
        );
        return;
      }
      const lastError = message(error).slice(0, 200);
      // A row written to while the database was away is claimed still, and comes up again by itself.
      if (row.attempts >= ATTEMPTS_MAX) await this.repository.settle(row, { status: 'refused', reason: 'failed', lastError, attempts: 0 });
      else await this.repository.settle(row, { nextAttemptAt: new Date(Date.now() + (RETRY_DELAYS[row.attempts - 1] ?? CHECK_EVERY)), lastError });
      this.failed('check', `${context} attempts=${row.attempts} durationMs=${Date.now() - started}`, error);
    }
  }

  /** A guide for any book goes back to waiting when the one that was picked or found for it does not take it. */
  private waitsInstead(row: StoryGuideImportRow, { reason, details }: Refused): Waits | null {
    if (!row.anyBook || row.bookId === null) return null;
    const { tried } = row.details;
    if (reason === 'building') return new Waits({ ...details, tried }, AFTER_A_BUILD, reason);
    return THIS_BOOK_ONLY.has(reason) ? new Waits({ tried, picked: row.bookId }, DAY, reason) : null;
  }

  /** Told at the end of the work, so that a scan that brings many books is one message. */
  private noteArrival({ userId, status, createdAt }: StoryGuideImportInfo, bookId: number): void {
    this.arrived.push({ userId, bookId, status: status as StoryGuideImportStatus, since: createdAt });
  }

  private async run(row: StoryGuideImportRow): Promise<void> {
    const guide = await this.read(row);
    row.sketch ??= guide.sketch;
    const user = await this.users.findByIdWithPermissions(row.userId);
    if (!user || !mayRun(user, this.feature)) {
      if (row.anyBook) throw new Waits(row.details);
      throw new Refused('no-access');
    }
    if (row.bookId === null && !row.anyBook) throw new Refused('no-access');
    const { place, fitted } = row.bookId === null ? await this.search(row, guide, user) : await this.inBook(row, row.bookId, guide, user);
    const bookId = place.asked.bookId;
    const { textKey, sections } = fitted.answer;

    const { checked, body: whole, safe, fit } = fitted.placed;
    const body = safe ?? whole;
    if (checked && checked.early >= EARLY_LINES_MIN && checked.early > checked.lines * EARLY_SHARE_MAX)
      throw new Refused('spoilers', { detail: String(checked.early) });
    if (body.entities.length === 0) throw new Refused('no-match');

    const payload = importedGuide(guide, body, { textKey, sections });
    const fixes = importedFixes(
      guide.fixes,
      fitted.placed.anchors,
      sections.map((section) => section.s),
      { at: new Date(), userId: user.id },
    );
    const current = await this.current(textKey);
    const same = (other: typeof body) => isDeepStrictEqual(guideBody(current!.body), other);
    if (current && (same(whole) || same(body))) return await this.keepAsIs(row, textKey, fixes, user);

    const accepted = row.details.accepted;
    const wanted = accepted ? accepted.tag === (current?.sha256 ?? null) : !current && fit.verdict === 'accept';
    const facts = guideFacts(body, { builtAt: payload.builtAt, models: guide.guide.models, fixes: fixes.length });
    const importFit: StoryGuideImportFit = {
      located: fit.located,
      gap: fit.reason === 'gap',
      missing: missingChapters(fit, guide.sections) ?? [],
      chapters: chaptersHere(fit, guide.sections),
    };
    const details: StoryGuideImportDetails = { guide: facts, fit: importFit };
    if (wanted) {
      const result = await this.swaps.attach({
        textKey,
        payload,
        origin: {
          kind: 'import',
          importId: row.id,
          importedAt: new Date().toISOString(),
          located: fit.located,
          builtAt: builtAtOf(guide.guide.builtOn),
          models: guide.guide.models,
        },
        fixes,
        expected: current?.sha256 ?? null,
        userId: user.id,
        settle: (tx, fixesAdded) =>
          this.repository.settle(
            row,
            { status: 'attached', reason: null, textKey, details: { ...details, fixesAdded }, file: null, attempts: 0 },
            tx,
          ),
      });
      if (result === 'building') throw new Refused('building', details, true);
      if (result === 'changed') throw new Moved();
      if (result === 'attached') await this.record(row, user, place, facts, current !== null);
      return;
    }
    if (await this.jobs.isUnfinished(STORY_GUIDE_FEATURE, textKey)) throw new Refused('building', details, true);
    if (current) {
      const reached = sectionReached(await this.repository.percentRead(user.id, bookId), sections);
      const { fixesStaying, located } = await this.inUse(textKey, fixes);
      details.compare = {
        current: { ...current.facts, fixes: fixesStaying },
        currentLocated: located,
        tag: current.sha256,
        people: comparePeople(current.shown, body, reached),
      };
    }
    await this.repository.settle(row, {
      status: 'choose',
      reason: null,
      textKey,
      details: { ...details, ...(accepted ? { moved: true } : {}) },
      attempts: 0,
    });
  }

  private async read(row: StoryGuideImportRow): Promise<GuideFile> {
    if (!row.file) throw new Refused('damaged');
    try {
      return await readGuideFile(row.file);
    } catch (error) {
      if (error instanceof GuideFileError) throw new Refused(error.reason, error.detail === null ? {} : { detail: error.detail });
      throw error;
    }
  }

  private async place(bookId: number, fileId: number | null, user: RequestUser): Promise<StoryGuidePlace> {
    let place: StoryGuidePlace | null;
    try {
      place = await this.guides.place(bookId, fileId ?? undefined, user);
    } catch (error) {
      if (error instanceof HttpException) throw new Refused('no-access');
      throw error;
    }
    if (!place) throw new Refused('unreadable');
    return place;
  }

  /** The book the import is for. One that does not take it is refused, with the book here that would. */
  private async inBook(row: StoryGuideImportRow, bookId: number, guide: GuideFile, user: RequestUser): Promise<FoundBook> {
    const place = await this.place(bookId, row.fileId, user);
    const files = filesOf(place);
    const fitted = await this.fit(guide, files);
    if (!Array.isArray(fitted)) return { place, fitted };
    const best = fitted.sort((a, b) => b.located - a.located)[0];
    const fit: StoryGuideImportFit = { located: best.located, gap: false, missing: [] };
    if (best.reason === 'box-set') throw new Refused('box-set', { fit }, true);
    const suggestion = row.anyBook ? undefined : await this.findElsewhere(guide, user, new Set(files.map(({ id }) => id)));
    throw new Refused('no-match', { fit, ...(suggestion ? { suggestion } : {}) }, true);
  }

  /** Whichever book it fits best, of those the account can open. Files it is not for are remembered, so waiting costs no reading. */
  private async search(row: StoryGuideImportRow, guide: GuideFile, user: RequestUser): Promise<FoundBook> {
    const tried = new Set(row.details.tried);
    let best: FoundBook | null = null;
    let reads = 0;
    let left = false;
    if (!this.finder.lookedUp(guide.book, user))
      await this.finder.lookAhead([guide.book, ...(await this.repository.comingNames(user.id, NAMES_AHEAD))], user);
    for (const candidate of await this.finder.find(guide, user)) {
      const place = await this.place(candidate.bookId, candidate.file?.id ?? null, user).catch(passOver);
      const files = place ? filesOf(place).filter((file) => !tried.has(versionOf(file))) : [];
      if (!place || files.length === 0) continue;
      if (reads + files.length > READS_A_TRY) {
        left = true;
        break;
      }
      reads += files.length;
      const fitted = await this.fit(guide, files).catch(passOver);
      if (!fitted) continue;
      if (Array.isArray(fitted)) {
        for (const file of files) tried.add(versionOf(file));
        continue;
      }
      if (!best || fitted.placed.fit.located > best.fitted.placed.fit.located) best = { place, fitted };
      if (fitted.placed.fit.verdict === 'accept') break;
    }
    if (!best) throw new Waits({ tried: [...tried].slice(-TRIED_MAX) }, left ? MORE_TO_READ : DAY);
    const { bookId, id: fileId } = best.place.asked;
    if (!(await this.repository.bind(row, bookId, fileId))) throw new AlreadySettled();
    Object.assign(row, { bookId, fileId });
    return best;
  }

  /** The guide in the first of these files that takes it, or how far each of them is from that. */
  private async fit(guide: GuideFile, files: readonly StoryTextFile[]): Promise<FittedGuide | PlacedGuide['fit'][]> {
    const refusals: PlacedGuide['fit'][] = [];
    for (const file of files) {
      const answer = await this.readFile(file, guide);
      if (isPlaced(answer.guide)) {
        // The book's page finds a guide by the key its file has in the table.
        let text = await this.texts.current(file);
        // Stored when the file could not be read, which it can be now.
        if (text?.textKey !== answer.textKey) text = await this.texts.compute(file.id);
        if (text?.textKey !== answer.textKey) throw new Error(`file ${file.id} changed while it was read`);
        return { file, answer, placed: answer.guide };
      }
      refusals.push(answer.guide!.fit);
    }
    return refusals;
  }

  private async readFile(file: StoryTextFile, guide: GuideFile): Promise<StoryPrintAnswer> {
    try {
      return await this.reader(file.absolutePath, { guide: { source: guide.source, body: guide.guide.body } });
    } catch (error) {
      if (!(error instanceof BookTextError)) throw error;
      this.logger.warn(
        `[story_guide_import.read] [fail] bookId=${file.bookId} fileId=${file.id} errorClass=${error.name} error="${sanitizeLogValue(error.message).slice(0, 200)}" - a book could not be read to compare it with a guide`,
      );
      throw new Refused('unreadable', {}, true);
    }
  }

  /** A book here that the guide does fit. One that cannot be read is passed over: this is only a hint. */
  private async findElsewhere(guide: GuideFile, user: RequestUser, tried: Set<number>): Promise<StoryGuideImportDetails['suggestion']> {
    let reads = 0;
    for (const candidate of await this.finder.find(guide, user)) {
      const file = candidate.file ?? (await this.guides.place(candidate.bookId, undefined, user).catch(() => null))?.asked;
      if (!file || tried.has(file.id)) continue;
      if (++reads > READS_ELSEWHERE || this.stopped) return undefined;
      tried.add(file.id);
      const answer = await this.reader(file.absolutePath, { sources: [guide.source] }).catch(() => null);
      if (answer && answer.fits[0].verdict !== 'refuse') return { bookId: candidate.bookId, fileId: file.id };
    }
    return undefined;
  }

  /** The guide a text has: as it is stored, and as its readers see it. */
  private async current(
    textKey: string,
  ): Promise<{ sha256: string; body: StoryGuidePayloadV1; shown: StoryGuidePayloadV1; facts: StoryGuideFacts } | null> {
    const read = await this.jobs.readArtifact(STORY_GUIDE_FEATURE, textKey, [1]);
    if (read.kind !== 'found') return null;
    const body = read.body as StoryGuidePayloadV1;
    const state = await this.fixes.state(textKey);
    const shown = await this.fixes.apply(textKey, body, read.sha256, state);
    const facts = guideFacts(guideBody(body), { builtAt: body.builtAt, models: body.models, fixes: state.live });
    return { sha256: read.sha256, body, shown, facts };
  }

  /** What a comparison adds about the guide in use: how well it fits, and which of its fixes outlast it. */
  private async inUse(textKey: string, brought: readonly StoryGuideFixCopy[]): Promise<{ fixesStaying: number; located: number }> {
    const [artifact, live] = await Promise.all([this.jobs.artifactInfo(STORY_GUIDE_FEATURE, textKey), this.fixRows.listLive(textKey)]);
    const ids = new Set(brought.map((fix) => fix.id));
    const leaving = new Set(importOriginOf(artifact)?.fixIds.filter((id) => !ids.has(id)));
    const { located } = artifact?.origin ?? {};
    return { fixesStaying: live.filter((fix) => !leaving.has(fix.id)).length, located: typeof located === 'number' ? located : 1 };
  }

  /** The book has this very guide. Only fixes it never had are new. */
  private async keepAsIs(row: StoryGuideImportRow, textKey: string, fixes: readonly StoryGuideFixCopy[], user: RequestUser): Promise<void> {
    const added = await this.repository.transaction(async (tx) => {
      const ids = await this.fixRows.addNew(tx, textKey, fixes, STORY_GUIDE_FIXES_PER_TEXT_MAX);
      const settled = await this.repository.settle(
        row,
        { status: 'unchanged', reason: null, textKey, details: { fixesAdded: ids.length }, file: null, attempts: 0 },
        tx,
      );
      if (!settled) throw new AlreadySettled();
      return ids.length;
    });
    if (added > 0) await this.fixCopies.spread(textKey);
    this.logger.log(
      `[story_guide_import.fixes] [end] importId=${row.id} userId=${user.id} textKey=${textKey} added=${added} - guide is there already`,
    );
  }

  /** Best effort: the guide is there already. */
  private async record(
    row: StoryGuideImportRow,
    user: RequestUser,
    place: StoryGuidePlace,
    { builtAt, models }: StoryGuideFacts,
    replaced: boolean,
  ): Promise<void> {
    const { fileName, fileSha256 } = row;
    await this.audit
      .record({
        userId: user.id,
        actorUsername: user.username,
        action: AuditAction.StoryGuideImport,
        resource: AuditResource.Book,
        resourceId: place.asked.bookId,
        description: `Imported a story guide for book #${place.asked.bookId}`,
        meta: { fileId: place.lead.id, fileName, fileSha256, builtAt, models, replaced },
      })
      .catch((error: unknown) => this.failed('audit', `importId=${row.id}`, error));
  }

  private failed(step: string, context: string, error: unknown): void {
    this.logger.warn(
      `[story_guide_import.${step}] [fail] ${context}${context ? ' ' : ''}errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(message(error)).slice(0, 200)}" - step failed`,
    );
  }
}

/** The file whose guide the book uses, then the very one that was asked for. */
function filesOf({ lead, asked }: StoryGuidePlace): StoryTextFile[] {
  return lead.id === asked.id ? [lead] : [lead, asked];
}

/** A book that cannot be looked at now is passed over in a search. */
function passOver(error: unknown): null {
  if (error instanceof Refused) return null;
  throw error;
}

function message(error: unknown): string {
  return queryFailureReason(error) ?? (error instanceof Error ? error.message : String(error));
}
