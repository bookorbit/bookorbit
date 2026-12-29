import { Injectable } from '@nestjs/common';
import { Permission } from '@bookorbit/types';

import type { NotificationChannelRow } from '../../../db/schema';
import { AuthService } from '../../auth/auth.service';
import type { ChannelAdapter, ChannelDestination, ChannelSettings, SavedDestination, SendResult, SendTarget } from './channel-adapter';
import { ChannelAdapterRegistry } from './channel-adapter.registry';
import type { ChannelReader } from './channel-reader.repository';
import { readerHolds } from './channel-readers.service';
import { ChannelSecretsService } from './channel-secrets.service';
import { NotificationChannelRepository } from './notification-channel.repository';

type Unusable = { unusable: Extract<SendResult, { kind: 'pause' | 'retry' }> };
export type ResolvedTarget = { adapter: ChannelAdapter; target: SendTarget } | Unusable;
type ChannelOwner = Pick<ChannelReader, 'isSuperuser' | 'permissions'>;

/** Turns a stored channel into something an adapter can send to. */
@Injectable()
export class ChannelDestinations {
  constructor(
    private readonly registry: ChannelAdapterRegistry,
    private readonly secrets: ChannelSecretsService,
    private readonly channels: NotificationChannelRepository,
    private readonly auth: AuthService,
  ) {}

  async saved(channel: Pick<NotificationChannelRow, 'config' | 'secretsEnc' | 'bodyTemplate'>): Promise<SavedDestination> {
    const opened = await this.secrets.open(channel.secretsEnc);
    return { config: settingsOf(channel), secrets: 'values' in opened ? opened.values : null };
  }

  /** Null when there is nothing to keep secret. */
  async seal(secrets: Record<string, unknown>): Promise<string | null> {
    return Object.values(secrets).some((value) => value !== undefined) ? this.secrets.seal(secrets) : null;
  }

  /** `owner` is the reader of a personal channel, as they are now. */
  async resolve(channel: NotificationChannelRow, owner: ChannelOwner | null): Promise<ResolvedTarget> {
    const adapter = this.registry.find(channel.service);
    // Saved by a newer version of BookOrbit, which may well come back.
    if (!adapter) return { unusable: { kind: 'retry', code: 'unreachable' } };
    if ((await this.findSignedOut([channel])).length > 0) return { unusable: { kind: 'pause', code: 'signed_out' } };
    const own = await this.open(channel);
    if ('unusable' in own) return own;
    if (!channel.usesShared) return { adapter, target: { ...own, allowPrivate: mayCallHomeNetwork(owner) } };

    const shared = await this.findShared(channel.baseChannelId, adapter);
    return shared ? this.join(shared, own, adapter) : { unusable: { kind: 'pause', code: 'base_unavailable' } };
  }

  /** Of the channels of one reader, those of a browser alerts have ended for with the sign-in there. Every other kind belongs to the account. */
  async findSignedOut(channels: readonly NotificationChannelRow[]): Promise<NotificationChannelRow[]> {
    const devices = channels.filter((channel) => channel.service === 'web_push');
    const [{ userId = null } = {}] = devices;
    if (userId === null) return [];
    const live = await this.auth.findSessionsForDeviceAlerts(
      userId,
      devices.flatMap(({ sessionId }) => sessionId ?? []),
    );
    return devices.filter(({ sessionId }) => sessionId === null || !live.has(sessionId));
  }

  /** A reader's part and the shared channel it uses, as one. */
  async join(shared: NotificationChannelRow, own: ChannelDestination, adapter: ChannelAdapter): Promise<ResolvedTarget> {
    const whole = await this.open(shared);
    // Not the reader's to mend. Once an admin has entered it again the next try works.
    if ('unusable' in whole || !adapter.sharing) return { unusable: { kind: 'retry', code: 'base_unavailable' } };
    return { adapter, target: { ...adapter.sharing.join(whole, own), allowPrivate: true } };
  }

  /** A shared channel readers can use, while it is there and open to them. */
  async findShared(id: number | null, adapter: ChannelAdapter): Promise<NotificationChannelRow | null> {
    const shared = id === null || !adapter.sharing ? undefined : await this.channels.findOne(null, id);
    return shared?.openToReaders && shared.service === adapter.service ? shared : null;
  }

  private async open(channel: NotificationChannelRow): Promise<ChannelDestination | Unusable> {
    const opened = await this.secrets.open(channel.secretsEnc);
    if ('values' in opened) return { config: settingsOf(channel), secrets: opened.values };
    // A data folder that is mounted late must not stop every channel. Only another key is final.
    return { unusable: { kind: opened.unreadable === 'no_key' ? 'retry' : 'pause', code: 'secret_unreadable' } };
  }
}

/** A body of one's own can be long, so it has a column to itself: what decides about every event is read without it. */
const settingsOf = ({ config, bodyTemplate }: Pick<NotificationChannelRow, 'config' | 'bodyTemplate'>): ChannelSettings =>
  bodyTemplate === null ? config : { ...config, bodyTemplate };

/** The other way round, for saving. */
export function columnsOf({ bodyTemplate, ...config }: ChannelSettings): Pick<NotificationChannelRow, 'config' | 'bodyTemplate'> {
  return { config, bodyTemplate: typeof bodyTemplate === 'string' ? bodyTemplate : null };
}

/**
 * At home a service often runs next to BookOrbit, so whoever manages the server may name any address:
 * that is what a shared channel has, and an admin's own one for as long as they are an admin.
 */
export function mayCallHomeNetwork(owner: ChannelOwner | null): boolean {
  return owner === null || readerHolds(owner, Permission.ManageAppSettings);
}
