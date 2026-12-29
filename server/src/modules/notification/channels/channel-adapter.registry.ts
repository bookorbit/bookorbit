import { Injectable } from '@nestjs/common';
import { CHANNEL_SERVICES, type ChannelService } from '@bookorbit/types';

import { AppriseAdapter } from './adapters/apprise.adapter';
import { DiscordAdapter } from './adapters/discord.adapter';
import { NtfyAdapter } from './adapters/ntfy.adapter';
import { PushoverAdapter } from './adapters/pushover.adapter';
import { TelegramAdapter } from './adapters/telegram/telegram.adapter';
import { WebPushAdapter } from './adapters/web-push.adapter';
import { WebhookAdapter } from './adapters/webhook.adapter';
import type { ChannelAdapter } from './channel-adapter';

/** Which services this server can send to. An adapter of another module registers itself when it starts. */
@Injectable()
export class ChannelAdapterRegistry {
  private readonly adapters = new Map<ChannelService, ChannelAdapter>();

  constructor(
    webhook: WebhookAdapter,
    ntfy: NtfyAdapter,
    discord: DiscordAdapter,
    pushover: PushoverAdapter,
    apprise: AppriseAdapter,
    telegram: TelegramAdapter,
    webPush: WebPushAdapter,
  ) {
    this.register(webhook);
    this.register(ntfy);
    this.register(discord);
    this.register(pushover);
    this.register(apprise);
    this.register(telegram);
    this.register(webPush);
  }

  register<Config extends object, Secrets extends object>(adapter: ChannelAdapter<Config, Secrets>): void {
    if (this.adapters.has(adapter.service)) throw new Error(`Two adapters for notification service "${adapter.service}"`);
    // Settings differ by service, and an adapter only ever gets back what it made itself.
    this.adapters.set(adapter.service, adapter as unknown as ChannelAdapter);
  }

  find(service: ChannelService): ChannelAdapter | undefined {
    return this.adapters.get(service);
  }

  /** Only of services with a number of their own. */
  placesByService(): Map<ChannelService, number> {
    return new Map([...this.adapters].flatMap(([service, { places }]) => (places === undefined ? [] : [[service, places] as const])));
  }

  /** What a form can be filled in for, in the order they are offered. */
  services(): ChannelService[] {
    return CHANNEL_SERVICES.filter((service) => {
      const adapter = this.adapters.get(service);
      return adapter !== undefined && !adapter.setUpInBrowser;
    });
  }
}
