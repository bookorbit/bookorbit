import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ACHIEVEMENT_EVENT_ANNOTATION_CREATED, AchievementEventsService } from '../achievement/achievement-events.service';
import type { AnnotationSyncRepository } from './annotation-sync.repository';
import { AnnotationSyncService, KOBO_SERVED_CLOCK, buildAnnotationKey, type IncomingDeviceAnnotation } from './annotation-sync.service';
import { koboColorFromHex } from './annotation-style-map';

const USER_ID = 7;
const BOOK_ID = 20;
const BOOK_FILE_ID = 10;
const DEVICE_ID = 'device-aaaa-bbbb';
const TX = Symbol('tx');

function makeIncoming(overrides: Partial<IncomingDeviceAnnotation> = {}): IncomingDeviceAnnotation {
  return {
    datetime: '2026-06-01 21:14:03',
    sourceCreatedAt: new Date('2026-06-02T03:14:03.000Z'),
    datetimeUpdated: null,
    drawer: 'lighten',
    color: 'yellow',
    text: 'highlighted text',
    note: null,
    chapter: 'Chapter 1',
    pageno: 12,
    posFormat: 'xpointer',
    pos0: '/body/DocFragment[8]/body/p[12]/text().0',
    pos1: '/body/DocFragment[8]/body/p[12]/text().57',
    ...overrides,
  };
}

function makeAnnotationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 100,
    userId: USER_ID,
    bookId: BOOK_ID,
    text: 'highlighted text',
    color: '#FACC15',
    style: 'highlight',
    note: null,
    chapterTitle: 'Chapter 1',
    origin: 'koreader',
    version: 1,
    deletedAt: null,
    deviceCreatedAt: '2026-06-01 21:14:03',
    deviceUpdatedAt: null,
    sourceCreatedAt: null,
    createdAt: new Date('2026-06-01T21:14:03Z'),
    updatedAt: new Date('2026-06-01T21:14:03Z'),
    ...overrides,
  };
}

function makePositionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 500,
    annotationId: 100,
    userId: USER_ID,
    bookFileId: BOOK_FILE_ID,
    format: 'xpointer',
    pos0: '/body/DocFragment[8]/body/p[12]/text().0',
    pos1: '/body/DocFragment[8]/body/p[12]/text().57',
    status: 'exact',
    converterVersion: null,
    extras: { pageno: 12 },
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeStateRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 900,
    annotationId: 100,
    userId: USER_ID,
    source: 'koreader',
    deviceId: DEVICE_ID,
    externalKey: buildAnnotationKey('2026-06-01 21:14:03', '/body/DocFragment[8]/body/p[12]/text().0'),
    externalCreatedAt: '2026-06-01 21:14:03',
    lastAppliedVersion: 1,
    deleteAckedAt: null,
    firstSyncedAt: new Date(),
    lastSyncedAt: new Date(),
    ...overrides,
  };
}

type RepoMock = Record<keyof AnnotationSyncRepository, ReturnType<typeof vi.fn>>;

function makeRepo(): RepoMock {
  return {
    transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(TX)),
    findStateByDeviceKey: vi.fn().mockResolvedValue(null),
    findStateByKeyAnyDevice: vi.fn().mockResolvedValue(null),
    findAnnotationById: vi.fn().mockResolvedValue(null),
    findContentByIds: vi.fn().mockResolvedValue([]),
    findDevicePosition: vi.fn().mockResolvedValue(null),
    findCanonicalByDeviceDatetime: vi.fn().mockResolvedValue([]),
    insertState: vi.fn().mockImplementation((state: Record<string, unknown>) => Promise.resolve(makeStateRow(state))),
    lockAnnotationForSync: vi.fn().mockResolvedValue(undefined),
    insertStateIfMissing: vi.fn().mockResolvedValue(undefined),
    updateState: vi.fn().mockResolvedValue(undefined),
    touchState: vi.fn().mockResolvedValue(undefined),
    createCanonical: vi.fn().mockImplementation((annotation: Record<string, unknown>) => Promise.resolve(makeAnnotationRow(annotation))),
    applyContentPatch: vi.fn().mockResolvedValue(2),
    updatePosition: vi.fn().mockResolvedValue(undefined),
    markPositionPending: vi.fn().mockResolvedValue(undefined),
    findStatesForDeviceBook: vi.fn().mockResolvedValue([]),
    resetAppliedVersionsForDeviceBook: vi.fn().mockResolvedValue(0),
    findAddCandidates: vi.fn().mockResolvedValue([]),
    findEditCandidates: vi.fn().mockResolvedValue([]),
    findDeleteCandidates: vi.fn().mockResolvedValue([]),
    listDeviceCreatedAtsForBook: vi.fn().mockResolvedValue(new Set<string>()),
    setDeviceIdentitySilent: vi.fn().mockResolvedValue(undefined),
    setDeviceIdentitiesSilent: vi.fn().mockResolvedValue(undefined),
    setDeviceUpdatedAtSilent: vi.fn().mockResolvedValue(undefined),
    setSourceCreatedAtSilent: vi.fn().mockResolvedValue(undefined),
    setSourceCreatedAtsSilent: vi.fn().mockResolvedValue(undefined),
    bumpVersion: vi.fn().mockResolvedValue(5),
    softDeleteById: vi.fn().mockResolvedValue(undefined),
    setDeleteAcked: vi.fn().mockResolvedValue(undefined),
    deleteState: vi.fn().mockResolvedValue(undefined),
    findStateByAnnotationAndDevice: vi.fn().mockResolvedValue(null),
    upsertPosition: vi.fn().mockResolvedValue(undefined),
    recordXpointerFailures: vi.fn().mockResolvedValue(undefined),
    findPositionsByAnnotationIds: vi.fn().mockResolvedValue([]),
    findExternalKeyForAnnotation: vi.fn().mockResolvedValue(null),
    findStatesBySourceForBook: vi.fn().mockResolvedValue([]),
    findBookIdsWithPendingKoboChanges: vi.fn().mockResolvedValue([]),
  } as unknown as RepoMock;
}

function makeService(repo: RepoMock, achievementEvents: AchievementEventsService) {
  return new AnnotationSyncService(repo as unknown as AnnotationSyncRepository, achievementEvents);
}

function ingest(service: AnnotationSyncService, annotations: IncomingDeviceAnnotation[]) {
  return service.ingestDeviceAnnotations({
    userId: USER_ID,
    source: 'koreader',
    deviceId: DEVICE_ID,
    bookId: BOOK_ID,
    bookFileId: BOOK_FILE_ID,
    annotations,
  });
}

