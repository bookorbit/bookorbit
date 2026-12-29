import { InternalServerErrorException } from '@nestjs/common';
import type { ReadStatus, ReadStatusSource } from '@bookorbit/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserBookStatusRow } from '../../db/schema';
import { ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED } from '../achievement/achievement-events.service';
import { UserBookStatusRepository } from './user-book-status.repository';
import type { SessionBoundaries } from './user-book-status.repository';
import { UserBookStatusService } from './user-book-status.service';

function makeRow(overrides: Partial<UserBookStatusRow> = {}): UserBookStatusRow {
  return {
    userId: 1,
    bookId: 10,
    status: 'unread',
    source: 'auto',
    startedAt: null,
    finishedAt: null,
    updatedAt: new Date('2024-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

const mockRepo = {
  findOne: vi.fn<(...args: [number, number]) => Promise<UserBookStatusRow | null>>(),
  findByBookIds: vi.fn<(...args: [number, number[]]) => Promise<UserBookStatusRow[]>>(),
  upsert: vi.fn<(...args: [number, number, ReadStatus, ReadStatusSource, Date, (UserBookStatusRow | null)?]) => Promise<void>>(),
  upsertState:
    vi.fn<
      (
        ...args: [number, number, { status: ReadStatus; source: ReadStatusSource; startedAt: Date | null; finishedAt: Date | null; updatedAt: Date }]
      ) => Promise<void>
    >(),
  findSessionBoundariesForBook: vi.fn<(...args: [number, number]) => Promise<SessionBoundaries>>(),
  findUserTimeZone: vi.fn<(...args: [number]) => Promise<string>>(),
};
const mockAchievementEvents = {
  emit: vi.fn(),
};
const mockKoboProjection = {
  isEnabled: vi.fn<(...args: [number]) => Promise<boolean>>(),
  project: vi.fn<(...args: [number, number[], ReadStatus]) => Promise<number[]>>(),
};

let service: UserBookStatusService;

beforeEach(() => {
  vi.clearAllMocks();
  mockRepo.findOne.mockResolvedValue(null);
  mockRepo.findByBookIds.mockResolvedValue([]);
  mockRepo.upsert.mockResolvedValue(undefined);
  mockRepo.upsertState.mockResolvedValue(undefined);
  mockRepo.findSessionBoundariesForBook.mockResolvedValue({ firstStartedAt: null, lastEndedAt: null });
  mockRepo.findUserTimeZone.mockResolvedValue('UTC');
  mockKoboProjection.isEnabled.mockResolvedValue(true);
  mockKoboProjection.project.mockResolvedValue([]);
  service = new UserBookStatusService(mockRepo as unknown as UserBookStatusRepository, mockAchievementEvents as never, mockKoboProjection as never);
});

describe('setManual', () => {
  it('preserves existing dates while setting status and source to manual', async () => {
    const started = new Date('2026-04-01T00:00:00.000Z');
    const finished = new Date('2026-04-10T00:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ startedAt: started, finishedAt: finished, status: 'reading', source: 'auto' }));

    await service.setManual(1, 10, 'reading');

    expect(mockRepo.upsertState).toHaveBeenCalledOnce();
    const [userId, bookId, state] = mockRepo.upsertState.mock.calls[0];
    expect(userId).toBe(1);
    expect(bookId).toBe(10);
    expect(state).toMatchObject({
      status: 'reading',
      source: 'manual',
      startedAt: started,
      finishedAt: finished,
    });
    expect(state.updatedAt).toBeInstanceOf(Date);
    expect(mockRepo.upsert).not.toHaveBeenCalled();
    expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
  });

  it('seeds startedAt from sessions when no existing row has a date', async () => {
    const firstSession = new Date('2024-06-01T10:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(null);
    mockRepo.findSessionBoundariesForBook.mockResolvedValue({ firstStartedAt: firstSession, lastEndedAt: new Date('2024-12-01T22:00:00.000Z') });

    await service.setManual(1, 10, 'reading');

    expect(mockRepo.findSessionBoundariesForBook).toHaveBeenCalledOnce();
    expect(mockRepo.upsertState).toHaveBeenCalledOnce();
    expect(mockRepo.upsertState.mock.calls[0]?.[2]).toMatchObject({
      status: 'reading',
      source: 'manual',
      startedAt: firstSession,
      finishedAt: null,
    });
  });

  it('seeds startedAt and finishedAt from sessions when status is read and existing has null dates', async () => {
    const firstSession = new Date('2024-06-01T10:00:00.000Z');
    const lastSession = new Date('2024-12-01T22:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ startedAt: null, finishedAt: null, status: 'reading', source: 'auto' }));
    mockRepo.findSessionBoundariesForBook.mockResolvedValue({ firstStartedAt: firstSession, lastEndedAt: lastSession });

    await service.setManual(1, 10, 'read');

    expect(mockRepo.findSessionBoundariesForBook).toHaveBeenCalledOnce();
    expect(mockRepo.upsertState.mock.calls[0]?.[2]).toMatchObject({
      status: 'read',
      source: 'manual',
      startedAt: firstSession,
      finishedAt: lastSession,
    });
  });

  it('does not fetch session boundaries when existing row already has startedAt', async () => {
    const started = new Date('2026-04-01T00:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ startedAt: started, finishedAt: null, status: 'reading', source: 'auto' }));

    await service.setManual(1, 10, 'reading');

    expect(mockRepo.findSessionBoundariesForBook).not.toHaveBeenCalled();
  });
});

describe('updateManual', () => {
  it('updates only provided fields and preserves omitted values', async () => {
    const existingStarted = new Date('2026-04-01T00:00:00.000Z');
    const existingFinished = new Date('2026-04-15T00:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'read', source: 'auto', startedAt: existingStarted, finishedAt: existingFinished }));

    const nextStarted = new Date('2026-04-02T00:00:00.000Z');
    const result = await service.updateManual(1, 10, { startedAt: nextStarted });

    expect(mockRepo.upsertState).toHaveBeenCalledOnce();
    expect(mockRepo.upsertState.mock.calls[0]?.[2]).toMatchObject({
      status: 'read',
      source: 'manual',
      startedAt: nextStarted,
      finishedAt: existingFinished,
    });
    expect(result.status).toBe('read');
    expect(result.startedAt).toBe(nextStarted.toISOString());
    expect(result.finishedAt).toBe(existingFinished.toISOString());
  });

  it('allows explicit null clearing for date fields', async () => {
    const existingStarted = new Date('2026-04-01T00:00:00.000Z');
    const existingFinished = new Date('2026-04-15T00:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'read', source: 'manual', startedAt: existingStarted, finishedAt: existingFinished }));

    const result = await service.updateManual(1, 10, { startedAt: null, finishedAt: null });

    expect(mockRepo.upsertState).toHaveBeenCalledOnce();
    expect(mockRepo.upsertState.mock.calls[0]?.[2]).toMatchObject({
      status: 'read',
      startedAt: null,
      finishedAt: null,
    });
    expect(result.startedAt).toBeNull();
    expect(result.finishedAt).toBeNull();
  });

  it('does not persist a no-op clear when no row exists', async () => {
    mockRepo.findOne.mockResolvedValue(null);

    const result = await service.updateManual(1, 10, { startedAt: null, finishedAt: null });

    expect(mockRepo.upsertState).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'unread',
      source: 'manual',
      startedAt: null,
      finishedAt: null,
    });
    expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
  });

  it('emits achievement event only when a status patch changes the status', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'unread', source: 'auto' }));

    await service.updateManual(1, 10, { status: 'reading' });
    expect(mockAchievementEvents.emit).toHaveBeenCalledOnce();

    vi.clearAllMocks();
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'manual' }));

    await service.updateManual(1, 10, { startedAt: new Date('2026-04-01T00:00:00.000Z') });
    expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
  });

  it('clears existing lifecycle dates and does not fetch boundaries for unread and want_to_read statuses', async () => {
    mockRepo.findSessionBoundariesForBook.mockResolvedValue({
      firstStartedAt: new Date('2024-06-01T10:00:00.000Z'),
      lastEndedAt: new Date('2024-12-01T22:00:00.000Z'),
    });

    for (const status of ['unread', 'want_to_read'] as const) {
      vi.clearAllMocks();
      mockRepo.findOne.mockResolvedValue(
        makeRow({
          startedAt: new Date('2024-06-01T10:00:00.000Z'),
          finishedAt: new Date('2024-12-01T22:00:00.000Z'),
          status: 'reading',
          source: 'auto',
        }),
      );
      mockRepo.upsertState.mockResolvedValue(undefined);
      mockRepo.findSessionBoundariesForBook.mockResolvedValue({
        firstStartedAt: new Date('2024-06-01T10:00:00.000Z'),
        lastEndedAt: new Date('2024-12-01T22:00:00.000Z'),
      });

      const result = await service.updateManual(1, 10, { status });

      expect(mockRepo.findSessionBoundariesForBook).not.toHaveBeenCalled();
      expect(mockRepo.upsertState).toHaveBeenCalledWith(
        1,
        10,
        expect.objectContaining({ status, source: 'manual', startedAt: null, finishedAt: null }),
      );
      expect(result.startedAt).toBeNull();
      expect(result.finishedAt).toBeNull();
    }
  });

  it('does not seed finishedAt when the last session ended before the explicit startedAt', async () => {
    mockRepo.findOne.mockResolvedValue(null);
    mockRepo.findSessionBoundariesForBook.mockResolvedValue({
      firstStartedAt: new Date('2024-06-01T10:00:00.000Z'),
      lastEndedAt: new Date('2024-12-01T22:00:00.000Z'),
    });

    const explicitStartedAt = new Date('2025-06-01T00:00:00.000Z');
    const result = await service.updateManual(1, 10, { status: 'read', startedAt: explicitStartedAt });

    expect(result.startedAt).toBe(explicitStartedAt.toISOString());
    expect(result.finishedAt).toBeNull();
  });

  it('seeds finishedAt when the last session ended after the seeded startedAt', async () => {
    const firstSession = new Date('2024-06-01T10:00:00.000Z');
    const lastSession = new Date('2024-12-01T22:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'auto', startedAt: null, finishedAt: null }));
    mockRepo.findSessionBoundariesForBook.mockResolvedValue({ firstStartedAt: firstSession, lastEndedAt: lastSession });

    const result = await service.updateManual(1, 10, { status: 'read' });

    expect(result.startedAt).toBe(firstSession.toISOString());
    expect(result.finishedAt).toBe(lastSession.toISOString());
  });

  it('does not fetch session boundaries when explicit null is provided for startedAt', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'manual', startedAt: null, finishedAt: null }));

    const result = await service.updateManual(1, 10, { startedAt: null });

    expect(mockRepo.findSessionBoundariesForBook).not.toHaveBeenCalled();
    expect(result.startedAt).toBeNull();
  });

  it('does not fetch session boundaries when startedAt is already set on existing row', async () => {
    const existing = new Date('2026-01-01T00:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'unread', source: 'auto', startedAt: existing, finishedAt: null }));

    await service.updateManual(1, 10, { status: 'reading' });

    expect(mockRepo.findSessionBoundariesForBook).not.toHaveBeenCalled();
    const state = mockRepo.upsertState.mock.calls[0]?.[2];
    expect(state?.startedAt).toEqual(existing);
  });

  it('does not seed finishedAt for non-read statuses even when session boundaries exist', async () => {
    const lastSession = new Date('2024-12-01T22:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'unread', source: 'auto', startedAt: null, finishedAt: null }));
    mockRepo.findSessionBoundariesForBook.mockResolvedValue({ firstStartedAt: new Date('2024-06-01T10:00:00.000Z'), lastEndedAt: lastSession });

    const result = await service.updateManual(1, 10, { status: 'reading' });

    expect(result.finishedAt).toBeNull();
  });

  it('leaves finishedAt null when sessions have no data and status is read', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'auto', startedAt: null, finishedAt: null }));
    mockRepo.findSessionBoundariesForBook.mockResolvedValue({ firstStartedAt: null, lastEndedAt: null });

    const result = await service.updateManual(1, 10, { status: 'read' });

    expect(result.startedAt).toBeNull();
    expect(result.finishedAt).toBeNull();
  });
});

