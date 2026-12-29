import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { CHANNEL_LIMITS, DEFAULT_LOCALE, type DeviceKey, type PersonalChannel } from '@bookorbit/types';

import { serverMessages } from '../../../common/i18n/server-messages';
import type { RequestUser } from '../../../common/types/request-user';
import type { NotificationChannelRow } from '../../../db/schema';
import { AuthService } from '../../auth/auth.service';
import { WebPushAdapter, deviceDestination } from './adapters/web-push.adapter';
import type { ChannelDestination } from './channel-adapter';
import { refusePrivateAddress } from './channel-address';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { ChannelDestinations } from './channel-destinations.service';
import { ChannelReaders } from './channel-readers.service';
import { channelNotFound, checked, limitReached, refused } from './channel-request-errors';
import { ChannelSetup } from './channel-setup.service';
import { ChannelSignals } from './channel-signals.service';
import { DeviceKeys } from './device-keys.service';
import type { SaveDeviceDto } from './dto/device.dto';
import { MyChannelsService } from './my-channels.service';
import { NotificationChannelRepository, type DeviceReport } from './notification-channel.repository';

/**
 * "Alerts on this device": a channel to the browser the request comes from. It belongs to the sign-in
 * there, so whoever uses the browser next gets nothing of it. The browser reports itself when it is
 * turned on, and again each time BookOrbit starts in it.
 */
@Injectable()
export class DeviceAlerts {
  constructor(
    private readonly channels: NotificationChannelRepository,
    private readonly adapter: WebPushAdapter,
    private readonly keys: DeviceKeys,
    private readonly destinations: ChannelDestinations,
    private readonly setup: ChannelSetup,
    private readonly mine: MyChannelsService,
    private readonly readers: ChannelReaders,
    private readonly signals: ChannelSignals,
    private readonly auth: AuthService,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  async findKey(user: RequestUser): Promise<DeviceKey> {
    await this.assertCanAlert(user);
    return { publicKey: (await this.keys.obtain()).publicKey };
  }

  async save(dto: SaveDeviceDto, label: string | null, user: RequestUser): Promise<PersonalChannel> {
    const sessionId = await this.assertCanAlert(user);
    if (dto.serverKey !== (await this.keys.obtain()).publicKey) {
      throw refused(ConflictException, 'DEVICE_ADDRESS_OUTDATED', 'This server has another key now. Subscribe again with that one');
    }
    const destination = await checked(() => deviceDestination(dto));
    const place = { channelId: dto.channelId ?? null, endpointHash: hashOf(dto.endpoint), sessionId };
    const { events } = dto;

    const known = await this.channels.findDevice(user.id, place);
    // A browser does not always hear that its push service has ended an address, and would come back with it each time.
    if (known.some((row) => row.endpointHash === place.endpointHash && row.pauseReason === 'gone')) {
      throw refused(ConflictException, 'DEVICE_ADDRESS_OUTDATED', 'The push service has ended this address. Subscribe again');
    }
    // What nearly every start of the web app comes to, so it writes nothing.
    if (!events && known.length === 1 && (await this.isUpToDate(known[0], place, destination))) return this.mine.presentOne(known[0], user);

    if (!known.some(({ endpointHash }) => endpointHash === place.endpointHash)) {
      this.setup.countTest(user.id);
      await refusePrivateAddress({ field: 'endpoint', url: dto.endpoint });
    }
    const row = await this.channels.saveDevice(
      user.id,
      {
        ...place,
        config: { ...destination.config },
        secretsEnc: await this.destinations.seal({ ...destination.secrets }),
        fresh: events ? { name: label ?? (await this.unnamed(user)), events } : null,
      },
      this.now(),
      CHANNEL_LIMITS.perReader,
    );
    if (!row) throw channelNotFound();
    if (row === 'limit') throw limitReached(CHANNEL_LIMITS.perReader);
    this.signals.changed();
    return this.mine.presentOne(row, user);
  }

  /** Knowing the address is what shows that the request comes from that browser. */
  async forget(endpoint: string, user: RequestUser): Promise<void> {
    if (await this.channels.forgetDevice(user.id, hashOf(endpoint), this.now())) this.signals.changed();
  }

  /** The sign-in of the browser that asks. An app of ours has alerts of its own, and its sign-in would only ever be a dead end here. */
  private async assertCanAlert({ id, credential }: RequestUser): Promise<number> {
    const sessionId = credential?.kind === 'session' ? credential.sessionId : null;
    if (sessionId === null || !(await this.auth.findSessionsForDeviceAlerts(id, [sessionId])).has(sessionId)) {
      throw new ForbiddenException('Alerts are only for a browser somebody is signed in with');
    }
    if (!this.adapter.contact) {
      throw refused(BadRequestException, 'DEVICE_ALERTS_UNAVAILABLE', 'Alerts in a browser need an https address in APP_URL');
    }
    return sessionId;
  }

  private async isUpToDate(
    row: NotificationChannelRow,
    { endpointHash, sessionId }: Pick<DeviceReport, 'endpointHash' | 'sessionId'>,
    { config, secrets }: ChannelDestination<object, object>,
  ): Promise<boolean> {
    if (row.endpointHash !== endpointHash || row.sessionId !== sessionId || row.status === 'paused') return false;
    const saved = await this.destinations.saved(row);
    return isDeepStrictEqual(saved, { config, secrets });
  }

  /** For a browser that does not say what it is. */
  private async unnamed({ id }: RequestUser): Promise<string> {
    const locale = (await this.readers.find(id))?.locale ?? DEFAULT_LOCALE;
    return serverMessages(locale).t('notificationChannels.services.web_push.unnamed');
  }
}

/** To find the browser by its address. That is long and random, so nobody can guess it from this. */
const hashOf = (endpoint: string): string => createHash('sha256').update(endpoint).digest('hex');
