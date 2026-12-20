import { BadRequestException, Injectable, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  isMagazinesRegexMetadata,
  type IssueNameReading,
  REGEX_METADATA_GROUPS,
  REGEX_METADATA_LIMITS,
  SERIES_INDEX_MAX_LENGTH,
  SERIES_INDEX_PATTERN,
  SERIES_UNIT_MARKERS,
  type RegexMetadataConfig,
  type RegexMetadataDiagnosticCode,
  type RegexMetadataPreview,
  type RegexMetadataValidation,
  readIssuePath,
  resolveRegexMetadataConfig,
  type SeriesUnit,
} from '@bookorbit/types';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { seriesUnitsApplyToPath } from '../../../common/utils/series-unit.utils';
import { decideRegexFields } from './merge-regex-metadata';
import { prepareRegexMetadataPath } from './regex-metadata-path';
import type { RegexEngineFields, RegexMetadataTask, RegexMetadataWorkerData, RegexMetadataWorkerMessage } from './regex-metadata-engine';

const INTERACTIVE_QUEUE_LIMIT = 32;
const TASK_CPU_LIMIT_MS = 100;
const TASK_WALL_LIMIT_MS = 2_000;
const TRANSIENT_CODES: ReadonlySet<RegexMetadataDiagnosticCode> = new Set(['timeout', 'busy', 'worker_failed']);

/** Whether the result failed because of the worker pool rather than the rules. */
export function isTransientRegexFailure(code: RegexMetadataDiagnosticCode): boolean {
  return TRANSIENT_CODES.has(code);
}

/** An incoming comic as it is about to be filed: the series and number its name has to agree with. */
export interface IncomingSeriesFile {
  fileName: string;
  seriesName?: string | null;
  seriesIndex?: string | null;
}

export interface IncomingSeriesVolume {
  seriesUnit: SeriesUnit;
  seriesVolumeIndex: string;
}

/** The volume a file was filed under, with the series number it was filed as. */
export interface FiledSeriesVolume extends IncomingSeriesVolume {
  seriesIndex: string;
}

/** An incoming file read as an issue of a magazine. */
export interface IncomingIssue {
  title?: string;
  seriesName: string;
  issue: IssueNameReading;
}

/** An incoming issue under the names a file naming pattern reads. */
export function issuePatternMetadata({ title, seriesName, issue }: IncomingIssue) {
  return {
    ...(title ? { title } : {}),
    seriesName,
    seriesIndex: issue.number,
    seriesUnit: 'issue' as const,
    seriesVolumeIndex: issue.volume,
    seriesMemberships: null,
    ...(issue.date ? { publishedYear: Number(issue.date.date.slice(0, 4)) } : {}),
  };
}

interface Task {
  input: RegexMetadataTask;
  resolve: (result: RegexMetadataPreview) => void;
}

interface Slot {
  worker: Worker;
  ready: boolean;
  task?: Task;
  cpuUsage?: NodeJS.CpuUsage;
  cpuTimer?: ReturnType<typeof setTimeout>;
  wallTimer?: ReturnType<typeof setTimeout>;
  discarding?: boolean;
}

/**
 * Reads the text an `issue` group captured. A path that names no magazine is not an issue, so the
 * rule then counts as unmatched and the file keeps its own metadata. A date, number or title the rule
 * captured on its own is the rule's word and wins over the reading.
 */
export function readIssueGroup(result: RegexMetadataPreview): RegexMetadataPreview {
  const { issuePath, ...metadata } = result.metadata as RegexEngineFields;
  if (issuePath === undefined) return result;
  const reading = readIssuePath(issuePath, { seriesName: metadata.seriesName });
  if (!reading.seriesName) return { ...result, matched: false, ruleIndex: null, groups: {}, metadata: {} };
  if (metadata.publishedDate) {
    reading.date = { date: metadata.publishedDate, precision: 'day', endDate: null };
    reading.twoWay = null;
  }
  if (metadata.seriesIndex) {
    reading.number = metadata.seriesIndex;
    reading.numberEnd = null;
    reading.volume = metadata.seriesVolumeIndex ?? null;
  }
  return { ...result, metadata: { title: metadata.title ?? reading.title, seriesName: reading.seriesName, issue: reading } };
}

