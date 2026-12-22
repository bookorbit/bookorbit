import { randomUUID } from 'crypto';
import { hostname } from 'os';
import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { dailyHoursOpenAt } from '../../common/utils/daily-hours.utils';
import { IdlePoll } from '../../common/utils/idle-poll';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { AiJobRow } from '../../db/schema';
import { AiFeatureRegistry } from './ai-feature.registry';
import { AiJobActivityService } from './ai-job-activity.service';
import { AI_JOB_CHANGED, AiJobChanges, type AiJobChange } from './ai-job-changes.service';
import { AiJobNotifier } from './ai-job-notifier.service';
import { AiJobRepository } from './ai-job.repository';
import { AiJobRunner, type AiRunOutcome, type AiStepTiming } from './ai-job-runner.service';
import { AI_JOBS_DISPATCH_INTERVAL_MS, AI_JOBS_LEASE_MS, AI_JOBS_RENEW_MS } from './ai-jobs.constants';
import { AI_JOBS_PORTS, type AiJobsPorts } from './ai-jobs.ports';
import { AiStepRates } from './ai-step-rates.service';

const MAX_BUILDS_AT_ONCE = 3;

/**
 * Claims due jobs and runs them, each under a lease it renews while it works. Every claim gets its
 * own lease owner, so a run that lost its lease cannot write over the run that took the job next,
 * even on the same server.
 */
