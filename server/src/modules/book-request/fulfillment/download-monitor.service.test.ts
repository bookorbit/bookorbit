import { ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES } from '@bookorbit/types';

import { IDLE_POLL_INTERVAL_MS } from '../../../common/utils/idle-poll';
import type { BookRequestDownloadRow } from '../../../db/schema';
import { BOOK_REQUEST_DOWNLOAD_QUEUED, BookRequestEventsService } from '../book-request-events.service';
import type { DownloadStatus } from '../download-clients/download-client-adapter';
import { DownloadMonitorService } from './download-monitor.service';

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);
const HASH_C = 'c'.repeat(40);

function row(overrides: Partial<BookRequestDownloadRow> = {}): BookRequestDownloadRow {
  return {
    id: 11,
    requestId: 7,
    downloadClientId: 4,
    clientKey: HASH_A,
    status: 'downloading',
    progressPercent: 10,
    downloadedBytes: 100,
    totalBytes: 1000,
    contentPath: null,
    bookDockFileId: null,
    completedAt: null,
    grabbedAt: new Date(Date.now() - 10 * 60 * 1000),
    createdAt: new Date(Date.now() - 10 * 60 * 1000),
    updatedAt: new Date(),
    ...overrides,
  } as BookRequestDownloadRow;
}

function status(overrides: Partial<DownloadStatus> = {}): DownloadStatus {
  return {
    clientKey: HASH_A,
    state: 'downloading',
    progressPercent: 50,
    downloadedBytes: 500,
    totalBytes: 1000,
    contentPath: '/downloads/dune.epub',
    ...overrides,
  };
}

function makeService(
  options: {
    active?: BookRequestDownloadRow[];
    statuses?: DownloadStatus[];
    statusError?: Error;
    stageCapable?: boolean;
    stageError?: Error;
    awaitingImport?: BookRequestDownloadRow[];
    /** The attempt left the active set between the read and the write, so every write is refused. */
    attemptSettled?: boolean;
  } = {},
) {
  // The import runs off the tick now, so it re-reads the attempt rather than working from the row
  // the poll saw. Kept as a store so a write is visible to the read that follows it.
  const stored = new Map<number, BookRequestDownloadRow>(
    [...(options.active ?? [row()]), ...(options.awaitingImport ?? [])].map((stored) => [stored.id, stored]),
  );
  function write(id: number, patch: Record<string, unknown>): BookRequestDownloadRow {
    const next = row({ ...stored.get(id), id, ...patch });
    stored.set(id, next);
    return next;
  }

  const downloads = {
    findActive: vi.fn().mockResolvedValue(options.active ?? [row()]),
    findCompletedAwaitingImport: vi.fn().mockResolvedValue(options.awaitingImport ?? []),
    findById: vi.fn().mockImplementation((id: number) => Promise.resolve(stored.get(id))),
    update: vi.fn().mockImplementation((id: number, patch: Record<string, unknown>) => Promise.resolve(write(id, patch))),
    updateIf: vi
      .fn()
      .mockImplementation((id: number, _expected: unknown, patch: Record<string, unknown>) =>
        Promise.resolve(options.attemptSettled ? undefined : write(id, patch)),
      ),
    touch: vi.fn().mockResolvedValue(0),
  };
  const requests = {
    update: vi.fn().mockResolvedValue(undefined),
    updateIf: vi.fn().mockResolvedValue(undefined),
    findRequestViewerIds: vi.fn().mockImplementation((ids: number[]) => Promise.resolve(new Map(ids.map((id) => [id, [id * 100]])))),
  };
  const clients = { resolveConfig: vi.fn().mockResolvedValue({ id: 4, adapterType: 'qbittorrent' }) };
  const adapter = {
    status: options.statusError ? vi.fn().mockRejectedValue(options.statusError) : vi.fn().mockResolvedValue(options.statuses ?? [status()]),
  };
  if (options.stageCapable) {
    (adapter as Record<string, unknown>).stage = options.stageError
      ? vi.fn().mockRejectedValue(options.stageError)
      : vi.fn().mockResolvedValue({ contentPath: '/app-data/client-downloads/torbox/a'.replace(/a$/, HASH_A) });
  }
  const registry = { require: vi.fn().mockReturnValue(adapter) };
  const direct = {
    status: options.statusError ? vi.fn().mockRejectedValue(options.statusError) : vi.fn().mockResolvedValue(options.statuses ?? [status()]),
  };
  const imports = { importDownload: vi.fn().mockResolvedValue(true) };
  const fulfillment = { failDownload: vi.fn().mockResolvedValue(undefined) };
  const removal = { cleanupStagedClientDownload: vi.fn().mockResolvedValue(undefined) };
  const gateway = { emitProgress: vi.fn(), emitChanged: vi.fn() };
  const events = new BookRequestEventsService();

  const service = new DownloadMonitorService(
    downloads as never,
    requests as never,
    clients as never,
    registry as never,
    direct as never,
    imports as never,
    fulfillment as never,
    removal as never,
    gateway as never,
    events,
  );

  return { service, downloads, requests, clients, adapter, direct, imports, fulfillment, removal, gateway, events };
}

