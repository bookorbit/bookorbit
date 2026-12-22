import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES } from '@bookorbit/types';
import type { BookRequestDownloadStatus, BookRequestStatus } from '@bookorbit/types';

import { SystemCron } from '../../../common/decorators/system-cron.decorator';
import { IdlePoll } from '../../../common/utils/idle-poll';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { BookRequestDownloadRow } from '../../../db/schema';
import { BOOK_REQUEST_DOWNLOAD_QUEUED, BOOK_REQUEST_UPLOAD_ARRIVED, BookRequestEventsService } from '../book-request-events.service';
import { BookRequestGateway } from '../book-request.gateway';
import { BookRequestRepository } from '../book-request.repository';
import { DownloadClientConfigService } from '../download-clients/download-client-config.service';
import { DownloadClientRegistry } from '../download-clients/download-client-registry';
import type { DownloadStatus } from '../download-clients/download-client-adapter';
import { BookRequestDownloadRepository } from './book-request-download.repository';
import { DirectDownloadService } from './direct-download.service';
import { DownloadRemovalService } from './download-removal.service';
import { RequestFulfillmentService } from './request-fulfillment.service';
import { RequestImportService } from './request-import.service';
import { RequestImportQueue } from './request-import-queue';
import { RequestStageQueue } from './request-stage-queue';
import type { StageJob } from './request-stage-queue';
/**
 * A torrent the client has never heard of is usually one it has not indexed yet. Only treat it
 * as gone once it has had time to appear.
 */
const MISSING_CLIENT_ITEM_GRACE_MS = 2 * 60 * 1000;

/**
 * Give a newly grabbed torrent time to announce before acting on an explicit tracker rejection.
 * Transport failures and unknown tracker errors stay recoverable until the stalled watchdog.
 */
const TRACKER_ERROR_GRACE_MS = 5 * 60 * 1000;
const DIRECT_PROGRESS_INTERVAL_MS = 1_000;
const TORRENT_PROGRESS_INTERVAL_MS = 5_000;
/**
 * How long a tick that changes nothing goes unsaved. Every save is a transaction and a disk sync of
 * its own, so a queue of stalled torrents rewriting itself each poll keeps a slow disk busy. One is
 * still let through now and then because it also sends the progress event, and the web client drops
 * progress it has not heard about for thirty minutes.
 */
const UNCHANGED_PROGRESS_REFRESH_MS = 5 * 60 * 1000;
/**
 * The resume sweep is a scan for downloads nothing else will look at again, not a progress read,
 * so it keeps its own slower cadence rather than following the poll interval down.
 */
const RESUME_SWEEP_INTERVAL_MS = 15_000;

/**
 * How often the queue tells the database that its members are still being worked on.
 *
 * Comfortably inside the watchdog's one-hour import timeout, and cheap: one statement per minute
 * touching however many downloads are queued or extracting, which is at most a handful.
 */
const IMPORT_HEARTBEAT_INTERVAL_MS = 60_000;

/**
 * One import at a time, which is what the tick already did by awaiting them. Two large extractions
 * competing for the same disk finish no sooner than one after the other, and the point of the
 * queue is to get them off the poll loop rather than to run more of them at once.
 */
const IMPORT_CONCURRENCY = 1;

/**
 * Two fetches at a time across the whole process. Staging is bandwidth-bound, not command-bound,
 * and a busy account's CDN reads must leave the progress polls room to answer.
 */
const STAGE_CONCURRENCY = 2;
/** Consecutive failures before a download is declared unstageable; one CDN hiccup should not end it. */
const STAGE_FAILURE_LIMIT = 3;
const STAGE_RETRY_BACKOFF_MS = 30_000;

/**
 * The request states a live transfer may move to `downloading` from. Narrow on purpose: anything
 * else has either not been grabbed yet or has already moved past the transfer, and a poll that
 * started before a person settled the request must not drag it back.
 */
const DOWNLOADING_FROM: readonly BookRequestStatus[] = ['grabbed', 'downloading'];

/** A client id, or the built-in downloader, which has no id because it has no row. */
const DIRECT = 'direct' as const;
type PollTarget = number | typeof DIRECT;

