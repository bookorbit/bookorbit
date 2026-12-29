import { ReadingTimelineController } from './reading-timeline.controller';

describe('ReadingTimelineController', () => {
  it('hands every request to the service for the signed-in reader', async () => {
    const service = {
      calendar: vi.fn().mockResolvedValue('calendar'),
      days: vi.fn().mockResolvedValue('days'),
      day: vi.fn().mockResolvedValue('day'),
    };
    const controller = new ReadingTimelineController(service as never);
    const user = { id: 11 } as never;
    const query = { libraryId: 3 };

    await expect(controller.calendar(user, query)).resolves.toBe('calendar');
    await expect(controller.days(user, { ...query, limit: 5 })).resolves.toBe('days');
    await expect(controller.day(user, '2026-03-10', { ...query, order: 'oldest' })).resolves.toBe('day');

    expect(service.calendar).toHaveBeenCalledWith(user, query);
    expect(service.days).toHaveBeenCalledWith(user, { ...query, limit: 5 });
    expect(service.day).toHaveBeenCalledWith(user, '2026-03-10', { ...query, order: 'oldest' });
  });
});