function wholePathMatch(inputPath: string): RegexMetadataPreview {
  const metadata: RegexEngineFields = { issuePath: inputPath };
  return { inputPath, matched: true, ruleIndex: 0, groups: { issue: inputPath }, metadata, diagnostics: [] };
}

@Injectable()
export class RegexMetadataService implements OnModuleDestroy {
  private readonly logger = new Logger(RegexMetadataService.name);
  private readonly slots = new Set<Slot>();
  private readonly queue: Task[] = [];
  private stopped = false;

  /** Whether the pool has shut down; every evaluation now answers `worker_failed` without running. */
  get stopping(): boolean {
    return this.stopped;
  }

  /** Rejects rules that cannot be saved; a pool failure is reported as unavailable, never as invalid rules. */
  async validate(config: RegexMetadataConfig | null | undefined): Promise<void> {
    if (config == null) return;
    const startedAt = Date.now();
    const { diagnostics } = await this.runWithRetry({ config });
    const failure = diagnostics.find((diagnostic) => isTransientRegexFailure(diagnostic.code));
    if (failure) {
      this.logger.warn(
        `[regex_metadata.validate] [fail] ruleCount=${config.rules.length} durationMs=${Date.now() - startedAt} errorClass=ServiceUnavailableException error="${sanitizeLogValue(failure.code)}" - regex rules could not be checked`,
      );
      throw new ServiceUnavailableException('Regex metadata rules could not be checked right now');
    }
    if (diagnostics.length) throw new BadRequestException({ message: 'Invalid regex metadata configuration', diagnostics });
  }

  async check(config: RegexMetadataConfig): Promise<RegexMetadataValidation> {
    const result = await this.run({ config }, true);
    return { valid: result.diagnostics.length === 0, diagnostics: result.diagnostics };
  }

  async preview(config: RegexMetadataConfig, relativePath: string): Promise<RegexMetadataPreview> {
    return readIssueGroup(await this.run({ config, inputPath: prepareRegexMetadataPath(relativePath) }, true));
  }

  /** Scanner entry point: never refused for a full queue, and retried once after a pool failure. */
  async evaluate(config: RegexMetadataConfig, relativePath: string): Promise<RegexMetadataPreview> {
    const inputPath = prepareRegexMetadataPath(relativePath);
    // The magazines rule is BookOrbit's own and takes the whole path, so it needs no guarded worker.
    if (isMagazinesRegexMetadata(config) && !this.stopped) return readIssueGroup(wholePathMatch(inputPath));
    return readIssueGroup(await this.runWithRetry({ config, inputPath }));
  }

  /** The issue a library's rules read from a path, or null when they read none. */
  async readIssue(config: RegexMetadataConfig, relativePath: string): Promise<IssueNameReading | null> {
    try {
      return (await this.evaluate(config, relativePath)).metadata.issue ?? null;
    } catch {
      return null;
    }
  }

  /** Reads a path as an issue of one magazine, for an issue whose library has no magazine rule. */
  readIssueName(relativePath: string, magazineName: string): IssueNameReading | null {
    try {
      return readIssuePath(prepareRegexMetadataPath(relativePath), { seriesName: magazineName });
    } catch {
      return null;
    }
  }

