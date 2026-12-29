import { DatabaseError } from 'pg';

import { waitForMigrationDatabase } from './migration-connection';

function startingUp() {
  return Object.assign(new DatabaseError('the database system is starting up', 0, 'error'), { code: '57P03' });
}

describe('waitForMigrationDatabase', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('returns the ready connection to the pool without waiting', async () => {
    const release = vi.fn();
    const connect = vi.fn().mockResolvedValue({ release });

    await waitForMigrationDatabase({ connect });

    expect(connect).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('waits two seconds between 57P03 responses and stops retrying on success', async () => {
    const release = vi.fn();
    const connect = vi.fn().mockRejectedValueOnce(startingUp()).mockRejectedValueOnce(startingUp()).mockResolvedValue({ release });

    const ready = waitForMigrationDatabase({ connect });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(connect).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await ready;

    expect(connect).toHaveBeenCalledTimes(3);
    expect(release).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('propagates the last error on attempt 30 without a final delay', async () => {
    const lastError = startingUp();
    const connect = vi.fn().mockRejectedValueOnce(startingUp()).mockRejectedValue(lastError);

    const failed = expect(waitForMigrationDatabase({ connect })).rejects.toBe(lastError);
    await vi.advanceTimersByTimeAsync(29 * 2_000);
    await failed;

    expect(connect).toHaveBeenCalledTimes(30);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    Object.assign(new DatabaseError('authentication failed', 0, 'error'), { code: '28P01' }),
    Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }),
    new Error('the database system is starting up'),
  ])('fails immediately on $message without SQLSTATE 57P03', async (error) => {
    const connect = vi.fn().mockRejectedValue(error);

    await expect(waitForMigrationDatabase({ connect })).rejects.toBe(error);

    expect(connect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
