import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ReadingAttemptEventsService } from './reading-attempt-events.service';
import { ReadingAttemptRepository } from './reading-attempt.repository';
import { ReadingSessionRelinkService, type ReaderChangedSession } from './reading-session-relink.service';

const TX = {};
const SCOPE = { userId: 1, bookId: 2, timeZone: 'UTC' };

/** A sitting of half an hour that starts at the given time. */
function span(startedAt: string): { startedAt: Date; endedAt: Date } {
  const start = new Date(startedAt);
  return { startedAt: start, endedAt: new Date(start.getTime() + 30 * 60_000) };
}

function session(id: number, attemptId: number | null, before: string | null, after: string | null): ReaderChangedSession {
  return { id, sessionId: `s-${id}`, attemptId, before: before === null ? null : span(before), after: after === null ? null : span(after) };
}

describe('ReadingSessionRelinkService', () => {
  let service: ReadingSessionRelinkService;
  const repo = {
    bookTransaction: vi.fn((_userId: number, _bookId: number, callback: (tx: object) => Promise<unknown>) => callback(TX)),
    findActive: vi.fn(),
    findInferredStarts: vi.fn(),
    findSessionReads: vi.fn(),
    unlinkSessions: vi.fn(),
    linkDatedStats: vi.fn(),
    linkSessionsToRead: vi.fn(),
    linkToOwnRead: vi.fn(),
    moveInferredStarts: vi.fn(),
  };
  const events = { notifyChanged: vi.fn() };

  beforeEach(async () => {
    vi.clearAllMocks();
    repo.findActive.mockResolvedValue({ id: 30 });
    repo.findInferredStarts.mockResolvedValue([]);
    repo.findSessionReads.mockImplementation((_tx: object, _userId: number, ids: number[]) => Promise.resolve(new Map(ids.map((id) => [id, 30]))));
    const moduleRef = await Test.createTestingModule({
      providers: [
        ReadingSessionRelinkService,
        { provide: ReadingAttemptRepository, useValue: repo },
        { provide: ReadingAttemptEventsService, useValue: events },
      ],
    }).compile();
    service = moduleRef.get(ReadingSessionRelinkService);
  });

  const record = (sessions: ReaderChangedSession[], scope = SCOPE) => service.recordChange(scope, () => Promise.resolve(sessions));

  it('leaves the links alone when a session stays on its day, and still says that something changed', async () => {
    await record([session(5, 30, '2026-04-15T10:00:00Z', '2026-04-15T18:00:00Z')]);

    expect(repo.unlinkSessions).not.toHaveBeenCalled();
    expect(repo.linkDatedStats).not.toHaveBeenCalled();
    expect(repo.moveInferredStarts).not.toHaveBeenCalled();
    expect(events.notifyChanged).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('tells the day by the zone of the account', async () => {
    const change = session(5, 30, '2026-04-15T22:00:00Z', '2026-04-15T23:00:00Z');

    await record([change]);
    expect(repo.unlinkSessions).not.toHaveBeenCalled();

    await record([change], { ...SCOPE, timeZone: 'Europe/Paris' });
    expect(repo.unlinkSessions).not.toHaveBeenCalled();

    await record([change], { ...SCOPE, timeZone: 'Africa/Lagos' });
    expect(repo.unlinkSessions).toHaveBeenCalledExactlyOnceWith(TX, 1, [5]);
  });

  it('unlinks a session that changed day, asks its date, then its own read', async () => {
    await record([session(5, 30, '2026-04-15T10:00:00Z', '2026-04-12T10:00:00Z')]);

    expect(repo.unlinkSessions).toHaveBeenCalledWith(TX, 1, [5]);
    expect(repo.linkDatedStats).toHaveBeenCalledWith(TX, 1, 2, ['s-5'], 'UTC');
    expect(repo.linkToOwnRead).toHaveBeenCalledExactlyOnceWith(TX, 1, 2, 30, [5], 'UTC', false);
    expect(repo.unlinkSessions.mock.invocationCallOrder[0]).toBeLessThan(repo.linkDatedStats.mock.invocationCallOrder[0]!);
    expect(repo.linkDatedStats.mock.invocationCallOrder[0]).toBeLessThan(repo.linkToOwnRead.mock.invocationCallOrder[0]!);
  });

  it('gives a session without a read none of its own', async () => {
    await record([session(5, null, '2026-04-15T10:00:00Z', '2026-04-12T10:00:00Z')]);

    expect(repo.linkDatedStats).toHaveBeenCalledWith(TX, 1, 2, ['s-5'], 'UTC');
    expect(repo.linkToOwnRead).not.toHaveBeenCalled();
    expect(repo.findActive).not.toHaveBeenCalled();
  });

  it('leaves an added session with the open read when its date decides nothing', async () => {
    await record([session(5, null, null, '2026-04-12T10:00:00Z')]);

    expect(repo.linkToOwnRead).toHaveBeenCalledExactlyOnceWith(TX, 1, 2, 30, [5], 'UTC', true);
  });

  it('adds a session without a read when none is open', async () => {
    repo.findActive.mockResolvedValue(null);

    await record([session(5, null, null, '2026-04-12T10:00:00Z')]);

    expect(repo.linkDatedStats).toHaveBeenCalled();
    expect(repo.linkToOwnRead).not.toHaveBeenCalled();
  });

  it('asks each read about its own sessions', async () => {
    await record([
      session(5, 30, '2026-04-15T10:00:00Z', '2026-04-12T10:00:00Z'),
      session(6, 31, '2026-04-15T11:00:00Z', '2026-04-12T11:00:00Z'),
      session(7, 30, '2026-04-15T12:00:00Z', '2026-04-12T12:00:00Z'),
    ]);

    expect(repo.unlinkSessions).toHaveBeenCalledExactlyOnceWith(TX, 1, [5, 6, 7]);
    expect(repo.linkToOwnRead.mock.calls.map((call) => [call[3], call[4]])).toEqual([
      [30, [5, 7]],
      [31, [6]],
    ]);
  });

  describe('a start taken from reading activity', () => {
    const inferred = [{ id: 30, startedOn: '2026-04-10' }];
    const restarted = () => repo.moveInferredStarts.mock.calls[0]![3] as unknown;

    beforeEach(() => repo.findInferredStarts.mockResolvedValue(inferred));

    it.each([
      ['its first session is deleted', session(5, 30, '2026-04-10T10:00:00Z', null)],
      ['its first session moves later', session(5, 30, '2026-04-10T10:00:00Z', '2026-04-14T10:00:00Z')],
      ['a session moves before it', session(5, 30, '2026-04-13T10:00:00Z', '2026-04-08T10:00:00Z')],
      ['one is added before it', session(5, null, null, '2026-04-08T10:00:00Z')],
    ])('is worked out again when %s', async (_label, change) => {
      await record([change]);
      expect(restarted()).toEqual(inferred);
    });

    it.each([
      ['a later session is deleted', session(5, 30, '2026-04-13T10:00:00Z', null)],
      ['a later session moves but stays later', session(5, 30, '2026-04-13T10:00:00Z', '2026-04-12T10:00:00Z')],
      ['one is added after it', session(5, null, null, '2026-04-12T10:00:00Z')],
    ])('stays when %s', async (_label, change) => {
      await record([change]);
      expect(restarted()).toEqual([]);
    });

    it('stays when one is added before it that belongs to another read', async () => {
      repo.findSessionReads.mockResolvedValue(new Map([[5, 29]]));
      await record([session(5, null, null, '2026-04-08T10:00:00Z')]);
      expect(restarted()).toEqual([]);
    });
  });

  describe('the session that opened a read, which has no link while the read is open', () => {
    beforeEach(() => repo.findInferredStarts.mockResolvedValue([{ id: 30, startedOn: '2026-04-10' }]));

    it('takes the start with it when it moves', async () => {
      await record([session(5, null, '2026-04-10T10:00:00Z', '2026-04-08T10:00:00Z')]);

      expect(repo.linkToOwnRead).toHaveBeenCalledExactlyOnceWith(TX, 1, 2, 30, [5], 'UTC', false);
      expect(repo.moveInferredStarts).toHaveBeenCalledWith(TX, 1, 2, [{ id: 30, startedOn: '2026-04-10' }], 'UTC');
    });

    it('is linked before the start is worked out again without another one', async () => {
      await record([session(6, 30, '2026-04-10T20:00:00Z', null)]);

      expect(repo.linkSessionsToRead).toHaveBeenCalledExactlyOnceWith(TX, 1, 2, 30, 'UTC');
      expect(repo.linkSessionsToRead.mock.invocationCallOrder[0]).toBeLessThan(repo.moveInferredStarts.mock.invocationCallOrder[0]!);
    });

    it('is no other session from before the read', async () => {
      repo.findSessionReads.mockResolvedValue(new Map());
      await record([session(5, null, '2026-04-09T10:00:00Z', '2026-04-08T10:00:00Z')]);

      expect(repo.linkToOwnRead).not.toHaveBeenCalled();
      expect(repo.moveInferredStarts).toHaveBeenCalledWith(TX, 1, 2, [], 'UTC');
    });
  });

  it('says nothing changed when nothing did', async () => {
    await record([]);
    expect(events.notifyChanged).not.toHaveBeenCalled();
  });

  it('says nothing changed when the change is undone', async () => {
    await expect(service.recordChange(SCOPE, () => Promise.reject(new Error('gone')))).rejects.toThrow('gone');
    expect(events.notifyChanged).not.toHaveBeenCalled();
  });
});
