import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import type { BulkRunRow } from '../../db/schema';
import { bulkRunPermission } from '../bulk-runs/bulk-run-handler';
import { BulkRunHandlerRegistry } from '../bulk-runs/bulk-run-handler.registry';
import { BookResetSortTitleBulkHandler } from './book-sort-title-bulk-handler';

const actor: RequestUser = {
  id: 5,
  username: 'editor',
  name: 'Editor',
  email: null,
  active: true,
  isSuperuser: false,
  isDefaultPassword: false,
  tokenVersion: 1,
  settings: {},
  avatarUrl: null,
  provisioningMethod: 'local',
  permissions: [Permission.LibraryEditMetadata],
  contentFilters: EMPTY_CONTENT_FILTER_RULES,
};

function run(overrides: Partial<BulkRunRow> = {}): BulkRunRow {
  const now = new Date('2026-12-01T00:00:00Z');
  return {
    id: '7d0f0d55-0000-4000-8000-000000000002',
    kind: 'book-reset-sort-title',
    requestedBy: 5,
    credentialKind: 'session',
    apiKeyId: null,
    status: 'running',
    subjectIds: [1, 2, 3, 4],
    options: {},
    total: 4,
    processed: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    stats: {},
    failures: [],
    errorCode: null,
    error: null,
    cancelRequested: false,
    actorUsername: 'editor',
    actorIp: null,
    createdAt: now,
    startedAt: now,
    finishedAt: null,
    dismissedAt: null,
    ...overrides,
  };
}

function arrange() {
  const sortTitles = { resetSortTitleBulkItem: vi.fn() };
  const bookChanges = { notify: vi.fn() };
  const registry = new BulkRunHandlerRegistry();
  const handler = new BookResetSortTitleBulkHandler(registry, sortTitles as never, bookChanges as never);
  return { registry, handler, sortTitles, bookChanges };
}

describe('BookResetSortTitleBulkHandler', () => {
  it('registers its kind once the module starts', () => {
    const { registry, handler } = arrange();

    handler.onModuleInit();

    expect(registry.get('book-reset-sort-title')).toBe(handler);
  });

  it('needs the same permission as the other book bulk edits', () => {
    expect(bulkRunPermission('book-reset-sort-title')).toBe(Permission.LibraryEditMetadata);
  });

  it('counts a reset manual value as succeeded and tells the page about the book', async () => {
    const { handler, sortTitles } = arrange();
    sortTitles.resetSortTitleBulkItem.mockResolvedValue({ status: 'reset' });

    const outcome = await handler.processItem(1, { run: run(), actor, state: null });

    expect(sortTitles.resetSortTitleBulkItem).toHaveBeenCalledWith(1, actor);
    expect(outcome).toEqual({ outcome: 'succeeded', stats: { reset: 1 }, event: { bookId: 1, reset: true } });
  });

  it('skips a book with nothing to reset under its own code', async () => {
    const { handler, sortTitles } = arrange();
    sortTitles.resetSortTitleBulkItem.mockResolvedValue({ status: 'unchanged' });

    await expect(handler.processItem(2, { run: run(), actor, state: null })).resolves.toEqual({
      outcome: 'skipped',
      code: 'no-manual-sort-title',
      stats: { unchanged: 1 },
      event: { bookId: 2, reset: false },
    });
  });

  it.each(['not-found', 'no-access'] as const)('skips a book that is %s as the run reaches it', async (code) => {
    const { handler, sortTitles } = arrange();
    sortTitles.resetSortTitleBulkItem.mockResolvedValue({ status: 'skipped', code });

    await expect(handler.processItem(3, { run: run(), actor, state: null })).resolves.toEqual({
      outcome: 'skipped',
      code,
      event: { bookId: 3, reset: false },
    });
  });

  it('prepares no state', async () => {
    const { handler } = arrange();

    await expect(handler.prepare()).resolves.toEqual({ state: null });
  });

  it('builds the done event from the settled run, counting books it could not reach as failed', () => {
    const { handler } = arrange();

    expect(
      handler.doneEvent(run({ status: 'completed', processed: 6, succeeded: 2, failed: 1, skipped: 3, stats: { reset: 2, unchanged: 2 } })),
    ).toEqual({
      done: true,
      processed: 6,
      reset: 2,
      unchanged: 2,
      failed: 2,
    });
    expect(handler.doneEvent(run({ status: 'cancelled' }))).toEqual({ done: true, processed: 0, reset: 0, unchanged: 0, failed: 0 });
  });

  it('tells every reader that cached listings changed once the run ends', async () => {
    const { handler, bookChanges } = arrange();

    await handler.finish();

    expect(bookChanges.notify).toHaveBeenCalledWith({ everyone: true });
  });
});
