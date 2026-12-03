import { stat } from 'fs/promises';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { STORY_GUIDE_FEATURE, type StoryGuidePayloadV1 } from '@bookorbit/types';

import { BookChangesService } from '../../../common/book-changes/book-changes.service';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { BookFileTextRow, NewStoryGuidePrintRow } from '../../../db/schema';
import { AI_JOB_CHANGED, AiJobChanges, type AiJobChange } from '../../ai-jobs/ai-job-changes.service';
import { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import { PRINT_VERSION } from '../print/print-rules';
import { readStoryPrint, type StoryPrintAnswer, type StoryPrintRequest } from '../print/story-print-reader';
import { missingChapters, type StoryFit } from '../print/story-print';
import { guideAnchors } from '../print/spots';
import { StoryTextService } from '../story-text.service';
import { isStoryTextFormat, type StoryTextFile } from '../story-text.types';
import { carriedGuide, packPlaces } from './carried-guide';
import { StoryGuideCopiesRepository, type CarryWork, type CarryWorkSource, type MatchVerdict } from './story-guide-copies.repository';
import { StoryGuideFixCopies } from './story-guide-fix-copies.service';

export const STORY_PRINT_READER = Symbol('STORY_PRINT_READER');
export type StoryPrintReader = (absolutePath: string, request: StoryPrintRequest) => Promise<StoryPrintAnswer>;
/** Told the books whose guide came from another copy just now, or came anew. */
export type StoryGuideCarriedListener = (bookIds: readonly number[]) => void;

/** A print just made, and why it could not be kept when that failed. */
interface MadePrint {
  print: NewStoryGuidePrintRow;
  unsaved: { error: unknown } | null;
}

/** Where a copy of a guide came from, as its artifact keeps it. */
export interface StoryGuideCopyOrigin {
  kind: 'copy';
  /** The guide it was made from, so a newer one is seen. */
  sourceSha256: string;
  /** How much of the source's text is in this copy. */
  located: number;
  /** The source's own facts, for when it cannot be asked any more. */
  builtAt: string;
  models: StoryGuidePayloadV1['models'];
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** After the text keys' own start, so neither competes with startup. */
const START_DELAY = 2 * MINUTE;
const CHECK_EVERY = 60 * MINUTE;
/** Changes heard within this time are looked at together. */
const WAKE_DELAY = 1_000;
/** Unread files of one book read in one go. */
const FILES_READ_AT_ONCE = 20;
/** Files of one text tried before giving up for now. */
const FILES_TRIED = 3;
/** How long a new pair holds back a build, so nobody pays for a guide that is about to arrive. */
const COMPARING_MS = 2 * MINUTE;
/** A text asked about again within this time is not looked up again. */
const NOTICED_MS = 10 * MINUTE;
const NOTICED_MAX = 2_000;

/** 5 minutes, then half an hour, 3 hours, 18 hours, and once a day. */
function backoff(attempts: number): number {
  return Math.min(DAY, 5 * MINUTE * 6 ** Math.max(0, attempts - 1));
}

function isGuide(body: unknown): body is StoryGuidePayloadV1 {
  if (!body || typeof body !== 'object') return false;
  const { sections, entities, ties } = body as Record<string, unknown>;
  return Array.isArray(sections) && Array.isArray(entities) && Array.isArray(ties);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Carries a guide to the other copies of its book: other formats, other editions, a better release
 * that replaced the file. Everything it needs to do is read from the tables, one book at a time, so
 * it can stop anywhere. It never writes over a guide that was built or chosen for a text.
 */
@Injectable()
export class StoryGuideCopiesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StoryGuideCopiesService.name);
  private readonly listeners = new Set<StoryGuideCarriedListener>();
  /** Guides whose print could not be made, and when to try again. */
  private readonly failedPrints = new Map<string, { attempts: number; until: number }>();
  private readonly noticed = new Map<string, number>();
  /** Prints under way, so a guide asked for twice at once has its book read once. */
  private readonly printing = new Map<string, Promise<MadePrint>>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly handleJob = (change: AiJobChange): void => {
    if (change.feature === STORY_GUIDE_FEATURE && change.kind === 'state') this.wakeSoon();
  };
  private wakeTimer: NodeJS.Timeout | null = null;
  private working: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private resumed = false;
  private checkedDay = 0;

  constructor(
    private readonly repository: StoryGuideCopiesRepository,
    private readonly fixes: StoryGuideFixCopies,
    private readonly texts: StoryTextService,
    private readonly jobs: AiJobsService,
    private readonly jobChanges: AiJobChanges,
    private readonly bookChanges: BookChangesService,
    @Optional() @Inject(STORY_PRINT_READER) private readonly reader: StoryPrintReader = (path, request) => readStoryPrint(path, request),
  ) {}

  onModuleInit(): void {
    this.texts.onSaved((row) => this.textSaved(row));
    this.jobChanges.on(AI_JOB_CHANGED, this.handleJob);
    if (process.env.NODE_ENV === 'test') return;
    this.later(START_DELAY, () => this.wake());
    const interval = setInterval(() => this.wake(), CHECK_EVERY);
    interval.unref?.();
    this.timers.add(interval);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.jobChanges.off(AI_JOB_CHANGED, this.handleJob);
    for (const timer of this.timers) clearTimeout(timer);
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
  }

  /** Hears of every guide carried to a copy. Returns the unsubscribe. */
  onCarried(listener: StoryGuideCarriedListener): () => void {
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
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
      this.wake();
    }
    while (this.working) await this.working;
  }

  /** A text was asked about and has no guide: looks for one of another copy, at most once in a while for each text. */
  notice(textKey: string): void {
    const now = Date.now();
    if (this.stopped || (this.noticed.get(textKey) ?? 0) > now) return;
    this.noticed.delete(textKey);
    this.noticed.set(textKey, now + NOTICED_MS);
    if (this.noticed.size > NOTICED_MAX) this.noticed.delete(this.noticed.keys().next().value!);
    void this.repository
      .sketchOf(textKey)
      .then((sketch) => this.addGuidesFor(textKey, sketch))
      .then((added) => {
        if (added > 0) this.wakeSoon();
      })
      .catch((error: unknown) => this.failed('notice', `textKey=${textKey}`, error));
  }

  /** Whether a guide of another copy may be about to arrive for this text. */
  async comparing(textKey: string): Promise<boolean> {
    return await this.repository.comparing(textKey, new Date(Date.now() - COMPARING_MS));
  }

  /** These texts lost their guide because somebody deleted it, so no other copy's guide takes its place by itself. */
  async keepAway(textKeys: readonly string[], userId: number): Promise<void> {
    for (const textKey of textKeys) await this.addGuidesFor(textKey, await this.repository.sketchOf(textKey));
    await this.repository.turnDown(textKeys, userId);
  }

  /** Tells the pages of these texts' books that their guide is another one now, or gone. */
  async changed(textKeys: readonly string[]): Promise<void> {
    this.announce(await this.repository.bookIdsOfTexts(textKeys));
  }

  /** Carries what is due for one text now, for somebody who is waiting. */
  async carryNow(textKey: string): Promise<void> {
    const work = await this.repository.claim(textKey);
    if (work) await this.carry(work);
  }

  // The queue

  private wakeSoon(): void {
    if (this.stopped || this.wakeTimer) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      this.wake();
    }, WAKE_DELAY);
    this.wakeTimer.unref?.();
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
        while (!this.stopped && ((await this.makePrint()) || (await this.lookAround()) || (await this.carryNext())));
      } catch (error) {
        // What was due stays due; the hourly check comes back to it.
        this.failed('work', '', error);
      }
    }
  }

  private async daily(): Promise<void> {
    const day = Math.floor(Date.now() / DAY);
    if (day === this.checkedDay) return;
    this.checkedDay = day;
    const removed = await this.repository.sweep();
    if (removed > 0) this.logger.log(`[story_guide_copies.sweep] [end] removed=${removed} - prints and pairs of guides that are gone removed`);
    for (const { sourceKey, textKey } of await this.repository.copiesWithFixes()) {
      if (this.stopped) return;
      await this.fixes.sync(sourceKey, textKey);
    }
  }

  // Prints

  private async makePrint(): Promise<boolean> {
    const now = Date.now();
    const waiting = [...this.failedPrints].filter(([, failure]) => failure.until > now).map(([key]) => key);
    const [guide] = await this.repository.guidesWithoutPrint(waiting, 1);
    if (!guide) return false;
    const started = Date.now();
    try {
      await this.printGuide(guide.textKey);
      this.failedPrints.delete(guide.textKey);
      this.logger.debug(`[story_guide_copies.print] [end] textKey=${guide.textKey} durationMs=${Date.now() - started} - print made`);
    } catch (error) {
      const attempts = (this.failedPrints.get(guide.textKey)?.attempts ?? 0) + 1;
      this.failedPrints.set(guide.textKey, { attempts, until: Date.now() + backoff(attempts) });
      this.failed('print', `textKey=${guide.textKey} attempts=${attempts} durationMs=${Date.now() - started}`, error);
    }
    return true;
  }

  /**
   * A guide with its print, as a file takes both. The stored print is used when it is of this very
   * guide, and else made now and kept. Null when there is no guide; throws when its text cannot be read.
   */
  async guideWithPrint(textKey: string): Promise<{ guide: StoryGuidePayloadV1; print: NewStoryGuidePrintRow } | null> {
    const read = await this.jobs.readArtifact(STORY_GUIDE_FEATURE, textKey, [1]);
    if (read.kind !== 'found' || !isGuide(read.body)) return null;
    const stored = await this.repository.findPrint(textKey);
    if (stored?.artifactSha256 === read.sha256 && stored.version === PRINT_VERSION) return { guide: read.body, print: stored };
    const { print, unsaved } = await this.printOnce(textKey, read.body, read.sha256);
    if (unsaved) this.failed('keep', `textKey=${textKey}`, unsaved.error);
    // Its other copies are looked for now, not only at the next hourly check.
    else this.wakeSoon();
    return { guide: read.body, print };
  }

  private async printGuide(textKey: string): Promise<void> {
    const read = await this.jobs.readArtifact(STORY_GUIDE_FEATURE, textKey, [1]);
    if (read.kind !== 'found' || !isGuide(read.body)) throw new Error('the guide cannot be read');
    const { unsaved } = await this.printOnce(textKey, read.body, read.sha256);
    if (unsaved) throw unsaved.error;
  }

  private printOnce(textKey: string, guide: StoryGuidePayloadV1, sha256: string): Promise<MadePrint> {
    const id = `${textKey}:${sha256}`;
    let made = this.printing.get(id);
    if (!made) {
      made = this.makePrintOf(textKey, guide, sha256)
        .then((print) => this.keep(print))
        .finally(() => this.printing.delete(id));
      this.printing.set(id, made);
    }
    return made;
  }

  /**
   * Other copies are looked for from every stored print, so a copy's is not kept, nor is that of a
   * guide deleted or replaced while its book was read.
   */
  private async keep(print: NewStoryGuidePrintRow): Promise<MadePrint> {
    try {
      const info = await this.jobs.artifactInfo(STORY_GUIDE_FEATURE, print.textKey);
      if (info?.sha256 === print.artifactSha256 && info.copyOf === null) await this.repository.savePrint(print);
      return { print, unsaved: null };
    } catch (error) {
      return { print, unsaved: { error } };
    }
  }

  private async makePrintOf(textKey: string, guide: StoryGuidePayloadV1, sha256: string): Promise<NewStoryGuidePrintRow> {
    const { file, answer } = await this.readText(textKey, { print: { anchors: guideAnchors(guide) } });
    const print = answer.print!;
    return {
      textKey,
      version: PRINT_VERSION,
      artifactSha256: sha256,
      language: answer.language,
      words: answer.words,
      letters: print.letters,
      sketch: print.sketch,
      landmarks: Buffer.from(print.landmarks),
      spots: Buffer.from(print.spots),
      sections: print.sections,
      hints: await this.repository.hints(file.bookId),
    };
  }

  /** Reads the first file that still holds the text. A file that holds another one now is read again for its key. */
  private async readText(textKey: string, request: StoryPrintRequest): Promise<{ file: StoryTextFile; answer: StoryPrintAnswer }> {
    let failure: unknown = new Error('no file holds the text');
    for (const file of (await this.repository.filesOfText(textKey)).slice(0, FILES_TRIED)) {
      try {
        const answer = await this.reader(file.absolutePath, request);
        if (answer.textKey === textKey) return { file, answer };
        this.texts.enqueue(file.id);
        failure = new Error(`file ${file.id} holds another text now`);
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  // Pairs

  private async lookAround(): Promise<boolean> {
    const [print] = await this.repository.printsToLookAround(new Date(Date.now() - DAY), 1);
    if (!print) return false;
    const keys = new Set(await this.repository.textsLike(print.textKey, print.sketch));
    let read = 0;
    for (const file of await this.repository.filesBeside(print.textKey)) {
      if (file.textKey) keys.add(file.textKey);
      if (file.read || read >= FILES_READ_AT_ONCE || !isStoryTextFormat(file.format) || this.stopped) continue;
      // A drive that is away must not mark its books unreadable.
      if (!(await stat(file.absolutePath).catch(() => null))?.isFile()) continue;
      read++;
      const row = await this.texts.compute(file.id);
      if (row?.textKey) keys.add(row.textKey);
    }
    await this.repository.addPairs([...keys].map((textKey) => ({ textKey, sourceKey: print.textKey })));
    await this.repository.lookedAround(print.textKey);
    return true;
  }

  /** Before a saved text is announced, so its page already finds the pairs that hold back a build. */
  private async textSaved(row: BookFileTextRow): Promise<void> {
    if (row.outcome !== 'ready' || !row.textKey) return;
    await this.repository.resetAttempts(row.textKey);
    if ((await this.addGuidesFor(row.textKey, row.sketch)) > 0) this.wakeSoon();
  }

  private async addGuidesFor(textKey: string, sketch: readonly number[] | null): Promise<number> {
    const sources = await this.repository.guidesFor(textKey, sketch);
    return await this.repository.addPairs(sources.map((sourceKey) => ({ textKey, sourceKey })));
  }

  // Carrying

  private async carryNext(): Promise<boolean> {
    const work = await this.repository.claim();
    if (!work) return false;
    await this.carry(work);
    return true;
  }

  private async carry(work: CarryWork): Promise<void> {
    const started = Date.now();
    const keys = work.sources.map((source) => source.sourceKey);
    const attempts = Math.max(...work.sources.map((source) => source.attempts));
    try {
      const { file, answer } = await this.readText(work.textKey, {
        sources: work.sources.map(({ letters, landmarks, spots }) => ({ letters, landmarks, spots })),
      });
      const fits = work.sources.map((source, index) => ({ source, fit: answer.fits[index] }));
      const chosen = await this.choose(work.textKey, file, fits);
      for (const { source, fit } of fits) {
        const verdict: MatchVerdict = {
          verdict: fit.verdict,
          reason: fit.reason,
          located: fit.located,
          covers: fit.covers,
          missing: missingChapters(fit, source.sections),
        };
        await this.repository.saveVerdict(work.textKey, source.sourceKey, verdict, source !== chosen?.source);
        this.logger.log(
          `[story_guide_copies.compare] [end] textKey=${work.textKey} sourceKey=${source.sourceKey} fileId=${file.id} verdict=${fit.verdict} reason=${fit.reason ?? 'none'} located=${fit.located.toFixed(3)} covers=${fit.covers.toFixed(2)} gap=${fit.gap} durationMs=${Date.now() - started} - guide compared with a copy`,
        );
      }
      if (chosen) await this.write(work.textKey, chosen.source, chosen.fit, answer);
    } catch (error) {
      await this.repository.postpone(work.textKey, keys, new Date(Date.now() + backoff(attempts)), message(error));
      this.failed('carry', `textKey=${work.textKey} attempts=${attempts} durationMs=${Date.now() - started}`, error);
    }
  }

  /** The guide to carry: the one the copy follows already, else the best fit, then one from the same book. */
  private async choose(textKey: string, file: StoryTextFile, fits: readonly { source: CarryWorkSource; fit: StoryFit }[]) {
    const current = await this.jobs.artifactInfo(STORY_GUIDE_FEATURE, textKey);
    if (current && current.copyOf === null) return null;
    const usable = fits.filter(
      ({ source, fit }) =>
        fit.anchors &&
        source.choice !== 'skip' &&
        (fit.verdict === 'accept' || source.choice === 'use') &&
        (!current || current.copyOf === source.sourceKey),
    );
    if (usable.length <= 1) return usable[0] ?? null;
    const ranked = await Promise.all(
      usable.map(async (item) => ({
        item,
        beside: (await this.repository.bookIdsOfTexts([item.source.sourceKey])).includes(file.bookId),
      })),
    );
    ranked.sort((a, b) => b.item.fit.located - a.item.fit.located || Number(b.beside) - Number(a.beside));
    return ranked[0].item;
  }

  private async write(textKey: string, source: CarryWorkSource, fit: StoryFit, answer: StoryPrintAnswer): Promise<void> {
    const [current, info, read] = await Promise.all([
      this.jobs.artifactInfo(STORY_GUIDE_FEATURE, textKey),
      this.jobs.artifactInfo(STORY_GUIDE_FEATURE, source.sourceKey),
      this.jobs.readArtifact(STORY_GUIDE_FEATURE, source.sourceKey, [1]),
    ]);
    if (!info || read.kind !== 'found' || read.sha256 !== source.sha256 || !isGuide(read.body))
      throw new Error('the guide changed while it was carried');
    if (current && current.copyOf !== source.sourceKey) throw new Error('the copy has another guide now');
    const { payload, losses, places } = carriedGuide(read.body, fit.anchors!, { textKey, sections: answer.sections });
    if (payload.entities.length === 0 && read.body.entities.length > 0) throw new Error('nothing of the guide has a place in the copy');
    const origin: StoryGuideCopyOrigin = {
      kind: 'copy',
      sourceSha256: source.sha256,
      located: fit.located,
      builtAt: typeof info.origin?.builtAt === 'string' ? info.origin.builtAt : info.builtAt.toISOString(),
      models: read.body.models,
    };
    const { result } = await this.jobs.replaceArtifact({
      feature: STORY_GUIDE_FEATURE,
      subjectKey: textKey,
      artifact: { format: 1, pipeline: info.pipeline, coverage: info.coverage, output: payload, copyOf: source.sourceKey, origin: { ...origin } },
      expected: current?.sha256 ?? null,
      within: (tx) => this.repository.markCarried(tx, textKey, source.sourceKey, source.sha256, packPlaces(places)),
    });
    if (result !== 'replaced') throw new Error(result === 'changed' ? 'the copy got another guide meanwhile' : 'a guide is being built for the copy');
    await this.fixes.sync(source.sourceKey, textKey, current === null);
    const bookIds = await this.repository.bookIdsOfTexts([textKey]);
    this.logger.log(
      `[story_guide_copies.carry] [end] textKey=${textKey} sourceKey=${source.sourceKey} exact=${fit.placed.exact + fit.placed.own} late=${fit.placed.late} lost=${fit.placed.lost} entries=${losses.entries} lines=${losses.lines} books=${bookIds.length} - guide carried to a copy`,
    );
    this.announce(bookIds);
  }

  private announce(bookIds: readonly number[]): void {
    if (bookIds.length === 0) return;
    this.bookChanges.notify({ bookIds });
    for (const listener of this.listeners) {
      try {
        listener(bookIds);
      } catch (error) {
        this.failed('notify', `books=${bookIds.length}`, error);
      }
    }
  }

  private failed(step: string, context: string, error: unknown): void {
    this.logger.warn(
      `[story_guide_copies.${step}] [fail] ${context}${context ? ' ' : ''}errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(message(error)).slice(0, 200)}" - step failed`,
    );
  }
}