describe('bulkSetManual', () => {
  it('returns early when no book ids are provided', async () => {
    await service.bulkSetManual(1, [], 'reading');
    expect(mockRepo.findByBookIds).not.toHaveBeenCalled();
    expect(mockRepo.upsertState).not.toHaveBeenCalled();
    expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
  });

  it('preserves existing dates and emits events only for changed statuses', async () => {
    const existingStarted = new Date('2026-04-01T00:00:00.000Z');
    const existingFinished = new Date('2026-04-12T00:00:00.000Z');
    mockRepo.findByBookIds.mockResolvedValue([
      makeRow({ bookId: 10, status: 'unread', source: 'auto', startedAt: existingStarted, finishedAt: existingFinished }),
      makeRow({ bookId: 11, status: 'reading', source: 'manual', startedAt: existingStarted, finishedAt: null }),
    ]);

    await service.bulkSetManual(1, [10, 11, 12], 'reading');

    expect(mockRepo.upsertState).toHaveBeenCalledTimes(3);
    expect(mockRepo.upsertState).toHaveBeenCalledWith(
      1,
      10,
      expect.objectContaining({ status: 'reading', source: 'manual', startedAt: existingStarted, finishedAt: existingFinished }),
    );
    expect(mockRepo.upsertState).toHaveBeenCalledWith(
      1,
      11,
      expect.objectContaining({ status: 'reading', source: 'manual', startedAt: existingStarted, finishedAt: null }),
    );
    expect(mockRepo.upsertState).toHaveBeenCalledWith(
      1,
      12,
      expect.objectContaining({ status: 'reading', source: 'manual', startedAt: null, finishedAt: null }),
    );

    expect(mockAchievementEvents.emit).toHaveBeenCalledTimes(2);
    expect(mockAchievementEvents.emit).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ userId: 1, bookId: 10, previousStatus: 'unread', newStatus: 'reading' }),
    );
    expect(mockAchievementEvents.emit).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ userId: 1, bookId: 12, previousStatus: null, newStatus: 'reading' }),
    );
  });

  it.each(['unread', 'want_to_read'] as const)('clears lifecycle dates when bulk-setting %s', async (status) => {
    const startedAt = new Date('2026-04-01T00:00:00.000Z');
    const finishedAt = new Date('2026-04-12T00:00:00.000Z');
    mockRepo.findByBookIds.mockResolvedValue([makeRow({ bookId: 10, status: 'reading', startedAt, finishedAt })]);

    await service.bulkSetManual(1, [10, 11], status);

    expect(mockRepo.upsertState).toHaveBeenCalledWith(
      1,
      10,
      expect.objectContaining({ status, source: 'manual', startedAt: null, finishedAt: null }),
    );
    expect(mockRepo.upsertState).toHaveBeenCalledWith(
      1,
      11,
      expect.objectContaining({ status, source: 'manual', startedAt: null, finishedAt: null }),
    );
  });

  it('applies explicit reading dates to every selected book', async () => {
    const startedAt = new Date('2026-04-01T00:00:00.000Z');
    mockRepo.findByBookIds.mockResolvedValue([makeRow({ bookId: 10, status: 'reading', startedAt: null, finishedAt: null })]);

    await service.bulkSetManual(1, [10, 11], 'read', { startedAt, finishedAt: null });

    expect(mockRepo.upsertState).toHaveBeenCalledWith(1, 10, expect.objectContaining({ status: 'read', startedAt, finishedAt: null }));
    expect(mockRepo.upsertState).toHaveBeenCalledWith(1, 11, expect.objectContaining({ status: 'read', startedAt, finishedAt: null }));
  });
});

