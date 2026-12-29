import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type { AuthorEnrichmentFailedPage } from '@bookorbit/types';
import { NotificationType, Permission } from '@bookorbit/types';

import { JobChangesService } from '../jobs/job-changes.service';
import { NotificationService } from '../notification/notification.service';
import { METADATA_AUTHORS_REPLACED, MetadataAuthorsReplacedEvent, MetadataEventsService } from '../metadata/metadata-events.service';
import { IdlePoll } from '../../common/utils/idle-poll';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { backgroundEnrichmentCacheDirective, CACHE_ONLY_ITEM_YIELD_MS } from './author-cache-directives';
import { AuthorEnrichmentConfigService } from './author-enrichment-config.service';
import { AuthorMetadataPreferencesService } from './author-metadata-preferences.service';
import { AuthorEnrichmentExecutorService } from './author-enrichment-executor.service';
import { AuthorEnrichmentGateway } from './author-enrichment.gateway';
import { AUTHOR_ENRICHMENT_REASONS, AuthorEnrichmentReason } from './author-enrichment-reasons';
import { AuthorEnrichmentEnqueueOptions, AuthorEnrichmentRepository } from './author-enrichment.repository';
import { AuthorEnrichmentSessionService } from './author-enrichment-session.service';

const POLL_INTERVAL_MS = 4_000;
const BATCH_SIZE = 1;
const MAX_ATTEMPTS = 6;
const BASE_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;
const MAX_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
const PROCESSING_STALE_AFTER_MS = 10 * 60 * 1000;
/** A row only goes stale after ten minutes, so looking for one every few polls finds it nearly as soon. */
const STALE_RECOVERY_INTERVAL_MS = 5 * 60 * 1000;
/**
 * A library scan replaces one book's authors after another. Gathering them for a moment schedules
 * the lot with one look at the settings and the queue, rather than one per book.
 */
const REPLACED_AUTHORS_BATCH_MS = 250;
const REPLACED_AUTHORS_BATCH_MAX = 500;

