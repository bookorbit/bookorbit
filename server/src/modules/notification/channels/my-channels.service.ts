import { isDeepStrictEqual } from 'util';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  CHANNEL_LIMITS,
  DEFAULT_LOCALE,
  type ChannelDestinationInput,
  type ChannelOfferedToReaders,
  type ChannelTestResult,
  type PersonalChannel,
  type PersonalChannelList,
} from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import type { NotificationChannelRow } from '../../../db/schema';
import { WebPushAdapter } from './adapters/web-push.adapter';
import type { ChannelAdapter, ChannelDestination, ConfiguredPart, SavedDestination } from './channel-adapter';
import { ChannelAdapterRegistry } from './channel-adapter.registry';
import { refusePrivateAddress } from './channel-address';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { ChannelDestinations, columnsOf, mayCallHomeNetwork, type ResolvedTarget } from './channel-destinations.service';
import { ChannelOutgoing } from './channel-outgoing.service';
import { ChannelReaders } from './channel-readers.service';
import {
  channelNotConfirmed,
  channelNotFound,
  checked,
  invalidDestination,
  limitReached,
  refused,
  sharedChannelUnavailable,
} from './channel-request-errors';
import { ChannelSetup, withoutUndefined } from './channel-setup.service';
import { ChannelSignals } from './channel-signals.service';
import type { CreateMyChannelDto, TestMyChannelDto, UpdateMyChannelDto } from './dto/my-channel.dto';
import { NotificationChannelRepository, type ChannelPatch } from './notification-channel.repository';

/**
 * The channels of one reader. Every look at one names its reader, so somebody else's is simply not
 * there. Nothing here says where a shared channel sends to: not an answer, not an error.
 */