describe('autoUpdate with default thresholds', () => {
  it.each([
    { percentage: 0.1, expectedStatus: null },
    { percentage: 0.25, expectedStatus: 'reading' },
    { percentage: 50, expectedStatus: 'reading' },
    { percentage: 98, expectedStatus: 'read' },
    { percentage: 100, expectedStatus: 'read' },
  ])('derives expected status for percentage=$percentage', async ({ percentage, expectedStatus }) => {
    await service.autoUpdate(1, 10, percentage);

    if (expectedStatus === null) {
      expect(mockRepo.upsert).not.toHaveBeenCalled();
      expect(mockRepo.upsertState).not.toHaveBeenCalled();
      return;
    }

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe(expectedStatus);
  });
});

describe('autoUpdate with custom thresholds', () => {
  it.each([
    { percentage: 0.5, readingThreshold: 1, finishThreshold: 90, existingStatus: 'reading', expectedStatus: 'unread' },
    { percentage: 1, readingThreshold: 1, finishThreshold: 90, existingStatus: 'unread', expectedStatus: 'reading' },
    { percentage: 90, readingThreshold: 1, finishThreshold: 90, existingStatus: 'reading', expectedStatus: 'read' },
    { percentage: 99.94, readingThreshold: 1, finishThreshold: 99.95, existingStatus: 'unread', expectedStatus: 'reading' },
    { percentage: Math.fround(99.95), readingThreshold: 1, finishThreshold: 99.95, existingStatus: 'reading', expectedStatus: 'read' },
    { percentage: 99.999995, readingThreshold: 1, finishThreshold: 100, existingStatus: 'unread', expectedStatus: 'reading' },
  ])(
    'derives expected status for percentage=$percentage',
    async ({ percentage, readingThreshold, finishThreshold, existingStatus, expectedStatus }) => {
      mockRepo.findOne.mockResolvedValue(makeRow({ status: existingStatus, source: 'auto' }));

      await service.autoUpdate(1, 10, percentage, readingThreshold, finishThreshold);

      expect(mockRepo.upsert).toHaveBeenCalledOnce();
      expect(mockRepo.upsert.mock.calls[0][2]).toBe(expectedStatus);
    },
  );

  it('falls back to defaults for null and undefined thresholds', async () => {
    await service.autoUpdate(1, 10, 98, null, undefined);

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe('read');
  });
});