@Injectable()
export class AuthorEnrichmentOrchestratorService implements OnApplicationBootstrap, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthorEnrichmentOrchestratorService.name);
  private readonly idlePoll = new IdlePoll();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private paused = false;
  private lastRecoveryAt = 0;
  private readonly replacedAuthorIds = new Set<number>();
  private replacedAuthorsTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly handleMetadataAuthorsReplaced = (event: MetadataAuthorsReplacedEvent) => {
    for (const authorId of event.authorIds) this.replacedAuthorIds.add(authorId);
    if (this.replacedAuthorIds.size >= REPLACED_AUTHORS_BATCH_MAX) {
      void this.flushReplacedAuthors();
      return;
    }
    this.replacedAuthorsTimer ??= setTimeout(() => void this.flushReplacedAuthors(), REPLACED_AUTHORS_BATCH_MS);
  };

  constructor(
    private readonly queueRepo: AuthorEnrichmentRepository,
    private readonly executor: AuthorEnrichmentExecutorService,
    private readonly enrichmentConfig: AuthorEnrichmentConfigService,
    private readonly metadataPreferences: AuthorMetadataPreferencesService,
    private readonly metadataEvents: MetadataEventsService,
    private readonly session: AuthorEnrichmentSessionService,
    private readonly notificationService: NotificationService,
    private readonly jobChanges: JobChangesService,
    @Optional() private readonly gateway?: AuthorEnrichmentGateway,
  ) {}

  onModuleInit() {
    this.metadataEvents.on(METADATA_AUTHORS_REPLACED, this.handleMetadataAuthorsReplaced);
  }

  async onApplicationBootstrap() {
    await this.queueRepo.resetAllProcessingOnBoot();
    this.paused = await this.enrichmentConfig.isPaused();
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, POLL_INTERVAL_MS);
    void this.pollOnce();
  }

  async onModuleDestroy() {
    this.metadataEvents.off(METADATA_AUTHORS_REPLACED, this.handleMetadataAuthorsReplaced);
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    // Authors gathered just before shutdown are still scheduled, while the database is still open.
    await this.flushReplacedAuthors();
  }

  private async flushReplacedAuthors(): Promise<void> {
    if (this.replacedAuthorsTimer) {
      clearTimeout(this.replacedAuthorsTimer);
      this.replacedAuthorsTimer = null;
    }
    if (this.replacedAuthorIds.size === 0) return;
    const authorIds = [...this.replacedAuthorIds];
    this.replacedAuthorIds.clear();
    try {
      await this.scheduleMany(authorIds, AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[author.enrichment.queue] [fail] reason=${AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE} authorCount=${authorIds.length} errorClass=${errorClass} error="${message}" - imported authors were not queued for enrichment`,
      );
    }
  }

  async schedule(authorId: number, reason: AuthorEnrichmentReason, options?: { ignoreEnabled?: boolean }): Promise<number> {
    return this.scheduleMany([authorId], reason, options);
  }

  async scheduleMany(authorIds: number[], reason: AuthorEnrichmentReason, options?: { ignoreEnabled?: boolean }): Promise<number> {
    if (!options?.ignoreEnabled) {
      const config = await this.enrichmentConfig.getConfig();
      if (!config.enabled) return 0;
      if (reason === AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE && !config.triggerOnImport) return 0;
      authorIds = await this.queueRepo.filterEligibleAuthorIds(authorIds, config.conditions);
      if (authorIds.length === 0) return 0;
    }
    // When paused, suppress event-driven scheduling entirely. The user paused/cancelled
    // intentionally; re-queuing from background events defeats the purpose.
    // Manual triggers (backfill, retry) use ignoreEnabled and bypass this check.
    if (this.paused && !options?.ignoreEnabled) return 0;
    if (reason !== AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE) await this.finalizeCompletedSession();
    const queued = await this.queueRepo.upsertSchedule(authorIds, reason);
    if (queued > 0) {
      this.idlePoll.wake();
      this.logger.debug(`[author.enrichment.queue] [end] reason=${reason} queued=${queued} - queued author enrichment jobs`);
      // metadata_replace is a background side-effect of book metadata fetch. Don't update
      // the session or emit status — these authors are enriched silently so the widget
      // doesn't flash for every book the metadata fetcher processes.
      if (reason !== AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE) {
        this.session.addToTotal(queued);
        await this.emitStatusSnapshot();
      }
    }
    return queued;
  }

  async backfillLinkedAuthors(options: AuthorEnrichmentEnqueueOptions = {}): Promise<number> {
    const config = await this.enrichmentConfig.getConfig();
    await this.finalizeCompletedSession();
    const queued = await this.queueRepo.enqueueEligibleLinkedAuthors(AUTHOR_ENRICHMENT_REASONS.MANUAL_BACKFILL, config.conditions, options);
    if (queued > 0) {
      this.idlePoll.wake();
      this.session.addToTotal(queued);
      await this.unpauseIfNeeded();
      await this.emitStatusSnapshot();
      void this.pollOnce();
    }
    return queued;
  }

  async backfillAllLinkedAuthors(options: AuthorEnrichmentEnqueueOptions = {}): Promise<number> {
    await this.finalizeCompletedSession();
    const queued = await this.queueRepo.enqueueAllLinkedAuthors(AUTHOR_ENRICHMENT_REASONS.MANUAL_BACKFILL_ALL, options);
    if (queued > 0) {
      this.idlePoll.wake();
      this.session.addToTotal(queued);
      await this.unpauseIfNeeded();
      await this.emitStatusSnapshot();
      void this.pollOnce();
    }
    return queued;
  }

  async pause(): Promise<void> {
    this.paused = true;
    await this.enrichmentConfig.setPaused(true);
    await this.emitStatusSnapshot();
  }

  async resume(): Promise<void> {
    this.paused = false;
    await this.enrichmentConfig.setPaused(false);
    this.idlePoll.wake();
    await this.emitStatusSnapshot();
    void this.pollOnce();
  }

  async cancelPending(): Promise<void> {
    this.paused = true;
    await this.enrichmentConfig.setPaused(true);
    await this.queueRepo.cancelPending();
    this.session.reset();
    await this.emitStatusSnapshot();
  }

  async requeueFailed(): Promise<number> {
    await this.finalizeCompletedSession();
    const requeued = await this.queueRepo.requeueFailed();
    if (requeued > 0) {
      this.idlePoll.wake();
      this.session.addToTotal(requeued);
      await this.emitStatusSnapshot();
    }
    return requeued;
  }

  async getFailedItems(page: number, limit: number): Promise<AuthorEnrichmentFailedPage> {
    const { items, total } = await this.queueRepo.getFailedItems(page, limit);
    return { items, total, page, limit };
  }

  private async pollOnce(): Promise<void> {
    if (this.running) return;
    const deferIfIdle = this.idlePoll.begin();
    if (!deferIfIdle) return;
    this.running = true;
    try {
      await this.recoverStuckProcessingRows();
      await this.checkAndResetSession();

      // Resuming wakes the poll, so a paused queue backs off like an empty one.
      if (this.paused) {
        deferIfIdle();
        return;
      }

      // A rate-limited author waiting to retry is picked up by the idle poll after its time comes.
      const dueRows = await this.queueRepo.fetchDue(BATCH_SIZE);
      if (dueRows.length === 0) deferIfIdle();
      for (const row of dueRows) {
        const outboundRequests = await this.processOne(
          row.authorId,
          row.attemptCount,
          row.authorName,
          row.reason as AuthorEnrichmentReason,
          row.ignoreCache,
        );
        await (outboundRequests === 0 ? this.cacheOnlyYield() : this.randomDelay());
      }
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(`[author.enrichment.poll] [fail] errorClass=${errorClass} error="${message}" - author enrichment poll failed`);
    } finally {
      this.running = false;
    }
  }

  private async unpauseIfNeeded(): Promise<void> {
    if (!this.paused) return;
    this.paused = false;
    await this.enrichmentConfig.setPaused(false);
    this.idlePoll.wake();
  }

  private async checkAndResetSession(): Promise<void> {
    // With no session there is nothing to finish, so an idle poll skips the count.
    if (this.session.getSnapshot().sessionTotal <= 0) return;
    const revision = this.session.getRevision();
    const summary = await this.queueRepo.getStatusSummary();
    if (summary.queued > 0 || summary.processing > 0 || summary.rateLimited > 0) return;
    if (this.session.getRevision() !== revision) return;

    const snapshot = this.session.getSnapshot();
    if (snapshot.sessionTotal <= 0) return;
    if (!this.session.resetIfRevision(revision)) return;
    this.notifySessionCompletion(snapshot);
    await this.emitStatusSnapshot();
  }

  private async finalizeCompletedSession(): Promise<void> {
    const snapshot = this.session.getSnapshot();
    if (snapshot.sessionTotal <= 0 || snapshot.sessionDone < snapshot.sessionTotal) return;
    this.session.reset();
    this.notifySessionCompletion(snapshot);
    await this.emitStatusSnapshot();
  }

  private notifySessionCompletion(snapshot: ReturnType<AuthorEnrichmentSessionService['getSnapshot']>): void {
    const hasFailed = snapshot.sessionFailed > 0;
    this.notificationService
      .notify({
        type: hasFailed ? NotificationType.AuthorEnrichmentFailed : NotificationType.AuthorEnrichmentCompleted,
        title: hasFailed ? 'Author enrichment completed with errors' : 'Author enrichment completed',
        message: `Processed ${snapshot.sessionDone} of ${snapshot.sessionTotal} authors` + (hasFailed ? `, ${snapshot.sessionFailed} failed` : ''),
        scope: { kind: 'permission', permission: Permission.ManageMetadataConfig },
        meta: { sessionTotal: snapshot.sessionTotal, sessionDone: snapshot.sessionDone, failed: snapshot.sessionFailed },
        facts: { done: snapshot.sessionDone, total: snapshot.sessionTotal, failed: snapshot.sessionFailed },
      })
      .catch(() => {});
  }

  /** Returns the outbound requests the item made, so the poll loop can skip pacing for cache-only work. */
  private async processOne(
    authorId: number,
    previousAttemptCount: number,
    authorName: string | null = null,
    reason: AuthorEnrichmentReason = AUTHOR_ENRICHMENT_REASONS.UNKNOWN,
    ignoreCache = false,
  ): Promise<number> {
    const claimed = await this.queueRepo.markProcessing(authorId);
    if (!claimed) return 0;
    const trackSession = reason !== AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE;
    if (trackSession) {
      this.session.setCurrentItemName(authorName);
      await this.emitStatusSnapshot();
    }

    const preferences = await this.metadataPreferences.getPreferences();

    const attemptNumber = previousAttemptCount + 1;
    const directive = backgroundEnrichmentCacheDirective(ignoreCache, attemptNumber >= MAX_ATTEMPTS);
    const result = await this.executor.execute({ authorId, preferences }, directive);
    const outboundRequests = result.outboundRequests;

    if (result.kind === 'done') {
      this.logger.debug(
        `[author.enrichment.process] [end] authorId=${authorId} ignoreCache=${ignoreCache} outcome=done provider=${result.provider ?? 'none'} descriptionUpdated=${result.descriptionUpdated} imageUpdated=${result.imageUpdated} outboundRequests=${outboundRequests} - author enrichment processed`,
      );
      await this.queueRepo.markDone(authorId, result.imageUpdated);
      if (trackSession) {
        this.session.incrementDone();
        this.session.setCurrentItemName(null);
        await this.emitStatusSnapshot();
      }
      return outboundRequests;
    }

    if (result.kind === 'skipped') {
      this.logger.debug(
        `[author.enrichment.process] [end] authorId=${authorId} ignoreCache=${ignoreCache} outcome=skipped reason=${result.reason} outboundRequests=${outboundRequests} - author enrichment processed`,
      );
      await this.queueRepo.markDone(authorId, false);
      if (trackSession) {
        this.session.incrementDone();
        this.session.setCurrentItemName(null);
        await this.emitStatusSnapshot();
      }
      return outboundRequests;
    }

    const finalFailure = attemptNumber >= MAX_ATTEMPTS || !result.transient;
    const nextAttemptAt = finalFailure ? null : this.computeNextAttemptAt(attemptNumber, result.retryAfterMs);

    if (nextAttemptAt) {
      this.logger.debug(
        `[author.enrichment.process] [fail] authorId=${authorId} attempts=${attemptNumber}/${MAX_ATTEMPTS} status=${result.httpStatus ?? 'none'} nextAttemptAt=${nextAttemptAt.toISOString()} errorClass=AuthorEnrichmentError error="${sanitizeLogValue(truncateError(result.message))}" - author enrichment failed and will retry`,
      );
    } else {
      this.logger.warn(
        `[author.enrichment.process] [fail] authorId=${authorId} attempts=${attemptNumber} status=${result.httpStatus ?? 'none'} errorClass=AuthorEnrichmentError error="${sanitizeLogValue(truncateError(result.message))}" - author enrichment failed`,
      );
    }

    await this.queueRepo.markFailed({
      authorId,
      error: truncateError(result.message),
      httpStatus: result.httpStatus,
      nextAttemptAt,
      rateLimited: result.httpStatus === 429,
    });
    if (trackSession) {
      if (!nextAttemptAt) this.session.incrementDone(true);
      this.session.setCurrentItemName(null);
      await this.emitStatusSnapshot();
    } else if (!nextAttemptAt) {
      // The Jobs failed row counts silent failures too, as retry requeues them.
      this.jobsChanged();
    }
    return outboundRequests;
  }

  private computeNextAttemptAt(attemptNumber: number, retryAfterMs: number | null): Date {
    if (retryAfterMs && retryAfterMs > 0) {
      return new Date(Date.now() + Math.min(retryAfterMs, MAX_RETRY_AFTER_MS));
    }

    const exponential = Math.min(BASE_RETRY_DELAY_MS * 2 ** (attemptNumber - 1), MAX_RETRY_DELAY_MS);
    const jitterRatio = 0.15 + Math.random() * 0.2;
    const delayMs = Math.floor(exponential * (1 + jitterRatio));
    return new Date(Date.now() + delayMs);
  }

  private randomDelay(): Promise<void> {
    const ms = 1_000 + Math.random() * 2_000;
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private cacheOnlyYield(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, CACHE_ONLY_ITEM_YIELD_MS));
  }

  private async emitStatusSnapshot(): Promise<void> {
    this.jobsChanged();
    if (!this.gateway) return;
    const summary = await this.queueRepo.getStatusSummary();
    this.gateway.emitStatus({ ...summary, paused: this.paused, ...this.session.getSnapshot() });
  }

  /** Every tracked transition can start, stop, pause or empty a Jobs summary row, so each one is a state change. */
  private jobsChanged(): void {
    this.jobChanges.notify({ type: 'author-enrichment', ownerId: null, state: true });
  }

  private async recoverStuckProcessingRows(): Promise<void> {
    if (Date.now() - this.lastRecoveryAt < STALE_RECOVERY_INTERVAL_MS) return;
    this.lastRecoveryAt = Date.now();
    const staleBefore = new Date(Date.now() - PROCESSING_STALE_AFTER_MS);
    const recovered = await this.queueRepo.recoverStuckProcessing(staleBefore);
    if (recovered > 0) {
      this.logger.warn(
        `[author.enrichment.recovery] [end] recoveredCount=${recovered} staleAfterMs=${PROCESSING_STALE_AFTER_MS} - recovered stuck processing rows`,
      );
      await this.emitStatusSnapshot();
    }
  }
}

function truncateError(message: string): string {
  if (message.length <= 1_000) return message;
  return `${message.slice(0, 997)}...`;
}