  /**
   * The volume a comic's own file name gives it, for filing a file that is not a book yet. Path rules
   * look for the series in the folder above, so the name is read as if it already sat there. A rule
   * that reads another number than the one being filed says nothing about this issue's volume.
   */
  async readIncomingVolume(config: RegexMetadataConfig | null | undefined, file: IncomingSeriesFile): Promise<IncomingSeriesVolume | null> {
    const rules = resolveRegexMetadataConfig(config);
    const seriesFolder = file.seriesName?.replace(/[/\\:]/g, ' ').trim();
    if (!rules || !seriesFolder || !file.seriesIndex || !seriesUnitsApplyToPath(file.fileName)) return null;

    const startedAt = Date.now();
    try {
      const result = await this.evaluate(rules, `${seriesFolder}/${file.fileName}`);
      const failure = result.diagnostics.find((entry) => entry.code !== 'invalid_value');
      if (failure) throw new Error(failure.code);
      const { seriesUnit, seriesVolumeIndex } = decideRegexFields(
        { authors: [], genres: [], cover: null, seriesName: file.seriesName, seriesIndex: file.seriesIndex },
        result.metadata,
        false,
        { units: true },
      );
      return seriesUnit && seriesVolumeIndex ? { seriesUnit, seriesVolumeIndex } : null;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[regex_metadata.incoming_volume] [fail] file="${sanitizeLogValue(file.fileName)}" durationMs=${Date.now() - startedAt} errorClass=${error.name} error="${sanitizeLogValue(error.message)}" - volume not read; filing without it`,
      );
      return null;
    }
  }

  /**
   * What a library of magazines reads from the name of a file that is not a book yet. With a magazine
   * given, the name is read as if the file already sat in that magazine's folder. Null when the
   * library has no magazine rule, or when nothing says which magazine it is.
   */
  async readIncomingIssue(
    config: RegexMetadataConfig | null | undefined,
    { fileName, seriesName }: { fileName: string; seriesName?: string | null },
  ): Promise<IncomingIssue | null> {
    const rules = resolveRegexMetadataConfig(config);
    if (!rules || !isMagazinesRegexMetadata(rules)) return null;
    const magazine = seriesName?.trim();
    const folder = magazine?.replace(/[/\\:]/g, ' ').trim();
    const startedAt = Date.now();
    try {
      const { metadata, diagnostics } = await this.evaluate(rules, folder ? `${folder}/${fileName}` : fileName);
      const failure = diagnostics.find((entry) => entry.code !== 'invalid_value');
      if (failure) throw new Error(failure.code);
      const name = magazine || metadata.seriesName;
      return metadata.issue && name ? { title: metadata.title, seriesName: name, issue: metadata.issue } : null;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[regex_metadata.incoming_issue] [fail] file="${sanitizeLogValue(fileName)}" durationMs=${Date.now() - startedAt} errorClass=${error.name} error="${sanitizeLogValue(error.message)}" - issue not read; filing as a book`,
      );
      return null;
    }
  }

  private async runWithRetry(input: RegexMetadataTask): Promise<RegexMetadataPreview> {
    const result = await this.run(input, false);
    return result.diagnostics.some((diagnostic) => isTransientRegexFailure(diagnostic.code)) ? this.run(input, false) : result;
  }

  private run(input: RegexMetadataTask, interactive: boolean): Promise<RegexMetadataPreview> {
    this.assertBounds(input.config);
    if (this.stopped) return Promise.resolve(this.failure(input, 'worker_failed'));
    if (interactive && this.queue.length >= INTERACTIVE_QUEUE_LIMIT) return Promise.resolve(this.failure(input, 'busy'));
    return new Promise((resolve) => {
      this.queue.push({ input, resolve });
      this.dispatch();
    });
  }

  private assertBounds(config: RegexMetadataConfig): void {
    if (
      !Array.isArray(config.rules) ||
      !config.rules.length ||
      config.rules.length > REGEX_METADATA_LIMITS.rules ||
      config.rules.some(
        (rule) =>
          !rule ||
          typeof rule.pattern !== 'string' ||
          !rule.pattern.length ||
          rule.pattern.length > REGEX_METADATA_LIMITS.patternLength ||
          typeof rule.flags !== 'string' ||
          !/^(?:i?u?|ui)$/.test(rule.flags),
      )
    ) {
      throw new BadRequestException('Invalid regex metadata rules or flags');
    }
  }

  private dispatch(): void {
    if (this.stopped) return;
    for (const slot of this.slots) {
      if (!slot.ready || slot.discarding || slot.task || !this.queue.length) continue;
      const task = this.queue.shift()!;
      slot.task = task;
      // Let pending worker messages run first when the main thread has been stalled.
      slot.wallTimer = setTimeout(
        () =>
          setImmediate(() => {
            if (slot.task === task) this.discard(slot, 'timeout');
          }),
        TASK_WALL_LIMIT_MS,
      );
      if (slot.cpuUsage && typeof slot.worker.cpuUsage === 'function') {
        const baseline = slot.cpuUsage;
        slot.cpuTimer = setTimeout(() => void this.checkCpu(slot, task, baseline), TASK_CPU_LIMIT_MS);
      }
      slot.worker.postMessage(task.input);
    }
    if (this.queue.length && this.slots.size < 2) this.spawn();
  }

  private async checkCpu(slot: Slot, task: Task, baseline: NodeJS.CpuUsage): Promise<void> {
    if (slot.task !== task) return;
    let usage: NodeJS.CpuUsage;
    try {
      usage = await slot.worker.cpuUsage(baseline);
    } catch {
      // The wall limit remains armed if CPU accounting fails or the worker exits mid-sample.
      return;
    }
    if (slot.task !== task) return;
    const remainingMs = TASK_CPU_LIMIT_MS - (usage.user + usage.system) / 1_000;
    if (remainingMs <= 0) this.discard(slot, 'timeout');
    else slot.cpuTimer = setTimeout(() => void this.checkCpu(slot, task, baseline), Math.max(25, remainingMs));
  }

  private spawn(): void {
    const jsPath = join(__dirname, 'regex-metadata.worker.js');
    const workerPath = existsSync(jsPath) ? jsPath : join(__dirname, 'regex-metadata.worker.ts');
    const workerData: RegexMetadataWorkerData = {
      groups: REGEX_METADATA_GROUPS,
      seriesIndexPattern: SERIES_INDEX_PATTERN,
      seriesIndexMaxLength: SERIES_INDEX_MAX_LENGTH,
      seriesUnitMarkers: SERIES_UNIT_MARKERS,
    };
    const worker = new Worker(workerPath, {
      workerData,
      execArgv: workerPath.endsWith('.ts') ? ['--import', 'tsx'] : [],
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    const slot: Slot = { worker, ready: false };
    this.slots.add(slot);
    slot.wallTimer = setTimeout(() => this.discard(slot, 'worker_failed'), 10_000);
    worker.on('message', ({ result, cpuUsage }: RegexMetadataWorkerMessage) => {
      if (!this.slots.has(slot) || slot.discarding) return;
      this.clearTimers(slot);
      slot.cpuUsage = cpuUsage;
      if (result === 'ready') slot.ready = true;
      else {
        slot.task?.resolve(result);
        slot.task = undefined;
      }
      this.dispatch();
    });
    worker.on('error', () => this.discard(slot, 'worker_failed'));
    worker.on('exit', () => this.discard(slot, 'worker_failed'));
  }

  private clearTimers(slot: Slot): void {
    clearTimeout(slot.cpuTimer);
    clearTimeout(slot.wallTimer);
  }

  private discard(slot: Slot, code: RegexMetadataDiagnosticCode): void {
    if (!this.slots.has(slot) || slot.discarding) return;
    slot.discarding = true;
    this.clearTimers(slot);
    if (slot.task) slot.task.resolve(this.failure(slot.task.input, code));
    else if (!slot.ready) {
      // A broken worker entrypoint must not create an endless respawn loop.
      for (const task of this.queue.splice(0)) task.resolve(this.failure(task.input, code));
    }
    slot.task = undefined;
    void slot.worker.terminate().finally(() => {
      this.slots.delete(slot);
      this.dispatch();
    });
  }

  private failure(input: RegexMetadataTask, code: RegexMetadataDiagnosticCode): RegexMetadataPreview {
    return { inputPath: input.inputPath ?? '', matched: false, ruleIndex: null, groups: {}, metadata: {}, diagnostics: [{ code }] };
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    for (const task of this.queue.splice(0)) task.resolve(this.failure(task.input, 'worker_failed'));
    const slots = [...this.slots];
    this.slots.clear();
    await Promise.all(
      slots.map((slot) => {
        this.clearTimers(slot);
        if (slot.task) slot.task.resolve(this.failure(slot.task.input, 'worker_failed'));
        slot.task = undefined;
        return slot.worker.terminate();
      }),
    );
  }
}