/**
 * A tick dispatches its polls rather than awaiting them, so one unreachable client cannot hold up
 * every other download's progress. A test asserting on what a poll wrote has to wait for it.
 */
async function polled(service: DownloadMonitorService): Promise<void> {
  await service.tick();
  await service.whenPollsSettle();
}

/** The imports are off the tick, so a test that asserts on one has to wait for the queue. */
function importQueue(service: DownloadMonitorService): { waitForIdle(): Promise<void> } {
  return (service as unknown as { importQueue: { waitForIdle(): Promise<void> } }).importQueue;
}

/** Long enough for a queued handler to reach its first await, and no longer. */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('DownloadMonitorService.tick', () => {
  it('backs off idle reads, the resume sweep with them, and finds work another process wrote at its next idle poll', async () => {
    vi.useFakeTimers();
    try {
      const { service, downloads, direct } = makeService({ active: [] });
      await service.tick();
      downloads.findActive.mockResolvedValue([row({ downloadClientId: null, source: 'direct_url' })]);
      await vi.advanceTimersByTimeAsync(IDLE_POLL_INTERVAL_MS - 1_000);
      await service.tick();
      expect(downloads.findActive).toHaveBeenCalledTimes(1);
      expect(downloads.findCompletedAwaitingImport).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1_000);
      await polled(service);
      expect(direct.status).toHaveBeenCalledTimes(1);
      expect(downloads.findCompletedAwaitingImport).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1_000);
      await polled(service);
      expect(direct.status).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hears a new download even when an in-flight read returns an older empty result', async () => {
    const { service, downloads, events, adapter } = makeService({ active: [] });
    service.onModuleInit();
    try {
      const emptyRead = Promise.withResolvers<BookRequestDownloadRow[]>();
      downloads.findActive.mockReturnValueOnce(emptyRead.promise).mockResolvedValue([row()]);
      const firstTick = service.tick();
      await flush();
      expect(downloads.findActive).toHaveBeenCalledTimes(1);
      events.emit(BOOK_REQUEST_DOWNLOAD_QUEUED);
      emptyRead.resolve([]);
      await firstTick;

      await polled(service);
      expect(adapter.status).toHaveBeenCalledTimes(1);
    } finally {
      service.onModuleDestroy();
    }
    expect(events.listenerCount(BOOK_REQUEST_DOWNLOAD_QUEUED)).toBe(0);
  });

  it('makes no HTTP call at all when nothing is in flight', async () => {
    const { service, clients, adapter } = makeService({ active: [] });
    await polled(service);
    expect(clients.resolveConfig).not.toHaveBeenCalled();
    expect(adapter.status).not.toHaveBeenCalled();
  });

  it('batches every client key for one client into a single call', async () => {
    const { service, adapter } = makeService({
      active: [row(), row({ id: 12, clientKey: HASH_B })],
      statuses: [status(), status({ clientKey: HASH_B })],
    });

    await polled(service);

    expect(adapter.status).toHaveBeenCalledTimes(1);
    expect(adapter.status).toHaveBeenCalledWith([HASH_A, HASH_B], expect.anything());
  });

  it('reports direct HTTP progress on consecutive one-second ticks', async () => {
    const { service, direct, adapter } = makeService({ active: [row({ source: 'direct_url', downloadClientId: null })] });
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(10_000);

    await polled(service);
    now.mockReturnValue(11_000);
    await polled(service);

    expect(direct.status).toHaveBeenCalledTimes(2);
    // A direct file has no client row, so nothing is asked of a download client on its behalf.
    expect(adapter.status).not.toHaveBeenCalled();
    now.mockRestore();
  });

  it('does not increase torrent-client polling beyond once per five seconds', async () => {
    const { service, adapter } = makeService({ active: [row({ source: 'torrent_file' })] });
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(30_000);

    await polled(service);
    // Three seconds later is still inside the window, five seconds later is not.
    now.mockReturnValue(33_000);
    await polled(service);
    now.mockReturnValue(35_000);
    await polled(service);

    expect(adapter.status).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('records progress and pushes it to the gateway', async () => {
    const { service, downloads, gateway } = makeService();
    await polled(service);

    expect(downloads.updateIf).toHaveBeenCalledWith(
      11,
      ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES,
      expect.objectContaining({ status: 'downloading', progressPercent: 50, downloadedBytes: 500, contentPath: '/downloads/dune.epub' }),
    );
    expect(gateway.emitProgress).toHaveBeenCalledWith(expect.objectContaining({ requestId: 7, downloadId: 11, progressPercent: 50 }), [700], false);
  });

  it('stamps lastProgressAt only when bytes actually moved, which is what the watchdog reads', async () => {
    const stalled = makeService({ statuses: [status({ downloadedBytes: 100 })] });
    await polled(stalled.service);
    expect(stalled.downloads.updateIf.mock.calls[0][2]).not.toHaveProperty('lastProgressAt');

    const moving = makeService();
    await polled(moving.service);
    expect(moving.downloads.updateIf.mock.calls[0][2]).toHaveProperty('lastProgressAt');
  });

  /**
   * Every save is a transaction and a disk sync of its own, so a queue of stalled torrents saved on
   * each poll kept a hard disk array busy with rows that never changed.
   */
  describe('a tick that changes nothing', () => {
    const saved = { progressPercent: 50, downloadedBytes: 500, totalBytes: 1000, contentPath: '/downloads/dune.epub' };
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000);

    it.each(['downloading', 'queued'] as const)('is neither saved nor announced while %s', async (state) => {
      const { service, downloads, requests, gateway } = makeService({
        active: [row({ ...saved, status: state })],
        statuses: [status({ state })],
      });

      await polled(service);

      expect(downloads.updateIf).not.toHaveBeenCalled();
      expect(requests.updateIf).not.toHaveBeenCalled();
      expect(gateway.emitProgress).not.toHaveBeenCalled();
    });

    it('keeps the stored path when the client stops reporting one', async () => {
      const { service, downloads } = makeService({ active: [row(saved)], statuses: [status({ contentPath: null })] });
      await polled(service);
      expect(downloads.updateIf).not.toHaveBeenCalled();
    });

    it('is saved and announced again once the last save is five minutes old, without counting as progress', async () => {
      const recent = makeService({ active: [row({ ...saved, updatedAt: minutesAgo(4) })] });
      await polled(recent.service);
      expect(recent.downloads.updateIf).not.toHaveBeenCalled();

      const old = makeService({ active: [row({ ...saved, updatedAt: minutesAgo(5) })] });
      await polled(old.service);
      expect(old.downloads.updateIf).toHaveBeenCalledTimes(1);
      expect(old.downloads.updateIf.mock.calls[0][2]).not.toHaveProperty('lastProgressAt');
      expect(old.gateway.emitProgress).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the percentage', { progressPercent: 51 }],
      ['the bytes', { downloadedBytes: 501 }],
      ['bytes lost to a recheck', { downloadedBytes: 400 }],
      ['the total size', { totalBytes: 2000 }],
      ['the path', { contentPath: '/downloads/moved.epub' }],
      ['the state', { state: 'queued' }],
    ] satisfies [string, Partial<DownloadStatus>][])('is saved at once when %s changed', async (_what, change) => {
      const { service, downloads, gateway } = makeService({ active: [row(saved)], statuses: [status(change)] });
      await polled(service);
      expect(downloads.updateIf).toHaveBeenCalledTimes(1);
      expect(gateway.emitProgress).toHaveBeenCalledTimes(1);
    });

    it('still imports a download that finishes with the numbers it already had', async () => {
      const { service, imports } = makeService({ active: [row(saved)], statuses: [status({ state: 'completed' })] });
      await polled(service);
      await importQueue(service).waitForIdle();
      expect(imports.importDownload).toHaveBeenCalledTimes(1);
    });

    it('still stages a finished cloud download that reports the same numbers', async () => {
      const { service, adapter } = makeService({
        stageCapable: true,
        active: [row({ ...saved, contentPath: null })],
        statuses: [status({ state: 'completed', contentPath: null })],
      });
      await polled(service);
      await service.whenStagingSettles();
      expect((adapter as unknown as { stage: unknown }).stage).toHaveBeenCalledTimes(1);
    });

    it('still fails a stalled torrent its tracker rejected', async () => {
      const { service, fulfillment } = makeService({
        active: [row({ ...saved, downloadedBytes: 0, progressPercent: 0 })],
        statuses: [status({ downloadedBytes: 0, progressPercent: 0, trackerError: 'unregistered torrent' })],
      });
      await polled(service);
      expect(fulfillment.failDownload).toHaveBeenCalledTimes(1);
    });
  });

  it('moves the request to downloading once the client stops queueing it', async () => {
    const { service, requests } = makeService({ active: [row({ status: 'queued' })] });
    await polled(service);
    expect(requests.updateIf).toHaveBeenCalledWith(7, expect.arrayContaining(['grabbed']), { status: 'downloading' });
  });

  it('hands a completed download to the importer', async () => {
    const { service, imports, downloads } = makeService({ statuses: [status({ state: 'completed', progressPercent: 100, downloadedBytes: 1000 })] });

    await polled(service);
    await importQueue(service).waitForIdle();

    expect(downloads.updateIf).toHaveBeenCalledWith(
      11,
      ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES,
      expect.objectContaining({ status: 'completed', completedAt: expect.any(Date) }),
    );
    expect(imports.importDownload).toHaveBeenCalledTimes(1);
  });

  it('keeps a cloud completion downloading and stages it instead of importing it', async () => {
    const { service, downloads, imports, adapter } = makeService({
      stageCapable: true,
      statuses: [status({ state: 'completed', contentPath: null, progressPercent: 100, downloadedBytes: 1000 })],
    });

    await polled(service);
    await service.whenStagingSettles();

    expect(downloads.updateIf).toHaveBeenCalledWith(11, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, expect.objectContaining({ status: 'downloading' }));
    expect(downloads.updateIf).not.toHaveBeenCalledWith(11, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, expect.objectContaining({ status: 'completed' }));
    expect(imports.importDownload).not.toHaveBeenCalled();
    expect(adapter.stage).toHaveBeenCalledWith(HASH_A, expect.anything());
  });

  /**
   * A finished cloud download waiting its turn reports the same bytes every poll, so byte movement
   * says nothing about whether it is alive. Queue membership does, and it is what keeps the stall
   * watchdog from failing a download that is merely behind others in the staging queue.
   */
  it('heartbeats a cloud download waiting for a staging slot, but not one already fetching', async () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(60_000);
    try {
      const rows = [
        row({ id: 11, clientKey: HASH_A, progressPercent: 100, downloadedBytes: 1000, totalBytes: 1000 }),
        row({ id: 12, clientKey: HASH_B, progressPercent: 100, downloadedBytes: 1000, totalBytes: 1000 }),
        row({ id: 13, clientKey: HASH_C, progressPercent: 100, downloadedBytes: 1000, totalBytes: 1000 }),
      ];
      const completed = (clientKey: string) =>
        status({ clientKey, state: 'completed', contentPath: null, progressPercent: 100, downloadedBytes: 1000, totalBytes: 1000 });
      const { service, downloads, adapter } = makeService({
        stageCapable: true,
        active: rows,
        statuses: [completed(HASH_A), completed(HASH_B), completed(HASH_C)],
      });

      // Both slots held by fetches that never finish, so the third job can only wait.
      const hangs: Array<() => void> = [];
      const stage = (
        adapter as unknown as {
          stage: { mockImplementation: (impl: () => Promise<void>) => void; mockResolvedValue: (value: unknown) => void };
        }
      ).stage;
      stage.mockImplementation(() => new Promise<void>((resolve) => hangs.push(resolve)));

      await polled(service);

      const first = downloads.updateIf.mock.calls.filter(([id]) => id === 13).map(([, , patch]) => patch);
      expect(first.at(-1)).not.toHaveProperty('lastProgressAt');

      now.mockReturnValue(66_000);
      await polled(service);

      const waiting = downloads.updateIf.mock.calls.filter(([id]) => id === 13).map(([, , patch]) => patch);
      expect(waiting.at(-1)).toHaveProperty('lastProgressAt');

      // The fetches actually running report their own bytes: stamping those too would paper over
      // a transfer that has genuinely stalled.
      for (const id of [11, 12]) {
        const running = downloads.updateIf.mock.calls.filter(([callerId]) => callerId === id).map(([, , patch]) => patch);
        expect(running.every((patch) => !('lastProgressAt' in patch))).toBe(true);
      }

      stage.mockResolvedValue({ contentPath: '/app-data/client-downloads/torbox/staged' });
      for (const resolve of hangs) resolve();
      await service.whenStagingSettles();
    } finally {
      now.mockRestore();
    }
  });

  /**
   * A cloud completion whose file manifest has not arrived yet reads as queued. Polling has to keep
   * watching it rather than failing it, and the poll that does see the manifest stages it then.
   */
  it('keeps a queued cloud download polling until a later poll reports its files', async () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(60_000);
    try {
      const { service, downloads, fulfillment, adapter, imports } = makeService({ stageCapable: true, statuses: [] });
      adapter.status
        .mockResolvedValueOnce([status({ state: 'queued', progressPercent: 100, downloadedBytes: 1000, contentPath: null })])
        .mockResolvedValueOnce([status({ state: 'completed', progressPercent: 100, downloadedBytes: 1000, contentPath: null })]);

      await polled(service);
      expect(downloads.updateIf).toHaveBeenCalledWith(11, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, expect.objectContaining({ status: 'queued' }));
      expect(fulfillment.failDownload).not.toHaveBeenCalled();

      now.mockReturnValue(66_000);
      await polled(service);
      await service.whenStagingSettles();

      expect(adapter.stage).toHaveBeenCalledWith(HASH_A, expect.anything());
      expect(imports.importDownload).not.toHaveBeenCalled();
      expect(fulfillment.failDownload).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('imports a cloud completion once the adapter reports its staged path', async () => {
    const { service, downloads, imports } = makeService({
      stageCapable: true,
      statuses: [
        status({
          state: 'completed',
          contentPath: '/app-data/client-downloads/torbox/a'.replace(/a$/, HASH_A),
          progressPercent: 100,
          downloadedBytes: 1000,
        }),
      ],
    });

    await polled(service);
    await importQueue(service).waitForIdle();

    expect(downloads.updateIf).toHaveBeenCalledWith(11, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, expect.objectContaining({ status: 'completed' }));
    expect(imports.importDownload).toHaveBeenCalledTimes(1);
  });

  it('retries cloud staging after backoff and fails after three consecutive failures', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    try {
      const { service, fulfillment, removal, adapter } = makeService({
        stageCapable: true,
        stageError: new Error('CDN unavailable'),
        statuses: [status({ state: 'completed', contentPath: null, progressPercent: 100, downloadedBytes: 1000 })],
      });

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await polled(service);
        await service.whenStagingSettles();
        if (attempt < 2) vi.setSystemTime(Date.now() + 30_001);
      }

      expect(adapter.stage).toHaveBeenCalledTimes(3);
      expect(removal.cleanupStagedClientDownload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 11 }));
      expect(fulfillment.failDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }), expect.stringContaining('fetched from the cloud'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start staging when cancellation lands during client config resolution', async () => {
    const { service, downloads, clients, adapter } = makeService({
      stageCapable: true,
      statuses: [status({ state: 'completed', contentPath: null, progressPercent: 100, downloadedBytes: 1000 })],
    });
    let configCalls = 0;
    clients.resolveConfig.mockImplementation(() => {
      configCalls += 1;
      if (configCalls === 2) downloads.findById.mockResolvedValue(row({ status: 'failed' }));
      return Promise.resolve({ id: 4, adapterType: 'torbox' });
    });

    await polled(service);
    await service.whenStagingSettles();

    expect(adapter.stage).not.toHaveBeenCalled();
  });

  it('does not carry a cancelled attempt staging backoff into its replacement', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    try {
      const replacement = row({ id: 12 });
      const { service, downloads, adapter } = makeService({
        stageCapable: true,
        stageError: new Error('CDN unavailable'),
        statuses: [status({ state: 'completed', contentPath: null, progressPercent: 100, downloadedBytes: 1000 })],
      });

      await polled(service);
      await service.whenStagingSettles();

      downloads.findActive.mockResolvedValue([replacement]);
      downloads.findById.mockImplementation((id: number) => Promise.resolve(id === replacement.id ? replacement : undefined));
      vi.setSystemTime(Date.now() + 5_001);
      await polled(service);
      await service.whenStagingSettles();

      expect(adapter.stage).toHaveBeenCalledTimes(2);

      downloads.findActive.mockResolvedValue([]);
      vi.setSystemTime(Date.now() + 5_001);
      await polled(service);
      const retryState = service as unknown as { stageFailures: Map<number, number>; stageRetryAt: Map<number, number> };
      expect(retryState.stageFailures.size).toBe(0);
      expect(retryState.stageRetryAt.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the existing completion behavior for an adapter without staging', async () => {
    const { service, downloads, imports } = makeService({
      statuses: [status({ state: 'completed', progressPercent: 100, downloadedBytes: 1000 })],
    });

    await polled(service);
    await importQueue(service).waitForIdle();

    expect(downloads.updateIf).toHaveBeenCalledWith(11, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, expect.objectContaining({ status: 'completed' }));
    expect(imports.importDownload).toHaveBeenCalledTimes(1);
  });

  it('drops direct-download resume credentials once the transfer completes', async () => {
    const { service, downloads } = makeService({
      active: [row({ source: 'direct_url', downloadClientId: null })],
      statuses: [status({ state: 'completed', progressPercent: 100, downloadedBytes: 1000 })],
    });

    await polled(service);

    expect(downloads.updateIf).toHaveBeenCalledWith(
      11,
      ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES,
      expect.objectContaining({ directUrl: null, directEtag: null, directLastModified: null }),
    );
  });

  /**
   * A client poll can take twenty seconds to answer, and a cancellation landing inside that window
   * has already taken the attempt out of the active set. Writing the stale answer back would
   * return the request to `downloading` and, on a completed transfer, carry it into an import.
   */
  describe('a cancellation that lands while a poll is in flight', () => {
    it('drops the stale progress write rather than reviving the attempt', async () => {
      const { service, requests, gateway } = makeService({ active: [row({ status: 'queued' })], attemptSettled: true });

      await polled(service);

      expect(requests.updateIf).not.toHaveBeenCalled();
      expect(gateway.emitProgress).not.toHaveBeenCalled();
    });

    it('does not import a transfer the client reports as finished', async () => {
      const { service, imports } = makeService({
        statuses: [status({ state: 'completed', progressPercent: 100, downloadedBytes: 1000 })],
        attemptSettled: true,
      });

      await polled(service);
      await importQueue(service).waitForIdle();

      expect(imports.importDownload).not.toHaveBeenCalled();
    });
  });

  it('fails a download the client reports as errored', async () => {
    const { service, fulfillment, imports } = makeService({ statuses: [status({ state: 'failed', errorMessage: 'missing files' })] });

    await polled(service);

    expect(fulfillment.failDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }), 'missing files');
    expect(imports.importDownload).not.toHaveBeenCalled();
  });

  /**
   * A client that is down, misconfigured or restarting must not fail every download it holds.
   * That is the watchdog's job, on a much longer clock.
   */
  it('leaves downloads alone when the client cannot be reached', async () => {
    const { service, fulfillment, downloads } = makeService({ statusError: new Error('ECONNREFUSED') });

    await expect(service.tick()).resolves.toBeUndefined();

    expect(fulfillment.failDownload).not.toHaveBeenCalled();
    expect(downloads.updateIf).not.toHaveBeenCalled();
  });

  it('gives a just-grabbed client item time to appear before calling it missing', async () => {
    const { service, fulfillment } = makeService({ active: [row({ grabbedAt: new Date() })], statuses: [] });
    await polled(service);
    expect(fulfillment.failDownload).not.toHaveBeenCalled();
  });

  it('fails a client item the client has forgotten once the grace period is over', async () => {
    const { service, fulfillment } = makeService({ active: [row({ grabbedAt: new Date(Date.now() - 5 * 60 * 1000) })], statuses: [] });
    await polled(service);
    expect(fulfillment.failDownload).toHaveBeenCalledWith(
      expect.objectContaining({ id: 11 }),
      expect.stringContaining('no longer has this download'),
    );
  });

  /**
   * A client that has not started the torrent yet is not the same as one that is transferring,
   * and a card that says "downloading" at 0% for an hour is how a stalled queue looks like a bug.
   */
  it('keeps a queued torrent queued rather than calling it downloading', async () => {
    const { service, downloads, gateway } = makeService({
      active: [row({ status: 'queued', downloadedBytes: 0, progressPercent: 0 })],
      statuses: [status({ state: 'queued', progressPercent: 0, downloadedBytes: 0 })],
    });

    await polled(service);

    expect(downloads.updateIf).toHaveBeenCalledWith(11, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, expect.objectContaining({ status: 'queued' }));
    expect(gateway.emitProgress).toHaveBeenCalledWith(expect.objectContaining({ status: 'queued' }), [700], false);
  });

  /** The Jobs area moves a row from queued to running on a status change, and only refreshes the bar on progress. */
  it('marks the tick that moves a queued torrent to downloading as a status change', async () => {
    const { service, gateway } = makeService({ active: [row({ status: 'queued', downloadedBytes: 0, progressPercent: 0 })] });

    await polled(service);

    expect(gateway.emitProgress).toHaveBeenCalledWith(expect.objectContaining({ status: 'downloading' }), [700], true);
  });

  /** A state this adapter has no mapping for is in-flight, not idle. */
  it('treats an unmapped client state as downloading', async () => {
    const { service, downloads } = makeService({ statuses: [status({ state: 'unknown' })] });
    await polled(service);
    expect(downloads.updateIf).toHaveBeenCalledWith(11, ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES, expect.objectContaining({ status: 'downloading' }));
  });

  /**
   * The bytes are already on disk; nothing else would ever look at this row again, because the
   * poll query stops at `downloading` and the watchdog only knows how to fail it.
   */
  it('resumes a completed download whose import never ran', async () => {
    const stranded = row({ id: 21, status: 'completed', bookDockFileId: null });
    const { service, imports } = makeService({ active: [], awaitingImport: [stranded] });

    await polled(service);
    await importQueue(service).waitForIdle();

    expect(imports.importDownload).toHaveBeenCalledWith(stranded);
  });

  /**
   * Extracting a release takes minutes and the tick is a process-wide critical section, so an
   * import awaited inside it stops progress polling and completion handling for everything else.
   */
  describe('an import that takes minutes', () => {
    function makeBlockedImport(context: ReturnType<typeof makeService>): () => void {
      let finish: () => void = () => {};
      context.imports.importDownload.mockReturnValue(
        new Promise<boolean>((resolve) => {
          finish = () => resolve(true);
        }),
      );
      return finish;
    }

    it('does not hold the poll loop while it runs', async () => {
      const now = vi.spyOn(Date, 'now');
      now.mockReturnValue(60_000);
      const context = makeService({ statuses: [status({ state: 'completed', progressPercent: 100, downloadedBytes: 1000 })] });
      const finishImport = makeBlockedImport(context);

      await polled(context.service);
      await flush();
      expect(context.imports.importDownload).toHaveBeenCalledTimes(1);

      // A second transfer reports five seconds later, with the first import still running.
      context.downloads.findActive.mockResolvedValue([row({ id: 12, clientKey: HASH_B })]);
      context.adapter.status.mockResolvedValue([status({ clientKey: HASH_B, progressPercent: 40, downloadedBytes: 400 })]);
      now.mockReturnValue(66_000);
      await polled(context.service);

      expect(context.gateway.emitProgress).toHaveBeenCalledWith(
        expect.objectContaining({ downloadId: 12, progressPercent: 40 }),
        expect.any(Array),
        false,
      );
      finishImport();
      await importQueue(context.service).waitForIdle();
      now.mockRestore();
    });

    /** The row stays `completed` until the extraction is done, so the sweep keeps finding it. */
    it('is not started a second time by the resume sweep that keeps finding it', async () => {
      const now = vi.spyOn(Date, 'now');
      now.mockReturnValue(100_000);
      const context = makeService({ active: [], awaitingImport: [row({ id: 21, status: 'completed', bookDockFileId: null })] });
      const finishImport = makeBlockedImport(context);

      await polled(context.service);
      await flush();
      now.mockReturnValue(120_000);
      // Nothing is in flight, so the monitor backed off; waking stands in for its idle poll.
      (context.service as unknown as { activePoll: { wake(): void } }).activePoll.wake();
      await polled(context.service);
      await flush();
      expect(context.downloads.findCompletedAwaitingImport).toHaveBeenCalledTimes(2);

      expect(context.imports.importDownload).toHaveBeenCalledTimes(1);
      finishImport();
      await importQueue(context.service).waitForIdle();
      now.mockRestore();
    });
  });

  /** Queued behind another import for as long as that one takes, which is long enough to matter. */
  it('drops an import whose attempt was settled while it waited', async () => {
    const { service, imports, downloads } = makeService({ active: [], awaitingImport: [row({ id: 21, status: 'completed', bookDockFileId: null })] });
    downloads.findById.mockResolvedValue(row({ id: 21, status: 'failed' }));

    await polled(service);
    await importQueue(service).waitForIdle();

    expect(imports.importDownload).not.toHaveBeenCalled();
  });

  /**
   * The symptom that made this worth changing: one client on a twenty-second timeout used to hold
   * the whole tick, so direct transfers - which report once a second - froze along with every
   * other client's progress and every completion.
   */
  describe('one client that will not answer', () => {
    /** A torrent client whose read never comes back, and a direct transfer alongside it. */
    function stalledClient() {
      const context = makeService({
        active: [row(), row({ id: 12, source: 'direct_url', downloadClientId: null, clientKey: HASH_B })],
        statuses: [status({ clientKey: HASH_B })],
      });
      let release: () => void = () => {};
      context.adapter.status.mockReturnValue(new Promise<DownloadStatus[]>((resolve) => (release = () => resolve([]))));
      return { ...context, release };
    }

    it('reports the other targets while it is still waiting', async () => {
      const { service, direct, release } = stalledClient();

      await service.tick();
      await flush();

      expect(direct.status).toHaveBeenCalledTimes(1);
      release();
      await service.whenPollsSettle();
    });

    it('does not queue a second read behind the one still in flight', async () => {
      const { service, adapter, direct, release } = stalledClient();
      const now = vi.spyOn(Date, 'now');

      now.mockReturnValue(60_000);
      await service.tick();
      await flush();
      now.mockReturnValue(90_000);
      await service.tick();
      await flush();

      expect(adapter.status).toHaveBeenCalledTimes(1);
      // The direct transfer is polled on both ticks, because nothing of its own is outstanding.
      expect(direct.status).toHaveBeenCalledTimes(2);
      release();
      await service.whenPollsSettle();
      now.mockRestore();
    });
  });

  /**
   * Direct progress lives in memory, so a restart leaves a transfer nothing can resume. The
   * service reports it the way a client reports a torrent it does not hold - by leaving it out -
   * and the reason says so rather than blaming a download client the transfer never used.
   */
  it('fails an interrupted direct transfer once its grace period is over', async () => {
    const { service, fulfillment } = makeService({
      active: [row({ source: 'direct_url', downloadClientId: null })],
      statuses: [],
    });

    await polled(service);

    expect(fulfillment.failDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }), expect.stringContaining('cannot be resumed'));
  });

  /**
   * Import concurrency is one and a queued row receives no writes, so without this the watchdog
   * ages a perfectly healthy import past its hour on queue depth alone.
   */
  it('tells the database that queued and running imports are still being worked on', async () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(500_000);
    const context = makeService({ active: [], awaitingImport: [row({ id: 21, status: 'completed', bookDockFileId: null })] });
    let finishImport: () => void = () => {};
    context.imports.importDownload.mockReturnValue(new Promise<boolean>((resolve) => (finishImport = () => resolve(true))));

    await polled(context.service);
    await flush();
    // A minute on, with the import still running and nothing else having written to its row.
    now.mockReturnValue(600_000);
    await polled(context.service);

    expect(context.downloads.touch).toHaveBeenCalledWith([21]);
    finishImport();
    await importQueue(context.service).waitForIdle();
    now.mockRestore();
  });

  it('does not start a second pass while one is still running', async () => {
    const { service, downloads } = makeService();
    // Resolved up front rather than from inside the mock: the tick reaches `findActive` several
    // microtasks in, and a release wired on the call itself would fire before the call exists.
    let release: () => void = () => {};
    const blocked = new Promise<BookRequestDownloadRow[]>((resolve) => {
      release = () => resolve([]);
    });
    downloads.findActive.mockReturnValue(blocked);

    const first = service.tick();
    await service.tick();
    release();
    await first;

    expect(downloads.findActive).toHaveBeenCalledTimes(1);
  });
  /**
   * qBittorrent has no error state for a refused announce, so the torrent reads as an ordinary
   * stalled download. Without this the only symptom is a request that never starts and then fails
   * twelve hours later saying nothing about why.
   */
  describe('a tracker that refuses the announce', () => {
    const REFUSED = 'Unrecognized host/PassKey. (97.117.96.134)';

    it("fails the download with the tracker's own message", async () => {
      const { service, fulfillment } = makeService({
        statuses: [status({ downloadedBytes: 0, progressPercent: 0, trackerError: REFUSED })],
      });

      await polled(service);

      expect(fulfillment.failDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }), expect.stringContaining(REFUSED));
    });

    it.each([
      'timed out',
      'Connection timed out',
      'Tracker gave HTTP response code 503',
      'Tracker gave HTTP response code 429',
      'Could not resolve host',
      'Connection refused',
      'Network is unreachable',
      'An unknown tracker error',
    ])('keeps polling a stalled download after a transient or unclassified error: %s', async (trackerError) => {
      const { service, fulfillment, downloads } = makeService({
        statuses: [status({ downloadedBytes: 0, progressPercent: 0, trackerError })],
      });

      await polled(service);

      expect(fulfillment.failDownload).not.toHaveBeenCalled();
      expect(downloads.updateIf).toHaveBeenCalledWith(
        11,
        ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES,
        expect.objectContaining({ status: 'downloading', downloadedBytes: 0 }),
      );
    });

    it.each([
      'Invalid passkey',
      'Unregistered torrent',
      'Torrent not found',
      'Tracker gave HTTP response code 401',
      'Tracker gave HTTP response code 403',
      'HTTP 403 Forbidden',
      'Access denied',
      'Denied',
    ])('still fails an explicit tracker rejection after the grace period: %s', async (trackerError) => {
      const { service, fulfillment } = makeService({
        statuses: [status({ downloadedBytes: 0, progressPercent: 0, trackerError })],
      });

      await polled(service);

      expect(fulfillment.failDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }), expect.stringContaining(trackerError));
    });

    it('imports a torrent that starts and completes after a tracker timeout beyond the grace period', async () => {
      const { service, fulfillment, downloads, adapter, imports } = makeService({
        active: [row({ downloadedBytes: 0, progressPercent: 0 })],
      });
      downloads.findActive.mockImplementation(async () => {
        const latest = await downloads.findById(11);
        return latest && ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES.includes(latest.status) ? [latest] : [];
      });
      fulfillment.failDownload.mockImplementation(async () => {
        await downloads.update(11, { status: 'failed' });
      });
      adapter.status
        .mockResolvedValueOnce([status({ downloadedBytes: 0, progressPercent: 0, trackerError: 'timed out' })])
        .mockResolvedValueOnce([status({ downloadedBytes: 500, progressPercent: 50 })])
        .mockResolvedValueOnce([status({ state: 'completed', downloadedBytes: 1000, progressPercent: 100 })]);
      const now = vi.spyOn(Date, 'now');
      const startedAt = new Date().getTime();

      try {
        now.mockReturnValue(startedAt);
        await polled(service);
        now.mockReturnValue(startedAt + 5_000);
        await polled(service);
        now.mockReturnValue(startedAt + 10_000);
        await polled(service);
        await importQueue(service).waitForIdle();

        expect(fulfillment.failDownload).not.toHaveBeenCalled();
        expect(adapter.status).toHaveBeenCalledTimes(3);
        expect(imports.importDownload).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ id: 11, status: 'completed', progressPercent: 100, downloadedBytes: 1000 }),
        );
      } finally {
        now.mockRestore();
        service.onModuleDestroy();
      }
    });

    it('imports completed content despite a stale tracker rejection and reset byte counters', async () => {
      const { service, fulfillment, imports } = makeService({
        statuses: [status({ state: 'completed', downloadedBytes: 0, progressPercent: 100, trackerError: REFUSED })],
      });

      await polled(service);
      await importQueue(service).waitForIdle();

      expect(fulfillment.failDownload).not.toHaveBeenCalled();
      expect(imports.importDownload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 11, status: 'completed' }));
    });

    /** A tracker restart looks identical for the first few seconds, and costs nobody a download. */
    it('gives a freshly grabbed torrent a grace window first', async () => {
      const now = new Date();
      const { service, fulfillment, downloads } = makeService({
        active: [row({ grabbedAt: now, createdAt: now })],
        statuses: [status({ downloadedBytes: 0, progressPercent: 0, trackerError: REFUSED })],
      });

      await polled(service);

      expect(fulfillment.failDownload).not.toHaveBeenCalled();
      expect(downloads.updateIf).toHaveBeenCalled();
    });

    /** Multi-tracker torrents download fine on one working tracker while another shouts. */
    it('leaves a torrent alone once bytes are actually arriving', async () => {
      const { service, fulfillment } = makeService({
        statuses: [status({ downloadedBytes: 4096, trackerError: REFUSED })],
      });

      await polled(service);

      expect(fulfillment.failDownload).not.toHaveBeenCalled();
    });
  });
});
