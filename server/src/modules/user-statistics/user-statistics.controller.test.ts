import { UserStatisticsController } from './user-statistics.controller';

function makeService() {
  return {
    getActivityOverview: vi.fn().mockResolvedValue('activity-overview'),
    getActivityCalendar: vi.fn().mockResolvedValue('activity-calendar'),
    getActivityDay: vi.fn().mockResolvedValue('activity-day'),
    getActivitySessionPatterns: vi.fn().mockResolvedValue('activity-session-patterns'),
    getActivityCompletionSpeed: vi.fn().mockResolvedValue('activity-completion-speed'),
    getActivityGenreTime: vi.fn().mockResolvedValue('activity-genre-time'),
    getActivityPaceDetail: vi.fn().mockResolvedValue('activity-pace-detail'),
    getSummary: vi.fn().mockResolvedValue('summary'),
    getSessionTimeline: vi.fn().mockResolvedValue('timeline'),
    updateSessionTimelineSession: vi.fn().mockResolvedValue('updated-session'),
    getReadingYear: vi.fn().mockResolvedValue('reading-year'),
    getReadingCalendar: vi.fn().mockResolvedValue('reading-calendar'),
    getReadingDay: vi.fn().mockResolvedValue('reading-day'),
    getReadingRhythm: vi.fn().mockResolvedValue('reading-rhythm'),
    getNightstand: vi.fn().mockResolvedValue('nightstand'),
    getFinishedBooks: vi.fn().mockResolvedValue('finished-books'),
    getGenreHours: vi.fn().mockResolvedValue('genre-hours'),
    getWhereYouStop: vi.fn().mockResolvedValue('where-you-stop'),
    getStoppedBooks: vi.fn().mockResolvedValue('stopped-books'),
    getSessionLength: vi.fn().mockResolvedValue('session-length'),
  };
}

describe('UserStatisticsController', () => {
  it('delegates each endpoint handler to UserStatisticsService', async () => {
    const service = makeService();
    const controller = new UserStatisticsController(service as never);
    const user = { id: 11, isSuperuser: false } as never;
    const filter = { libraryIds: [1, 2] } as never;
    const period = { libraryIds: [1, 2], period: 'last-12-months' } as never;
    const stopped = { libraryIds: [1, 2], period: '2025', stage: '25-to-50', medium: 'listening' } as never;
    const timeline = { ...filter, year: 2026, week: 10 } as never;
    const updateDto = { startedAt: '2026-04-10T10:00:00.000Z', endedAt: '2026-04-10T10:30:00.000Z' } as never;

    await expect(controller.getActivityOverview(user, filter)).resolves.toBe('activity-overview');
    await expect(controller.getActivityCalendar(user, 2026, filter)).resolves.toBe('activity-calendar');
    await expect(controller.getActivityDay(user, '2026-04-08', filter)).resolves.toBe('activity-day');
    await expect(controller.getActivitySessionPatterns(user, filter)).resolves.toBe('activity-session-patterns');
    await expect(controller.getActivityCompletionSpeed(user, { ...filter, format: 'EPUB' })).resolves.toBe('activity-completion-speed');
    await expect(controller.getActivityGenreTime(user, filter)).resolves.toBe('activity-genre-time');
    await expect(controller.getActivityPaceDetail(user, { ...filter, media: 'reading' })).resolves.toBe('activity-pace-detail');
    await expect(controller.getSummary(user, filter)).resolves.toBe('summary');
    await expect(controller.getSessionTimeline(user, timeline)).resolves.toBe('timeline');
    await expect(controller.updateSessionTimelineSession(user, 77, updateDto, filter)).resolves.toBe('updated-session');
    await expect(controller.getReadingYear(user, period)).resolves.toBe('reading-year');
    await expect(controller.getReadingCalendar(user, period)).resolves.toBe('reading-calendar');
    await expect(controller.getReadingDay(user, '2026-04-08', filter)).resolves.toBe('reading-day');
    await expect(controller.getReadingRhythm(user, period)).resolves.toBe('reading-rhythm');
    await expect(controller.getNightstand(user, filter)).resolves.toBe('nightstand');
    await expect(controller.getFinishedBooks(user, period)).resolves.toBe('finished-books');
    await expect(controller.getGenreHours(user, period)).resolves.toBe('genre-hours');
    await expect(controller.getWhereYouStop(user, period)).resolves.toBe('where-you-stop');
    await expect(controller.getStoppedBooks(user, stopped)).resolves.toBe('stopped-books');
    await expect(controller.getSessionLength(user, period)).resolves.toBe('session-length');

    expect(service.getActivityOverview).toHaveBeenCalledWith(user, filter);
    expect(service.getActivityCalendar).toHaveBeenCalledWith(user, 2026, filter);
    expect(service.getActivityDay).toHaveBeenCalledWith(user, '2026-04-08', filter);
    expect(service.getActivitySessionPatterns).toHaveBeenCalledWith(user, filter);
    expect(service.getActivityCompletionSpeed).toHaveBeenCalledWith(user, { ...filter, format: 'EPUB' });
    expect(service.getActivityGenreTime).toHaveBeenCalledWith(user, filter);
    expect(service.getActivityPaceDetail).toHaveBeenCalledWith(user, { ...filter, media: 'reading' });
    expect(service.getSummary).toHaveBeenCalledWith(user, filter);
    expect(service.getSessionTimeline).toHaveBeenCalledWith(user, timeline);
    expect(service.updateSessionTimelineSession).toHaveBeenCalledWith(user, 77, updateDto, filter);
    expect(service.getReadingYear).toHaveBeenCalledWith(user, period);
    expect(service.getReadingCalendar).toHaveBeenCalledWith(user, period);
    expect(service.getReadingDay).toHaveBeenCalledWith(user, '2026-04-08', filter);
    expect(service.getReadingRhythm).toHaveBeenCalledWith(user, period);
    expect(service.getNightstand).toHaveBeenCalledWith(user, filter);
    expect(service.getFinishedBooks).toHaveBeenCalledWith(user, period);
    expect(service.getGenreHours).toHaveBeenCalledWith(user, period);
    expect(service.getWhereYouStop).toHaveBeenCalledWith(user, period);
    expect(service.getStoppedBooks).toHaveBeenCalledWith(user, stopped);
    expect(service.getSessionLength).toHaveBeenCalledWith(user, period);
  });
});
