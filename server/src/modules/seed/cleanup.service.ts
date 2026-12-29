import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { and, eq, isNotNull, isNull, lt, lte, notExists, or, sql, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { SystemCron } from '../../common/decorators/system-cron.decorator';
import { deviceAlertsRunOutAfter } from '../../common/utils/device-alert-session.utils';
import { authConfig } from '../../config/config';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { getSanitizedErrorInfo } from './seed-log.util';

@Injectable()
export class CleanupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CleanupService.name);

  constructor(
    @Inject(DB) private readonly db: NodePgDatabase<typeof schema>,
    @Inject(authConfig.KEY) private readonly auth: ConfigType<typeof authConfig>,
  ) {}

  async onApplicationBootstrap() {
    await this.cleanup();
  }

  private async hasNotificationsTable(): Promise<boolean> {
    const result = await this.db.execute<{ table_name: string }>(sql`
      select table_name
      from information_schema.tables
      where table_schema = 'public'
        and table_name = 'notifications'
    `);
    return result.rows.length === 1;
  }

  private async hasAuthStateTables(): Promise<boolean> {
    const result = await this.db.execute<{ table_name: string }>(sql`
      select table_name
      from information_schema.tables
      where table_schema = 'public'
        and table_name in ('refresh_tokens', 'password_reset_tokens', 'oidc_sessions', 'auth_sessions', 'notification_channels')
    `);
    return result.rows.length === 5;
  }

  @SystemCron('0 3 * * *')
  async cleanup() {
    const startedAt = Date.now();
    const event = 'seed.cleanup_auth_state';
    this.logger.log(`[${event}] [start] - auth state cleanup started`);
    try {
      if (!(await this.hasAuthStateTables())) {
        this.logger.log(`[${event}] [end] skipped=true reason=auth_tables_missing durationMs=${Date.now() - startedAt} - auth state cleanup skipped`);
        return;
      }

      const now = new Date();

      const { rowCount: refreshCount } = await this.db.delete(schema.refreshTokens).where(lt(schema.refreshTokens.expiresAt, now));

      await this.db.delete(schema.authSessions).where(and(lt(schema.authSessions.expiresAt, now), this.getsNoAlerts(now)));

      const { rowCount: resetCount } = await this.db
        .delete(schema.passwordResetTokens)
        .where(or(lt(schema.passwordResetTokens.expiresAt, now), isNotNull(schema.passwordResetTokens.usedAt)));

      // One that has a sign-in went with it just now, or is still needed for the provider to end that.
      const { rowCount: oidcCount } = await this.db
        .delete(schema.oidcSessions)
        .where(or(and(lt(schema.oidcSessions.expiresAt, now), isNull(schema.oidcSessions.sessionId)), eq(schema.oidcSessions.revoked, true)));
      await this.db
        .update(schema.oidcSessions)
        .set({ idTokenHint: null, idpRefreshToken: null })
        .where(
          and(lt(schema.oidcSessions.expiresAt, now), or(isNotNull(schema.oidcSessions.idTokenHint), isNotNull(schema.oidcSessions.idpRefreshToken))),
        );

      let notificationCount = 0;
      if (await this.hasNotificationsTable()) {
        const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const { rowCount } = await this.db.delete(schema.notifications).where(lt(schema.notifications.createdAt, thirtyDaysAgo));
        notificationCount = rowCount ?? 0;
      }

      this.logger.log(
        `[${event}] [end] refreshDeleted=${refreshCount ?? 0} resetDeleted=${resetCount ?? 0} oidcDeleted=${oidcCount ?? 0} notificationsDeleted=${notificationCount} durationMs=${Date.now() - startedAt} - auth state cleanup completed`,
      );
    } catch (error) {
      const { errorClass, errorMessage } = getSanitizedErrorInfo(error);
      this.logger.error(
        `[${event}] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - auth state cleanup failed`,
      );
      throw error;
    }
  }

  /** A sign-in that ran out is kept only while alerts still go to its browser, which is one for each of those. */
  private getsNoAlerts(now: Date): SQL | undefined {
    const { id, expiresAt, revokedAt } = schema.authSessions;
    return or(
      lte(expiresAt, deviceAlertsRunOutAfter(now, this.auth.jwtRefreshExpiresIn)),
      isNotNull(revokedAt),
      notExists(
        this.db.select({ id: schema.notificationChannels.id }).from(schema.notificationChannels).where(eq(schema.notificationChannels.sessionId, id)),
      ),
    );
  }
}