describe('autoUpdate normalization and guard behavior', () => {
  it('does not override manual statuses', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'unread', source: 'manual' }));

    await service.autoUpdate(1, 10, 100);

    expect(mockRepo.upsert).not.toHaveBeenCalled();
    expect(mockRepo.upsertState).not.toHaveBeenCalled();
  });

  it.each([
    { percentage: 50, expectedStatus: 'reading' },
    { percentage: 98, expectedStatus: 'read' },
  ] as const)('updates manual want_to_read to $expectedStatus when progress crosses thresholds', async ({ percentage, expectedStatus }) => {
    const existing = makeRow({ status: 'want_to_read', source: 'manual' });
    mockRepo.findOne.mockResolvedValue(existing);

    await service.autoUpdate(1, 10, percentage);

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert).toHaveBeenCalledWith(1, 10, expectedStatus, 'auto', expect.any(Date), existing);
    expect(mockRepo.upsertState).not.toHaveBeenCalled();
    expect(mockAchievementEvents.emit).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ userId: 1, bookId: 10, previousStatus: 'want_to_read', newStatus: expectedStatus }),
    );
  });

  it('does not change manual want_to_read to unread below the reading threshold', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'want_to_read', source: 'manual' }));

    await service.autoUpdate(1, 10, 0.1);

    expect(mockRepo.upsert).not.toHaveBeenCalled();
    expect(mockRepo.upsertState).not.toHaveBeenCalled();
    expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
  });

  it('skips updates when derived status is unchanged', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'auto' }));

    await service.autoUpdate(1, 10, 50);

    expect(mockRepo.upsert).not.toHaveBeenCalled();
  });

  it('passes existing row to upsert for lifecycle derivation', async () => {
    const existing = makeRow({ status: 'reading', source: 'auto' });
    mockRepo.findOne.mockResolvedValue(existing);

    await service.autoUpdate(1, 10, 99);

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][5]).toBe(existing);
  });

  it('clamps percentage values outside 0..100', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'auto' }));

    await service.autoUpdate(1, 10, 120);
    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe('read');

    vi.clearAllMocks();
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'read', source: 'auto' }));
    mockRepo.upsert.mockResolvedValue(undefined);

    await service.autoUpdate(1, 10, -12);
    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe('unread');
  });

  it('treats non-finite percentages as 0', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'auto' }));

    await service.autoUpdate(1, 10, Number.NaN);

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe('unread');
  });

  it('falls back to default thresholds for non-finite values', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'unread', source: 'auto' }));

    await service.autoUpdate(1, 10, 50, Number.NaN, Number.POSITIVE_INFINITY);

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe('reading');
  });

  it('clamps custom thresholds into the 0..100 range', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'unread', source: 'auto' }));

    await service.autoUpdate(1, 10, 50, -5, 150);

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe('reading');
  });

  it('normalizes inverted thresholds to keep read threshold <= finish threshold', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'reading', source: 'auto' }));

    await service.autoUpdate(1, 10, 79, 90, 80);

    expect(mockRepo.upsert).toHaveBeenCalledOnce();
    expect(mockRepo.upsert.mock.calls[0][2]).toBe('unread');
  });
});

