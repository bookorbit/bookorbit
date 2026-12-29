import { Logger } from '@nestjs/common';

import { NotificationCleanupJob } from './notification-cleanup.job';

function makeJob() {
  const notifications = { runRetentionCleanup: vi.fn().mockResolvedValue(undefined) };
  const deliveries = { deleteFinishedBefore: vi.fn().mockResolvedValue(12) };
  const codes = { deleteBefore: vi.fn().mockResolvedValue(1) };
  const channels = { deleteLeftDevices: vi.fn().mockResolvedValue(2) };
  const job = new NotificationCleanupJob(notifications as never, deliveries as never, codes as never, channels as never);
  return { job, notifications, deliveries, codes, channels };
}

describe('NotificationCleanupJob', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-31T00:00:00Z') });
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the log of the channels for 30 days, codes for one, and browsers nobody comes back to for 90', async () => {
    const { job, deliveries, codes, channels } = makeJob();
    await job.runCleanup();

    expect(deliveries.deleteFinishedBefore).toHaveBeenCalledWith(new Date('2026-12-01T00:00:00Z'));
    expect(codes.deleteBefore).toHaveBeenCalledWith(new Date('2026-12-30T00:00:00Z'));
    expect(channels.deleteLeftDevices).toHaveBeenCalledWith(new Date('2026-10-02T00:00:00Z'));
  });

  it('cleans up the channels also when the bell could not be, and never throws', async () => {
    const { job, notifications, deliveries } = makeJob();
    notifications.runRetentionCleanup.mockRejectedValue(new Error('database away'));
    deliveries.deleteFinishedBefore.mockRejectedValue(new Error('database away'));

    await expect(job.runCleanup()).resolves.toBeUndefined();
    expect(deliveries.deleteFinishedBefore).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('[notification_channels.cleanup] [fail]'));
  });
});
