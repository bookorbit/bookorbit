import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import {
  applyIssueNaming,
  ISSUE_SHAPE_ANSWERS,
  type IssueNameAnswer,
  type IssueNameFields,
  type IssueNameReading,
  type IssueNameShape,
  type IssueNaming,
  type IssueShapeDecision,
  type RegexMetadataConfig,
  type RegexMetadataFields,
  resolveRegexMetadataConfig,
  settleIssueShapes,
} from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { normalizeMetadataTextKey } from '../../../common/utils/metadata-text-normalize.utils';
import { issueDateColumns } from '../../../common/utils/published-date-precision.utils';
import type { MagazineNaming } from '../../../db/schema';
import { MetadataScoreService } from '../../metadata-score/metadata-score.service';
import { RegexMetadataService } from '../regex/regex-metadata.service';
import { IssueNamingRepository, type IssueWrite, type StoredIssueName } from './issue-naming.repository';

const PAGE_SIZE = 1_000;
/** A scan reads a magazine's files one after another; the pass over all of them waits until it pauses. */
const QUIET_MS = 5_000;
const MAX_WAIT_MS = 120_000;

export type SettleResult = { decisions: IssueShapeDecision[]; changedBookIds: number[] };

type TwoWayIssue = { stored: StoredIssueName; reading: IssueNameReading };

/**
 * Reads the names of magazine issues. One name can often be read two ways ("07-1928": July, or number
 * 7), and the magazine's other names decide which. A file is therefore read when it is scanned, with
 * what is known by then, and the magazine's names are read together once the scan pauses.
 */