@Injectable()
export class AiJobWorker implements OnApplicationShutdown {
  private readonly logger = new Logger(AiJobWorker.name);
  private readonly instance = `${hostname().slice(0, 30)}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private readonly running = new Map<string, { owner: string; controller: AbortController; done: Promise<void> }>();
  private readonly idlePoll = new IdlePoll();
  /** Every status change can make a job claimable: one queued, retried or resumed, or a slot freed by one ending. */
  private readonly onJobChanged = (change: AiJobChange) => {
    if (change.kind === 'state') this.idlePoll.wake();
  };
  private dispatching = false;
  private stopped = false;

  constructor(
    private readonly registry: AiFeatureRegistry,
    private readonly jobs: AiJobRepository,
    private readonly runner: AiJobRunner,
    private readonly activity: AiJobActivityService,
    private readonly notifier: AiJobNotifier,
    private readonly rates: AiStepRates,
    @Inject(AI_JOBS_PORTS) private readonly ports: AiJobsPorts,
    private readonly changes: AiJobChanges,
  ) {
    this.changes.on(AI_JOB_CHANGED, this.onJobChanged);
  }

  /** Jobs this server is running now. */
  get runningJobIds(): string[] {
    return [...this.running.keys()];
  }

  @Interval(AI_JOBS_DISPATCH_INTERVAL_MS)
  async tick(): Promise<void> {
    if (this.dispatching || this.stopped) return;
    const deferIfIdle = this.idlePoll.begin();
    if (!deferIfIdle) return;
    this.dispatching = true;
    try {
      let due = false;
      for (const feature of this.registry.list()) {
        if (!(await this.jobs.hasDueJob(feature.id))) continue;
        const settings = await this.ports.settings.get(feature.id);
        // Outside the allowed hours nothing may start, so nothing is due until the poll that finds them open.
        if (dailyHoursOpenAt(settings.allowedHours)) continue;
        due = true;
        const limit = Math.min(MAX_BUILDS_AT_ONCE, Math.max(1, Math.floor(settings.buildsAtOnce)));
        for (;;) {
          const owner = `${this.instance}:${randomUUID().slice(0, 8)}`;
          const row = await this.jobs.claimNext(feature.id, owner, AI_JOBS_LEASE_MS, limit);
          if (!row) break;
          this.start(row, owner);
        }
      }
      // A due job left waiting for a slot keeps the dispatch cadence, so a raised builds-at-once setting is heard.
      if (!due) deferIfIdle();
    } catch (error) {
      this.logger.warn(
        `[ai_jobs.dispatch] [fail] errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - AI jobs dispatch tick failed`,
      );
    } finally {
      this.dispatching = false;
    }
  }

  /** Looks for due jobs at the next tick: a setting that decides what may start has changed. */
  wake(): void {
    this.idlePoll.wake();
  }

  /** Ends this server's run of a job at once instead of at its next request. */
  stop(jobId: string): void {
    this.running.get(jobId)?.controller.abort();
  }

  /** Waits for every run this server started to finish. */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.running.values()].map((run) => run.done));
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    this.changes.off(AI_JOB_CHANGED, this.onJobChanged);
    for (const run of this.running.values()) run.controller.abort();
    await this.idle();
  }

  private start(row: AiJobRow, owner: string): void {
    const controller = new AbortController();
    const done = this.process(row, owner, controller)
      .catch((error: unknown) => this.logUnhandled(row, error))
      .finally(() => this.running.delete(row.id));
    this.running.set(row.id, { owner, controller, done });
  }

  private async process(row: AiJobRow, owner: string, controller: AbortController): Promise<void> {
    const event = 'ai_jobs.run';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] jobId=${row.id} feature=${row.feature} kind=${row.kind} attempt=${row.attempts} - AI job started`);
    const renew = setInterval(() => {
      void this.jobs
        .renewLease(row.id, owner, AI_JOBS_LEASE_MS)
        .then((kept) => {
          if (!kept) controller.abort();
        })
        // A database blip is not a lost lease; the next renewal or recovery decides.
        .catch(() => undefined);
    }, AI_JOBS_RENEW_MS);
    try {
      await this.activity.record(row.id, 'info', null, 'claimed', { attempt: row.attempts, generation: row.generation });
      const outcome = await this.runner.run(row, owner, controller);
      await this.record(row, owner, outcome);
      this.logger.log(
        `[${event}] [end] jobId=${row.id} feature=${row.feature} durationMs=${Date.now() - startedAt} outcome=${outcome.kind}${
          'reason' in outcome ? ` reason=${outcome.reason}` : ''
        } - AI job run ended`,
      );
    } finally {
      clearInterval(renew);
    }
  }

  /** Writes the outcome. A null row means the job left this owner first; whoever moved it owns the rest. */
  private async record(row: AiJobRow, owner: string, outcome: AiRunOutcome): Promise<void> {
    switch (outcome.kind) {
      case 'completed': {
        const done = await this.jobs.complete(row.id, owner, outcome.artifact);
        if (!done) return;
        await this.activity.record(row.id, 'info', null, 'completed', { coverage: Math.round(outcome.artifact.coverage * 1000) / 1000 });
        await this.learn(row, outcome.timings);
        await this.ports.budget.release(row.id).catch(() => undefined);
        await this.notifier.notify(done, 'completed');
        return;
      }
      case 'paused': {
        const paused = await this.jobs.pause(row.id, owner, outcome.reason, { stalled: outcome.stalled });
        if (paused) {
          await this.activity.record(row.id, 'warn', null, 'paused', {
            reason: outcome.reason,
            ...(outcome.stalled ? { stalledRuns: paused.stalledRuns } : {}),
          });
        }
        return;
      }
      case 'outside-hours': {
        const queued = await this.jobs.requeue(row.id, owner);
        if (queued) await this.activity.record(row.id, 'info', null, 'outside_hours');
        return;
      }
      case 'failed': {
        const failed = await this.jobs.fail(row.id, owner, outcome.reason);
        if (!failed) return;
        // Anyone who can open the log sees this, and a raw message can carry SQL or server paths. A
        // provider's own words carry neither, and its secrets were removed before they got here.
        await this.activity.record(row.id, 'error', outcome.step, 'failed', {
          reason: outcome.reason,
          ...(outcome.reason === 'error' ? {} : { detail: outcome.detail }),
          ...(outcome.providerMessage ? { providerMessage: outcome.providerMessage } : {}),
        });
        if (outcome.reason === 'error') {
          this.logger.warn(
            `[ai_jobs.run] [fail] jobId=${row.id} feature=${row.feature} step=${outcome.step ?? 'none'} error="${sanitizeLogValue(outcome.detail ?? '')}" - AI job failed`,
          );
        }
        await this.ports.budget.release(row.id).catch(() => undefined);
        await this.notifier.notify(failed, 'failed');
        return;
      }
      case 'stopped':
        return;
    }
  }

  /** Estimates only get better from this, so a failure to save it never fails the job. */
  private async learn(row: AiJobRow, timings: readonly AiStepTiming[]): Promise<void> {
    try {
      await this.rates.learn(timings);
    } catch (error) {
      this.logger.warn(
        `[ai_jobs.timings] [fail] jobId=${row.id} feature=${row.feature} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(
          error instanceof Error ? error.message : String(error),
        )}" - step timings not saved`,
      );
    }
  }

  /** Recording the outcome itself failed (usually the database); the lapsed lease requeues the job. */
  private logUnhandled(row: AiJobRow, error: unknown): void {
    this.logger.error(
      `[ai_jobs.run] [fail] jobId=${row.id} feature=${row.feature} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(
        error instanceof Error ? error.message : String(error),
      )}" - AI job outcome could not be recorded; lease recovery will requeue it`,
    );
  }
}
