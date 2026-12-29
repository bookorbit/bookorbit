import { describe, expect, it } from 'vitest';
import { CHANNEL_SERVICES } from '@bookorbit/types';

import type { AppriseAdapter } from './adapters/apprise.adapter';
import type { DiscordAdapter } from './adapters/discord.adapter';
import type { NtfyAdapter } from './adapters/ntfy.adapter';
import type { PushoverAdapter } from './adapters/pushover.adapter';
import type { TelegramAdapter } from './adapters/telegram/telegram.adapter';
import type { WebPushAdapter } from './adapters/web-push.adapter';
import type { WebhookAdapter } from './adapters/webhook.adapter';
import type { ChannelAdapter } from './channel-adapter';
import { ChannelAdapterRegistry } from './channel-adapter.registry';

const registry = () =>
  new ChannelAdapterRegistry(
    { service: 'webhook' } as WebhookAdapter,
    { service: 'ntfy' } as NtfyAdapter,
    { service: 'discord' } as DiscordAdapter,
    { service: 'pushover', places: 2 } as PushoverAdapter,
    { service: 'apprise' } as AppriseAdapter,
    { service: 'telegram' } as TelegramAdapter,
    { service: 'web_push', places: 4, setUpInBrowser: true } as WebPushAdapter,
  );

describe('ChannelAdapterRegistry', () => {
  it('knows the numbers of the services that take less at once', () => {
    const services = registry();
    services.register({ service: 'email', places: 3 } as ChannelAdapter);
    expect(services.placesByService()).toEqual(
      new Map([
        ['pushover', 2],
        ['web_push', 4],
        ['email', 3],
      ]),
    );
  });

  it('offers a service of another module once that has registered it', () => {
    const services = registry();
    expect(services.services()).not.toContain('email');
    services.register({ service: 'email' } as ChannelAdapter);
    expect(services.services()).toEqual(CHANNEL_SERVICES.filter((service) => service !== 'web_push'));
  });

  it('sends to browsers, and has no form for them', () => {
    expect(registry().services()).not.toContain('web_push');
    expect(registry().find('web_push')?.service).toBe('web_push');
  });

  it('has one adapter for a service', () => {
    expect(() => registry().register({ service: 'ntfy' } as ChannelAdapter)).toThrow('Two adapters for notification service "ntfy"');
  });
});
