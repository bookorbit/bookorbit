import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { DashboardStartService } from './dashboard-start.service';

const user = (overrides: object = {}) =>
  ({
    id: 42,
    isSuperuser: false,
    settings: {},
    permissions: [Permission.KoreaderSync],
    contentFilters: EMPTY_CONTENT_FILTER_RULES,
    ...overrides,
  }) as unknown as RequestUser;

const NEW_READER = { isNew: true, hasRead: false, hasDevice: false, hasApp: false };

function makeService({
  start = NEW_READER,
  open = [],
  goalBooks = null,
  highlight = null,
  series = [],
  shelves = [0, 0],
}: {
  start?: typeof NEW_READER;
  open?: object[];
  goalBooks?: number | null;
  highlight?: object | null;
  series?: object[];
  shelves?: [number, number] | number[];
} = {}) {
  const repository = { getReaderStart: vi.fn().mockResolvedValue(start) };
  const counts = {
    countContinueReadingBooks: vi.fn().mockResolvedValue(shelves[0]),
    countContinueListeningBooks: vi.fn().mockResolvedValue(shelves[1]),
  };
  const service = new DashboardStartService(
    repository as never,
    counts as never,
    {
      getReadingGoal: vi.fn().mockResolvedValue({ goalBooks }),
      getCurrentlyReading: vi.fn().mockResolvedValue({ books: open }),
      getHighlightWithOthers: vi.fn().mockResolvedValue(highlight),
    } as never,
    { getYourSeries: vi.fn().mockResolvedValue({ series }) } as never,
    { findAccessibleLibraryIds: vi.fn().mockResolvedValue([1, 2]) } as never,
  );
  return { service, repository, counts };
}

describe('DashboardStartService', () => {
  it('names every widget a first visit would find empty, and the steps ahead', async () => {
    const { service } = makeService();

    await expect(service.getGetStarted(user())).resolves.toEqual({
      steps: [
        { id: 'open-book', done: false },
        { id: 'set-goal', done: false },
        { id: 'connect-device', done: false },
        { id: 'use-app', done: false },
      ],
      waiting: ['currently-reading', 'where-were-we', 'your-week', 'reading-streak', 'highlight-of-the-day', 'your-series'],
      openBooks: { reading: 0, listening: 0 },
    });
  });

  it('lets widgets go as they get something to show, and ticks the steps taken', async () => {
    const { service } = makeService({
      start: { isNew: true, hasRead: true, hasDevice: true, hasApp: false },
      open: [{ bookId: 7 }],
      goalBooks: 12,
      series: [{}],
      shelves: [1, 0],
    });

    const { steps, waiting, openBooks } = await service.getGetStarted(user());

    expect(steps.filter((step) => !step.done).map((step) => step.id)).toEqual(['use-app']);
    expect(waiting).toEqual(['highlight-of-the-day']);
    expect(openBooks).toEqual({ reading: 1, listening: 0 });
  });

  it('keeps the week and the streak of a reader who is between books', async () => {
    const { service } = makeService({ start: { isNew: false, hasRead: true, hasDevice: false, hasApp: false }, highlight: {}, series: [{}] });

    const { waiting } = await service.getGetStarted(user());

    expect(waiting).toEqual(['currently-reading', 'where-were-we']);
  });

  it('offers no steps to an account that is no longer new', async () => {
    const { service, repository } = makeService({ start: { ...NEW_READER, isNew: false } });

    expect((await service.getGetStarted(user())).steps).toEqual([]);
    const since = repository.getReaderStart.mock.calls[0]![1] as Date;
    expect(Math.round((Date.now() - since.getTime()) / 86_400_000)).toBe(30);
  });

  it('does not suggest a device to a reader who may not sync one', async () => {
    const { service } = makeService();

    const ids = (await service.getGetStarted(user({ permissions: [] }))).steps.map((step) => step.id);

    expect(ids).toEqual(['open-book', 'set-goal', 'use-app']);
  });

  it('counts open books only in the libraries the dashboard is limited to', async () => {
    const { service, counts } = makeService();

    await service.getGetStarted(user({ settings: { dashboardConfig: { libraryIds: [2] } } }));

    expect(counts.countContinueReadingBooks).toHaveBeenCalledWith([2], 42, EMPTY_CONTENT_FILTER_RULES);
  });
});