describe('findOne', () => {
  it('returns null when repo returns null', async () => {
    const result = await service.findOne(1, 10);
    expect(result).toBeNull();
  });

  it('maps valid rows into DTO shape', async () => {
    const started = new Date('2024-03-01T08:00:00.000Z');
    const finished = new Date('2024-06-01T12:00:00.000Z');
    const updated = new Date('2024-06-01T12:00:00.000Z');
    mockRepo.findOne.mockResolvedValue(makeRow({ status: 'read', source: 'manual', startedAt: started, finishedAt: finished, updatedAt: updated }));

    const result = await service.findOne(1, 10);

    expect(result).toEqual({
      status: 'read',
      source: 'manual',
      startedAt: started.toISOString(),
      finishedAt: finished.toISOString(),
      updatedAt: updated.toISOString(),
    });
  });

  it('throws when row status is invalid', async () => {
    mockRepo.findOne.mockResolvedValue(
      makeRow({
        status: 'not_a_status' as unknown as UserBookStatusRow['status'],
      }),
    );

    await expect(service.findOne(1, 10)).rejects.toThrowError(InternalServerErrorException);
  });

  it('throws when row source is invalid', async () => {
    mockRepo.findOne.mockResolvedValue(
      makeRow({
        source: 'not_a_source' as unknown as UserBookStatusRow['source'],
      }),
    );

    await expect(service.findOne(1, 10)).rejects.toThrowError(InternalServerErrorException);
  });
});

describe('findByBookIds', () => {
  it('returns empty map when repo returns no rows', async () => {
    const result = await service.findByBookIds(1, []);
    expect(result.size).toBe(0);
  });

  it('maps rows keyed by bookId', async () => {
    const updated1 = new Date('2024-05-01T00:00:00.000Z');
    const updated2 = new Date('2024-06-01T00:00:00.000Z');
    mockRepo.findByBookIds.mockResolvedValue([
      makeRow({ bookId: 10, status: 'reading', source: 'auto', updatedAt: updated1 }),
      makeRow({ bookId: 20, status: 'read', source: 'manual', updatedAt: updated2 }),
    ]);

    const result = await service.findByBookIds(1, [10, 20]);

    expect(result.size).toBe(2);
    expect(result.get(10)).toEqual({
      status: 'reading',
      source: 'auto',
      startedAt: null,
      finishedAt: null,
      updatedAt: updated1.toISOString(),
    });
    expect(result.get(20)?.status).toBe('read');
  });
});