@Injectable()
export class MyChannelsService {
  constructor(
    private readonly channels: NotificationChannelRepository,
    private readonly registry: ChannelAdapterRegistry,
    private readonly destinations: ChannelDestinations,
    private readonly setup: ChannelSetup,
    private readonly readers: ChannelReaders,
    private readonly outgoing: ChannelOutgoing,
    private readonly signals: ChannelSignals,
    private readonly webPush: WebPushAdapter,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  async list(user: RequestUser): Promise<PersonalChannelList> {
    const [rows, offered] = await Promise.all([this.channels.findAll(user.id), this.findOffered()]);
    return {
      channels: await this.present(rows, offered, user),
      services: this.registry.services().filter((service) => !this.registry.find(service)?.sharedOnly),
      offered,
      deviceAlerts: this.webPush.contact !== null,
      linkBase: this.outgoing.linkBase,
      maxChannels: CHANNEL_LIMITS.perReader,
    };
  }

  async create(dto: CreateMyChannelDto, user: RequestUser): Promise<PersonalChannel> {
    const adapter = this.setup.adapterFor(dto.service);
    const { sharedChannelId = null } = dto;
    const { config, secrets, unproven } =
      sharedChannelId === null ? await this.configureOwn(adapter, dto, null, user) : await this.configureShared(adapter, dto, null, sharedChannelId);
    const row = await this.channels.create(
      user.id,
      {
        service: dto.service,
        name: dto.name,
        ...columnsOf(config),
        secretsEnc: await this.destinations.seal(secrets),
        baseChannelId: sharedChannelId,
        usesShared: sharedChannelId !== null,
        events: dto.events,
        hideDetails: dto.hideDetails ?? false,
        status: dto.status ?? 'active',
        confirmed: !unproven,
      },
      CHANNEL_LIMITS.perReader,
    );
    if (row === 'limit') throw limitReached(CHANNEL_LIMITS.perReader);
    if (row === 'shared_unavailable') throw sharedChannelUnavailable();
    this.signals.changed();
    return this.presentOne(row, user);
  }

  async update(id: number, dto: UpdateMyChannelDto, user: RequestUser): Promise<PersonalChannel> {
    const before = await this.findOwn(id, user);
    const adapter = this.setup.adapterFor(before.service);
    let patch: ChannelPatch = { ...this.setup.forgetLearned(adapter, before), name: dto.name, events: dto.events, hideDetails: dto.hideDetails };
    let changed = false;
    if (dto[before.service as keyof ChannelDestinationInput] !== undefined) {
      const saved = await this.destinations.saved(before);
      const configured = before.usesShared
        ? await this.configureShared(adapter, dto, saved, before.baseChannelId)
        : await this.configureOwn(adapter, dto, saved, user);
      ({ changed } = configured);
      // A reader's part that stays as it is is not written again: their chat may have been found since it was read.
      if (!before.usesShared || !isDeepStrictEqual(configured.config, saved.config) || changed) {
        patch = { ...patch, ...(await this.setup.destinationPatch(configured)) };
      }
      if (changed) patch.confirmed = !configured.unproven;
    }
    patch.status = this.setup.statusPatch(before, dto.status, changed);

    const row = await this.channels.updateOwn(user.id, id, withoutUndefined(patch), this.now());
    if (!row) throw channelNotFound();
    if (row === 'shared_unavailable') throw sharedChannelUnavailable();
    this.signals.changed();
    return this.presentOne(row, user);
  }

  async delete(id: number, user: RequestUser): Promise<void> {
    if (!(await this.channels.deleteOwn(user.id, id))) throw channelNotFound();
    this.signals.changed();
  }

  /** Sends one test message and waits for the answer, under the rules of saving what it is about. */
  async test(dto: TestMyChannelDto, user: RequestUser): Promise<ChannelTestResult> {
    const adapter = this.setup.adapterFor(dto.service);
    const row = dto.channelId === undefined ? null : await this.findOwn(dto.channelId, user);
    if (row && row.service !== dto.service) throw invalidDestination('CHANNEL_INVALID', 'service', 'The saved channel is for another service');
    this.setup.countTest(user.id);

    const saved = row && (await this.destinations.saved(row));
    const sharedChannelId = row ? row.baseChannelId : (dto.sharedChannelId ?? null);
    const usesShared = row ? row.usesShared : sharedChannelId !== null;
    let resolved: ResolvedTarget;
    let changed: boolean;
    if (usesShared) {
      const { shared, ...part } = await this.configureShared(adapter, dto, saved, sharedChannelId);
      if (!shared) throw sharedChannelUnavailable();
      if (part.changed || !row ? part.unproven : !row.confirmed) throw channelNotConfirmed();
      resolved = await this.destinations.join(shared, part, adapter);
      ({ changed } = part);
    } else if (row && adapter.setUpInBrowser) {
      resolved = await this.destinations.resolve(row, user);
      changed = false;
    } else {
      const { config, secrets, ...own } = await this.configureOwn(adapter, dto, saved, user, { counted: true });
      resolved = { adapter, target: { config, secrets, allowPrivate: mayCallHomeNetwork(user) } };
      ({ changed } = own);
    }

    const locale = (await this.readers.find(user.id))?.locale ?? DEFAULT_LOCALE;
    const answer = await this.setup.test(resolved, { userId: user.id, channelId: row?.id ?? null, service: dto.service, locale });
    let restarted = false;
    // Only what is saved was tested, so only then is it known to work.
    if (answer.ok && row && !changed) {
      restarted = await this.channels.restartOwn(user.id, row.id, this.now());
      this.signals.changed();
    }
    return { ...answer, host: usesShared ? null : answer.host, restarted };
  }

  /**
   * An address of the reader's own: a public one, unless they manage this server. The answer tells
   * which names the home network knows, so a new address counts as a test also when it is saved.
   */
  private async configureOwn(
    adapter: ChannelAdapter,
    input: ChannelDestinationInput,
    saved: SavedDestination | null,
    user: RequestUser,
    { counted = false }: { counted?: boolean } = {},
  ): Promise<ConfiguredPart> {
    if (adapter.sharedOnly) throw refused(BadRequestException, 'SERVICE_UNAVAILABLE', 'This service is only there through a channel an admin shares');
    if (adapter.asksService && !counted) this.setup.countTest(user.id);
    const configured = await checked(() => adapter.configure(input, saved));
    const address = adapter.address?.(configured);
    if (!address || mayCallHomeNetwork(user)) return configured;
    if (configured.changed && !counted) this.setup.countTest(user.id);
    await refusePrivateAddress(address);
    return configured;
  }

  /**
   * The reader's part of a shared channel, which must not send where an admin's messages go. Without
   * the shared channel nothing about it can change, but the rest of the form can still be saved.
   */
  private async configureShared(
    adapter: ChannelAdapter,
    input: ChannelDestinationInput,
    saved: SavedDestination | null,
    sharedChannelId: number | null,
  ) {
    const { sharing } = adapter;
    if (!sharing) throw sharedChannelUnavailable();
    const configured = await checked(() => sharing.configure(input, saved));
    const shared = await this.destinations.findShared(sharedChannelId, adapter);
    if (!configured.changed) return { ...configured, shared };
    if (!shared) throw sharedChannelUnavailable();
    const field = sharing.takenField?.(sharing.join({ config: shared.config, secrets: {} }, configured), await this.sharedDestinations(adapter));
    if (field) throw invalidDestination('DESTINATION_TAKEN', field, 'This one is taken. Pick another one');
    return { ...configured, shared };
  }

  /** Those whose secrets can be read. What cannot be told is not held against a reader. */
  private async sharedDestinations({ service }: ChannelAdapter): Promise<ChannelDestination[]> {
    const rows = (await this.channels.findAll(null)).filter((row) => row.service === service);
    const all = await Promise.all(rows.map((row) => this.destinations.saved(row)));
    return all.flatMap(({ config, secrets }) => (secrets === null ? [] : [{ config, secrets }]));
  }

  private async findOwn(id: number, user: RequestUser): Promise<NotificationChannelRow> {
    const row = await this.channels.findOne(user.id, id);
    if (!row) throw channelNotFound();
    return row;
  }

  private async findOffered(): Promise<ChannelOfferedToReaders[]> {
    const open = await this.channels.findOffered();
    return open.filter(({ service }) => this.registry.find(service)?.sharing).map(offerOf);
  }

  /** A channel as its reader sees it now. */
  async presentOne(row: NotificationChannelRow, user: RequestUser): Promise<PersonalChannel> {
    const [channel] = await this.present([row], row.usesShared ? await this.findOffered() : [], user);
    return channel;
  }

  /** Alerts in a browser stop with the sign-in there, and say so from the first look, not only once a message found out. */
  private async withoutSignedOut(rows: NotificationChannelRow[], user: RequestUser): Promise<NotificationChannelRow[]> {
    const over = await this.destinations.findSignedOut(rows.filter(({ status }) => status === 'active'));
    if (over.length === 0) return rows;
    await this.channels.pauseSignedOut(over, this.now());
    this.signals.changed();
    const current = new Map((await this.channels.findAll(user.id)).map((row) => [row.id, row]));
    return rows.map((row) => current.get(row.id) ?? row);
  }

  private async present(found: NotificationChannelRow[], offered: ChannelOfferedToReaders[], user: RequestUser): Promise<PersonalChannel[]> {
    const rows = await this.withoutSignedOut(found, user);
    const shown = await this.setup.show(rows, null);
    return Promise.all(
      rows.map(async (row) => {
        const adapter = this.registry.find(row.service);
        const saved = await this.destinations.saved(row);
        const own = adapter?.view(saved);
        if (own?.web_push) own.web_push.thisDevice = row.sessionId !== null && row.sessionId === user.sessionId;
        return {
          ...shown.get(row.id)!,
          ...(row.usesShared ? { readerPart: adapter?.sharing?.view(saved) } : own),
          usesShared: row.usesShared,
          confirmed: row.confirmed,
          sharedChannel: offered.find(({ channelId }) => channelId === row.baseChannelId) ?? null,
        };
      }),
    );
  }
}

const offerOf = ({ id, service, name, readerConfig }: NotificationChannelRow): ChannelOfferedToReaders => ({
  channelId: id,
  service,
  name,
  readerConfig,
});
