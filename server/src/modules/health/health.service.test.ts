import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';

import { DATABASE_HEALTH_INDICATOR, HEALTH_ERROR_MESSAGE_MAX_LENGTH, UNKNOWN_HEALTH_ERROR_MESSAGE } from './health.constants';
import { HealthRepository } from './health.repository';
import { HealthService } from './health.service';

describe('HealthService', () => {
  const up = vi.fn();
  const down = vi.fn();
  const healthIndicatorService = {
    check: vi.fn().mockReturnValue({ up, down }),
  } satisfies Pick<HealthIndicatorService, 'check'>;

  const healthRepository = {
    pingDatabase: vi.fn(),
    readDatabaseCollation: vi.fn(),
  } satisfies Pick<HealthRepository, 'pingDatabase' | 'readDatabaseCollation'>;

  let service: HealthService;

  beforeEach(() => {
    vi.clearAllMocks();
    up.mockReturnValue({ [DATABASE_HEALTH_INDICATOR]: { status: 'up' } });
    down.mockImplementation((data: Record<string, unknown>) => ({
      [DATABASE_HEALTH_INDICATOR]: { status: 'down', ...data },
    }));
    service = new HealthService(healthRepository as never, healthIndicatorService as never);
  });

  describe('database collation', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
      ['2.36', '2.41', true],
      ['2.41', '2.36', true],
      ['2.41', '2.41', false],
      [null, null, false],
      [null, '2.41', false],
      ['2.41', null, false],
    ] as const)('compares stored %s with actual %s', async (stored, actual, expected) => {
      healthRepository.readDatabaseCollation.mockResolvedValueOnce({ stored, actual });
      await expect(service.hasCollationMismatch()).resolves.toBe(expected);
    });

    it('warns on startup and reads the current state again after repair', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      healthRepository.readDatabaseCollation
        .mockResolvedValueOnce({ stored: '2.36', actual: '2.41' })
        .mockResolvedValueOnce({ stored: '2.41', actual: '2.41' });

      service.onApplicationBootstrap();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('stored="2.36" actual="2.41"')));
      await expect(service.hasCollationMismatch()).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('keeps a failed diagnostic separate from startup and public liveness', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      healthRepository.readDatabaseCollation.mockRejectedValueOnce(new Error('unavailable')).mockRejectedValueOnce(new Error('unavailable'));
      expect(service.onApplicationBootstrap()).toBeUndefined();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('[database.collation] [fail]')));
      await expect(service.hasCollationMismatch()).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(service.checkDatabase()).resolves.toEqual({ database: { status: 'up' } });
      expect(healthRepository.readDatabaseCollation).toHaveBeenCalledTimes(2);
    });
  });

  it('returns an up indicator when database ping succeeds', async () => {
    healthRepository.pingDatabase.mockResolvedValue(undefined);

    await expect(service.checkDatabase()).resolves.toEqual({
      [DATABASE_HEALTH_INDICATOR]: { status: 'up' },
    });

    expect(healthIndicatorService.check).toHaveBeenCalledWith(DATABASE_HEALTH_INDICATOR);
    expect(up).toHaveBeenCalledTimes(1);
    expect(down).not.toHaveBeenCalled();
  });

  it('returns a down indicator with a sanitized error message on ping failure', async () => {
    healthRepository.pingDatabase.mockRejectedValue(new Error('db "timeout"\nretry'));

    await expect(service.checkDatabase()).resolves.toEqual({
      [DATABASE_HEALTH_INDICATOR]: { status: 'down', message: 'db timeout retry' },
    });

    expect(down).toHaveBeenCalledWith({ message: 'db timeout retry' });
  });

  it('falls back to a stable message when ping throws an empty/unknown error', async () => {
    healthRepository.pingDatabase.mockRejectedValue(null);

    await expect(service.checkDatabase()).resolves.toEqual({
      [DATABASE_HEALTH_INDICATOR]: { status: 'down', message: UNKNOWN_HEALTH_ERROR_MESSAGE },
    });
  });

  it('caps large error messages to the configured maximum length', async () => {
    healthRepository.pingDatabase.mockRejectedValue(new Error('x'.repeat(HEALTH_ERROR_MESSAGE_MAX_LENGTH + 50)));

    const result = await service.checkDatabase();
    const message = result[DATABASE_HEALTH_INDICATOR].message as string;

    expect(message).toHaveLength(HEALTH_ERROR_MESSAGE_MAX_LENGTH);
    expect(message).toBe('x'.repeat(HEALTH_ERROR_MESSAGE_MAX_LENGTH));
  });
});