describe('kobo status projection', () => {
  it('projects a manual status change so it reaches registered devices', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'unread' }));

    await service.setManual(1, 10, 'read');

    expect(mockKoboProjection.isEnabled).toHaveBeenCalledWith(1);
    expect(mockKoboProjection.project).toHaveBeenCalledWith(1, [10], 'read');
  });

  it('does not project when the status is unchanged', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'read' }));

    await service.setManual(1, 10, 'read');

    expect(mockKoboProjection.project).not.toHaveBeenCalled();
  });

  it('does not project when only lifecycle dates change', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'read' }));

    await service.updateManual(1, 10, { finishedAt: new Date('2026-05-01T00:00:00.000Z') });

    expect(mockKoboProjection.project).not.toHaveBeenCalled();
  });

  it('skips the projection write when two-way progress sync is disabled', async () => {
    mockKoboProjection.isEnabled.mockResolvedValue(false);
    mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'unread' }));

    await service.setManual(1, 10, 'read');

    expect(mockKoboProjection.isEnabled).toHaveBeenCalledWith(1);
    expect(mockKoboProjection.project).not.toHaveBeenCalled();
  });

  it('keeps the status change when the projection fails', async () => {
    mockKoboProjection.project.mockRejectedValue(new Error('kobo unavailable'));
    mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'unread' }));

    await expect(service.updateManual(1, 10, { status: 'read' })).resolves.toMatchObject({ status: 'read' });

    expect(mockRepo.upsertState).toHaveBeenCalledOnce();
    expect(mockAchievementEvents.emit).toHaveBeenCalledOnce();
  });

  it('never projects device-originated automatic status changes', async () => {
    mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'reading', source: 'auto' }));

    await service.autoUpdate(1, 10, 100);

    expect(mockKoboProjection.isEnabled).not.toHaveBeenCalled();
    expect(mockKoboProjection.project).not.toHaveBeenCalled();
  });

  it('projects bulk changes in a single call covering only the books that changed', async () => {
    mockRepo.findByBookIds.mockResolvedValue([makeRow({ bookId: 10, status: 'unread' }), makeRow({ bookId: 11, status: 'read' })]);

    await service.bulkSetManual(1, [10, 11, 12], 'read');

    expect(mockKoboProjection.isEnabled).toHaveBeenCalledTimes(1);
    expect(mockKoboProjection.project).toHaveBeenCalledTimes(1);
    expect(mockKoboProjection.project).toHaveBeenCalledWith(1, [10, 12], 'read');
  });

  it('does not project a bulk change when nothing changed', async () => {
    mockRepo.findByBookIds.mockResolvedValue([makeRow({ bookId: 10, status: 'read' }), makeRow({ bookId: 11, status: 'read' })]);

    await service.bulkSetManual(1, [10, 11], 'read');

    expect(mockKoboProjection.isEnabled).not.toHaveBeenCalled();
    expect(mockKoboProjection.project).not.toHaveBeenCalled();
  });

  it('projects a given status for another module only when two-way sync is on, and reports failure', async () => {
    mockKoboProjection.isEnabled.mockResolvedValueOnce(false);
    await service.projectKoboStatus(1, [10], 'read');
    expect(mockKoboProjection.project).not.toHaveBeenCalled();

    await service.projectKoboStatus(1, [10], 'read');
    expect(mockKoboProjection.project).toHaveBeenCalledWith(1, [10], 'read');

    mockKoboProjection.project.mockRejectedValueOnce(new Error('deadlock'));
    await expect(service.projectKoboStatus(1, [10], 'read')).rejects.toThrow('deadlock');
  });

  describe('with reading attempts enabled', () => {
    const mockAttempts = {
      applyManualStatus: vi.fn(),
      coalesceChanges: vi.fn((operation: () => Promise<unknown>) => operation()),
    };
    let attemptService: UserBookStatusService;

    beforeEach(() => {
      mockAttempts.applyManualStatus.mockReset();
      attemptService = new UserBookStatusService(
        mockRepo as unknown as UserBookStatusRepository,
        mockAchievementEvents as never,
        mockKoboProjection as never,
        mockAttempts as never,
      );
    });

    it('projects the status the attempt projection settled on, not the requested one', async () => {
      mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'read' }));
      mockAttempts.applyManualStatus.mockResolvedValue({
        status: 'rereading',
        source: 'manual',
        startedAt: null,
        finishedAt: null,
        updatedAt: '2026-05-01T00:00:00.000Z',
      });

      await attemptService.setManual(1, 10, 'reading');

      expect(mockKoboProjection.project).toHaveBeenCalledWith(1, [10], 'rereading');
    });

    it('emits achievements and projects to Kobo when a date-only patch changes status', async () => {
      mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'unread' }));
      mockAttempts.applyManualStatus.mockResolvedValue({
        status: 'read',
        source: 'manual',
        startedAt: null,
        finishedAt: '2026-05-01',
        updatedAt: '2026-05-01T00:00:00.000Z',
      });

      await attemptService.updateManual(1, 10, { finishedAt: new Date('2026-05-01T00:00:00.000Z') }, { endedOn: '2026-05-01' });

      expect(mockAttempts.applyManualStatus).toHaveBeenCalledWith(1, 10, 'unread', undefined, '2026-05-01', expect.any(String), {
        statusWasExplicit: false,
        timeZone: expect.any(String),
      });
      expect(mockAchievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, {
        userId: 1,
        bookId: 10,
        newStatus: 'read',
        previousStatus: 'unread',
      });
      expect(mockKoboProjection.project).toHaveBeenCalledWith(1, [10], 'read');
    });

    it('does not emit or project when a date-only patch preserves status', async () => {
      mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'read' }));
      mockAttempts.applyManualStatus.mockResolvedValue({
        status: 'read',
        source: 'manual',
        startedAt: '2026-04-01',
        finishedAt: null,
        updatedAt: '2026-05-01T00:00:00.000Z',
      });

      await attemptService.updateManual(1, 10, { finishedAt: null });

      expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
      expect(mockKoboProjection.project).not.toHaveBeenCalled();
    });

    it('does not emit or project when clearing an absent date without an existing status row', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockAttempts.applyManualStatus.mockResolvedValue({
        status: 'unread',
        source: 'manual',
        startedAt: null,
        finishedAt: null,
        updatedAt: '2026-05-01T00:00:00.000Z',
      });

      await attemptService.updateManual(1, 10, { startedAt: null });

      expect(mockAchievementEvents.emit).not.toHaveBeenCalled();
      expect(mockKoboProjection.project).not.toHaveBeenCalled();
    });

    it('groups bulk projections by the resulting status', async () => {
      mockRepo.findOne.mockImplementation((_userId: number, bookId: number) =>
        Promise.resolve(makeRow({ bookId, status: bookId === 10 ? 'read' : 'unread' })),
      );
      mockAttempts.applyManualStatus.mockImplementation((_userId: number, bookId: number) =>
        Promise.resolve({
          status: bookId === 10 ? 'rereading' : 'reading',
          source: 'manual',
          startedAt: null,
          finishedAt: null,
          updatedAt: '2026-05-01T00:00:00.000Z',
        }),
      );

      await attemptService.bulkSetManual(1, [10, 11], 'reading');

      expect(mockKoboProjection.project).toHaveBeenCalledTimes(2);
      expect(mockKoboProjection.project).toHaveBeenCalledWith(1, [10], 'rereading');
      expect(mockKoboProjection.project).toHaveBeenCalledWith(1, [11], 'reading');
    });

    it('passes explicit bulk dates and a resolved timezone to each reading attempt', async () => {
      mockRepo.findOne.mockResolvedValue(makeRow({ bookId: 10, status: 'reading' }));
      mockAttempts.applyManualStatus.mockResolvedValue({
        status: 'read',
        source: 'manual',
        startedAt: null,
        finishedAt: null,
        updatedAt: '2026-05-01T00:00:00.000Z',
      });

      await attemptService.bulkSetManual(1, [10], 'read', { finishedAt: null }, { endedOn: null }, 'America/Denver');

      expect(mockAttempts.applyManualStatus).toHaveBeenCalledWith(1, 10, 'read', undefined, null, expect.any(String), {
        statusWasExplicit: true,
        timeZone: 'America/Denver',
      });
      expect(mockRepo.findUserTimeZone).not.toHaveBeenCalled();
    });
  });
});

