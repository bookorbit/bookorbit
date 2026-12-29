import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadingAttemptService } from './reading-attempt.service';
import { ReadingAttemptEventsService } from './reading-attempt-events.service';
import { makeFakeRepo } from '../../../test/helpers/reading-attempt-repository.fake';

describe('ReadingAttemptService', () => {
  let fake: ReturnType<typeof makeFakeRepo>;
  let service: ReadingAttemptService;

  beforeEach(() => {
    fake = makeFakeRepo();
    service = new ReadingAttemptService(fake.repo as never, new ReadingAttemptEventsService());
  });

  it('creates a placeholder completion before a legacy manual reread', async () => {
    const result = await service.applyManualStatus(1, 10, 'rereading', undefined, undefined, '2026-07-12');

    expect(fake.rows).toHaveLength(2);
    expect(fake.rows[0]).toMatchObject({ outcome: 'completed', startedOn: null, endedOn: null, origin: 'migration' });
    expect(fake.rows[1]).toMatchObject({ outcome: null, startedOn: '2026-07-12', origin: 'manual' });
    expect(result.status).toBe('rereading');
  });

  it('does not create a reread from weak activity after completion', async () => {
    await fake.repo.create(
      {},
      {
        userId: 1,
        bookId: 10,
        startedOn: '2025-01-01',
        endedOn: '2025-01-10',
        outcome: 'completed',
        origin: 'manual',
      },
    );

    await expect(
      service.recordActivity({
        userId: 1,
        bookId: 10,
        occurredOn: '2026-07-12',
        origin: 'kobo',
        progress: 25,
        readingThreshold: 5,
        finishThreshold: 98,
        strongRereadEvidence: false,
      }),
    ).resolves.toBeNull();
    expect(fake.rows).toHaveLength(1);
  });

  describe('sessions a device delivers after its finished state closed the read', () => {
    const lateActivity = (occurredOn: string, progress = 64, openingSession = false) =>
      service.recordActivity({
        userId: 1,
        bookId: 10,
        occurredOn,
        origin: 'bookorbit',
        progress,
        readingThreshold: 5,
        finishThreshold: 98,
        strongRereadEvidence: false,
        openingSession,
        timeZone: 'America/Chicago',
      });
    const finished = (startedOn: string | null) =>
      fake.repo.create({}, { userId: 1, bookId: 10, startedOn, endedOn: '2026-10-17', outcome: 'completed', origin: 'kobo' });

    it('files a session from within the read into it instead of opening another', async () => {
      const read = await finished('2026-10-11');

      await expect(lateActivity('2026-10-16')).resolves.toBeNull();

      expect(fake.rows).toHaveLength(1);
      expect(fake.repo.attachBackfilledSessions).toHaveBeenCalledWith({}, 1, 10, read.id, 'America/Chicago', '2026-10-11', '2026-10-17');
    });

    it.each(['2026-10-17', '2026-10-18'])('does not open a second completed read from a finishing session on %s', async (occurredOn) => {
      await finished('2026-10-11');

      await expect(lateActivity(occurredOn, 100, true)).resolves.toBeNull();

      expect(fake.rows).toHaveLength(1);
    });

    it('does not open a reread from a later session that started near the end', async () => {
      await finished('2026-10-11');

      await expect(lateActivity('2026-10-18', 87.96)).resolves.toBeNull();
      expect(fake.rows).toHaveLength(1);
    });

    it('bounds the files it adopts by the late session itself when the read has no start', async () => {
      const read = await finished(null);

      await lateActivity('2026-10-16');

      expect(fake.repo.attachBackfilledSessions).toHaveBeenCalledWith({}, 1, 10, read.id, 'America/Chicago', '2026-10-16', '2026-10-17');
    });

    it('leaves a session from before the read began unassigned without opening a read', async () => {
      await finished('2026-10-11');

      await expect(lateActivity('2026-10-02')).resolves.toBeNull();

      expect(fake.rows).toHaveLength(1);
      expect(fake.repo.attachBackfilledSessions).not.toHaveBeenCalled();
    });

    it('still opens a reread below the start threshold from an opening session after the finish day', async () => {
      await finished('2026-10-11');

      await expect(lateActivity('2026-10-18', 1, true)).resolves.toMatchObject({ status: 'rereading' });
      expect(fake.rows).toHaveLength(2);
    });
  });

  it('opens a reread from a strong Kobo transition', async () => {
    await fake.repo.create(
      {},
      {
        userId: 1,
        bookId: 10,
        startedOn: '2025-01-01',
        endedOn: '2025-01-10',
        outcome: 'completed',
        origin: 'manual',
      },
    );

    const result = await service.recordActivity({
      userId: 1,
      bookId: 10,
      occurredOn: '2026-07-12',
      origin: 'kobo',
      progress: 1,
      readingThreshold: 5,
      finishThreshold: 98,
      strongRereadEvidence: true,
    });

    expect(result?.status).toBe('rereading');
    expect(fake.rows[1]).toMatchObject({ startedOn: '2026-07-12', outcome: null, origin: 'kobo' });
    expect(fake.projections.at(-1)?.status).toBe('rereading');
  });

  it('records a same-day completion when a strong reread signal first arrives at the finish threshold', async () => {
    await fake.repo.create(
      {},
      {
        userId: 1,
        bookId: 10,
        startedOn: '2025-01-01',
        endedOn: '2025-01-10',
        outcome: 'completed',
        origin: 'manual',
      },
    );

    const result = await service.recordActivity({
      userId: 1,
      bookId: 10,
      occurredOn: '2026-07-12',
      origin: 'kobo',
      progress: 99,
      readingThreshold: 5,
      finishThreshold: 98,
      strongRereadEvidence: true,
    });

    expect(result?.status).toBe('read');
    expect(fake.rows).toHaveLength(2);
    expect(fake.rows[1]).toMatchObject({ startedOn: '2026-07-12', endedOn: '2026-07-12', outcome: 'completed' });
  });

  it('completes the active attempt without creating a duplicate', async () => {
    await fake.repo.create(
      {},
      {
        userId: 1,
        bookId: 10,
        startedOn: '2026-07-01',
        endedOn: null,
        outcome: null,
        origin: 'bookorbit',
      },
    );

    const result = await service.recordActivity({
      userId: 1,
      bookId: 10,
      occurredOn: '2026-07-12',
      origin: 'bookorbit',
      progress: 99,
      readingThreshold: 5,
      finishThreshold: 98,
      strongRereadEvidence: false,
    });

    expect(result?.status).toBe('read');
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]).toMatchObject({ outcome: 'completed', endedOn: '2026-07-12' });
  });

  it.each([
    { progress: 0.94, threshold: 0.95, starts: false },
    { progress: Math.fround(0.95), threshold: 0.95, starts: true },
    { progress: 4.999995, threshold: 5, starts: false },
    { progress: 0, threshold: 0, starts: true },
  ])('applies the first-read boundary at $progress% with a $threshold% threshold', async ({ progress, threshold, starts }) => {
    const result = await service.recordActivity({
      userId: 1,
      bookId: 10,
      occurredOn: '2026-07-12',
      origin: 'bookorbit',
      progress,
      readingThreshold: threshold,
      finishThreshold: 98,
      strongRereadEvidence: false,
    });

    expect(result?.status ?? null).toBe(starts ? 'reading' : null);
    expect(fake.rows).toHaveLength(starts ? 1 : 0);
  });

  it.each([
    { progress: 99.94, expectedStatus: 'reading', expectedOutcome: null },
    { progress: Math.fround(99.95), expectedStatus: 'read', expectedOutcome: 'completed' },
  ])('uses a fractional finish threshold at $progress% progress', async ({ progress, expectedStatus, expectedOutcome }) => {
    const result = await service.recordActivity({
      userId: 1,
      bookId: 10,
      occurredOn: '2026-07-12',
      origin: 'bookorbit',
      progress,
      readingThreshold: 5,
      finishThreshold: 99.95,
      strongRereadEvidence: false,
    });

    expect(result?.status).toBe(expectedStatus);
    expect(fake.rows[0]?.outcome).toBe(expectedOutcome);
  });

  it('keeps repeated manual read operations idempotent', async () => {
    const first = await service.applyManualStatus(1, 10, 'read', '2026-01-01', '2026-01-10', '2026-07-12');
    const second = await service.applyManualStatus(1, 10, 'read', undefined, undefined, '2026-07-12');
    expect(fake.rows).toHaveLength(1);
    expect(first.status).toBe('read');
    expect(second.status).toBe('read');
  });

  describe('manual lifecycle dates without an explicit status', () => {
    it.each(['unread', 'want_to_read'] as const)('opens a reading attempt when a start date is set from %s', async (status) => {
      const result = await service.applyManualStatus(1, 10, status, '2026-01-10', undefined, '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-10', endedOn: null, outcome: null, origin: 'manual' });
      expect(result).toMatchObject({ status: 'reading', startedAt: '2026-01-10', finishedAt: null });
      expect(fake.projections.at(-1)).toMatchObject({ status: 'reading', startedAt: new Date('2026-01-10T00:00:00.000Z'), finishedAt: null });
    });

    it('creates a completed attempt when both dates are set on an unread book', async () => {
      const result = await service.applyManualStatus(1, 10, 'unread', '2026-01-10', '2026-02-01', '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-10', endedOn: '2026-02-01', outcome: 'completed', origin: 'manual' });
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-01-10', finishedAt: '2026-02-01' });
    });

    it('creates a completed attempt with an unknown start when only a finish date is set', async () => {
      const result = await service.applyManualStatus(1, 10, 'unread', undefined, '2026-02-01', '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: null, endedOn: '2026-02-01', outcome: 'completed' });
      expect(result).toMatchObject({ status: 'read', startedAt: null, finishedAt: '2026-02-01' });
    });

    it.each(['reading', 'rereading', 'on_hold'] as const)('completes an active %s attempt when a finish date is set', async (status) => {
      if (status === 'rereading') {
        await fake.repo.create(
          {},
          {
            userId: 1,
            bookId: 10,
            startedOn: '2025-01-01',
            endedOn: '2025-01-10',
            outcome: 'completed',
            origin: 'manual',
          },
        );
      }
      await fake.repo.createActive({}, { userId: 1, bookId: 10, startedOn: '2026-01-10', origin: 'manual' });

      const result = await service.applyManualStatus(1, 10, status, undefined, '2026-02-01', '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows.at(-1)).toMatchObject({ startedOn: '2026-01-10', endedOn: '2026-02-01', outcome: 'completed' });
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-01-10', finishedAt: '2026-02-01' });
      expect(fake.projections.at(-1)?.status).toBe('read');
    });

    it('clears a completed attempt finish date without reopening it', async () => {
      await fake.repo.create(
        {},
        {
          userId: 1,
          bookId: 10,
          startedOn: '2026-01-10',
          endedOn: '2026-02-01',
          outcome: 'completed',
          origin: 'manual',
        },
      );

      const result = await service.applyManualStatus(1, 10, 'read', undefined, null, '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows[0]).toMatchObject({ endedOn: null, outcome: 'completed' });
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-01-10', finishedAt: null });
      expect(fake.rows.filter((row) => row.outcome === null)).toHaveLength(0);
    });

    it('edits the start date of the latest completed attempt without reopening it', async () => {
      await fake.repo.create(
        {},
        {
          userId: 1,
          bookId: 10,
          startedOn: '2026-01-10',
          endedOn: '2026-02-01',
          outcome: 'completed',
          origin: 'manual',
        },
      );

      const result = await service.applyManualStatus(1, 10, 'read', '2026-01-05', undefined, '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-05', endedOn: '2026-02-01', outcome: 'completed' });
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-01-05', finishedAt: '2026-02-01' });
    });

    it('treats clearing absent dates without an attempt as a no-op', async () => {
      const result = await service.applyManualStatus(1, 10, 'unread', null, null, '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows).toHaveLength(0);
      expect(fake.repo.create).not.toHaveBeenCalled();
      expect(fake.repo.createActive).not.toHaveBeenCalled();
      expect(fake.repo.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: 'unread', startedAt: null, finishedAt: null });
    });

    it('validates the resolved attempt before changing an existing date', async () => {
      await fake.repo.create(
        {},
        {
          userId: 1,
          bookId: 10,
          startedOn: '2026-01-10',
          endedOn: '2026-02-01',
          outcome: 'completed',
          origin: 'manual',
        },
      );

      await expect(
        service.applyManualStatus(1, 10, 'read', '2026-02-02', undefined, '2026-07-12', { statusWasExplicit: false }),
      ).rejects.toMatchObject({ response: { errorCode: 'READING_DATES_INVALID_ORDER' } });
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-10', endedOn: '2026-02-01', outcome: 'completed' });
      expect(fake.repo.update).not.toHaveBeenCalled();
    });

    it('rejects an explicit active status combined with a finish date before writing', async () => {
      await expect(service.applyManualStatus(1, 10, 'reading', '2026-01-10', '2026-02-01', '2026-07-12')).rejects.toMatchObject({
        response: { errorCode: 'READING_DATES_STATUS_CONFLICT' },
      });

      expect(fake.rows).toHaveLength(0);
    });

    it('creates one completed attempt for an explicit read status with both dates', async () => {
      const result = await service.applyManualStatus(1, 10, 'read', '2026-01-10', '2026-02-01', '2026-07-12');

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-10', endedOn: '2026-02-01', outcome: 'completed' });
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-01-10', finishedAt: '2026-02-01' });
    });

    it('completes an abandoned attempt when a finish date is set', async () => {
      await fake.repo.create({}, { userId: 1, bookId: 10, startedOn: '2026-01-10', endedOn: '2026-01-20', outcome: 'abandoned', origin: 'manual' });

      const result = await service.applyManualStatus(1, 10, 'abandoned', undefined, '2026-02-01', '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-10', endedOn: '2026-02-01', outcome: 'completed' });
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-01-10', finishedAt: '2026-02-01' });
    });

    it('mutates and projects in one repository transaction', async () => {
      await service.applyManualStatus(1, 10, 'unread', '2026-01-10', '2026-02-01', '2026-07-12', {
        statusWasExplicit: false,
      });

      expect(fake.repo.transaction).toHaveBeenCalledOnce();
      expect(fake.repo.create).toHaveBeenCalledWith(fake.transactionContext, expect.any(Object));
      expect(fake.repo.project).toHaveBeenCalledWith(fake.transactionContext, 1, 10, expect.objectContaining({ status: 'read' }));
    });
  });

  describe('lifecycle-clearing projections', () => {
    it.each(['unread', 'want_to_read'] as const)('keeps %s free of lifecycle dates it cannot own', async (status) => {
      await service.applyManualStatus(1, 10, 'read', '2026-01-10', '2026-02-01', '2026-07-12');

      const result = await service.applyManualStatus(1, 10, status, undefined, undefined, '2026-07-12');

      expect(result).toMatchObject({ status, startedAt: null, finishedAt: null });
      expect(fake.projections.at(-1)).toMatchObject({ status, startedAt: null, finishedAt: null });
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-10', endedOn: '2026-02-01', outcome: 'completed' });
    });

    it('does not project a historical attempt onto a book the reader marked unread', async () => {
      fake.repo.findStatus.mockResolvedValue({ status: 'unread' });

      await service.createHistorical(1, 10, { startedOn: '2026-01-10', endedOn: '2026-02-01', outcome: 'completed' });

      expect(fake.projections.at(-1)).toMatchObject({ status: 'unread', startedAt: null, finishedAt: null });
    });
  });

  it('edits the latest completed dates without creating another completion', async () => {
    await service.applyManualStatus(1, 10, 'read', '2026-01-01', '2026-01-10', '2026-07-12');
    const result = await service.applyManualStatus(1, 10, 'read', undefined, '2026-01-12', '2026-07-12');

    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]?.endedOn).toBe('2026-01-12');
    expect(result.finishedAt).toBe('2026-01-12');
  });

  it('keeps an active reread on hold without changing it to rereading', async () => {
    await service.applyManualStatus(1, 10, 'read', '2025-01-01', '2025-01-10', '2026-07-12');
    await service.applyManualStatus(1, 10, 'rereading', undefined, undefined, '2026-07-12');
    const result = await service.applyManualStatus(1, 10, 'on_hold', undefined, undefined, '2026-07-12');
    expect(result.status).toBe('on_hold');
  });

  describe('activity reported for a book on hold', () => {
    // The fake repository records every status at 2026-07-12T12:00Z.
    const report = (activity: { occurredAt?: Date; positionUnchanged?: boolean; progress?: number }) =>
      service.recordActivity({
        userId: 1,
        bookId: 10,
        occurredOn: '2026-07-12',
        origin: 'koreader',
        progress: 45,
        readingThreshold: 5,
        finishThreshold: 98,
        strongRereadEvidence: false,
        ...activity,
      });

    beforeEach(async () => {
      await service.applyManualStatus(1, 10, 'on_hold', undefined, undefined, '2026-07-12');
    });

    it.each([
      ['reading from before the hold', { occurredAt: new Date('2026-07-12T11:59:59.000Z') }],
      ['a finish from before the hold', { occurredAt: new Date('2026-07-12T11:59:59.000Z'), progress: 100 }],
      ['the place it was already at', { occurredAt: new Date('2026-07-12T12:05:00.000Z'), positionUnchanged: true }],
    ])('stays on hold for %s', async (_label, activity) => {
      await expect(report(activity)).resolves.toBeNull();

      expect(fake.projections.at(-1)?.status).toBe('on_hold');
      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ outcome: null, endedOn: null });
    });

    it('resumes the same read when reading continues after the hold', async () => {
      const result = await report({ occurredAt: new Date('2026-07-12T12:05:00.000Z') });

      expect(result?.status).toBe('reading');
      expect(fake.rows).toHaveLength(1);
    });
  });

  it('rejects an end date before the start date', async () => {
    await expect(service.createHistorical(1, 10, { startedOn: '2026-07-12', endedOn: '2026-07-01', outcome: 'completed' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('lists each read with its own CAWPILE scores and no raw score columns', async () => {
    const base = {
      id: 1,
      bookId: 10,
      startedOn: '2026-01-01',
      endedOn: '2026-01-10',
      outcome: 'completed' as const,
      origin: 'manual' as const,
      externalProvider: null,
      externalId: null,
      totalSessions: 2,
      totalSeconds: 600,
      createdAt: new Date('2026-01-10T00:00:00.000Z'),
      updatedAt: new Date('2026-01-10T00:00:00.000Z'),
    };
    const unscored = {
      cawpileVariant: null,
      cawpileC: null,
      cawpileA: null,
      cawpileW: null,
      cawpileP: null,
      cawpileI: null,
      cawpileL: null,
      cawpileE: null,
    };
    const scored = { cawpileVariant: 'fiction' as const, cawpileC: 9, cawpileA: 8, cawpileW: 9, cawpileP: 7, cawpileI: 8, cawpileL: 8, cawpileE: 10 };
    fake.repo.list.mockResolvedValueOnce({
      items: [
        { ...base, rating: 4, ratingExact: null, ...scored },
        { ...base, id: 2, rating: 2, ratingExact: null, ...unscored },
      ],
      total: 2,
    } as never);

    const { items } = await service.list(1, 10);

    expect(items.map((item) => item.cawpile)).toEqual([
      { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 },
      null,
    ]);
    expect(items.map((item) => item.rating)).toEqual([4, 2]);
    expect(Object.keys(items[0]!).filter((key) => key.startsWith('cawpile') && key !== 'cawpile')).toEqual([]);
  });

  it('answers an edited read without raw score columns', async () => {
    const created = await service.createHistorical(1, 10, { startedOn: '2026-01-01', endedOn: '2026-01-10', outcome: 'completed' });
    Object.assign(fake.rows[0]!, {
      cawpileVariant: 'nonfiction',
      cawpileC: 5,
      cawpileA: 5,
      cawpileW: 5,
      cawpileP: 5,
      cawpileI: 5,
      cawpileL: 5,
      cawpileE: 5,
      cawpileScoreTenths: 50,
    });

    const updated = await service.update(1, 10, created.id, { startedOn: '2026-01-02' });

    expect(created.cawpile).toBeNull();
    expect(updated.cawpile).toEqual({ variant: 'nonfiction', scores: { c: 5, a: 5, w: 5, p: 5, i: 5, l: 5, e: 5 }, score: 5 });
    expect(Object.keys(updated).filter((key) => key.startsWith('cawpile') && key !== 'cawpile')).toEqual([]);
  });

  it('returns not found when deleting an inaccessible attempt', async () => {
    await expect(service.delete(1, 10, 999)).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('merging a read with the one before it', () => {
    const add = (startedOn: string | null, endedOn: string | null, extra: Record<string, unknown> = {}) =>
      fake.repo.create({}, { userId: 1, bookId: 10, startedOn, endedOn, outcome: 'completed', origin: 'bookorbit', ...extra } as never);

    it('leaves one read over both spans and shows its dates on the book', async () => {
      const first = await add('2026-09-30', '2026-11-02');
      const second = await add('2026-11-03', '2026-11-04');

      await expect(service.mergeWithPrevious(1, 10, second.id, first.id)).resolves.toBeNull();

      expect(fake.repo.absorb).toHaveBeenCalledWith({}, 1, second.id, first.id, expect.anything());
      expect(fake.rows.filter((row) => row.deletedAt === null)).toEqual([
        expect.objectContaining({ id: second.id, startedOn: '2026-09-30', endedOn: '2026-11-04', outcome: 'completed' }),
      ]);
      expect(fake.projections.at(-1)).toMatchObject({
        status: 'read',
        startedAt: new Date('2026-09-30T00:00:00.000Z'),
        finishedAt: new Date('2026-11-04T00:00:00.000Z'),
      });
    });

    it('puts a book back in progress when the later read is still open', async () => {
      const finished = await add('2026-09-30', '2026-11-02');
      const open = await add('2026-11-03', null, { outcome: null });

      await service.mergeWithPrevious(1, 10, open.id, finished.id);

      expect(open).toMatchObject({ startedOn: '2026-09-30', endedOn: null, outcome: null });
      expect(fake.projections.at(-1)).toMatchObject({ status: 'reading', startedAt: new Date('2026-09-30T00:00:00.000Z'), finishedAt: null });
      expect(fake.repo.linkSessionsToRead).not.toHaveBeenCalled();
    });

    it('also takes sessions that belonged to neither read but fall in the merged one', async () => {
      const first = await add('2026-09-30', '2026-11-02');
      const second = await add('2026-11-05', '2026-11-06');

      await service.mergeWithPrevious(1, 10, second.id, first.id);

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledWith({}, 1, 10, second.id, 'UTC');
      expect(fake.repo.absorb.mock.invocationCallOrder[0]).toBeLessThan(fake.repo.linkSessionsToRead.mock.invocationCallOrder[0]!);
    });

    it('passes on the stars it took over only when the book follows this read', async () => {
      const first = await add('2026-01-01', '2026-01-10', { rating: 5, ratingExact: 4.5 });
      const second = await add('2026-01-11', '2026-01-12', { rating: null });
      const third = await add('2026-01-13', '2026-01-14', { rating: null });

      await expect(service.mergeWithPrevious(1, 10, second.id, first.id)).resolves.toBeNull();
      await expect(service.mergeWithPrevious(1, 10, third.id, second.id)).resolves.toEqual({ rating: 4.5, cawpile: undefined });
      expect(third).toMatchObject({ rating: 5, ratingExact: 4.5 });
    });

    it('refuses a history that changed since the reader saw it', async () => {
      const first = await add('2026-01-01', '2026-01-10');
      const between = await add('2026-01-11', '2026-01-12');
      const last = await add('2026-01-13', '2026-01-14');

      await expect(service.mergeWithPrevious(1, 10, last.id, first.id)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.mergeWithPrevious(1, 10, first.id, between.id)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.mergeWithPrevious(1, 10, last.id, last.id)).rejects.toBeInstanceOf(ConflictException);
      expect(fake.repo.absorb).not.toHaveBeenCalled();
      expect(fake.projections).toHaveLength(0);
    });

    it("does not reach another reader's attempts", async () => {
      const first = await add('2026-01-01', '2026-01-10');
      const second = await add('2026-01-11', '2026-01-12');

      await expect(service.mergeWithPrevious(2, 10, second.id, first.id)).rejects.toBeInstanceOf(NotFoundException);
      expect(fake.repo.absorb).not.toHaveBeenCalled();
    });

    it('tells the caches that count finished reads', async () => {
      const events = new ReadingAttemptEventsService();
      const notifyChanged = vi.spyOn(events, 'notifyChanged');
      service = new ReadingAttemptService(fake.repo as never, events);
      const first = await add('2026-01-01', '2026-01-10');
      const second = await add('2026-01-11', '2026-01-12');

      await service.mergeWithPrevious(1, 10, second.id, first.id);

      expect(notifyChanged).toHaveBeenCalledExactlyOnceWith(1);
    });
  });

  it('does not resurrect a tombstoned Hardcover read', async () => {
    const row = await fake.repo.create(
      {},
      {
        userId: 1,
        bookId: 10,
        startedOn: '2025-01-01',
        endedOn: '2025-01-10',
        outcome: 'completed',
        origin: 'hardcover',
        externalProvider: 'hardcover',
        externalId: '77',
      },
    );
    row.deletedAt = new Date();

    await service.importExternalRead(1, 10, {
      provider: 'hardcover',
      externalId: '77',
      startedOn: '2025-01-01',
      endedOn: '2025-01-11',
    });

    expect(row.endedOn).toBe('2025-01-10');
  });

  describe('closing an attempt that a skewed device clock started in the future', () => {
    it('ends a completed attempt on its own start date instead of an earlier today', async () => {
      const active = await fake.repo.createActive({}, { userId: 1, bookId: 10, startedOn: '2026-11-01', origin: 'kobo' });

      const result = await service.applyManualStatus(1, 10, 'read', undefined, undefined, '2026-07-12');

      expect(active.endedOn).toBe('2026-11-01');
      expect(active.outcome).toBe('completed');
      expect(result.status).toBe('read');
    });

    it('ends an implicitly abandoned attempt on its own start date', async () => {
      const active = await fake.repo.createActive({}, { userId: 1, bookId: 10, startedOn: '2026-11-01', origin: 'kobo' });

      await service.applyManualStatus(1, 10, 'unread', undefined, undefined, '2026-07-12');

      expect(active.endedOn).toBe('2026-11-01');
      expect(active.outcome).toBe('abandoned');
    });

    it('ends a newly created closed attempt on its own start date', async () => {
      await service.applyManualStatus(1, 10, 'read', '2026-11-01', undefined, '2026-07-12');

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-11-01', endedOn: '2026-11-01', outcome: 'completed' });
    });

    it('ends an automatic completion on its own start date', async () => {
      const active = await fake.repo.createActive({}, { userId: 1, bookId: 10, startedOn: '2026-11-01', origin: 'kobo' });

      const result = await service.recordActivity({
        userId: 1,
        bookId: 10,
        occurredOn: '2026-07-12',
        origin: 'kobo',
        progress: 100,
        readingThreshold: 5,
        finishThreshold: 98,
        strongRereadEvidence: false,
      });

      expect(active.endedOn).toBe('2026-11-01');
      expect(active.outcome).toBe('completed');
      expect(result?.status).toBe('read');
    });

    it('still ends on today when the attempt started in the past', async () => {
      const active = await fake.repo.createActive({}, { userId: 1, bookId: 10, startedOn: '2026-01-05', origin: 'kobo' });

      await service.applyManualStatus(1, 10, 'read', undefined, undefined, '2026-07-12');

      expect(active.endedOn).toBe('2026-07-12');
    });

    it('rejects an explicitly supplied end date before the active start date', async () => {
      const active = await fake.repo.createActive({}, { userId: 1, bookId: 10, startedOn: '2026-11-01', origin: 'kobo' });

      await expect(service.applyManualStatus(1, 10, 'read', undefined, '2026-07-12', '2026-07-12')).rejects.toBeInstanceOf(BadRequestException);

      expect(active).toMatchObject({ startedOn: '2026-11-01', endedOn: null, outcome: null });
      expect(fake.repo.update).not.toHaveBeenCalled();
    });
  });

  describe('sessions stored before their finished read existed (#2656)', () => {
    const inferStart = (startedOn: string) =>
      fake.repo.inferStarts.mockImplementation((_tx: unknown, _userId: unknown, _bookId: unknown, ids: unknown) => {
        const inferred = fake.rows.filter((row) => (ids as number[]).includes(row.id) && row.startedOn === null);
        for (const row of inferred) row.startedOn = startedOn;
        return Promise.resolve(inferred.map((row) => ({ id: row.id, startedOn })));
      });

    beforeEach(() => {
      fake.repo.linkSessionsToRead.mockResolvedValue(42);
    });

    it('files them under a read a device reports finished and takes its start from the earliest', async () => {
      inferStart('2026-06-24');

      const result = await service.applyManualStatus(1, 10, 'read', undefined, '2026-09-02', '2026-09-19', { timeZone: 'Europe/Warsaw' });

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledWith({}, 1, 10, fake.rows[0]!.id, 'Europe/Warsaw');
      expect(fake.repo.inferStarts).toHaveBeenCalledWith({}, 1, 10, [fake.rows[0]!.id], 'Europe/Warsaw');
      expect(fake.repo.findUserTimeZone).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-06-24', finishedAt: '2026-09-02' });
      expect(fake.projections.at(-1)?.startedAt).toEqual(new Date('2026-06-24T00:00:00.000Z'));
    });

    it("looks up the reader's timezone when the caller has none", async () => {
      fake.repo.findUserTimeZone.mockResolvedValue('America/Chicago');

      await service.applyManualStatus(1, 10, 'read', undefined, '2026-09-02', '2026-09-19');

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledWith({}, 1, 10, fake.rows[0]!.id, 'America/Chicago');
    });

    it('keeps a start the caller stated, empty or not', async () => {
      await service.applyManualStatus(1, 10, 'read', null, '2026-09-02', '2026-09-19', { timeZone: 'UTC' });
      await service.applyManualStatus(1, 11, 'read', '2026-08-01', '2026-09-02', '2026-09-19', { timeZone: 'UTC' });

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledTimes(2);
      expect(fake.repo.inferStarts).not.toHaveBeenCalled();
      expect(fake.rows.map((row) => row.startedOn)).toEqual([null, '2026-08-01']);
    });

    it('leaves reads alone when a status repeats without changing them', async () => {
      await service.applyManualStatus(1, 10, 'read', undefined, '2026-09-02', '2026-09-19', { timeZone: 'UTC' });
      fake.repo.linkSessionsToRead.mockClear();

      await service.applyManualStatus(1, 10, 'read', undefined, undefined, '2026-09-20', { timeZone: 'UTC' });

      expect(fake.repo.linkSessionsToRead).not.toHaveBeenCalled();
    });

    it('gives an active read nothing, since its sessions join it as they are stored', async () => {
      await service.applyManualStatus(1, 10, 'reading', undefined, undefined, '2026-09-19', { timeZone: 'UTC' });

      expect(fake.rows[0]).toMatchObject({ outcome: null });
      expect(fake.repo.linkSessionsToRead).not.toHaveBeenCalled();
    });

    it('files them under a read that progress first reports finished', async () => {
      inferStart('2026-06-24');

      const result = await service.recordActivity({
        userId: 1,
        bookId: 10,
        occurredOn: '2026-09-02',
        origin: 'koreader',
        progress: 100,
        readingThreshold: 5,
        finishThreshold: 98,
        strongRereadEvidence: false,
        timeZone: 'Europe/Warsaw',
      });

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledWith({}, 1, 10, fake.rows[0]!.id, 'Europe/Warsaw');
      expect(result).toMatchObject({ status: 'read', startedAt: '2026-06-24', finishedAt: '2026-09-02' });
    });

    it('files them when a read is added to the log, inferring the start only when none was given', async () => {
      inferStart('2026-06-24');

      const unstated = await service.createHistorical(1, 10, { endedOn: '2026-09-02', outcome: 'completed' });
      const cleared = await service.createHistorical(1, 11, { startedOn: null, endedOn: '2026-09-02', outcome: 'completed' });

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledTimes(2);
      expect(unstated.startedOn).toBe('2026-06-24');
      expect(cleared.startedOn).toBeNull();
    });

    it('files them when a read is saved again, so a read left without them can be repaired', async () => {
      const read = await fake.repo.create(
        {},
        { userId: 1, bookId: 10, startedOn: null, endedOn: '2026-09-02', outcome: 'completed', origin: 'manual' },
      );
      inferStart('2026-06-24');

      const repaired = await service.update(1, 10, read.id, { endedOn: '2026-09-02' });

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledWith({}, 1, 10, read.id, 'UTC');
      expect(repaired.startedOn).toBe('2026-06-24');
      expect(fake.projections.at(-1)?.startedAt).toEqual(new Date('2026-06-24T00:00:00.000Z'));

      fake.repo.inferStarts.mockClear();
      await service.update(1, 10, read.id, { startedOn: null });
      expect(fake.repo.inferStarts).not.toHaveBeenCalled();
    });

    it('files them under a Hardcover read but keeps the dates Hardcover brought', async () => {
      await service.importExternalRead(1, 10, { provider: 'hardcover', externalId: 'read-1', startedOn: null, endedOn: '2026-09-02' });

      expect(fake.repo.linkSessionsToRead).toHaveBeenCalledWith({}, 1, 10, fake.rows[0]!.id, 'UTC');
      expect(fake.repo.inferStarts).not.toHaveBeenCalled();
      expect(fake.rows[0]!.startedOn).toBeNull();
    });
  });
});