@Injectable()
export class DownloadMonitorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DownloadMonitorService.name);
  private readonly activePoll = new IdlePoll();
  private readonly onDownloadQueued = () => this.activePoll.wake();
  /** An upload has no client to report that it finished, so its last file says so instead. */
  private readonly onUploadArrived = (downloadId: number) => {
    this.importQueue.enqueue(downloadId);
    this.activePoll.wake();
  };
  private running = false;
  private lastResumeAt = 0;
  private lastHeartbeatAt = 0;
  private readonly lastClientPollAt = new Map<PollTarget, number>();
  /** Targets whose previous poll has not come back yet, so a slow one is skipped rather than queued. */
  private readonly pollsInFlight = new Map<PollTarget, Promise<void>>();
  private readonly importQueue = new RequestImportQueue(
    IMPORT_CONCURRENCY,
    (downloadId) => this.runImport(downloadId),
    (downloadId, error) => this.logImportFailure(downloadId, error),
  );
  private readonly stageQueue = new RequestStageQueue(
    STAGE_CONCURRENCY,
    (job) => this.runStage(job),
    (job, error) => this.logStageFailure(job, error),
  );
  /** Consecutive staging failures per download attempt, and when each may be attempted again. */
  private readonly stageFailures = new Map<number, number>();
  private readonly stageRetryAt = new Map<number, number>();

  constructor(
    private readonly downloads: BookRequestDownloadRepository,
    private readonly requests: BookRequestRepository,
    private readonly clients: DownloadClientConfigService,
    private readonly registry: DownloadClientRegistry,
    private readonly direct: DirectDownloadService,
    private readonly imports: RequestImportService,
    private readonly fulfillment: RequestFulfillmentService,
    private readonly removal: DownloadRemovalService,
    private readonly gateway: BookRequestGateway,
    private readonly events: BookRequestEventsService,
  ) {}

  onModuleInit(): void {
    this.events.on(BOOK_REQUEST_DOWNLOAD_QUEUED, this.onDownloadQueued);
    this.events.on(BOOK_REQUEST_UPLOAD_ARRIVED, this.onUploadArrived);
  }

  onModuleDestroy(): void {
    this.events.off(BOOK_REQUEST_DOWNLOAD_QUEUED, this.onDownloadQueued);
    this.events.off(BOOK_REQUEST_UPLOAD_ARRIVED, this.onUploadArrived);
    this.importQueue.stop();
    this.stageQueue.stop();
  }

  /** Direct transfers report once a second; external torrent clients are polled every five. */
  @SystemCron('* * * * * *')
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.poll();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`[book_request.monitor] [fail] error="${sanitizeLogValue(message)}" - download poll tick failed`);
    } finally {
      this.running = false;
    }
  }

  private async poll(): Promise<void> {
    const now = Date.now();
    if (now - this.lastHeartbeatAt >= IMPORT_HEARTBEAT_INTERVAL_MS) {
      this.lastHeartbeatAt = now;
      await this.heartbeatImports();
    }

    const deferIfIdle = this.activePoll.begin();
    if (!deferIfIdle) return;
    // Behind the idle gate: with nothing in flight, an import that never ran waits for the idle poll.
    if (now - this.lastResumeAt >= RESUME_SWEEP_INTERVAL_MS) {
      this.lastResumeAt = now;
      await this.resumeUnimported();
    }

    const active = await this.downloads.findActive();
    this.pruneStageRetryState(active);
    if (active.length === 0) {
      deferIfIdle();
      return;
    }

    const byTarget = new Map<PollTarget, BookRequestDownloadRow[]>();
    for (const row of active) {
      const target = pollTargetFor(row);
      if (target === null) continue;
      const bucket = byTarget.get(target) ?? [];

      bucket.push(row);
      byTarget.set(target, bucket);
    }

    for (const [target, rows] of byTarget) {
      const interval = target === DIRECT ? DIRECT_PROGRESS_INTERVAL_MS : TORRENT_PROGRESS_INTERVAL_MS;
      const lastPolledAt = this.lastClientPollAt.get(target) ?? 0;
      if (now - lastPolledAt < interval) continue;
      // A target that has not answered its previous poll is not one to ask again. One unreachable
      // client burns a twenty-second timeout per read, and queueing the next read behind it is
      // what turned one dead client into a monitor that stopped reporting direct-download
      // progress, other clients' progress and completions along with it.
      if (this.pollsInFlight.has(target)) continue;
      this.lastClientPollAt.set(target, now);
      // Dispatched rather than awaited, for the same reason. The tick's guard covers deciding what
      // to poll, not waiting on it; `pollsInFlight` is what keeps one target's reads serial.
      const poll = this.pollTarget(target, rows)
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(`[book_request.monitor] [fail] clientId=${target} error="${sanitizeLogValue(message)}" - handling a download poll failed`);
        })
        .finally(() => this.pollsInFlight.delete(target));
      this.pollsInFlight.set(target, poll);
    }
  }

  /** For tests, which are the only callers that need a dispatched poll to have finished writing. */
  async whenPollsSettle(): Promise<void> {
    while (this.pollsInFlight.size > 0) {
      await Promise.allSettled([...this.pollsInFlight.values()]);
    }
  }

  /** For tests, which are the only callers that need a dispatched staging fetch to have finished. */
  async whenStagingSettles(): Promise<void> {
    await this.stageQueue.waitForIdle();
  }

  /**
   * A download that finished but whose import never ran - the process died between the two, or the
   * import threw before it could claim a Book Dock row. Nothing else would ever look at it again:
   * `findActive()` stops at `downloading`, so it would sit untouched until the watchdog failed it
   * an hour later with the bytes already on disk.
   *
   * A download stays `completed` for the whole extraction, so this keeps finding the one already
   * being imported. The queue is what recognises it rather than starting it a second time.
   */
  private async resumeUnimported(): Promise<void> {
    const rows = await this.downloads.findCompletedAwaitingImport();
    for (const row of rows) {
      if (!this.importQueue.enqueue(row.id)) continue;
      this.logger.log(`[book_request.monitor] [start] requestId=${row.requestId} downloadId=${row.id} - resuming an import that never ran`);
    }
  }

  /**
   * Keeps the watchdog off the imports this process is actually working on.
   *
   * `findActive()` stops at `downloading`, so nothing else writes to a download once it is queued
   * for import: with concurrency of one, a row can sit at `completed` for as long as everything
   * ahead of it takes, and a large extraction writes nothing for its whole run. The watchdog ages
   * both by `updatedAt` and fails them after an hour, so queue depth alone used to fail healthy
   * imports and a genuinely slow one was failed while it was still running.
   */
  private async heartbeatImports(): Promise<void> {
    const members = this.importQueue.members();
    if (members.length === 0) return;
    const touched = await this.downloads.touch(members);
    if (touched === 0) return;
    this.logger.debug(
      `[book_request.monitor] [end] queued=${members.length} touched=${touched} - kept queued and running imports out of the watchdog`,
    );
  }

  /**
   * Re-read rather than handed the row the poll saw: an import can wait behind another one for as
   * long as that one takes, and a cancellation or a manual fulfilment landing in between makes the
   * row that was queued a description of something that is no longer true.
   */
  private async runImport(downloadId: number): Promise<void> {
    const row = await this.downloads.findById(downloadId);
    if (!row || row.status !== 'completed' || row.bookDockFileId !== null) return;
    await this.imports.importDownload(row);
  }

  /**
   * `importDownload` fails the attempt itself, so anything reaching here threw on the way to doing
   * that. The watchdog is what settles a download this leaves behind.
   */
  private logImportFailure(downloadId: number, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(
      `[book_request.monitor] [fail] downloadId=${downloadId} errorClass="${sanitizeLogValue(error instanceof Error ? error.name : typeof error)}" error="${sanitizeLogValue(message)}" - import failed outside its own error handling`,
    );
  }

  private async pollTarget(target: PollTarget, rows: BookRequestDownloadRow[]): Promise<void> {
    // A refused attempt is a record of having asked, with nothing handed to anything: there is no
    // client key to ask about, and it is never in a status this polls for anyway.
    const polled = rows.filter((row): row is BookRequestDownloadRow & { clientKey: string } => row.clientKey !== null);
    if (polled.length === 0) return;
    const clientKeys = polled.map((row) => row.clientKey);

    let statuses: DownloadStatus[];
    let stageCapable = false;
    try {
      if (target === DIRECT) {
        statuses = await this.direct.status(clientKeys);
      } else {
        const config = await this.clients.resolveConfig(target);
        const adapter = this.registry.require(config.adapterType);
        stageCapable = typeof adapter.stage === 'function';
        statuses = await adapter.status(clientKeys, config);
      }
    } catch (error) {
      // A client that is down, misconfigured or mid-restart must not fail every download it
      // holds. The watchdog is what eventually gives up on a download that never moves again.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[book_request.monitor] [fail] clientId=${target} active=${rows.length} error="${sanitizeLogValue(message)}" - could not read download status`,
      );
      return;
    }

    const byKey = new Map(statuses.map((status) => [status.clientKey.toLowerCase(), status]));
    // Once for the batch rather than once per progress tick: the audience of a tick is the same
    // set the request list is scoped by, and reading it per download would add a round trip per
    // active transfer per poll.
    const viewers = await this.requests.findRequestViewerIds([...new Set(polled.map((row) => row.requestId))]);
    for (const row of polled) {
      const status = byKey.get(row.clientKey.toLowerCase());
      if (!status) {
        await this.handleMissing(row);
        continue;
      }
      await this.applyStatus(row, status, viewers.get(row.requestId) ?? [], target, stageCapable);
    }
  }

  /**
   * A client key the target did not report. An external client may not have indexed a newly added
   * item yet, so it gets a grace period; for a direct transfer it means startup could not resume it
   * or the in-process transfer disappeared, so waiting longer cannot make it return.
   */
  private async handleMissing(row: BookRequestDownloadRow): Promise<void> {
    if (!this.olderThan(row, MISSING_CLIENT_ITEM_GRACE_MS)) return;
    await this.fulfillment.failDownload(
      row,
      row.source === 'direct_url'
        ? 'The download was interrupted before it finished and cannot be resumed'
        : 'The download client no longer has this download',
    );
  }

  private olderThan(row: BookRequestDownloadRow, graceMs: number): boolean {
    return Date.now() - (row.grabbedAt ?? row.createdAt).getTime() >= graceMs;
  }

  private isUnchangedSinceRecentSave(row: BookRequestDownloadRow, nextStatus: BookRequestDownloadStatus, status: DownloadStatus): boolean {
    return (
      nextStatus === row.status &&
      status.progressPercent === row.progressPercent &&
      status.downloadedBytes === row.downloadedBytes &&
      status.totalBytes === row.totalBytes &&
      (status.contentPath ?? row.contentPath) === row.contentPath &&
      Date.now() - row.updatedAt.getTime() < UNCHANGED_PROGRESS_REFRESH_MS
    );
  }

  private async applyStatus(
    row: BookRequestDownloadRow,
    status: DownloadStatus,
    viewerUserIds: readonly number[],
    target: PollTarget,
    stageCapable: boolean,
  ): Promise<void> {
    if (status.state === 'failed') {
      await this.fulfillment.failDownload(row, status.errorMessage ?? 'The download client reported an error');
      return;
    }

    // A tracker timeout does not end the torrent in the client. Failing it here would remove it
    // from polling and miss a later completion, so only an explicit rejection ends the attempt.
    if (
      status.state !== 'completed' &&
      status.trackerError &&
      isTrackerRejection(status.trackerError) &&
      status.downloadedBytes === 0 &&
      this.olderThan(row, TRACKER_ERROR_GRACE_MS)
    ) {
      await this.fulfillment.failDownload(row, `The tracker rejected this download: ${status.trackerError}`);
      return;
    }

    // A cloud client reports the download finished where BookOrbit cannot open it: the adapter
    // has no local path yet, and fetching the files is a job of its own. The attempt stays
    // `downloading` so polling keeps watching it, and `queueStaging` dispatches the fetch.
    const needsStaging = stageCapable && status.state === 'completed' && status.contentPath === null;

    // `unknown` is a state this adapter has no mapping for, not an idle one: a torrent the client
    // is working on must not read as queued, so it keeps the in-flight spelling.
    const nextStatus: BookRequestDownloadStatus = needsStaging
      ? 'downloading'
      : status.state === 'completed'
        ? 'completed'
        : status.state === 'queued'
          ? 'queued'
          : 'downloading';

    // A finished download always goes through: it still has an import or a staging fetch to start.
    if (status.state !== 'completed' && this.isUnchangedSinceRecentSave(row, nextStatus, status)) return;

    const movedBytes = status.downloadedBytes > row.downloadedBytes;
    // A finished cloud download waiting for a staging slot reports the same bytes every poll, so
    // queue membership is what tells the stall watchdog the attempt is still alive. Running
    // fetches are excluded on purpose: their own job reports growing bytes, and stamping those
    // too would mask a transfer that has genuinely stalled.
    const awaitingStagingSlot =
      needsStaging && target !== DIRECT && row.clientKey !== null && this.stageQueue.isPending({ clientId: target, clientKey: row.clientKey });
    // Conditional on the attempt still being active, because this row was read before a poll that
    // can take twenty seconds to answer. A cancellation that landed inside that window has already
    // taken the attempt out of the active set, and writing this back would undo it: the request
    // would return to `downloading`, and a completed transfer would go on to be imported for a
    // request nobody wants any more. Nothing is skipped by doing so - the next tick reads a fresh
    // row, or there is no next tick because the attempt is over.
    const updated = await this.downloads.updateIf(row.id, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, {
      status: nextStatus,
      progressPercent: status.progressPercent,
      downloadedBytes: status.downloadedBytes,
      totalBytes: status.totalBytes,
      contentPath: status.contentPath ?? row.contentPath,
      ...(movedBytes || awaitingStagingSlot ? { lastProgressAt: new Date() } : {}),
      ...(status.state === 'completed' && !needsStaging ? { completedAt: row.completedAt ?? new Date() } : {}),
      ...(row.source === 'direct_url' && status.state === 'completed' ? { directUrl: null, directEtag: null, directLastModified: null } : {}),
    });
    if (!updated) return;

    if (row.status === 'queued' && status.state !== 'queued') {
      await this.requests.updateIf(row.requestId, DOWNLOADING_FROM, { status: 'downloading' });
    }

    this.gateway.emitProgress(
      {
        requestId: updated.requestId,
        downloadId: updated.id,
        status: nextStatus,
        progressPercent: updated.progressPercent,
        downloadedBytes: updated.downloadedBytes,
        totalBytes: updated.totalBytes,
      },
      viewerUserIds,
      row.status !== nextStatus,
    );

    if (status.state !== 'completed') return;
    if (needsStaging) {
      if (target !== DIRECT) this.queueStaging(target, updated);
      return;
    }

    // Handed off rather than awaited: extracting a release takes minutes, and this runs inside the
    // tick's process-wide guard, so awaiting it would stop progress polling for every other
    // download until it finished.
    this.importQueue.enqueue(updated.id);
  }

  private queueStaging(clientId: number, row: BookRequestDownloadRow): void {
    const clientKey = row.clientKey;
    if (clientKey === null) return;
    const key = row.id;
    if (Date.now() < (this.stageRetryAt.get(key) ?? 0)) return;
    if (!this.stageQueue.enqueue({ clientId, clientKey, downloadId: row.id })) return;
    this.logger.log(
      `[book_request.monitor] [start] requestId=${row.requestId} downloadId=${row.id} clientId=${clientId} - fetching a cloud download for import`,
    );
  }

  /**
   * Runs one fetch outside the tick, like an import: staging a release takes minutes. The row is
   * re-read because the attempt may have been cancelled while this waited its turn, and the
   * adapter is idempotent per file, so a retry after a partial fetch resumes rather than restarts.
   */
  private async runStage(job: StageJob): Promise<void> {
    const key = job.downloadId;
    const row = await this.downloads.findById(job.downloadId);
    if (!row || !ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES.includes(row.status as BookRequestDownloadStatus)) return;

    try {
      const config = await this.clients.resolveConfig(job.clientId);
      const adapter = this.registry.require(config.adapterType);
      if (typeof adapter.stage !== 'function') return;

      // Config resolution can cross a cancellation. Re-read immediately before invoking stage;
      // stage registers its cancellation-aware job synchronously before its first await, so no
      // removal can slip between this check and that registration.
      const fresh = await this.downloads.findById(job.downloadId);
      if (
        !fresh ||
        !ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES.includes(fresh.status as BookRequestDownloadStatus) ||
        fresh.clientKey !== job.clientKey ||
        fresh.downloadClientId !== job.clientId
      ) {
        return;
      }

      await adapter.stage(job.clientKey, config);
      this.stageFailures.delete(key);
      this.stageRetryAt.delete(key);
      this.logger.log(
        `[book_request.monitor] [end] requestId=${row.requestId} downloadId=${row.id} clientId=${job.clientId} - cloud download fetched for import`,
      );
    } catch (error) {
      const failures = (this.stageFailures.get(key) ?? 0) + 1;
      this.stageFailures.set(key, failures);
      const message = error instanceof Error ? error.message : String(error);

      if (failures < STAGE_FAILURE_LIMIT) {
        this.stageRetryAt.set(key, Date.now() + STAGE_RETRY_BACKOFF_MS);
        this.logger.warn(
          `[book_request.monitor] [fail] requestId=${row.requestId} downloadId=${job.downloadId} clientId=${job.clientId} attempt=${failures} error="${sanitizeLogValue(message)}" - fetching a cloud download failed; will retry`,
        );
        return;
      }

      this.stageFailures.delete(key);
      this.stageRetryAt.delete(key);
      const fresh = await this.downloads.findById(job.downloadId);
      if (!fresh || !ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES.includes(fresh.status as BookRequestDownloadStatus)) return;
      await this.removal.cleanupStagedClientDownload(fresh);
      await this.fulfillment.failDownload(fresh, `The download could not be fetched from the cloud for import: ${message}`);
    }
  }

  private pruneStageRetryState(active: BookRequestDownloadRow[]): void {
    const activeIds = new Set(active.map((row) => row.id));
    for (const downloadId of this.stageFailures.keys()) {
      if (!activeIds.has(downloadId)) this.stageFailures.delete(downloadId);
    }
    for (const downloadId of this.stageRetryAt.keys()) {
      if (!activeIds.has(downloadId)) this.stageRetryAt.delete(downloadId);
    }
  }

  private logStageFailure(job: StageJob, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(
      `[book_request.monitor] [fail] downloadId=${job.downloadId} clientId=${job.clientId} errorClass="${
        error instanceof Error ? error.name : typeof error
      }" error="${sanitizeLogValue(message)}" - staging a cloud download failed outside its own error handling`,
    );
  }
}

/**
 * A direct file is ours to report on; anything else belongs to the client it was handed to. Null
 * is a torrent whose client row has been deleted, which nothing can report on any more: the
 * watchdog is what eventually gives up on it.
 */
function pollTargetFor(row: BookRequestDownloadRow): PollTarget | null {
  return row.source === 'direct_url' ? DIRECT : row.downloadClientId;
}

/** Unknown messages, including localized ones, must not turn a recoverable outage into a failure. */
function isTrackerRejection(message: string): boolean {
  return (
    /\b(?:unrecognized|invalid|incorrect|unknown|missing|bad)\s+(?:host\/)?pass\s*key\b/i.test(message) ||
    /\b(?:unregistered|unknown|invalid)\s+torrent\b|\btorrent\s+(?:not found|not registered|unregistered)\b/i.test(message) ||
    /\b(?:unauthori[sz]ed|forbidden|access denied)\b|^\s*denied[.!]?\s*$/i.test(message) ||
    /\bHTTP(?:\s+(?:response(?:\s+code)?|status(?:\s+code)?|error|code))?\s*[:=]?\s*(?:401|403)\b/i.test(message)
  );
}
