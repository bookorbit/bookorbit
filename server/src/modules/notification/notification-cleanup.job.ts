import { Injectable, Logger } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { CHANNEL_LIMITS } from '@bookorbit/types';

import { SystemCron } from '../../common/decorators/system-cron.decorator';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { ChannelCodeRepository } from './channels/channel-code.repository';
import { NotificationChannelRepository } from './channels/notification-channel.repository';
import { NotificationDeliveryRepository } from './channels/notification-delivery.repository';
import { NotificationService } from './notification.service';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class NotificationCleanupJob {
  private readonly logger = new Logger(NotificationCleanupJob.name);

  constructor(
    private readonly notificationService: NotificationService,
    private readonly channelDeliveries: NotificationDeliveryRepository,
    private readonly channelCodes: ChannelCodeRepository,
    private readonly channels: NotificationChannelRepository,
  ) {}

  @SystemCron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async runCleanup() {
    try {
      await this.notificationService.runRetentionCleanup();
    } catch {
      // error already logged in service
    }
    await this.cleanUpChannels();
  }

  /** The log of the channels, one-time codes that count for a day only, and browsers nobody came back to. */
  private async cleanUpChannels(): Promise<void> {
    const event = 'notification_channels.cleanup';
    const startedAt = Date.now();
    try {
      const deliveries = await this.channelDeliveries.deleteFinishedBefore(new Date(startedAt - CHANNEL_LIMITS.logDays * DAY_MS));
      const codes = await this.channelCodes.deleteBefore(new Date(startedAt - DAY_MS));
      const devices = await this.channels.deleteLeftDevices(new Date(startedAt - CHANNEL_LIMITS.deviceDays * DAY_MS));
      this.logger.log(
        `[${event}] [end] deliveries=${deliveries} codes=${codes} devices=${devices} durationMs=${Date.now() - startedAt} - old channel messages deleted`,
      );
    } catch (error) {
      this.logger.error(
        `[${event}] [fail] durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(
          error instanceof Error ? error.message : String(error),
        )}" - old channel messages could not be deleted`,
      );
    }
  }
}
