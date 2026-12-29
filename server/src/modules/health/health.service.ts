import { Injectable, Logger, OnApplicationBootstrap, ServiceUnavailableException } from '@nestjs/common';
import { HealthIndicatorResult, HealthIndicatorService } from '@nestjs/terminus';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { DATABASE_HEALTH_INDICATOR, HEALTH_ERROR_MESSAGE_MAX_LENGTH, UNKNOWN_HEALTH_ERROR_MESSAGE } from './health.constants';
import { HealthRepository } from './health.repository';

@Injectable()
export class HealthService implements OnApplicationBootstrap {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    private readonly healthRepository: HealthRepository,
    private readonly healthIndicatorService: HealthIndicatorService,
  ) {}

  onApplicationBootstrap(): void {
    void this.hasCollationMismatch(true).catch(() => {
      // The diagnostic is logged separately and must never block startup.
    });
  }

  async hasCollationMismatch(logMismatch = false): Promise<boolean> {
    const start = Date.now();
    try {
      const { stored, actual } = await this.healthRepository.readDatabaseCollation();
      const mismatch = stored !== null && actual !== null && stored !== actual;
      if (mismatch && logMismatch) {
        this.logger.warn(
          `[database.collation] [end] durationMs=${Date.now() - start} stored="${sanitizeLogValue(stored)}" actual="${sanitizeLogValue(actual)}" - PostgreSQL collation version mismatch. See docs/POSTGRES_COLLATION.md before refreshing the version.`,
        );
      }
      return mismatch;
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[database.collation] [fail] durationMs=${Date.now() - start} errorClass=${errorClass} error="${sanitizeLogValue(this.sanitizeErrorMessage(error))}" - could not check the database collation`,
      );
      throw new ServiceUnavailableException();
    }
  }

  async checkDatabase(): Promise<HealthIndicatorResult<typeof DATABASE_HEALTH_INDICATOR>> {
    const databaseCheck = this.healthIndicatorService.check(DATABASE_HEALTH_INDICATOR);

    try {
      await this.healthRepository.pingDatabase();
      return databaseCheck.up();
    } catch (error) {
      return databaseCheck.down({ message: this.sanitizeErrorMessage(error) });
    }
  }

  private sanitizeErrorMessage(error: unknown): string {
    let rawMessage = '';
    if (error instanceof Error) {
      rawMessage = error.message;
    } else if (typeof error === 'string') {
      rawMessage = error;
    } else if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') {
      rawMessage = String(error);
    }

    const sanitized = rawMessage
      .replace(/[\r\n"]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (sanitized.length === 0) return UNKNOWN_HEALTH_ERROR_MESSAGE;
    return sanitized.slice(0, HEALTH_ERROR_MESSAGE_MAX_LENGTH);
  }
}
