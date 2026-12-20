import { WIDGET_TYPES } from '@bookorbit/types';

import { DashboardWidgetBatchService } from './dashboard-widget-batch.service';

function makeService() {
  const answer = () => vi.fn().mockResolvedValue({});
  const widgets = {
    clearCacheForUser: vi.fn(),
    getLibraryOverview: answer(),
    getHighlightWithOthers: answer(),
    getMonthlyChallenge: vi.fn().mockResolvedValue({ challengeType: 'short-read' }),
    getYearProjection: answer(),
    getNeglectedGems: answer(),
    getReadingDna: answer(),
    getLongWait: answer(),
    getDiversityScore: answer(),
    getReadingRhythm: answer(),
  };
  const bookWidgets = {
    clearCacheForUser: vi.fn(),
    getReadingGoal: answer(),
    getCurrentlyReading: answer(),
    getReadingStreak: answer(),
    getMonthlyChallenge: vi.fn((_user: unknown, challenge: object) => Promise.resolve({ ...challenge, books: [] })),
    getTimeToRead: answer(),
    getPickForMe: answer(),
    getYourWeek: answer(),
    getYourSeries: answer(),
    getYourAuthors: answer(),
  };
  const recaps = { getWhereWereWe: answer() };
  const incoming = { getOnItsWay: answer() };
  const start = { getGetStarted: answer() };
  const service = new DashboardWidgetBatchService(widgets as never, bookWidgets as never, recaps as never, incoming as never, start as never);
  return { service, widgets, bookWidgets, recaps };
}

const user = { id: 42 } as never;

describe('DashboardWidgetBatchService', () => {
  it('answers every widget type, the ones the web no longer shows included', async () => {
    const { service } = makeService();

    const { items } = await service.getWidgets(WIDGET_TYPES, user);

    expect(items.map((item) => item.type)).toEqual([...WIDGET_TYPES]);
    expect(items.every((item) => !item.failed && item.data !== null)).toBe(true);
  });

  it('isolates a failing widget so the rest of the dashboard still loads', async () => {
    const { service, bookWidgets } = makeService();
    bookWidgets.getReadingGoal.mockRejectedValue(new Error('statement timeout'));

    const { items } = await service.getWidgets(['reading-goal', 'your-week'], user);

    expect(items).toEqual([
      { type: 'reading-goal', data: null, failed: true },
      { type: 'your-week', data: {}, failed: false },
    ]);
  });

  it('hands over each widget as it settles, without waiting for a slow one', async () => {
    const { service, bookWidgets } = makeService();
    let finish: (value: object) => void = () => undefined;
    bookWidgets.getYourSeries.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const settled: string[] = [];

    const pending = service.getWidgets(['your-series', 'your-week', 'pick-for-me'], user, 'en', { onResult: (result) => settled.push(result.type) });
    await vi.waitFor(() => expect(settled).toEqual(['your-week', 'pick-for-me']));
    finish({});

    const { items } = await pending;
    expect(settled.at(-1)).toBe('your-series');
    expect(items.map((item) => item.type)).toEqual(['your-series', 'your-week', 'pick-for-me']);
  });

  it('starts no further widget once nobody is listening', async () => {
    const { service, bookWidgets } = makeService();

    const { items } = await service.getWidgets(['your-week'], user, 'en', { isCancelled: () => true });

    expect(items).toEqual([]);
    expect(bookWidgets.getYourWeek).not.toHaveBeenCalled();
  });

  it('adds books to the challenge in the language asked for', async () => {
    const { service, widgets } = makeService();

    const { items } = await service.getWidgets(['monthly-challenge'], user, 'de');

    expect(widgets.getMonthlyChallenge).toHaveBeenCalledWith(user, 'de');
    expect(items[0]?.data).toEqual({ challengeType: 'short-read', books: [] });
  });

  it('asks for a recap in the language asked for', async () => {
    const { service, recaps } = makeService();

    await service.getWidgets(['where-were-we'], user, 'fr');

    expect(recaps.getWhereWereWe).toHaveBeenCalledWith(user, 'fr');
  });

  it('clears both caches for a user', () => {
    const { service, widgets, bookWidgets } = makeService();

    service.clearCacheForUser(42);

    expect(widgets.clearCacheForUser).toHaveBeenCalledWith(42);
    expect(bookWidgets.clearCacheForUser).toHaveBeenCalledWith(42);
  });
});
