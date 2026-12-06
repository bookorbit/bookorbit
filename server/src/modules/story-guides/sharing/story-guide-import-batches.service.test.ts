import { NotificationType, type StoryGuideImportStatus } from '@bookorbit/types';

import { StoryGuideImportBatches, type ArrivedGuide } from './story-guide-import-batches.service';

const ID = '11111111-1111-4111-8111-111111111111';
const USER = 7;
const SINCE = new Date('2026-12-01T10:00:00.000Z');

function setup(counts: Partial<Record<StoryGuideImportStatus, number>> = {}, age = 60_000) {
  const repository = {
    receive: vi.fn().mockResolvedValue(true),
    finishBatches: vi.fn().mockResolvedValue([{ id: ID, userId: USER, createdAt: new Date(Date.now() - age) }]),
    countBatch: vi.fn().mockResolvedValue(new Map(Object.entries(counts))),
    stopBatch: vi.fn().mockResolvedValue({ userId: USER, removed: 3 }),
  };
  const jobs = { notify: vi.fn() };
  const notifications = { notify: vi.fn().mockResolvedValue(undefined) };
  const books = { titles: vi.fn().mockResolvedValue(new Map([[50, 'Carmilla']])) };
  const batches = new StoryGuideImportBatches(repository as never, jobs as never, notifications as never, books as never);
  return { batches, repository, jobs, notifications };
}

const arrived = (overrides: Partial<ArrivedGuide> = {}): ArrivedGuide => ({
  userId: USER,
  bookId: 50,
  status: 'attached',
  since: SINCE,
  ...overrides,
});

describe('StoryGuideImportBatches', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('words the end of a batch by what came of it, and asks for attention only when something is to choose', async () => {
    const { batches, notifications } = setup({ attached: 12, choose: 2, waiting: 3, refused: 1, kept: 1 });
    await batches.finish();
    expect(notifications.notify).toHaveBeenCalledWith({
      type: NotificationType.StoryGuidesImportedNeedsReview,
      title: 'Story guides imported: 19',
      message: "12 added, 2 to choose between, 3 waiting for their book, 1 can't be used.",
      actionUrl: '/jobs/imported-guides',
      meta: { total: 19, attached: 12, choose: 2, waiting: 3, refused: 1, arrived: false },
      scope: { kind: 'user', userId: USER },
    });
  });

  it('says nothing new when every guide was here already', async () => {
    const { batches, notifications } = setup({ kept: 4 });
    await batches.finish();
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({ type: NotificationType.StoryGuidesImported, message: 'Nothing new.' }),
    );
  });

  it.each([
    ['it ended while whoever sent it was still looking', { attached: 2 }, 5_000],
    ['all of it was removed meanwhile', {}, 60_000],
  ])('tells nobody when %s', async (_why, counts, age) => {
    const { batches, notifications, jobs } = setup(counts, age);
    await batches.finish();
    expect(notifications.notify).not.toHaveBeenCalled();
    expect(jobs.notify).toHaveBeenCalledWith({ type: 'story-guide-import', ownerId: USER, state: true });
  });

  it('ends without an error when the database or the notifications fail', async () => {
    const { batches, repository, notifications } = setup({ attached: 1 });
    notifications.notify.mockRejectedValue(new Error('no socket'));
    await expect(batches.finish()).resolves.toBeUndefined();
    repository.finishBatches.mockRejectedValue(new Error('no database'));
    await expect(batches.finish()).resolves.toBeUndefined();
  });

  it('looks for batches whose files stopped coming once after the last file', async () => {
    vi.useFakeTimers();
    const { batches, repository } = setup();
    await batches.receive(ID, USER, 40);
    await vi.advanceTimersByTimeAsync(200_000);
    await batches.receive(ID, USER, 40);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(repository.finishBatches).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(110_000);
    expect(repository.finishBatches).toHaveBeenCalledTimes(1);
  });

  it('takes no file for a batch that is over, and does not wait for more of it', async () => {
    vi.useFakeTimers();
    const { batches, repository, jobs } = setup();
    repository.receive.mockResolvedValue(false);
    expect(await batches.receive(ID, USER, 40)).toBe(false);
    expect(jobs.notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('guides whose book arrived', () => {
    it('is one message with the book for one guide', async () => {
      const { batches, notifications } = setup();
      await batches.arrived([arrived()]);
      expect(notifications.notify).toHaveBeenCalledWith({
        type: NotificationType.StoryGuideReady,
        title: 'Story guide ready: Carmilla',
        actionUrl: '/book/50',
        meta: { bookId: 50, bookTitle: 'Carmilla', kind: 'import', since: SINCE.toISOString() },
        scope: { kind: 'user', userId: USER },
      });
    });

    it('is one message an account for several, whatever was done about each', async () => {
      const { batches, notifications } = setup();
      await batches.arrived([
        arrived(),
        arrived({ bookId: 51 }),
        arrived({ bookId: 52, status: 'choose' }),
        arrived({ userId: 8, bookId: 53, status: 'choose' }),
        arrived({ userId: 9, bookId: 54, status: 'waiting' }),
      ]);
      expect(notifications.notify.mock.calls.map(([payload]) => [payload.scope.userId, payload.type, payload.meta])).toEqual([
        [7, NotificationType.StoryGuidesImportedNeedsReview, { total: 3, attached: 2, choose: 1, waiting: 0, refused: 0, arrived: true }],
        [8, NotificationType.StoryGuidesImportedNeedsReview, { total: 1, attached: 0, choose: 1, waiting: 0, refused: 0, arrived: true }],
      ]);
    });
  });
});