@Injectable()
export class IssueNamingService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(IssueNamingService.name);
  private readonly dirty = new Set<number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirtySince = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private stopping = false;

  constructor(
    private readonly repository: IssueNamingRepository,
    private readonly regexMetadata: RegexMetadataService,
    private readonly scoreService: MetadataScoreService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const seriesIds = await this.repository.findPendingMagazineIds();
      if (seriesIds.length === 0) return;
      for (const seriesId of seriesIds) this.dirty.add(seriesId);
      this.schedule();
    } catch (error) {
      this.logFailure('magazine.settle_names', error, 'unfinished magazines were not picked up');
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.queue.catch(() => undefined);
  }

  /** The reading a path rule made, with the name the magazine goes by now and what is known about its names. */
  async read(fields: RegexMetadataFields): Promise<RegexMetadataFields> {
    const key = normalizeMetadataTextKey(fields.seriesName);
    if (!fields.issue || !key) return fields;
    const magazine = await this.repository.findMagazine(key);
    if (!magazine) return fields;
    return { ...fields, seriesName: magazine.name, issue: applyKnownNaming(fields.issue, magazine.naming) };
  }

  /** Call once the issue is stored. A name that can be read two ways may settle others, or be settled by them. */
  async noteStored(bookId: number, reading: IssueNameReading): Promise<void> {
    if (!reading.twoWay || this.stopping) return;
    const seriesId = await this.repository.findMagazineIdOfBook(bookId);
    if (seriesId === null) return;
    if (!this.dirty.has(seriesId)) {
      this.dirty.add(seriesId);
      await this.repository.updateNaming(seriesId, { pending: true });
    }
    this.schedule();
  }

  /**
   * Stores what a person said and reads every name by it. An answer is about the magazine and not about
   * one library's files, so it dates the issues of all of them; the result names those in `libraryIds`.
   */
  async answer(seriesId: number, answers: IssueNaming, libraryIds: readonly number[]): Promise<SettleResult> {
    const { decisions, changed } = await this.enqueue(async () => {
      const magazine = await this.repository.findMagazineById(seriesId);
      if (!magazine) return { decisions: [], changed: [] };
      const naming: MagazineNaming = { ...magazine.naming, answers: { ...magazine.naming.answers, ...answers } };
      await this.repository.updateNaming(seriesId, { answers: naming.answers });
      return this.settle(seriesId, naming, answers);
    });
    const own = new Set(libraryIds);
    const idsWhere = (isOwn: boolean) => changed.filter((issue) => own.has(issue.libraryId) === isOwn).map((issue) => issue.bookId);
    const others = idsWhere(false);
    if (others.length > 0) await this.scoreService.calculateAndSaveMany(others);
    return { decisions, changedBookIds: idsWhere(true) };
  }

  /**
   * Reads stored issues again from their paths. An issue in a library without a magazine rule is read
   * as one of `magazineName` when `fallback` is set, and left out otherwise.
   */
  async readNames(
    stored: readonly StoredIssueName[],
    options: { fallback?: { magazineName: string }; rules?: Map<number, RegexMetadataConfig | null> } = {},
  ): Promise<Map<number, IssueNameReading>> {
    const readings = new Map<number, IssueNameReading>();
    const rules = options.rules ?? new Map<number, RegexMetadataConfig | null>();
    const unknown = [...new Set(stored.map((row) => row.libraryId))].filter((id) => !rules.has(id));
    for (const [id, config] of await this.repository.findRules(unknown)) rules.set(id, resolveRegexMetadataConfig(config));
    for (const row of stored) {
      if (!row.relPath) continue;
      const config = rules.get(row.libraryId);
      const reading =
        (config ? await this.regexMetadata.readIssue(config, row.relPath) : null) ??
        (options.fallback ? this.regexMetadata.readIssueName(row.relPath, options.fallback.magazineName) : null);
      if (reading) readings.set(row.bookId, reading);
    }
    return readings;
  }

  /** {@link readNames} for issues of one magazine, with everything it has settled about its names applied. */
  async readStoredNames(seriesId: number, stored: readonly StoredIssueName[], magazineName: string): Promise<Map<number, IssueNameReading>> {
    if (stored.length === 0) return new Map();
    const [magazine, readings] = await Promise.all([
      this.repository.findMagazineById(seriesId),
      this.readNames(stored, { fallback: { magazineName } }),
    ]);
    for (const [bookId, reading] of readings) readings.set(bookId, applyKnownNaming(reading, magazine?.naming ?? {}));
    return readings;
  }

  private schedule(): void {
    if (this.stopping || this.dirty.size === 0) return;
    const now = Date.now();
    if (!this.timer) this.dirtySince = now;
    clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(QUIET_MS, this.dirtySince + MAX_WAIT_MS - now));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.settleDirty();
    }, wait);
    this.timer.unref();
  }

  private async settleDirty(): Promise<void> {
    const seriesIds = [...this.dirty];
    this.dirty.clear();
    for (const seriesId of seriesIds) {
      if (this.stopping) return;
      const startedAt = Date.now();
      try {
        const { decisions, changed } = await this.enqueue(async () => {
          const magazine = await this.repository.findMagazineById(seriesId);
          return magazine ? this.settle(seriesId, magazine.naming) : { decisions: [], changed: [] };
        });
        if (changed.length > 0) await this.scoreService.calculateAndSaveMany(changed.map((issue) => issue.bookId));
        this.logger.log(
          `[magazine.settle_names] [end] seriesId=${seriesId} durationMs=${Date.now() - startedAt} shapes=${decisions.length} open=${decisions.filter((decision) => !decision.answer).length} changed=${changed.length} - issue names read together`,
        );
      } catch (error) {
        this.logFailure('magazine.settle_names', error, 'issue names could not be read together', seriesId);
      }
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => undefined).then(work);
    this.queue = run;
    return run;
  }

  /**
   * Decides every two-way shape from all names of the magazine and stores what follows. An issue
   * changes only where its date is empty, or is still what an earlier reading of the same name gave:
   * anything else came from a person or the file itself. A shape that turns out open loses the dates its
   * usual meaning gave, so it can be asked about; dates that names had proven stay when a later name
   * contradicts them. An answer a person has just given also takes the issues read the other way.
   */
  private async settle(
    seriesId: number,
    naming: MagazineNaming,
    justAnswered: IssueNaming = {},
  ): Promise<{ decisions: IssueShapeDecision[]; changed: { bookId: number; libraryId: number }[] }> {
    const issues = await this.readTwoWayIssues(seriesId);
    const decisions = settleIssueShapes(
      issues.map((issue) => issue.reading),
      naming.answers,
    );
    const answers = new Map(decisions.map((decision) => [decision.shape, decision.answer]));
    const writes: IssueWrite[] = [];
    for (const { stored, reading } of issues) {
      const twoWay = reading.twoWay!;
      const answer = answers.get(twoWay.shape);
      const known = naming.read?.[twoWay.shape];
      if (!answer && known) continue;
      const readAs = known === undefined ? (usualAnswer(twoWay.shape) ?? answer) : known;
      const otherReading =
        justAnswered[twoWay.shape] && Object.values(twoWay.readings).find((fields) => sameDate(stored, issueDateColumns(fields.date)));
      const before = otherReading || (readAs && twoWay.readings[readAs]);
      const write = issueWrite(stored, before ?? null, applyIssueNaming(reading, decisions));
      if (write) writes.push(write);
    }
    const written = new Set(await this.repository.writeIssues(seriesId, writes));
    const read = { ...naming.read };
    for (const { shape, answer, by } of decisions) {
      if (by === 'usual') delete read[shape];
      else read[shape] = answer ?? read[shape] ?? null;
    }
    await this.repository.updateNaming(seriesId, { read, pending: this.dirty.has(seriesId) });
    const changed = issues.flatMap(({ stored }) => (written.has(stored.bookId) ? [{ bookId: stored.bookId, libraryId: stored.libraryId }] : []));
    return { decisions, changed };
  }

  private async readTwoWayIssues(seriesId: number): Promise<TwoWayIssue[]> {
    const issues: TwoWayIssue[] = [];
    const rules = new Map<number, RegexMetadataConfig | null>();
    let afterBookId = 0;
    for (;;) {
      const page = await this.repository.findIssueNames(seriesId, afterBookId, PAGE_SIZE);
      const readings = await this.readNames(page, { rules });
      for (const stored of page) {
        const reading = readings.get(stored.bookId);
        if (reading?.twoWay) issues.push({ stored, reading });
      }
      if (page.length < PAGE_SIZE) return issues;
      afterBookId = page.at(-1)!.bookId;
      await yieldToEventLoop();
    }
  }

  private logFailure(event: string, error: unknown, message: string, seriesId?: number): void {
    const { name, message: text } = error instanceof Error ? error : new Error(String(error));
    this.logger.warn(
      `[${event}] [fail]${seriesId === undefined ? '' : ` seriesId=${seriesId}`} errorClass=${name} error="${sanitizeLogValue(text)}" - ${message}`,
    );
  }
}

