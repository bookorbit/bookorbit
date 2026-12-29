import { Logger } from '@nestjs/common';
import { NotificationType } from '@bookorbit/types';

import { METADATA_AUTHORS_REPLACED } from '../metadata/metadata-events.service';
import { AUTHOR_ENRICHMENT_REASONS } from './author-enrichment-reasons';
import { AuthorEnrichmentSessionService } from './author-enrichment-session.service';
import { AuthorMetadataPreferenceResolver } from './metadata/author-metadata-preference-resolver';
import { AuthorEnrichmentOrchestratorService } from './author-enrichment-orchestrator.service';

describe('AuthorEnrichmentOrchestratorService', () => {
  const queueRepo = {
    upsertSchedule: vi.fn(),
    enqueueAllLinkedAuthors: vi.fn(),
    enqueueEligibleLinkedAuthors: vi.fn(),
    filterEligibleAuthorIds: vi.fn(),
    cancelPending: vi.fn(),
    requeueFailed: vi.fn(),
    getFailedItems: vi.fn(),
    getStatusSummary: vi.fn(),
    recoverStuckProcessing: vi.fn(),
    resetAllProcessingOnBoot: vi.fn(),
    fetchDue: vi.fn(),
    markProcessing: vi.fn(),
    markDone: vi.fn(),
    markFailed: vi.fn(),
  };

  const executor = {
    execute: vi.fn(),
  };

  const metadataPreferences = {
    getPreferences: vi.fn(),
  };

  const enrichmentConfig = {
    getConfig: vi.fn(),
    isPaused: vi.fn(),
    setPaused: vi.fn(),
  };

  const metadataEvents = {
    on: vi.fn(),
    off: vi.fn(),
  };

  const gateway = {
    emitStatus: vi.fn(),
  };

  const notificationService = {
    notify: vi.fn(),
  };

  const jobChanges = {
    notify: vi.fn(),
  };

  let session: AuthorEnrichmentSessionService;
  let service: AuthorEnrichmentOrchestratorService;

  beforeEach(() => {
    vi.resetAllMocks();
    session = new AuthorEnrichmentSessionService();

    queueRepo.upsertSchedule.mockResolvedValue(0);
    queueRepo.enqueueAllLinkedAuthors.mockResolvedValue(0);
    queueRepo.enqueueEligibleLinkedAuthors.mockResolvedValue(0);
    queueRepo.filterEligibleAuthorIds.mockImplementation((ids: number[]) => Promise.resolve(ids));
    queueRepo.cancelPending.mockResolvedValue(0);
    queueRepo.requeueFailed.mockResolvedValue(0);
    queueRepo.getFailedItems.mockResolvedValue({ items: [], total: 0 });
    queueRepo.resetAllProcessingOnBoot.mockResolvedValue(0);
    queueRepo.recoverStuckProcessing.mockResolvedValue(0);
    queueRepo.getStatusSummary.mockResolvedValue({
      queued: 0,
      processing: 0,
      rateLimited: 0,
      failed: 0,
      latestFailureAt: null,
      done: 0,
      total: 0,
    });
    queueRepo.fetchDue.mockResolvedValue([]);
    queueRepo.markProcessing.mockResolvedValue(true);
    queueRepo.markDone.mockResolvedValue(undefined);
    queueRepo.markFailed.mockResolvedValue(undefined);

    executor.execute.mockResolvedValue({
      kind: 'done',
      provider: 'audnexus',
      descriptionUpdated: true,
      imageUpdated: false,
      outboundRequests: 1,
      cacheServed: [],
    });

    metadataPreferences.getPreferences.mockResolvedValue(new AuthorMetadataPreferenceResolver().getDefaultPreferences());
    enrichmentConfig.getConfig.mockResolvedValue({
      enabled: true,
      triggerOnImport: true,
      conditions: { neverEnriched: true, missingBio: false, missingPhoto: false },
    });
    enrichmentConfig.isPaused.mockResolvedValue(false);
    enrichmentConfig.setPaused.mockResolvedValue(undefined);
    notificationService.notify.mockResolvedValue(undefined);

    service = new AuthorEnrichmentOrchestratorService(
      queueRepo as never,
      executor as never,
      enrichmentConfig as never,
      metadataPreferences as never,
      metadataEvents as never,
      session,
      notificationService as never,
      jobChanges as never,
      gateway as never,
    );
  });

  describe('authors replaced by imported books', () => {
    function replacedHandler(): (event: { bookId: number; authorIds: number[] }) => void {
      service.onModuleInit();
      const [, handler] = metadataEvents.on.mock.calls.find(([name]) => name === METADATA_AUTHORS_REPLACED)!;
      return handler;
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('schedules a burst of books with one look at the settings and the queue', async () => {
      vi.useFakeTimers();
      const handle = replacedHandler();

      handle({ bookId: 1, authorIds: [10, 11] });
      handle({ bookId: 2, authorIds: [11] });
      handle({ bookId: 3, authorIds: [12] });
      expect(enrichmentConfig.getConfig).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(250);

      expect(enrichmentConfig.getConfig).toHaveBeenCalledTimes(1);
      expect(queueRepo.filterEligibleAuthorIds).toHaveBeenCalledTimes(1);
      expect(queueRepo.filterEligibleAuthorIds).toHaveBeenCalledWith([10, 11, 12], expect.anything());
      expect(queueRepo.upsertSchedule).toHaveBeenCalledWith([10, 11, 12], AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);
    });

    it('schedules a large burst without waiting for the window to close', async () => {
      vi.useFakeTimers();
      const handle = replacedHandler();

      handle({ bookId: 1, authorIds: Array.from({ length: 500 }, (_, index) => index + 1) });
      await vi.advanceTimersByTimeAsync(0);

      expect(queueRepo.upsertSchedule).toHaveBeenCalledTimes(1);
      expect(queueRepo.upsertSchedule.mock.calls[0][0]).toHaveLength(500);
    });

    it('still schedules authors gathered just before shutdown', async () => {
      vi.useFakeTimers();
      const handle = replacedHandler();

      handle({ bookId: 1, authorIds: [21] });
      await service.onModuleDestroy();

      expect(queueRepo.upsertSchedule).toHaveBeenCalledWith([21], AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);
      await vi.advanceTimersByTimeAsync(250);
      expect(queueRepo.upsertSchedule).toHaveBeenCalledTimes(1);
    });

    it('logs a burst that could not be scheduled instead of leaving the rejection unhandled', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      enrichmentConfig.getConfig.mockRejectedValue(new Error('settings unavailable'));
      const handle = replacedHandler();

      handle({ bookId: 1, authorIds: [31, 32] });
      await vi.advanceTimersByTimeAsync(250);

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[author.enrichment.queue] [fail] reason=metadata_replace authorCount=2'));
      expect(queueRepo.upsertSchedule).not.toHaveBeenCalled();
    });
  });

  it('does not auto-schedule when auto enrichment is disabled', async () => {
    enrichmentConfig.getConfig.mockResolvedValue({
      enabled: false,
      triggerOnImport: true,
      conditions: { neverEnriched: true, missingBio: false, missingPhoto: false },
    });

    await expect(service.scheduleMany([1, 2], AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE)).resolves.toBe(0);
    expect(queueRepo.upsertSchedule).not.toHaveBeenCalled();
  });

  it('backs off an empty queue and wakes for authors added by a metadata import', async () => {
    await (service as any).pollOnce();
    await (service as any).pollOnce();
    expect(queueRepo.fetchDue).toHaveBeenCalledTimes(1);

    queueRepo.upsertSchedule.mockResolvedValue(1);
    await service.schedule(21, AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);
    await (service as any).pollOnce();
    expect(queueRepo.fetchDue).toHaveBeenCalledTimes(2);
  });

  it('backs off while a rate-limited author waits, and skips the status count with no session open', async () => {
    queueRepo.getStatusSummary.mockResolvedValue({ queued: 0, processing: 0, rateLimited: 1, failed: 0, total: 1 });
    await (service as any).pollOnce();
    await (service as any).pollOnce();
    expect(queueRepo.fetchDue).toHaveBeenCalledTimes(1);
    expect(queueRepo.getStatusSummary).not.toHaveBeenCalled();
  });

  it('stops polling while paused and wakes when a backfill unpauses it', async () => {
    (service as any).paused = true;
    await (service as any).pollOnce();
    await (service as any).pollOnce();
    expect(queueRepo.recoverStuckProcessing).toHaveBeenCalledTimes(1);
    expect(queueRepo.fetchDue).not.toHaveBeenCalled();

    queueRepo.enqueueEligibleLinkedAuthors.mockResolvedValue(2);
    await service.backfillLinkedAuthors();
    await vi.waitFor(() => expect(queueRepo.fetchDue).toHaveBeenCalledOnce());
  });

  it('looks for stuck rows at most every five minutes', async () => {
    vi.useFakeTimers();
    try {
      await (service as any).pollOnce();
      service['idlePoll'].wake();
      await (service as any).pollOnce();
      expect(queueRepo.recoverStuckProcessing).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      service['idlePoll'].wake();
      await (service as any).pollOnce();
      expect(queueRepo.recoverStuckProcessing).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pollOnce processes due rows and marks them done on success', async () => {
    queueRepo.fetchDue.mockResolvedValue([{ authorId: 22, attemptCount: 0, authorName: null }]);
    vi.spyOn(service as any, 'randomDelay').mockResolvedValue(undefined);

    await (service as any).pollOnce();

    expect(queueRepo.markProcessing).toHaveBeenCalledWith(22);
    expect(executor.execute).toHaveBeenCalledWith(
      {
        authorId: 22,
        preferences: expect.objectContaining({ fields: expect.any(Object) }),
      },
      { policy: 'default', allowFallback: false },
    );
    expect(queueRepo.markDone).toHaveBeenCalledWith(22, false);
    expect(queueRepo.markFailed).not.toHaveBeenCalled();
  });

  describe('metadata cache directive', () => {
    it('uses the cache without fallback before the final attempt', async () => {
      await (service as any).processOne(10, 0);
      await (service as any).processOne(11, 4);

      expect(executor.execute).toHaveBeenNthCalledWith(1, expect.anything(), { policy: 'default', allowFallback: false });
      expect(executor.execute).toHaveBeenNthCalledWith(2, expect.anything(), { policy: 'default', allowFallback: false });
    });

    it('allows a saved answer to stand in for a failing provider only on the final attempt', async () => {
      await (service as any).processOne(12, 5);

      expect(executor.execute).toHaveBeenCalledWith(expect.anything(), { policy: 'default', allowFallback: true });
    });

    it('still requeues a transient failure before the final attempt', async () => {
      executor.execute.mockResolvedValue({
        kind: 'failed',
        message: 'provider unavailable',
        provider: 'audnexus',
        httpStatus: 503,
        retryAfterMs: null,
        transient: true,
        descriptionUpdated: false,
        imageUpdated: false,
        outboundRequests: 1,
        cacheServed: [],
      });

      await (service as any).processOne(13, 4);

      expect(queueRepo.markFailed).toHaveBeenCalledWith(expect.objectContaining({ authorId: 13, nextAttemptAt: expect.any(Date) }));
    });

    it('goes live for rows queued with ignore_cache', async () => {
      queueRepo.fetchDue.mockResolvedValue([{ authorId: 23, attemptCount: 0, authorName: null, reason: 'manual_backfill', ignoreCache: true }]);
      vi.spyOn(service as any, 'randomDelay').mockResolvedValue(undefined);

      await (service as any).pollOnce();

      expect(executor.execute).toHaveBeenCalledWith(expect.objectContaining({ authorId: 23 }), { policy: 'refresh', allowFallback: false });
    });

    it('keeps fallback on the final attempt of an ignore_cache row', async () => {
      await (service as any).processOne(24, 5, null, AUTHOR_ENRICHMENT_REASONS.MANUAL_BACKFILL, true);

      expect(executor.execute).toHaveBeenCalledWith(expect.anything(), { policy: 'refresh', allowFallback: true });
    });
  });

  describe('pacing', () => {
    it('skips the provider delay when an item made no outbound requests', async () => {
      queueRepo.fetchDue.mockResolvedValue([{ authorId: 30, attemptCount: 0, authorName: null, reason: 'manual_backfill', ignoreCache: false }]);
      executor.execute.mockResolvedValue({
        kind: 'done',
        provider: 'audnexus',
        descriptionUpdated: true,
        imageUpdated: false,
        outboundRequests: 0,
        cacheServed: [{ provider: 'audnexus', source: 'cache', stale: false, cachedAt: '2026-09-01T00:00:00.000Z' }],
      });
      const randomDelay = vi.spyOn(service as any, 'randomDelay').mockResolvedValue(undefined);
      const cacheOnlyYield = vi.spyOn(service as any, 'cacheOnlyYield').mockResolvedValue(undefined);

      await (service as any).pollOnce();

      expect(cacheOnlyYield).toHaveBeenCalledTimes(1);
      expect(randomDelay).not.toHaveBeenCalled();
    });

    it('keeps the provider delay when an item went out', async () => {
      queueRepo.fetchDue.mockResolvedValue([{ authorId: 31, attemptCount: 0, authorName: null, reason: 'manual_backfill', ignoreCache: false }]);
      executor.execute.mockResolvedValue({
        kind: 'skipped',
        reason: 'no_match',
        provider: null,
        descriptionUpdated: false,
        imageUpdated: false,
        outboundRequests: 2,
        cacheServed: [],
      });
      const randomDelay = vi.spyOn(service as any, 'randomDelay').mockResolvedValue(undefined);
      const cacheOnlyYield = vi.spyOn(service as any, 'cacheOnlyYield').mockResolvedValue(undefined);

      await (service as any).pollOnce();

      expect(randomDelay).toHaveBeenCalledTimes(1);
      expect(cacheOnlyYield).not.toHaveBeenCalled();
    });

    it('yields for about 100 ms instead of the 1-3 s provider delay', async () => {
      vi.useFakeTimers();
      try {
        let resolved = false;
        void (service as any).cacheOnlyYield().then(() => {
          resolved = true;
        });
        await vi.advanceTimersByTimeAsync(99);
        expect(resolved).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(resolved).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('backfills pass ignoreCache through to the queue', async () => {
    queueRepo.enqueueEligibleLinkedAuthors.mockResolvedValue(2);
    queueRepo.enqueueAllLinkedAuthors.mockResolvedValue(3);

    await service.backfillLinkedAuthors({ ignoreCache: true });
    await service.backfillAllLinkedAuthors({ ignoreCache: true });
    await service.backfillLinkedAuthors();

    expect(queueRepo.enqueueEligibleLinkedAuthors).toHaveBeenNthCalledWith(1, AUTHOR_ENRICHMENT_REASONS.MANUAL_BACKFILL, expect.any(Object), {
      ignoreCache: true,
    });
    expect(queueRepo.enqueueAllLinkedAuthors).toHaveBeenCalledWith(AUTHOR_ENRICHMENT_REASONS.MANUAL_BACKFILL_ALL, { ignoreCache: true });
    expect(queueRepo.enqueueEligibleLinkedAuthors).toHaveBeenNthCalledWith(2, AUTHOR_ENRICHMENT_REASONS.MANUAL_BACKFILL, expect.any(Object), {});
  });

  it('marks rate-limited failures for retry with delayed nextAttemptAt', async () => {
    session.addToTotal(1);
    executor.execute.mockResolvedValue({
      kind: 'failed',
      message: 'Audnexus 429',
      provider: 'audnexus',
      httpStatus: 429,
      retryAfterMs: 45_000,
      transient: true,
      descriptionUpdated: false,
      imageUpdated: false,
    });

    await (service as any).processOne(44, 1);

    expect(queueRepo.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: 44,
        httpStatus: 429,
        rateLimited: true,
        nextAttemptAt: expect.any(Date),
      }),
    );
    expect(session.getSnapshot()).toMatchObject({ sessionDone: 0, sessionFailed: 0 });
  });

  it('marks non-transient failures as final', async () => {
    session.addToTotal(1);
    executor.execute.mockResolvedValue({
      kind: 'failed',
      message: 'bad request',
      provider: 'audnexus',
      httpStatus: 400,
      retryAfterMs: null,
      transient: false,
      descriptionUpdated: false,
      imageUpdated: false,
    });

    await (service as any).processOne(77, 0);

    expect(queueRepo.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: 77,
        httpStatus: 400,
        nextAttemptAt: null,
        rateLimited: false,
      }),
    );
    expect(session.getSnapshot()).toMatchObject({ sessionTotal: 1, sessionDone: 1, sessionFailed: 1, currentItemName: null });
  });

  it('counts success, skipped work, and an exhausted transient failure as terminal outcomes', async () => {
    session.addToTotal(3);
    executor.execute
      .mockResolvedValueOnce({
        kind: 'done',
        provider: 'audnexus',
        descriptionUpdated: true,
        imageUpdated: false,
      })
      .mockResolvedValueOnce({
        kind: 'skipped',
        reason: 'no_match',
        provider: null,
        descriptionUpdated: false,
        imageUpdated: false,
      })
      .mockResolvedValueOnce({
        kind: 'failed',
        message: 'provider unavailable',
        provider: 'audnexus',
        httpStatus: 503,
        retryAfterMs: null,
        transient: true,
        descriptionUpdated: false,
        imageUpdated: false,
      });

    await (service as any).processOne(1, 0, 'Success', AUTHOR_ENRICHMENT_REASONS.AUTHOR_RENAME);
    await (service as any).processOne(2, 0, 'Skipped', AUTHOR_ENRICHMENT_REASONS.AUTHOR_RENAME);
    await (service as any).processOne(3, 5, 'Failed', AUTHOR_ENRICHMENT_REASONS.AUTHOR_RENAME);

    expect(session.getSnapshot()).toEqual({
      sessionTotal: 3,
      sessionDone: 3,
      sessionFailed: 1,
      currentItemName: null,
    });
    expect(queueRepo.markDone).toHaveBeenCalledTimes(2);
    expect(queueRepo.markFailed).toHaveBeenLastCalledWith(expect.objectContaining({ authorId: 3, nextAttemptAt: null }));
  });

  it('resets processing rows and starts polling on bootstrap', async () => {
    await service.onApplicationBootstrap();
    await service.onModuleDestroy();

    expect(queueRepo.resetAllProcessingOnBoot).toHaveBeenCalled();
    expect(enrichmentConfig.isPaused).toHaveBeenCalled();
  });

  it('scheduleMany skips queueing when orchestrator is paused and request is not manual override', async () => {
    (service as any).paused = true;

    const queued = await service.scheduleMany([1, 2], AUTHOR_ENRICHMENT_REASONS.AUTHOR_RENAME);

    expect(queued).toBe(0);
    expect(queueRepo.upsertSchedule).not.toHaveBeenCalled();
  });

  it('metadata_replace queueing stays silent in session status', async () => {
    queueRepo.upsertSchedule.mockResolvedValue(2);

    const queued = await service.scheduleMany([1, 2], AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE, { ignoreEnabled: true });

    expect(queued).toBe(2);
    expect(session.getSnapshot().sessionTotal).toBe(0);
    expect(gateway.emitStatus).not.toHaveBeenCalled();
  });

  it('manual queueing increments session total and emits status', async () => {
    queueRepo.upsertSchedule.mockResolvedValue(3);

    const queued = await service.scheduleMany([1, 2, 3], AUTHOR_ENRICHMENT_REASONS.AUTHOR_RENAME, { ignoreEnabled: true });

    expect(queued).toBe(3);
    expect(session.getSnapshot().sessionTotal).toBe(3);
    expect(gateway.emitStatus).toHaveBeenCalled();
  });

  it('backfillLinkedAuthors unpauses orchestrator when work is queued', async () => {
    (service as any).paused = true;
    queueRepo.enqueueEligibleLinkedAuthors.mockResolvedValue(5);

    const queued = await service.backfillLinkedAuthors();

    expect(queued).toBe(5);
    expect(enrichmentConfig.setPaused).toHaveBeenCalledWith(false);
    expect(gateway.emitStatus).toHaveBeenCalled();
  });

  it('cancelPending pauses and resets session counters', async () => {
    session.addToTotal(10);
    for (let index = 0; index < 4; index += 1) session.incrementDone();
    session.setCurrentItemName('Someone');

    await service.cancelPending();

    expect(queueRepo.cancelPending).toHaveBeenCalled();
    expect(enrichmentConfig.setPaused).toHaveBeenCalledWith(true);
    expect(session.getSnapshot()).toEqual({
      sessionTotal: 0,
      sessionDone: 0,
      sessionFailed: 0,
      currentItemName: null,
    });
  });

  it('requeueFailed increments session total when rows are requeued', async () => {
    queueRepo.requeueFailed.mockResolvedValue(4);

    await expect(service.requeueFailed()).resolves.toBe(4);
    expect(session.getSnapshot().sessionTotal).toBe(4);
    expect(gateway.emitStatus).toHaveBeenCalled();
  });

  it('finalizes a completed session before scheduling a new one', async () => {
    session.addToTotal(1);
    session.incrementDone(true);
    queueRepo.upsertSchedule.mockResolvedValue(2);

    await service.scheduleMany([1, 2], AUTHOR_ENRICHMENT_REASONS.AUTHOR_RENAME, { ignoreEnabled: true });

    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.AuthorEnrichmentFailed,
        message: 'Processed 1 of 1 authors, 1 failed',
        meta: { sessionTotal: 1, sessionDone: 1, failed: 1 },
      }),
    );
    expect(session.getSnapshot()).toEqual({
      sessionTotal: 2,
      sessionDone: 0,
      sessionFailed: 0,
      currentItemName: null,
    });
    expect(gateway.emitStatus).toHaveBeenCalledTimes(2);
  });

  it('resets a drained session, reports only current-session failures, and emits the reset snapshot', async () => {
    session.addToTotal(2);
    session.incrementDone();
    session.incrementDone(true);
    queueRepo.getStatusSummary
      .mockResolvedValueOnce({
        queued: 0,
        processing: 0,
        rateLimited: 0,
        failed: 152,
        latestFailureAt: '2026-01-01T00:00:00.000Z',
        done: 0,
        total: 152,
      })
      .mockResolvedValueOnce({
        queued: 0,
        processing: 0,
        rateLimited: 0,
        failed: 152,
        latestFailureAt: '2026-01-01T00:00:00.000Z',
        done: 0,
        total: 152,
      });

    await (service as any).checkAndResetSession();

    expect(notificationService.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.AuthorEnrichmentFailed,
        message: 'Processed 2 of 2 authors, 1 failed',
        meta: { sessionTotal: 2, sessionDone: 2, failed: 1 },
        facts: { done: 2, total: 2, failed: 1 },
      }),
    );
    expect(session.getSnapshot()).toEqual({
      sessionTotal: 0,
      sessionDone: 0,
      sessionFailed: 0,
      currentItemName: null,
    });
    expect(gateway.emitStatus).toHaveBeenLastCalledWith(expect.objectContaining({ sessionTotal: 0, sessionDone: 0, sessionFailed: 0, failed: 152 }));
  });

  it('does not reset an active session or emit repeatedly for an empty session', async () => {
    session.addToTotal(1);
    queueRepo.getStatusSummary.mockResolvedValueOnce({
      queued: 1,
      processing: 0,
      rateLimited: 0,
      failed: 0,
      latestFailureAt: null,
      done: 0,
      total: 1,
    });

    await (service as any).checkAndResetSession();

    expect(session.getSnapshot().sessionTotal).toBe(1);
    expect(notificationService.notify).not.toHaveBeenCalled();
    expect(gateway.emitStatus).not.toHaveBeenCalled();

    session.reset();
    queueRepo.getStatusSummary.mockResolvedValueOnce({
      queued: 0,
      processing: 0,
      rateLimited: 0,
      failed: 0,
      latestFailureAt: null,
      done: 0,
      total: 0,
    });
    await (service as any).checkAndResetSession();
    expect(gateway.emitStatus).not.toHaveBeenCalled();
  });

  it('does not let a stale drained summary reset newly scheduled session work', async () => {
    session.addToTotal(1);
    let resolveSummary!: (summary: {
      queued: number;
      processing: number;
      rateLimited: number;
      failed: number;
      latestFailureAt: string | null;
      done: number;
      total: number;
    }) => void;
    queueRepo.getStatusSummary.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSummary = resolve;
      }),
    );

    const resetPromise = (service as any).checkAndResetSession();
    session.addToTotal(1);
    resolveSummary({ queued: 0, processing: 0, rateLimited: 0, failed: 0, latestFailureAt: null, done: 0, total: 0 });
    await resetPromise;

    expect(session.getSnapshot()).toMatchObject({ sessionTotal: 2, sessionDone: 0, sessionFailed: 0 });
    expect(notificationService.notify).not.toHaveBeenCalled();
    expect(gateway.emitStatus).not.toHaveBeenCalled();
  });

  it('keeps silent metadata-replace work out of a visible session', async () => {
    session.addToTotal(1);

    await (service as any).processOne(91, 0, 'Background Author', AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);

    expect(session.getSnapshot()).toEqual({
      sessionTotal: 1,
      sessionDone: 0,
      sessionFailed: 0,
      currentItemName: null,
    });
    expect(gateway.emitStatus).not.toHaveBeenCalled();
  });

  it('tells the Jobs area about every tracked transition as an ownerless state change', async () => {
    await service.pause();
    await service.resume();
    await service.cancelPending();

    expect(jobChanges.notify).toHaveBeenCalledTimes(3);
    expect(jobChanges.notify).toHaveBeenCalledWith({ type: 'author-enrichment', ownerId: null, state: true });
  });

  it('tells the Jobs area even without the status socket', async () => {
    const headless = new AuthorEnrichmentOrchestratorService(
      queueRepo as never,
      executor as never,
      enrichmentConfig as never,
      metadataPreferences as never,
      metadataEvents as never,
      session,
      notificationService as never,
      jobChanges as never,
    );

    await headless.pause();

    expect(jobChanges.notify).toHaveBeenCalledWith({ type: 'author-enrichment', ownerId: null, state: true });
    expect(queueRepo.getStatusSummary).not.toHaveBeenCalled();
  });

  it('tells the Jobs area when silent work finally fails, since the failed row counts it, but not when it succeeds', async () => {
    await (service as any).processOne(91, 0, 'Background Author', AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);
    expect(jobChanges.notify).not.toHaveBeenCalled();

    executor.execute.mockResolvedValue({
      kind: 'failed',
      transient: false,
      message: 'gone',
      httpStatus: 404,
      retryAfterMs: null,
      outboundRequests: 1,
    });
    await (service as any).processOne(92, 0, 'Background Author', AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);

    expect(jobChanges.notify).toHaveBeenCalledTimes(1);
    expect(gateway.emitStatus).not.toHaveBeenCalled();
  });

  it('keeps a silent retry out of the Jobs area until it gives up', async () => {
    executor.execute.mockResolvedValue({
      kind: 'failed',
      transient: true,
      message: 'busy',
      httpStatus: 503,
      retryAfterMs: null,
      outboundRequests: 1,
    });

    await (service as any).processOne(93, 0, 'Background Author', AUTHOR_ENRICHMENT_REASONS.METADATA_REPLACE);

    expect(queueRepo.markFailed).toHaveBeenCalledWith(expect.objectContaining({ authorId: 93, nextAttemptAt: expect.any(Date) }));
    expect(jobChanges.notify).not.toHaveBeenCalled();
  });

  it('pollOnce catches unexpected errors and does not re-throw', async () => {
    queueRepo.recoverStuckProcessing.mockRejectedValue(new Error('DB "connection" lost\nnewline'));

    await expect((service as any).pollOnce()).resolves.toBeUndefined();
    expect((service as any).running).toBe(false);
  });

  it('pollOnce resets running flag in finally even on error', async () => {
    queueRepo.fetchDue.mockRejectedValue(new Error('unexpected'));

    (service as any).running = false;
    await (service as any).pollOnce();

    expect((service as any).running).toBe(false);
  });

  it('processOne logs retry attempt and marks failed with nextAttemptAt', async () => {
    executor.execute.mockResolvedValue({
      kind: 'failed',
      message: 'rate limited: "429" response\nnewline',
      provider: 'audnexus',
      httpStatus: 429,
      retryAfterMs: 60_000,
      transient: true,
      descriptionUpdated: false,
      imageUpdated: false,
    });

    await (service as any).processOne(55, 0);

    expect(queueRepo.markFailed).toHaveBeenCalledWith(expect.objectContaining({ authorId: 55, nextAttemptAt: expect.any(Date) }));
  });
});
