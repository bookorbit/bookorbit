import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_SETTING_KEYS } from '../../common/constants/app-settings.constants';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { ReadingAttemptRepository } from './reading-attempt.repository';
import { ReadingSessionLinkBackfillService } from './reading-session-link-backfill.service';

type Candidate = { userId: number; bookId: number; timeZone: string };

describe('ReadingSessionLinkBackfillService', () => {
  let service: ReadingSessionLinkBackfillService;
  let batches: Candidate[][];
  const tx = {};
  const repository = {
    findSessionLinkCandidates: vi.fn<ReadingAttemptRepository['findSessionLinkCandidates']>(),
    bookTransaction: vi.fn((_userId: number, _bookId: number, callback: (tx: object) => Promise<unknown>) => callback(tx)),
    linkSessionsToFinishedReads: vi.fn<ReadingAttemptRepository['linkSessionsToFinishedReads']>(),
    inferStarts: vi.fn<ReadingAttemptRepository['inferStarts']>(),
    projectInferredStart: vi.fn<ReadingAttemptRepository['projectInferredStart']>(),
  };
  const appSettings = { getValue: vi.fn<AppSettingsService['getValue']>(), setValue: vi.fn<AppSettingsService['setValue']>() };

  const book = (bookId: number, timeZone = 'UTC'): Candidate => ({ userId: 1, bookId, timeZone });

  beforeEach(async () => {
    vi.clearAllMocks();
    batches = [];
    appSettings.getValue.mockResolvedValue(null);
    appSettings.setValue.mockResolvedValue(undefined as never);
    repository.findSessionLinkCandidates.mockImplementation(() => Promise.resolve(batches.shift() ?? []));
    repository.linkSessionsToFinishedReads.mockImplementation((_tx, _userId, bookId) => Promise.resolve({ reads: [bookId * 100], sessions: 3 }));
    repository.inferStarts.mockImplementation((_tx, _userId, _bookId, ids) => Promise.resolve(ids.map((id) => ({ id, startedOn: '2026-06-24' }))));
    repository.projectInferredStart.mockResolvedValue(true);

    const moduleRef = await Test.createTestingModule({
      providers: [
        ReadingSessionLinkBackfillService,
        { provide: ReadingAttemptRepository, useValue: repository },
        { provide: AppSettingsService, useValue: appSettings },
      ],
    }).compile();
    service = moduleRef.get(ReadingSessionLinkBackfillService);
  });

  it("files each book's sessions, infers starts in the reader's timezone and records the finished pass", async () => {
    batches = [[book(1, 'Europe/Warsaw'), book(2)], [book(3)]];

    await expect(service.runOnce()).resolves.toEqual({ books: 3, sessions: 9, starts: 3, failed: 0 });

    expect(repository.bookTransaction).toHaveBeenCalledTimes(3);
    expect(repository.linkSessionsToFinishedReads).toHaveBeenCalledWith(tx, 1, 1, 'Europe/Warsaw');
    expect(repository.inferStarts).toHaveBeenCalledWith(tx, 1, 1, [100], 'Europe/Warsaw');
    expect(repository.projectInferredStart).toHaveBeenCalledWith(tx, 1, 1, [{ id: 100, startedOn: '2026-06-24' }]);
    expect(repository.findSessionLinkCandidates.mock.calls.map(([after]) => after)).toEqual([{ userId: 0, bookId: 0 }, book(2), book(3)]);
    expect(appSettings.setValue).toHaveBeenCalledWith(APP_SETTING_KEYS.READING_SESSIONS_LINKED_TO_READS, expect.any(String));
  });

  it('does nothing once a pass has finished', async () => {
    appSettings.getValue.mockResolvedValue('2026-12-17T00:00:00.000Z');

    await expect(service.runOnce()).resolves.toBeNull();

    expect(repository.findSessionLinkCandidates).not.toHaveBeenCalled();
  });

  it('counts only the books that gained sessions', async () => {
    batches = [[book(1), book(2)]];
    repository.linkSessionsToFinishedReads.mockResolvedValueOnce({ reads: [], sessions: 0 });

    await expect(service.runOnce()).resolves.toEqual({ books: 1, sessions: 3, starts: 1, failed: 0 });
  });

  it('skips a book that fails and leaves the flag unset so the next boot tries again', async () => {
    batches = [[book(1), book(2)]];
    repository.linkSessionsToFinishedReads.mockRejectedValueOnce(new Error('deadlock detected'));

    await expect(service.runOnce()).resolves.toBeNull();

    expect(repository.linkSessionsToFinishedReads).toHaveBeenCalledTimes(2);
    expect(appSettings.setValue).not.toHaveBeenCalled();
  });

  it('ends the pass when every book in a batch fails', async () => {
    batches = [[book(1), book(2)], [book(3)]];
    repository.linkSessionsToFinishedReads.mockRejectedValue(new Error('connection terminated'));

    await expect(service.runOnce()).resolves.toBeNull();

    expect(repository.linkSessionsToFinishedReads).toHaveBeenCalledTimes(2);
    expect(appSettings.setValue).not.toHaveBeenCalled();
  });

  it('stops between books when the server is stopping and leaves the flag unset', async () => {
    batches = [[book(1), book(2)]];
    repository.linkSessionsToFinishedReads.mockImplementationOnce((_tx, _userId, bookId) => {
      // Waiting here would wait on the pass this call is part of.
      void service.onModuleDestroy();
      return Promise.resolve({ reads: [bookId * 100], sessions: 1 });
    });

    await expect(service.runOnce()).resolves.toBeNull();

    expect(repository.linkSessionsToFinishedReads).toHaveBeenCalledTimes(1);
    expect(appSettings.setValue).not.toHaveBeenCalled();
  });
});