/** What a shape is read as before anything settles it; null when it is left undated. */
function usualAnswer(shape: IssueNameShape): IssueNameAnswer | null {
  return shape === 'YYYY-NN' || shape === 'YYYY-NN-NN' ? ISSUE_SHAPE_ANSWERS[shape][0] : null;
}

export function applyKnownNaming(reading: IssueNameReading, naming: MagazineNaming): IssueNameReading {
  const shape = reading.twoWay?.shape;
  if (!shape) return reading;
  const person = naming.answers?.[shape];
  const answer = person ?? naming.read?.[shape];
  if (answer === undefined) return reading;
  return applyIssueNaming(reading, [{ shape, count: 1, answer, by: person ? 'person' : answer && 'names' }]);
}

/** The change that takes a stored issue from one reading of its name to another, or null when it is not the name's to change. */
export function issueWrite(stored: StoredIssueName, before: IssueNameFields | null, after: IssueNameFields): IssueWrite | null {
  const write: IssueWrite = { bookId: stored.bookId };
  const undated = stored.publishedDate === null && stored.publishedYear === null;
  const date = issueDateColumns(after.date);
  const dateIsFree = undated ? after.date !== null : before !== null && sameDate(stored, issueDateColumns(before.date));
  if (dateIsFree && !sameDate(stored, date) && !stored.lockedFields.includes('publishedYear')) write.date = date;

  const numberLocked = stored.lockedFields.includes('seriesIndex') || stored.lockedFields.includes('seriesName');
  const numberIsFree = stored.number === null ? after.number !== null : before !== null && sameNumber(stored.number, before.number);
  if (dateIsFree && numberIsFree && !numberLocked && !(sameNumber(stored.number, after.number) && sameNumber(stored.numberEnd, after.numberEnd))) {
    write.number = { number: after.number, numberEnd: after.numberEnd };
  }
  return write.date || write.number ? write : null;
}

function sameDate(stored: StoredIssueName, date: ReturnType<typeof issueDateColumns>): boolean {
  return (
    stored.publishedDate === (date.publishedDate ?? null) &&
    stored.publishedYear === (date.publishedYear ?? null) &&
    (stored.publishedDate === null || (stored.publishedDatePrecision ?? 'day') === (date.publishedDatePrecision ?? 'day')) &&
    stored.issueEndDate === (date.issueEndDate ?? null)
  );
}

function sameNumber(left: string | null, right: string | null): boolean {
  return left === right || (left !== null && right !== null && Number(left) === Number(right));
}