describe('AnnotationSyncService', () => {
  let repo: RepoMock;
  let service: AnnotationSyncService;
  let achievementEvents: AchievementEventsService;
  let emitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    repo = makeRepo();
    achievementEvents = new AchievementEventsService();
    emitSpy = vi.spyOn(achievementEvents, 'emit');
    service = makeService(repo, achievementEvents);
  });

  describe('buildAnnotationKey', () => {
    it('is stable and sensitive to both datetime and pos0', () => {
      const key = buildAnnotationKey('2026-06-01 21:14:03', '/pos');
      expect(key).toMatch(/^[0-9a-f]{32}$/);
      expect(buildAnnotationKey('2026-06-01 21:14:03', '/pos')).toBe(key);
      expect(buildAnnotationKey('2026-06-01 21:14:04', '/pos')).not.toBe(key);
      expect(buildAnnotationKey('2026-06-01 21:14:03', '/other')).not.toBe(key);
    });
  });

  describe('create path', () => {
    it('creates canonical row, device position and sync state for an unknown annotation', async () => {
      const result = await ingest(service, [makeIncoming({ color: 'olive', drawer: 'underscore' })]);

      expect(result).toMatchObject({ created: 1, updated: 0, moved: 0, unchanged: 0, skippedDeleted: 0 });
      const [annotation, position, state] = repo.createCanonical.mock.calls[0] as [
        Record<string, unknown>,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(annotation).toMatchObject({
        userId: USER_ID,
        bookId: BOOK_ID,
        origin: 'koreader',
        style: 'underline',
        color: '#84CC16',
        version: 1,
        deviceCreatedAt: '2026-06-01 21:14:03',
        sourceCreatedAt: new Date('2026-06-02T03:14:03.000Z'),
      });
      expect(position).toMatchObject({
        bookFileId: BOOK_FILE_ID,
        format: 'xpointer',
        pos0: '/body/DocFragment[8]/body/p[12]/text().0',
        status: 'exact',
        extras: { pageno: 12 },
      });
      expect(state).toMatchObject({ source: 'koreader', deviceId: DEVICE_ID, lastAppliedVersion: 1 });
    });

    it('stores a whitespace-only device note as no note', async () => {
      await ingest(service, [makeIncoming({ note: '   ' })]);

      expect(repo.createCanonical.mock.calls[0][0]).toMatchObject({ note: null });
    });

    it('dedupes identical keys within one batch', async () => {
      const result = await ingest(service, [makeIncoming({ note: 'first' }), makeIncoming({ note: 'second' })]);

      expect(result.created).toBe(1);
      expect(repo.createCanonical).toHaveBeenCalledTimes(1);
      const [annotation] = repo.createCanonical.mock.calls[0] as [Record<string, unknown>];
      expect(annotation.note).toBe('second');
    });
  });

  describe('annotation.created event emission', () => {
    it('emits ACHIEVEMENT_EVENT_ANNOTATION_CREATED once with the created row payload', async () => {
      const result = await ingest(service, [makeIncoming()]);

      expect(result.created).toBe(1);
      expect(emitSpy).toHaveBeenCalledTimes(1);
      expect(emitSpy).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_ANNOTATION_CREATED, {
        userId: USER_ID,
        bookId: BOOK_ID,
        annotationId: 100,
      });
    });

    it('emits exactly once for a batch mixing one created and one unchanged annotation', async () => {
      const unchangedKey = buildAnnotationKey('2026-06-01 21:14:03', '/body/DocFragment[8]/body/p[12]/text().0');
      // The default makeIncoming key resolves to an existing device state (unchanged);
      // the second annotation has a fresh key and is genuinely created.
      repo.findStateByDeviceKey.mockImplementation(((_u: unknown, _s: unknown, _d: unknown, _b: unknown, key: string) =>
        Promise.resolve(key === unchangedKey ? makeStateRow() : null)) as never);
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow());
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const created = makeIncoming({ datetime: '2026-06-02 09:00:00', pos0: '/body/DocFragment[9]/body/p[3]/text().0' });
      const result = await ingest(service, [makeIncoming(), created]);

      expect(result).toMatchObject({ created: 1, unchanged: 1 });
      expect(emitSpy).toHaveBeenCalledTimes(1);
      expect(emitSpy).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_ANNOTATION_CREATED, {
        userId: USER_ID,
        bookId: BOOK_ID,
        annotationId: 100,
      });
    });

    it('does not emit for non-create outcomes', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow());
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming()]);

      expect(result.unchanged).toBe(1);
      expect(emitSpy).not.toHaveBeenCalled();
    });

    it('emits only after the transaction commits, never inside the tx callback', async () => {
      let emitCallsAtTxResolve = -1;
      repo.transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
        const r = await fn(TX);
        // Snapshot emit count at the moment the tx body finishes but before the service
        // runs its post-commit emit loop.
        emitCallsAtTxResolve = emitSpy.mock.calls.length;
        return r;
      }) as never);

      await ingest(service, [makeIncoming()]);

      expect(emitCallsAtTxResolve).toBe(0);
      expect(emitSpy).toHaveBeenCalledTimes(1);
    });

    it('does not fail ingest or skip later emits when a post-commit listener throws', async () => {
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      let nextId = 100;
      repo.createCanonical.mockImplementation(((annotation: Record<string, unknown>) =>
        Promise.resolve(makeAnnotationRow({ ...annotation, id: nextId++ }))) as never);
      emitSpy.mockImplementationOnce(() => {
        throw new Error('listener failed');
      });

      const result = await ingest(service, [
        makeIncoming(),
        makeIncoming({ datetime: '2026-06-02 09:00:00', pos0: '/body/DocFragment[9]/body/p[3]/text().0' }),
      ]);

      expect(result.created).toBe(2);
      expect(emitSpy).toHaveBeenCalledTimes(2);
      expect(emitSpy).toHaveBeenNthCalledWith(2, ACHIEVEMENT_EVENT_ANNOTATION_CREATED, {
        userId: USER_ID,
        bookId: BOOK_ID,
        annotationId: 101,
      });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[annotation.sync_event] [fail]'));
    });
  });

  describe('device-key match path', () => {
    it('treats a re-upload with no new edit as unchanged and only records what the device holds', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow());
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming()]);

      expect(result).toMatchObject({ unchanged: 1, updated: 0, created: 0 });
      expect(repo.setSourceCreatedAtSilent).toHaveBeenCalledWith(100, new Date('2026-06-02T03:14:03.000Z'), TX);
      expect(repo.updateState).toHaveBeenCalledWith(900, { deviceContent: expect.any(Object) }, TX);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
    });

    it('does not clobber web edits when the device re-sends an old payload', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ note: 'web note', color: '#FACC15' }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming({ note: null, color: 'yellow' })]);

      expect(result.unchanged).toBe(1);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
    });

    it('applies a newer device edit with projected style and color', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ style: 'squiggly', color: '#FACC15' }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [
        makeIncoming({ datetimeUpdated: '2026-06-02 08:00:00', note: 'device note', drawer: 'underscore', color: 'yellow' }),
      ]);

      expect(result.updated).toBe(1);
      const patch = repo.applyContentPatch.mock.calls[0][1] as Record<string, unknown>;
      expect(patch).toMatchObject({ note: 'device note', deviceUpdatedAt: '2026-06-02 08:00:00' });
      // projection: underscore echoes squiggly, yellow echoes #FACC15 - neither overwrites
      expect(patch).not.toHaveProperty('style');
      expect(patch).not.toHaveProperty('color');
      expect(repo.updateState).toHaveBeenCalledWith(900, { deviceContent: expect.any(Object), lastAppliedVersion: 2 }, TX);
    });

    it('clears a stored note when a device edit sends only whitespace', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ note: 'old note' }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      await ingest(service, [makeIncoming({ datetimeUpdated: '2026-06-02 08:00:00', note: ' \n ' })]);

      expect(repo.applyContentPatch.mock.calls[0][1]).toMatchObject({ note: null });
    });

    it('applies a device edit made after the last content change even when its device time sorts earlier', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(
        makeAnnotationRow({
          origin: 'kobo',
          color: '#4ADE80',
          deviceCreatedAt: '2026-06-02 03:29:51',
          deviceUpdatedAt: '2026-06-02 03:29:51',
          createdAt: new Date('2026-06-02T03:29:56Z'),
        }),
      );
      repo.findDevicePosition.mockResolvedValue(makePositionRow());
      const editedAt = new Date('2026-06-02T03:55:47Z');

      const result = await ingest(service, [makeIncoming({ datetimeUpdated: '2026-06-01 21:55:47', editedAt, color: 'red' })]);

      expect(result.updated).toBe(1);
      const patch = repo.applyContentPatch.mock.calls[0][1] as Record<string, unknown>;
      expect(patch).toHaveProperty('color');
      expect(patch).toMatchObject({ contentUpdatedAt: editedAt, deviceUpdatedAt: '2026-06-01 21:55:47' });
    });

    it('ignores a device edit made before the last content change from another client', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ note: 'web note', contentUpdatedAt: new Date('2026-06-02T08:00:00Z') }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [
        makeIncoming({ datetimeUpdated: '2026-06-02 09:00:00', editedAt: new Date('2026-06-02T07:00:00Z'), note: 'older device note' }),
      ]);

      expect(result.unchanged).toBe(1);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
    });

    it('updates pos1 and marks the cfi position pending on highlight extension with same pos0', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow());
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming({ pos1: '/body/DocFragment[8]/body/p[13]/text().20' })]);

      expect(result.updated).toBe(1);
      expect(repo.updatePosition).toHaveBeenCalledWith(
        100,
        'xpointer',
        expect.objectContaining({ pos1: '/body/DocFragment[8]/body/p[13]/text().20' }),
        TX,
      );
      expect(repo.markPositionPending).toHaveBeenCalledWith(100, 'cfi', TX);
    });

    it('does not treat a re-uploaded sidecar edit as live position verification', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow({ lastAppliedVersion: 0 }));
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow());
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming({ datetimeUpdated: '2026-06-02 08:00:00', note: 'sidecar edit' })]);

      expect(result.updated).toBe(1);
      expect(repo.updateState.mock.calls[0][1]).not.toHaveProperty('lastAppliedVersion');
    });

    it('skips tombstoned annotations without resurrecting them', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ deletedAt: new Date() }));

      const result = await ingest(service, [makeIncoming({ datetimeUpdated: '2026-06-05 10:00:00', note: 'edit after delete' })]);

      expect(result.skippedDeleted).toBe(1);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
      expect(repo.createCanonical).not.toHaveBeenCalled();
    });
  });

  describe('cross-device and derived matches', () => {
    it.each(['shared key', 'moved range'])('keeps the current server version pending after an older note matches by %s', async (match) => {
      const annotation = makeAnnotationRow({ version: 3, note: 'Newer note', contentUpdatedAt: new Date('2026-06-05T10:00:00Z') });
      const position = makePositionRow();
      repo.findDevicePosition.mockResolvedValue(position);
      repo.applyContentPatch.mockResolvedValue(4);
      if (match === 'shared key') {
        repo.findStateByKeyAnyDevice.mockResolvedValue({ annotation, state: makeStateRow() });
      } else {
        repo.findCanonicalByDeviceDatetime.mockResolvedValue([{ annotation, position }]);
      }
      const incoming = makeIncoming({
        note: 'Older note',
        editedAt: new Date('2026-06-04T10:00:00Z'),
        ...(match === 'moved range' ? { pos0: '/body/DocFragment[8]/body/p[12]/text().5' } : {}),
      });

      await ingest(service, [incoming]);

      expect(repo.insertState).toHaveBeenCalledWith(
        expect.objectContaining({
          lastAppliedVersion: match === 'shared key' ? 2 : 3,
          deviceContent: expect.objectContaining({ note: 'Older note' }),
        }),
        TX,
      );
      expect(repo.applyContentPatch.mock.calls.every(([, patch]) => !('note' in patch))).toBe(true);
    });

    it('links a second device to an existing annotation via the shared key', async () => {
      repo.findStateByKeyAnyDevice.mockResolvedValue({
        state: makeStateRow({ deviceId: 'other-device' }),
        annotation: makeAnnotationRow({ version: 3 }),
      });
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming()]);

      expect(result.unchanged).toBe(1);
      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ deviceId: DEVICE_ID, lastAppliedVersion: 3 }), TX);
      expect(repo.createCanonical).not.toHaveBeenCalled();
    });

    it('arms deletion push for a tombstone matched cross-device', async () => {
      repo.findStateByKeyAnyDevice.mockResolvedValue({
        state: makeStateRow({ deviceId: 'other-device' }),
        annotation: makeAnnotationRow({ deletedAt: new Date(), version: 4 }),
      });

      const result = await ingest(service, [makeIncoming()]);

      expect(result.skippedDeleted).toBe(1);
      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ deviceId: DEVICE_ID }), TX);
    });

    it('reconnects a migrated annotation by datetime plus pos0 without creating a duplicate', async () => {
      repo.findCanonicalByDeviceDatetime.mockResolvedValue([{ annotation: makeAnnotationRow(), position: makePositionRow() }]);
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming()]);

      expect(result.unchanged).toBe(1);
      expect(repo.createCanonical).not.toHaveBeenCalled();
      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ deviceId: DEVICE_ID, lastAppliedVersion: 1 }), TX);
    });

    it('treats a known datetime with a different pos0 as a move, not a delete or duplicate', async () => {
      const oldPos = makePositionRow();
      repo.findCanonicalByDeviceDatetime.mockResolvedValue([{ annotation: makeAnnotationRow(), position: oldPos }]);
      repo.findDevicePosition.mockResolvedValue(makePositionRow({ pos0: '/body/DocFragment[8]/body/p[14]/text().5' }));
      const moved = makeIncoming({ pos0: '/body/DocFragment[8]/body/p[14]/text().5', pos1: '/body/DocFragment[8]/body/p[15]/text().9' });

      const result = await ingest(service, [moved]);

      expect(result.moved).toBe(1);
      expect(repo.updatePosition).toHaveBeenCalledWith(
        100,
        'xpointer',
        expect.objectContaining({ pos0: '/body/DocFragment[8]/body/p[14]/text().5', status: 'exact' }),
        TX,
      );
      expect(repo.markPositionPending).toHaveBeenCalledWith(100, 'cfi', TX);
      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ externalKey: buildAnnotationKey(moved.datetime, moved.pos0) }), TX);
      expect(repo.createCanonical).not.toHaveBeenCalled();
    });

    it('creates a highlight made in the same second as one still on the device instead of moving that one', async () => {
      const first = makePositionRow();
      repo.findCanonicalByDeviceDatetime.mockResolvedValue([{ annotation: makeAnnotationRow(), position: first }]);
      const second = makeIncoming({ pos0: '/body/DocFragment[8]/body/p[19]/text().260', pos1: '/body/DocFragment[8]/body/p[19]/text().311' });

      const result = await service.ingestDeviceAnnotations({
        userId: USER_ID,
        source: 'koreader',
        deviceId: DEVICE_ID,
        bookId: BOOK_ID,
        bookFileId: BOOK_FILE_ID,
        annotations: [second],
        presentKeys: [buildAnnotationKey(second.datetime, first.pos0!), buildAnnotationKey(second.datetime, second.pos0)],
      });

      expect(result).toMatchObject({ created: 1, moved: 0 });
      expect(repo.updatePosition).not.toHaveBeenCalled();
    });

    it('reads two same-second highlights in one upload as two highlights', async () => {
      const first = makeIncoming();
      const second = makeIncoming({ pos0: '/body/DocFragment[8]/body/p[19]/text().260', pos1: '/body/DocFragment[8]/body/p[19]/text().311' });
      repo.findCanonicalByDeviceDatetime
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ annotation: makeAnnotationRow(), position: makePositionRow({ pos0: first.pos0 }) }]);

      const result = await ingest(service, [first, second]);

      expect(result).toMatchObject({ created: 2, moved: 0 });
      expect(repo.updatePosition).not.toHaveBeenCalled();
    });

    it('creates a new annotation when multiple same-datetime candidates are ambiguous', async () => {
      repo.findCanonicalByDeviceDatetime.mockResolvedValue([
        { annotation: makeAnnotationRow({ id: 100 }), position: makePositionRow({ pos0: '/a' }) },
        { annotation: makeAnnotationRow({ id: 101 }), position: makePositionRow({ pos0: '/b' }) },
      ]);

      const result = await ingest(service, [makeIncoming({ pos0: '/c' })]);

      expect(result.created).toBe(1);
      expect(repo.createCanonical).toHaveBeenCalled();
    });
  });

  describe('field merge against what the device last held', () => {
    const KOREADER_HELD = { note: 'base', color: 'yellow', style: 'lighten' };
    const EARLIER = new Date('2026-06-02T10:00:00Z');
    const LATER = new Date('2026-06-02T11:00:00Z');

    function withHeld(held: Record<string, unknown>, annotation: Record<string, unknown>) {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow({ lastAppliedVersion: 3, deviceContent: held }));
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3, note: 'base', ...annotation }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());
      repo.applyContentPatch.mockResolvedValue(4);
    }

    it('keeps a color changed elsewhere when the device changed only the note, even from an older edit', async () => {
      withHeld(KOREADER_HELD, { color: '#38BDF8', contentUpdatedAt: LATER });

      const result = await ingest(service, [makeIncoming({ note: 'device note', color: 'yellow', editedAt: EARLIER })]);

      expect(result.updated).toBe(1);
      const patch = repo.applyContentPatch.mock.calls[0][1];
      expect(patch).toMatchObject({ note: 'device note', contentUpdatedAt: LATER });
      expect(patch).not.toHaveProperty('color');
      // The device still shows its old color, so it stays behind until the new version reaches it.
      expect(repo.updateState).toHaveBeenCalledWith(900, { deviceContent: expect.objectContaining({ note: 'device note' }) }, TX);
      expect(repo.bumpVersion).not.toHaveBeenCalled();
    });

    it('keeps a note changed elsewhere when the Kobo changed only the color', async () => {
      const yellow = koboColorFromHex('#FACC15');
      const blue = koboColorFromHex('#38BDF8');
      repo.findStateByDeviceKey.mockResolvedValue(
        makeStateRow({ source: 'kobo', lastAppliedVersion: 3, deviceContent: { note: 'base', color: yellow, style: null } }),
      );
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3, note: 'note from KOReader', contentUpdatedAt: LATER }));
      repo.findDevicePosition.mockResolvedValue(null);
      repo.applyContentPatch.mockResolvedValue(4);

      const result = await service.ingestDeviceAnnotations({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        bookId: BOOK_ID,
        bookFileId: BOOK_FILE_ID,
        annotations: [
          makeIncoming({
            externalKey: 'uuid-1',
            colorSpace: 'kobo',
            color: blue,
            drawer: undefined,
            note: 'base',
            editedAt: EARLIER,
            posFormat: 'kobo_span',
          }),
        ],
      });

      expect(result.updated).toBe(1);
      const patch = repo.applyContentPatch.mock.calls[0][1];
      expect(patch).toMatchObject({ color: '#38BDF8' });
      expect(patch).not.toHaveProperty('note');
    });

    it('gives a field both sides changed to the later edit and sends canonical back to the device', async () => {
      withHeld(KOREADER_HELD, { note: 'web note, later', contentUpdatedAt: LATER });

      const result = await ingest(service, [makeIncoming({ note: 'device note, earlier', editedAt: EARLIER })]);

      expect(result.unchanged).toBe(1);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
      expect(repo.bumpVersion).toHaveBeenCalledWith(100, TX);
      expect(repo.updateState.mock.calls[0][1]).not.toHaveProperty('lastAppliedVersion');
    });

    it('takes a clashing field when the device edit is the later one', async () => {
      withHeld(KOREADER_HELD, { note: 'web note, earlier', contentUpdatedAt: EARLIER });

      const result = await ingest(service, [makeIncoming({ note: 'device note, later', editedAt: LATER })]);

      expect(result.updated).toBe(1);
      expect(repo.applyContentPatch.mock.calls[0][1]).toMatchObject({ note: 'device note, later' });
      expect(repo.bumpVersion).not.toHaveBeenCalled();
    });

    it("does not let a recolor carry the device's stale note over a later web note", async () => {
      withHeld(KOREADER_HELD, { note: 'web note', contentUpdatedAt: EARLIER });

      const result = await ingest(service, [makeIncoming({ note: 'base', color: 'red', editedAt: LATER })]);

      expect(result.updated).toBe(1);
      const patch = repo.applyContentPatch.mock.calls[0][1];
      expect(patch).toMatchObject({ color: '#F87171' });
      expect(patch).not.toHaveProperty('note');
    });

    it('treats a re-sent copy of what the device held as no edit, whatever its timestamp', async () => {
      withHeld(KOREADER_HELD, { note: 'web note', color: '#38BDF8', contentUpdatedAt: EARLIER });

      const result = await ingest(service, [makeIncoming({ note: 'base', color: 'yellow', editedAt: LATER })]);

      expect(result.unchanged).toBe(1);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
      expect(repo.bumpVersion).not.toHaveBeenCalled();
    });
  });

  describe('push echo handling', () => {
    it('records a bumped device timestamp without bumping the version when content is unchanged', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow());
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow());
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ingest(service, [makeIncoming({ datetimeUpdated: '2026-06-09 12:00:00' })]);

      expect(result.unchanged).toBe(1);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
      expect(repo.setDeviceUpdatedAtSilent).toHaveBeenCalledWith(100, '2026-06-09 12:00:00', TX);
    });
  });

  describe('detectDeviceDeletions', () => {
    const detect = (presentKeys: { k: string; dt: string; sourceCreatedAt?: Date | null }[]) =>
      service.detectDeviceDeletions({ userId: USER_ID, source: 'koreader', deviceId: DEVICE_ID, bookId: BOOK_ID, presentKeys });

    it('backfills source creation times from a complete key set without changing annotation versions', async () => {
      const state = makeStateRow();
      repo.findStatesForDeviceBook.mockResolvedValue([{ state, annotation: makeAnnotationRow() }]);
      const sourceCreatedAt = new Date('2026-06-02T03:14:03.000Z');

      await detect([{ k: state.externalKey as string, dt: state.externalCreatedAt as string, sourceCreatedAt }]);

      expect(repo.setSourceCreatedAtsSilent).toHaveBeenCalledWith([{ annotationId: 100, sourceCreatedAt }], TX);
      expect(repo.applyContentPatch).not.toHaveBeenCalled();
    });

    it('soft-deletes annotations missing from the device key set and acks this device', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue([{ state: makeStateRow(), annotation: makeAnnotationRow() }]);

      const deleted = await detect([{ k: 'f'.repeat(32), dt: '2026-06-05 00:00:00' }]);

      expect(deleted).toBe(1);
      expect(repo.softDeleteById).toHaveBeenCalledWith(100, TX);
      expect(repo.setDeleteAcked).toHaveBeenCalledWith(900, TX);
    });

    it('keeps annotations whose key is still present', async () => {
      const state = makeStateRow();
      repo.findStatesForDeviceBook.mockResolvedValue([{ state, annotation: makeAnnotationRow() }]);

      const deleted = await detect([{ k: state.externalKey as string, dt: state.externalCreatedAt as string }]);

      expect(deleted).toBe(0);
      expect(repo.softDeleteById).not.toHaveBeenCalled();
    });

    it('does not infer deletion from a sidecar entry that was never verified', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue([{ state: makeStateRow({ lastAppliedVersion: 0 }), annotation: makeAnnotationRow() }]);

      expect(await detect([])).toBe(0);
      expect(repo.softDeleteById).not.toHaveBeenCalled();
      expect(repo.setDeleteAcked).not.toHaveBeenCalled();
    });

    it('treats a known datetime under a changed key as a move, not a delete', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue([{ state: makeStateRow(), annotation: makeAnnotationRow() }]);

      const deleted = await detect([{ k: 'a'.repeat(32), dt: '2026-06-01 21:14:03' }]);

      expect(deleted).toBe(0);
      expect(repo.softDeleteById).not.toHaveBeenCalled();
    });

    it('ignores already-deleted annotations', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue([{ state: makeStateRow(), annotation: makeAnnotationRow({ deletedAt: new Date() }) }]);

      const deleted = await detect([]);

      expect(deleted).toBe(0);
    });

    // D-13: a restore that left the device's delete ack in place must not be undone by that
    // device's next complete key set.
    it('re-offers a live row whose delete this device already acked instead of deleting it again', async () => {
      const state = makeStateRow({ deleteAckedAt: new Date('2026-10-18T20:41:22Z') });
      repo.findStatesForDeviceBook.mockResolvedValue([{ state, annotation: makeAnnotationRow() }]);

      const deleted = await detect([]);

      expect(deleted).toBe(0);
      expect(repo.softDeleteById).not.toHaveBeenCalled();
      expect(repo.deleteState).toHaveBeenCalledWith(state.id, TX);
    });
  });

  describe('isLostDeviceCopy', () => {
    const judge = (presentKeys: { k: string; dt: string }[]) =>
      service.isLostDeviceCopy({ userId: USER_ID, source: 'koreader', deviceId: DEVICE_ID, bookId: BOOK_ID, presentKeys });
    const applied = [
      { state: makeStateRow(), annotation: makeAnnotationRow() },
      {
        state: makeStateRow({ id: 901, annotationId: 101, externalKey: 'e'.repeat(32), externalCreatedAt: '2026-06-02 08:00:00' }),
        annotation: makeAnnotationRow({ id: 101 }),
      },
    ];

    it('reads a complete set that keeps none of the applied rows as a lost copy', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue(applied);

      expect(await judge([])).toBe(true);
      expect(await judge([{ k: 'f'.repeat(32), dt: '2026-06-09 10:00:00' }])).toBe(true);
    });

    it('is not a lost copy while any applied row is still there, by key or by datetime', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue(applied);

      expect(await judge([{ k: 'e'.repeat(32), dt: '2026-06-09 10:00:00' }])).toBe(false);
      expect(await judge([{ k: 'f'.repeat(32), dt: '2026-06-02 08:00:00' }])).toBe(false);
    });

    it('needs two applied rows, so deleting a book’s only highlight still deletes it', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue([applied[0]]);

      expect(await judge([])).toBe(false);
    });

    it('counts only live rows the device had applied', async () => {
      repo.findStatesForDeviceBook.mockResolvedValue([
        applied[0],
        { state: applied[1].state, annotation: makeAnnotationRow({ id: 101, deletedAt: new Date() }) },
        { state: makeStateRow({ id: 902, annotationId: 102, lastAppliedVersion: 0 }), annotation: makeAnnotationRow({ id: 102 }) },
      ]);

      expect(await judge([])).toBe(false);
    });
  });

  it('re-offers a lost copy by marking its applied rows unapplied', async () => {
    repo.resetAppliedVersionsForDeviceBook.mockResolvedValue(59);

    const reoffered = await service.reofferDeviceCopy({ userId: USER_ID, source: 'koreader', deviceId: DEVICE_ID, bookId: BOOK_ID });

    expect(reoffered).toBe(59);
    expect(repo.resetAppliedVersionsForDeviceBook).toHaveBeenCalledWith(USER_ID, 'koreader', DEVICE_ID, BOOK_ID);
  });

  describe('computePushDown', () => {
    it('orders deletes before edits before adds within the limit', async () => {
      repo.findDeleteCandidates.mockResolvedValue([{ state: makeStateRow({ id: 1 }), annotation: makeAnnotationRow({ id: 11 }) }]);
      repo.findEditCandidates.mockResolvedValue([{ state: makeStateRow({ id: 2 }), annotation: makeAnnotationRow({ id: 12 }) }]);
      repo.findAddCandidates.mockResolvedValue([makeAnnotationRow({ id: 13 })]);

      const target = { bookFileId: BOOK_FILE_ID, converterVersion: 1 };
      const result = await service.computePushDown(USER_ID, 'koreader', DEVICE_ID, BOOK_ID, 10, target);

      expect(result.deletes).toHaveLength(1);
      expect(result.edits).toHaveLength(1);
      expect(result.adds).toHaveLength(1);
      expect(result.more).toBe(false);
      expect(repo.findEditCandidates).toHaveBeenCalledWith(USER_ID, 'koreader', DEVICE_ID, BOOK_ID, 10, target);
      expect(repo.findAddCandidates).toHaveBeenCalledWith(USER_ID, 'koreader', DEVICE_ID, BOOK_ID, 9, ['xpointer', 'cfi'], target);
    });

    it('requests KOReader-compatible positions before add pagination', async () => {
      const compatible = makeAnnotationRow({ id: 500 });
      repo.findAddCandidates.mockImplementation((_userId, _source, _deviceId, _bookId, _limit, requiredFormats) =>
        requiredFormats?.includes('cfi') ? [compatible] : Array.from({ length: 101 }, (_, index) => makeAnnotationRow({ id: index + 1 })),
      );

      const result = await service.computePushDown(USER_ID, 'koreader', DEVICE_ID, BOOK_ID, 100);

      expect(result.adds.map((row) => row.id)).toEqual([500]);
      expect(repo.findAddCandidates).toHaveBeenCalledWith(USER_ID, 'koreader', DEVICE_ID, BOOK_ID, 101, ['xpointer', 'cfi'], undefined);
    });

    it('does not filter Kobo add candidates by KOReader position formats', async () => {
      await service.computePushDown(USER_ID, 'kobo', DEVICE_ID, BOOK_ID, 10);

      expect(repo.findAddCandidates).toHaveBeenCalledWith(USER_ID, 'kobo', DEVICE_ID, BOOK_ID, 11, undefined, undefined);
    });

    it('reports more when a category overflows the remaining budget', async () => {
      repo.findDeleteCandidates.mockResolvedValue([
        { state: makeStateRow({ id: 1 }), annotation: makeAnnotationRow({ id: 11 }) },
        { state: makeStateRow({ id: 2 }), annotation: makeAnnotationRow({ id: 12 }) },
      ]);

      const result = await service.computePushDown(USER_ID, 'koreader', DEVICE_ID, BOOK_ID, 1);

      expect(result.deletes).toHaveLength(1);
      expect(result.edits).toHaveLength(0);
      expect(result.adds).toHaveLength(0);
      expect(result.more).toBe(true);
    });
  });

  describe('ensureDeviceCreatedAt', () => {
    it('returns the existing identity datetime untouched', async () => {
      const annotation = makeAnnotationRow();
      const result = await service.ensureDeviceCreatedAt(USER_ID, BOOK_ID, annotation as never);
      expect(result).toBe('2026-06-01 21:14:03');
      expect(repo.setDeviceIdentitySilent).not.toHaveBeenCalled();
    });

    it('mints a unique UTC datetime from createdAt, skipping collisions', async () => {
      const annotation = makeAnnotationRow({ deviceCreatedAt: null, createdAt: new Date('2026-06-08T10:00:00Z') });
      repo.listDeviceCreatedAtsForBook.mockResolvedValue(new Set(['2026-06-08 10:00:00', '2026-06-08 10:00:01']));

      const result = await service.ensureDeviceCreatedAt(USER_ID, BOOK_ID, annotation as never);

      expect(result).toBe('2026-06-08 10:00:02');
      expect(repo.setDeviceIdentitySilent).toHaveBeenCalledWith(100, '2026-06-08 10:00:02');
    });
  });

  describe('ensureDeviceCreatedAtMany', () => {
    it('reads the used datetimes once and mints unique values in the given order', async () => {
      repo.listDeviceCreatedAtsForBook.mockResolvedValue(new Set(['2026-06-08 10:00:00']));
      const rows = [
        makeAnnotationRow({ id: 100, deviceCreatedAt: null, createdAt: new Date('2026-06-08T10:00:00Z') }),
        makeAnnotationRow({ id: 101, deviceCreatedAt: null, createdAt: new Date('2026-06-08T10:00:00Z') }),
      ];

      const result = await service.ensureDeviceCreatedAtMany(USER_ID, BOOK_ID, rows as never);

      expect(repo.listDeviceCreatedAtsForBook).toHaveBeenCalledTimes(1);
      expect(result).toEqual(
        new Map([
          [100, '2026-06-08 10:00:01'],
          [101, '2026-06-08 10:00:02'],
        ]),
      );
      expect(repo.setDeviceIdentitiesSilent).toHaveBeenCalledWith([
        { annotationId: 100, deviceCreatedAt: '2026-06-08 10:00:01' },
        { annotationId: 101, deviceCreatedAt: '2026-06-08 10:00:02' },
      ]);
    });

    it('keeps existing identities and queries nothing when every annotation already has one', async () => {
      const rows = [makeAnnotationRow({ id: 100 }), makeAnnotationRow({ id: 101 })];

      const result = await service.ensureDeviceCreatedAtMany(USER_ID, BOOK_ID, rows as never);

      expect(result).toEqual(
        new Map([
          [100, '2026-06-01 21:14:03'],
          [101, '2026-06-01 21:14:03'],
        ]),
      );
      expect(repo.listDeviceCreatedAtsForBook).not.toHaveBeenCalled();
      expect(repo.setDeviceIdentitiesSilent).not.toHaveBeenCalled();
    });

    it('returns an empty map without querying for an empty list', async () => {
      await expect(service.ensureDeviceCreatedAtMany(USER_ID, BOOK_ID, [])).resolves.toEqual(new Map());
      expect(repo.listDeviceCreatedAtsForBook).not.toHaveBeenCalled();
    });
  });

  describe('applyExchangeAck', () => {
    const ack = (
      applied: Partial<Parameters<AnnotationSyncService['applyExchangeAck']>[0]['applied'][number]>[],
      deleted: { serverId: number; status: 'applied' | 'failed' }[] = [],
    ) =>
      service.applyExchangeAck({
        userId: USER_ID,
        source: 'koreader',
        deviceId: DEVICE_ID,
        bookFileId: BOOK_FILE_ID,
        bookId: BOOK_ID,
        applied: applied as never,
        deleted,
        converterVersion: 1,
      });

    it('advances lastAppliedVersion and verifies the position on a clean apply', async () => {
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3 }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      const result = await ack([{ serverId: 100, version: 3, status: 'applied', verified: true, datetimeUpdated: '2026-06-08 10:00:00' }]);

      expect(result.acked).toBe(1);
      expect(repo.updatePosition).toHaveBeenCalledWith(100, 'xpointer', { status: 'exact' }, TX);
      expect(repo.insertState).toHaveBeenCalledWith(
        expect.objectContaining({ lastAppliedVersion: 3, deviceId: DEVICE_ID, deviceContent: { note: null, color: 'yellow', style: 'lighten' } }),
        TX,
      );
      expect(repo.setDeviceUpdatedAtSilent).toHaveBeenCalledWith(100, '2026-06-08 10:00:00', TX);
      expect(repo.bumpVersion).not.toHaveBeenCalled();
    });

    it('ignores an acknowledgement routed through a different book', async () => {
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ bookId: BOOK_ID + 1 }));

      expect(await ack([{ serverId: 100, version: 1, status: 'failed' }])).toEqual({ acked: 0 });
      expect(repo.updatePosition).not.toHaveBeenCalled();
      expect(repo.insertState).not.toHaveBeenCalled();
    });

    it('leaves an unverified sidecar apply pending for verification when the book opens', async () => {
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3 }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      expect(await ack([{ serverId: 100, version: 3, status: 'applied', verified: false }])).toEqual({ acked: 1 });
      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ lastAppliedVersion: 0 }), TX);
      expect(repo.updatePosition).not.toHaveBeenCalled();
    });

    it('does not overwrite a newer selection with a delayed corrected acknowledgement', async () => {
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3 }));

      expect(await ack([{ serverId: 100, version: 2, status: 'applied', verified: true, corrected: true, pos0: '/old' }])).toEqual({ acked: 0 });
      expect(repo.upsertPosition).not.toHaveBeenCalled();
      expect(repo.bumpVersion).not.toHaveBeenCalled();
      expect(repo.insertState).not.toHaveBeenCalled();
    });

    it('ignores an older apply without recreating retired links or changing the newer edit timestamp', async () => {
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3 }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow());

      expect(await ack([{ serverId: 100, version: 2, status: 'applied', verified: true, datetimeUpdated: '2026-06-01 10:00:00' }])).toEqual({
        acked: 0,
      });
      expect(repo.insertState).not.toHaveBeenCalled();
      expect(repo.updatePosition).not.toHaveBeenCalled();
      expect(repo.setDeviceUpdatedAtSilent).not.toHaveBeenCalled();
    });

    it('stores corrected positions, rewrites the key and bumps the version for other devices', async () => {
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3 }));
      repo.bumpVersion.mockResolvedValue(4);

      const result = await ack([
        {
          serverId: 100,
          version: 3,
          status: 'applied',
          verified: true,
          corrected: true,
          pos0: '/corrected/pos0',
          pos1: '/corrected/pos1',
          pageno: 7,
        },
      ]);

      expect(result.acked).toBe(1);
      expect(repo.upsertPosition).toHaveBeenCalledWith(
        expect.objectContaining({ format: 'xpointer', pos0: '/corrected/pos0', pos1: '/corrected/pos1', status: 'repaired' }),
        TX,
      );
      expect(repo.bumpVersion).toHaveBeenCalledWith(100, TX);
      expect(repo.insertState).toHaveBeenCalledWith(
        expect.objectContaining({
          lastAppliedVersion: 4,
          externalKey: buildAnnotationKey('2026-06-01 21:14:03', '/corrected/pos0'),
        }),
        TX,
      );
    });

    it('keeps a failed device apply pending without poisoning canonical positions', async () => {
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ version: 3 }));

      const result = await ack([{ serverId: 100, version: 3, status: 'failed' }]);

      expect(result.acked).toBe(1);
      expect(repo.updatePosition).not.toHaveBeenCalled();
      expect(repo.insertState).not.toHaveBeenCalled();
    });

    it('acks deletions by setting deleteAckedAt', async () => {
      repo.findStateByAnnotationAndDevice.mockResolvedValue(makeStateRow());

      const result = await ack([], [{ serverId: 100, status: 'applied' }]);

      expect(result.acked).toBe(1);
      expect(repo.setDeleteAcked).toHaveBeenCalledWith(900, TX);
    });

    it('ignores acks for annotations the user does not own', async () => {
      repo.findAnnotationById.mockResolvedValue(null);

      const result = await ack([{ serverId: 999, version: 1, status: 'applied' }]);

      expect(result.acked).toBe(0);
      expect(repo.insertState).not.toHaveBeenCalled();
    });
  });

  describe('kobo external-key identity', () => {
    const KOBO_UUID = '11111111-2222-3333-4444-555555555555';

    function makeKoboIncoming(overrides: Partial<IncomingDeviceAnnotation> = {}): IncomingDeviceAnnotation {
      return {
        externalKey: KOBO_UUID,
        datetime: '2026-06-01 21:14:03',
        datetimeUpdated: null,
        color: '#F6F3B3',
        colorSpace: 'kobo',
        style: 'highlight',
        text: 'highlighted text',
        note: null,
        chapter: 'Chapter 1',
        posFormat: 'kobo_span',
        pos0: 'kobo.3.1:0',
        pos1: 'kobo.3.1:16',
        posExtras: { koboLocation: { span: { startPath: 'span#kobo\\.3\\.1' } } },
        ...overrides,
      };
    }

    function ingestKobo(annotations: IncomingDeviceAnnotation[]) {
      return service.ingestDeviceAnnotations({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        bookId: BOOK_ID,
        bookFileId: BOOK_FILE_ID,
        annotations,
      });
    }

    it('creates a canonical annotation with kobo color mapping and location extras', async () => {
      const result = await ingestKobo([makeKoboIncoming()]);

      expect(result.created).toBe(1);
      expect(repo.findCanonicalByDeviceDatetime).not.toHaveBeenCalled();
      const [annotation, position, state] = repo.createCanonical.mock.calls[0];
      expect(annotation).toMatchObject({ color: '#FACC15', style: 'highlight', origin: 'kobo' });
      expect(position).toMatchObject({
        format: 'kobo_span',
        pos0: 'kobo.3.1:0',
        pos1: 'kobo.3.1:16',
        extras: { koboLocation: { span: { startPath: 'span#kobo\\.3\\.1' } } },
      });
      expect(state).toMatchObject({ externalKey: KOBO_UUID });
    });

    it('dedupes incoming batches by the external key', async () => {
      const result = await ingestKobo([makeKoboIncoming({ text: 'first' }), makeKoboIncoming({ text: 'second' })]);
      expect(result.created).toBe(1);
      expect(repo.createCanonical).toHaveBeenCalledTimes(1);
      expect(repo.createCanonical.mock.calls[0][0]).toMatchObject({ text: 'second' });
    });

    it('updates the position and invalidates siblings when pos0 changes under the same key', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow({ externalKey: KOBO_UUID, source: 'kobo', deviceId: '42' }));
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ origin: 'kobo', color: '#FACC15' }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow({ format: 'kobo_span', pos0: 'kobo.2.1:0', pos1: 'kobo.2.1:9' }));

      const result = await ingestKobo([makeKoboIncoming()]);

      expect(result.updated).toBe(1);
      expect(repo.updatePosition).toHaveBeenCalledWith(
        100,
        'kobo_span',
        expect.objectContaining({ pos0: 'kobo.3.1:0', pos1: 'kobo.3.1:16', status: 'exact' }),
        TX,
      );
      expect(repo.markPositionPending).toHaveBeenCalledWith(100, 'cfi', TX);
      expect(repo.markPositionPending).toHaveBeenCalledWith(100, 'xpointer', TX);
    });

    // D-12: the canonical positions are rebuilt from the stored kobo_span's location, so a moved
    // span must carry the device's new location, not the one that was served.
    it('stores the device location with a moved kobo span and drops the served-range markers', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow({ externalKey: KOBO_UUID, source: 'kobo', deviceId: '42' }));
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ origin: 'koreader', color: '#FACC15' }));
      repo.findDevicePosition.mockResolvedValue(
        makePositionRow({
          format: 'kobo_span',
          pos0: 'kobo.3.1:0',
          pos1: 'kobo.4.1:30',
          extras: {
            koboLocation: { span: { endPath: 'span#kobo\\.4\\.1' } },
            renditionHash: 'served',
            sourceCfi: 'epubcfi(/6/4!/4/2,/1:0,/3:30)',
            chapterIndex: 1,
          },
        }),
      );

      await ingestKobo([makeKoboIncoming({ datetimeUpdated: '2026-06-02 08:00:00', text: 'shorter' })]);

      const [, format, patch] = repo.updatePosition.mock.calls[0];
      expect(format).toBe('kobo_span');
      expect(patch).toMatchObject({ pos1: 'kobo.3.1:16' });
      expect(patch.extras).toEqual({ chapterIndex: 1, koboLocation: { span: { startPath: 'span#kobo\\.3\\.1' } } });
      expect(repo.markPositionPending).toHaveBeenCalledWith(100, 'cfi', TX);
      expect(repo.markPositionPending).toHaveBeenCalledWith(100, 'xpointer', TX);
      expect(repo.applyContentPatch.mock.calls[0][1]).toMatchObject({ text: 'shorter' });
    });

    it('takes the text of a moved range even when the device edit is older than the last canonical edit', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow({ externalKey: KOBO_UUID, source: 'kobo', deviceId: '42' }));
      repo.findAnnotationById.mockResolvedValue(
        makeAnnotationRow({ origin: 'web', text: 'highlighted text and more', contentUpdatedAt: new Date('2030-01-01T00:00:00Z') }),
      );
      repo.findDevicePosition.mockResolvedValue(makePositionRow({ format: 'kobo_span', pos0: 'kobo.3.1:0', pos1: 'kobo.3.1:25' }));

      const result = await ingestKobo([makeKoboIncoming({ editedAt: new Date('2026-06-01T21:14:03Z') })]);

      expect(result.updated).toBe(1);
      expect(repo.applyContentPatch.mock.calls[0][1]).toMatchObject({ text: 'highlighted text' });
      expect(repo.updatePosition.mock.calls[0][2]).toMatchObject({ pos1: 'kobo.3.1:16' });
    });

    it('keeps the canonical color when the device echoes the projected kobo color', async () => {
      repo.findStateByDeviceKey.mockResolvedValue(makeStateRow({ externalKey: KOBO_UUID, source: 'kobo', deviceId: '42' }));
      repo.findAnnotationById.mockResolvedValue(makeAnnotationRow({ origin: 'web', color: '#FB923C' }));
      repo.findDevicePosition.mockResolvedValue(makePositionRow({ format: 'kobo_span', pos0: 'kobo.3.1:0', pos1: 'kobo.3.1:16' }));

      // Orange projects to kobo yellow; the echo of that yellow must not overwrite orange.
      const result = await ingestKobo([makeKoboIncoming({ datetimeUpdated: '2026-06-02 08:00:00', note: 'new note' })]);

      expect(result.updated).toBe(1);
      const patch = repo.applyContentPatch.mock.calls[0][1];
      expect(patch.note).toBe('new note');
      expect(patch.color).toBeUndefined();
    });
  });

  describe('applyDeviceDeletes', () => {
    const KOBO_UUID = '99999999-8888-7777-6666-555555555555';

    it('soft-deletes by any-device key and acks the reporting device', async () => {
      const state = makeStateRow({ externalKey: KOBO_UUID, source: 'kobo', deviceId: '42' });
      repo.findStateByKeyAnyDevice.mockResolvedValue({ state, annotation: makeAnnotationRow() });

      const deleted = await service.applyDeviceDeletes({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        bookId: BOOK_ID,
        deletes: [{ externalKey: KOBO_UUID }],
      });

      expect(deleted).toBe(1);
      expect(repo.softDeleteById).toHaveBeenCalledWith(100, TX);
      expect(repo.setDeleteAcked).toHaveBeenCalledWith(900, TX);
    });

    it('inserts an acked state when another device reported the deletion', async () => {
      const state = makeStateRow({ externalKey: KOBO_UUID, source: 'kobo', deviceId: '42' });
      repo.findStateByKeyAnyDevice.mockResolvedValue({ state, annotation: makeAnnotationRow() });
      repo.findStateByAnnotationAndDevice.mockResolvedValue(null);

      await service.applyDeviceDeletes({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '77',
        bookId: BOOK_ID,
        deletes: [{ externalKey: KOBO_UUID }],
      });

      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ deviceId: '77', externalKey: KOBO_UUID }), TX);
      expect(repo.setDeleteAcked).toHaveBeenCalled();
    });

    it('ignores unknown keys', async () => {
      repo.findStateByKeyAnyDevice.mockResolvedValue(null);
      const deleted = await service.applyDeviceDeletes({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        bookId: BOOK_ID,
        deletes: [{ externalKey: KOBO_UUID }],
      });
      expect(deleted).toBe(0);
      expect(repo.softDeleteById).not.toHaveBeenCalled();
    });
  });

  describe('markServedApplied', () => {
    it('upserts served states and acks omitted tombstones', async () => {
      await service.markServedApplied({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        entries: [{ annotationId: 100, version: 4, externalKey: 'uuid-1', externalCreatedAt: '2026-06-01 21:14:03' }],
        tombstoneStateIds: [901, 902],
      });

      expect(repo.insertState).toHaveBeenCalledWith(
        expect.objectContaining({ annotationId: 100, lastAppliedVersion: 4, externalKey: 'uuid-1', deviceId: '42', servedClock: KOBO_SERVED_CLOCK }),
        TX,
        { keepNewerVersion: undefined },
      );
      expect(repo.setDeleteAcked).toHaveBeenCalledWith(901, TX);
      expect(repo.setDeleteAcked).toHaveBeenCalledWith(902, TX);
    });

    it('records no Kobo served clock on a KOReader ack', async () => {
      await service.markServedApplied({
        userId: USER_ID,
        source: 'koreader',
        deviceId: 'rendition:abc',
        entries: [{ annotationId: 100, version: 4, externalKey: 'k-1', externalCreatedAt: null }],
        tombstoneStateIds: [],
      });

      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ annotationId: 100, servedClock: 0 }), TX, {
        keepNewerVersion: undefined,
      });
    });

    it('asks for Kobo books with rows acked under an older served clock', async () => {
      await service.listPendingKoboChangeBookIds(USER_ID, '42', { includeAllOrigins: true, resolverVersion: 3 });

      expect(repo.findBookIdsWithPendingKoboChanges).toHaveBeenCalledWith(USER_ID, '42', {
        includeAllOrigins: true,
        resolverVersion: 3,
        servedClock: KOBO_SERVED_CLOCK,
      });
    });

    it('records what the Kobo now holds when the served version is still current', async () => {
      repo.findContentByIds.mockResolvedValue([
        { id: 100, version: 4, note: 'served note', color: '#38BDF8', style: 'highlight' },
        { id: 101, version: 6, note: null, color: '#FACC15', style: 'highlight' },
      ]);

      await service.markServedApplied({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        entries: [
          { annotationId: 100, version: 4, externalKey: 'uuid-1', externalCreatedAt: null },
          { annotationId: 101, version: 5, externalKey: 'uuid-2', externalCreatedAt: null },
        ],
        tombstoneStateIds: [],
      });

      expect(repo.insertState).toHaveBeenCalledWith(
        expect.objectContaining({ annotationId: 100, deviceContent: { note: 'served note', color: koboColorFromHex('#38BDF8'), style: null } }),
        TX,
        { keepNewerVersion: undefined },
      );
      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ annotationId: 101, deviceContent: null }), TX, {
        keepNewerVersion: undefined,
      });
    });

    it('keeps a newer acknowledged version when an earlier response is acknowledged late', async () => {
      await service.markServedApplied({
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        entries: [{ annotationId: 100, version: 4, externalKey: 'uuid-1', externalCreatedAt: null }],
        tombstoneStateIds: [],
        keepNewerVersion: true,
      });

      expect(repo.insertState).toHaveBeenCalledWith(expect.objectContaining({ annotationId: 100, lastAppliedVersion: 4 }), TX, {
        keepNewerVersion: true,
      });
    });

    it('does nothing on empty input', async () => {
      await service.markServedApplied({ userId: USER_ID, source: 'kobo', deviceId: '42', entries: [], tombstoneStateIds: [] });
      expect(repo.transaction).not.toHaveBeenCalled();
    });
  });

  describe('reserveExternalKey', () => {
    it('reserves the existing key for a new device without acknowledging a version', async () => {
      repo.findExternalKeyForAnnotation.mockResolvedValue('existing-uuid');
      await expect(
        service.reserveExternalKey({
          annotationId: 100,
          userId: USER_ID,
          source: 'kobo',
          deviceId: '42',
          externalCreatedAt: '2026-06-01 21:14:03',
        }),
      ).resolves.toBe('existing-uuid');

      expect(repo.lockAnnotationForSync).toHaveBeenCalledWith(100, TX);
      expect(repo.findExternalKeyForAnnotation).toHaveBeenCalledWith(100, 'kobo', TX);
      expect(repo.insertStateIfMissing).toHaveBeenCalledWith(
        expect.objectContaining({ externalKey: 'existing-uuid', deviceId: '42', lastAppliedVersion: 0 }),
        TX,
      );
    });

    it('mints and reserves a key when no device holds one', async () => {
      const key = await service.reserveExternalKey({
        annotationId: 100,
        userId: USER_ID,
        source: 'kobo',
        deviceId: '42',
        externalCreatedAt: null,
      });

      expect(key).toMatch(/^[0-9a-f-]{36}$/);
      expect(repo.insertStateIfMissing).toHaveBeenCalledWith(expect.objectContaining({ externalKey: key, lastAppliedVersion: 0 }), TX);
    });
  });
});
