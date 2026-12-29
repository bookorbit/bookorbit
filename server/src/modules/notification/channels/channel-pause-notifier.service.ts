import { Injectable, Logger } from '@nestjs/common';
import { DEFAULT_LOCALE, NotificationType, Permission, channelErrorKeys, type ChannelErrorCode } from '@bookorbit/types';

import { serverMessages } from '../../../common/i18n/server-messages';
import { mapWithConcurrency } from '../../../common/utils/batch.utils';
import type { NotificationChannelRow } from '../../../db/schema';
import { NotificationService } from '../notification.service';

const SHARED_CHANNELS_PAGE = '/settings/admin/notification-channels';
const OWN_CHANNELS_PAGE = '/settings/notifications?tab=channels';
const NOTICES_AT_ONCE = 4;

type PausedChannel = Pick<NotificationChannelRow, 'id' | 'userId' | 'name' | 'service'>;

/** Tells whoever a channel belongs to that it was paused, in the bell: the channel itself cannot. */
@Injectable()
export class ChannelPauseNotifier {
  private readonly logger = new Logger(ChannelPauseNotifier.name);

  constructor(private readonly notifications: NotificationService) {}

  async announceAll(channels: readonly PausedChannel[], code: ChannelErrorCode): Promise<void> {
    await mapWithConcurrency(channels, NOTICES_AT_ONCE, (channel) => this.announce(channel, code));
  }

  /** Never throws. The page shows the pause as well. */
  async announce({ id, userId, name, service }: PausedChannel, code: ChannelErrorCode): Promise<void> {
    const shared = userId === null;
    this.logger.warn(`[notification_channels.pause] [end] channelId=${id} service=${service} code=${code} - channel paused`);
    // They signed out there, or somebody ended it for them. It starts again by itself when they are back.
    if (code === 'signed_out') return;
    const { t, has } = serverMessages(DEFAULT_LOCALE);
    try {
      await this.notifications.notify({
        type: NotificationType.NotificationChannelPaused,
        // The web words it from `meta`; this is for a client that does not know the type yet.
        title: `Notification channel "${name}" is paused`,
        message: t(channelErrorKeys(service, code).find(has) ?? ''),
        actionUrl: shared ? SHARED_CHANNELS_PAGE : OWN_CHANNELS_PAGE,
        scope: shared ? { kind: 'permission', permission: Permission.ManageAppSettings } : { kind: 'user', userId },
        meta: { channelId: id, channelName: name, service, shared, code },
      });
    } catch {
      // Logged by the bell.
    }
  }
}