/**
 * Reading dates are calendar days, so the only question that matters is whose calendar.
 * Issue #1458: they were filed against UTC's, which puts an evening read west of Greenwich
 * on tomorrow and an early-morning read east of it on yesterday.
 */
describe('reading dates are filed on the reader local day', () => {
  const mockAttempts = {
    recordActivity: vi.fn(),
    applyManualStatus: vi.fn(),
    coalesceChanges: vi.fn((operation: () => Promise<unknown>) => operation()),
  };
  let attemptService: UserBookStatusService;

  beforeEach(() => {
    mockAttempts.recordActivity.mockReset();
    mockAttempts.applyManualStatus.mockReset();
    mockAttempts.recordActivity.mockResolvedValue(null);
    mockAttempts.applyManualStatus.mockResolvedValue({
      status: 'read',
      source: 'manual',
      startedAt: null,
      finishedAt: null,
      updatedAt: '2026-09-20T01:08:15.815Z',
    });
    attemptService = new UserBookStatusService(
      mockRepo as unknown as UserBookStatusRepository,
      mockAchievementEvents as never,
      mockKoboProjection as never,
      mockAttempts as never,
    );
  });

  // 8:08 PM on the 19th in Chicago is already the 20th in UTC.
  const EVENING_IN_CHICAGO = new Date('2026-09-20T01:08:15.815Z');

  it('files an evening finish west of UTC on the day the reader just lived', async () => {
    await attemptService.autoUpdate(1, 10, 100, 25, 98, { occurredAt: EVENING_IN_CHICAGO, timeZone: 'America/Chicago' });

    expect(mockAttempts.recordActivity).toHaveBeenCalledWith(expect.objectContaining({ occurredOn: '2026-09-19' }));
  });

  it('files an early-morning read east of UTC on the day the reader is actually in', async () => {
    // 6:08 AM on the 20th in Tokyo is still the 19th in UTC.
    await attemptService.autoUpdate(1, 10, 100, 25, 98, { occurredAt: new Date('2026-09-19T21:08:15.815Z'), timeZone: 'Asia/Tokyo' });

    expect(mockAttempts.recordActivity).toHaveBeenCalledWith(expect.objectContaining({ occurredOn: '2026-09-20' }));
  });

  it('keeps the UTC day for a reader who is actually in UTC', async () => {
    await attemptService.autoUpdate(1, 10, 100, 25, 98, { occurredAt: EVENING_IN_CHICAGO, timeZone: 'UTC' });

    expect(mockAttempts.recordActivity).toHaveBeenCalledWith(expect.objectContaining({ occurredOn: '2026-09-20' }));
  });

  it('looks the timezone up when the caller has no request user to read it from', async () => {
    mockRepo.findUserTimeZone.mockResolvedValue('America/Chicago');

    await attemptService.autoUpdate(1, 10, 100, 25, 98, { occurredAt: EVENING_IN_CHICAGO });

    expect(mockRepo.findUserTimeZone).toHaveBeenCalledWith(1);
    expect(mockAttempts.recordActivity).toHaveBeenCalledWith(expect.objectContaining({ occurredOn: '2026-09-19' }));
  });

  it('trusts the caller timezone over a lookup', async () => {
    await attemptService.autoUpdate(1, 10, 100, 25, 98, { occurredAt: EVENING_IN_CHICAGO, timeZone: 'America/Chicago' });

    expect(mockRepo.findUserTimeZone).not.toHaveBeenCalled();
  });

  it('uses the reader current day when the caller reports no instant', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(EVENING_IN_CHICAGO);
    try {
      await attemptService.autoUpdate(1, 10, 100, 25, 98, { timeZone: 'America/Chicago' });
    } finally {
      vi.useRealTimers();
    }

    expect(mockAttempts.recordActivity).toHaveBeenCalledWith(expect.objectContaining({ occurredOn: '2026-09-19' }));
  });

  it('falls back to now rather than dropping the update when a device sends an unparseable time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(EVENING_IN_CHICAGO);
    try {
      await attemptService.autoUpdate(1, 10, 100, 25, 98, { occurredAt: new Date('not a date'), timeZone: 'America/Chicago' });
    } finally {
      vi.useRealTimers();
    }

    expect(mockAttempts.recordActivity).toHaveBeenCalledWith(expect.objectContaining({ occurredOn: '2026-09-19' }));
  });

  it('marks a book read in the evening as read today, not tomorrow', async () => {
    mockRepo.findUserTimeZone.mockResolvedValue('America/Chicago');
    vi.useFakeTimers();
    vi.setSystemTime(EVENING_IN_CHICAGO);
    try {
      await attemptService.setManual(1, 10, 'read');
    } finally {
      vi.useRealTimers();
    }

    // applyManualStatus(userId, bookId, status, startedOn, endedOn, today, options)
    expect(mockAttempts.applyManualStatus.mock.calls[0]?.[5]).toBe('2026-09-19');
  });

  it('converts an explicitly patched instant on the reader calendar', async () => {
    mockRepo.findUserTimeZone.mockResolvedValue('America/Chicago');

    await attemptService.updateManual(1, 10, { finishedAt: EVENING_IN_CHICAGO });

    expect(mockAttempts.applyManualStatus.mock.calls[0]?.[4]).toBe('2026-09-19');
  });

  it('resolves the timezone once for a bulk edit rather than once per book', async () => {
    mockRepo.findUserTimeZone.mockResolvedValue('America/Chicago');
    mockAttempts.applyManualStatus.mockResolvedValue({
      status: 'read',
      source: 'manual',
      startedAt: null,
      finishedAt: null,
      updatedAt: '2026-09-20T01:08:15.815Z',
    });

    await attemptService.bulkSetManual(1, [10, 11, 12, 13], 'read');

    expect(mockAttempts.applyManualStatus).toHaveBeenCalledTimes(4);
    expect(mockRepo.findUserTimeZone).toHaveBeenCalledTimes(1);
  });
});
