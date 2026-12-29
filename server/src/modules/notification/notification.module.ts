import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { UserModule } from '../user/user.module';
import { AppriseAdapter } from './channels/adapters/apprise.adapter';
import { DiscordAdapter } from './channels/adapters/discord.adapter';
import { NtfyAdapter } from './channels/adapters/ntfy.adapter';
import { PushoverAdapter } from './channels/adapters/pushover.adapter';
import { TelegramApi } from './channels/adapters/telegram/telegram-api';
import { TelegramUpdates } from './channels/adapters/telegram/telegram-updates.service';
import { TelegramAdapter } from './channels/adapters/telegram/telegram.adapter';
import { WebPushAdapter } from './channels/adapters/web-push.adapter';
import { WebhookAdapter } from './channels/adapters/webhook.adapter';
import { ChannelAdapterRegistry } from './channels/channel-adapter.registry';
import { CHANNEL_CLOCK, systemChannelClock } from './channels/channel-clock';
import { ChannelCodeRepository } from './channels/channel-code.repository';
import { ChannelConfigService } from './channels/channel-config.service';
import { ChannelConfirmations } from './channels/channel-confirmations.service';
import { ChannelCovers } from './channels/channel-covers.service';
import { ChannelDestinations } from './channels/channel-destinations.service';
import { ChannelDispatcher } from './channels/channel-dispatcher.service';
import { ChannelHttp } from './channels/channel-http';
import { ChannelOutgoing } from './channels/channel-outgoing.service';
import { ChannelPauseNotifier } from './channels/channel-pause-notifier.service';
import { ChannelReaderRepository } from './channels/channel-reader.repository';
import { ChannelReaders } from './channels/channel-readers.service';
import { ChannelSecretsService } from './channels/channel-secrets.service';
import { ChannelSetup } from './channels/channel-setup.service';
import { ChannelSignals } from './channels/channel-signals.service';
import { ChannelTestLimiter } from './channels/channel-test-limiter';
import { ChannelWorker } from './channels/channel-worker.service';
import { DeviceAlerts } from './channels/device-alerts.service';
import { DeviceKeys } from './channels/device-keys.service';
import { MyChannelsController } from './channels/my-channels.controller';
import { MyChannelsService } from './channels/my-channels.service';
import { NewBooksAnnouncer } from './channels/new-books-announcer.service';
import { NewBooksRepository } from './channels/new-books.repository';
import { NotificationChannelRepository } from './channels/notification-channel.repository';
import { NotificationDeliveryRepository } from './channels/notification-delivery.repository';
import { SharedChannelsController } from './channels/shared-channels.controller';
import { TelegramChatsService } from './channels/telegram-chats.service';
import { NotificationCleanupJob } from './notification-cleanup.job';
import { NotificationController } from './notification.controller';
import { NotificationGateway } from './notification.gateway';
import { NotificationRepository } from './notification.repository';
import { NotificationService } from './notification.service';

@Module({
  imports: [AuditModule, UserModule],
  controllers: [NotificationController, SharedChannelsController, MyChannelsController],
  providers: [
    NotificationService,
    NotificationRepository,
    NotificationGateway,
    NotificationCleanupJob,
    { provide: CHANNEL_CLOCK, useValue: systemChannelClock },
    ChannelSignals,
    ChannelHttp,
    WebhookAdapter,
    NtfyAdapter,
    DiscordAdapter,
    PushoverAdapter,
    AppriseAdapter,
    TelegramApi,
    TelegramAdapter,
    TelegramUpdates,
    DeviceKeys,
    WebPushAdapter,
    ChannelAdapterRegistry,
    ChannelSecretsService,
    ChannelDestinations,
    ChannelCovers,
    ChannelOutgoing,
    ChannelTestLimiter,
    NotificationChannelRepository,
    NotificationDeliveryRepository,
    ChannelCodeRepository,
    ChannelReaderRepository,
    ChannelReaders,
    ChannelDispatcher,
    NewBooksRepository,
    NewBooksAnnouncer,
    ChannelPauseNotifier,
    ChannelWorker,
    ChannelSetup,
    ChannelConfigService,
    MyChannelsService,
    DeviceAlerts,
    ChannelConfirmations,
    TelegramChatsService,
  ],
  exports: [NotificationService, ChannelAdapterRegistry, NewBooksAnnouncer],
})
export class NotificationModule {}
