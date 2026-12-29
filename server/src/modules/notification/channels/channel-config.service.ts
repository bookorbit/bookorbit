import { isDeepStrictEqual } from 'util';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  AuditAction,
  AuditResource,
  CHANNEL_LIMITS,
  DEFAULT_LOCALE,
  type ChannelDelivery,
  type ChannelDeliveryPage,
  type ChannelDestinationInput,
  type ChannelEvents,
  type ChannelReaderConfig,
  type ChannelTestResult,
  type SharedChannel,
  type SharedChannelList,
} from '@bookorbit/types';

import { LibraryScopeService } from '../../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../../common/types/request-user';
import type { NotificationChannelRow } from '../../../db/schema';
import { AUDIT_EVENT, AuditEventsService } from '../../audit/audit-events.service';
import type { ChannelAdapter, ConfiguredDestination, SavedDestination } from './channel-adapter';
import { ChannelAdapterRegistry } from './channel-adapter.registry';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { decodeDeliveryCursor, encodeDeliveryCursor } from './channel-delivery-cursor';
import { ChannelDestinations, columnsOf } from './channel-destinations.service';
import { assertMayChoose, hiddenChoice, isOutOfSight, libraryNotVisible, newChannelEvents, type VisibleLibraries } from './channel-libraries';
import { ChannelOutgoing } from './channel-outgoing.service';
import { ChannelPauseNotifier } from './channel-pause-notifier.service';
import { channelNotFound, checked, invalidDestination, limitReached, refused } from './channel-request-errors';
import { ChannelSetup, presentDelivery, withoutUndefined } from './channel-setup.service';
import { ChannelSignals } from './channel-signals.service';
import type { ListDeliveriesDto } from './dto/list-deliveries.dto';
import type { CreateSharedChannelDto, TestSharedChannelDto, UpdateSharedChannelDto } from './dto/shared-channel.dto';
import { NewBooksRepository } from './new-books.repository';
import { NotificationChannelRepository, type ChannelPatch } from './notification-channel.repository';
import { NotificationDeliveryRepository } from './notification-delivery.repository';

type ReaderSettings = Pick<NotificationChannelRow, 'openToReaders' | 'readerConfig'>;

/** Setting shared channels up, testing them and reading their log. */
@Injectable()
export class ChannelConfigService {
  constructor(
    private readonly channels: NotificationChannelRepository,
    private readonly deliveries: NotificationDeliveryRepository,
    private readonly registry: ChannelAdapterRegistry,
    private readonly destinations: ChannelDestinations,
    private readonly setup: ChannelSetup,
    private readonly outgoing: ChannelOutgoing,
    private readonly signals: ChannelSignals,
    private readonly pauses: ChannelPauseNotifier,
    private readonly auditEvents: AuditEventsService,
    private readonly libraryScope: LibraryScopeService,
    private readonly newBooks: NewBooksRepository,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  async listShared(user: RequestUser): Promise<SharedChannelList> {
    return {
      channels: await this.present(await this.channels.findAll(null), await this.visibleTo(user)),
      services: this.registry.services(),
      linkBase: this.outgoing.linkBase,
      maxChannels: CHANNEL_LIMITS.shared,
    };
  }

  async createShared(dto: CreateSharedChannelDto, user: RequestUser, ip?: string): Promise<SharedChannel> {
    const adapter = this.setup.adapterFor(dto.service);
    const visible = await this.visibleTo(user);
    const events = newChannelEvents(dto.events, visible);
    const { config, secrets } = await checked(() => adapter.configure(dto, null));
    const row = await this.channels.create(
      null,
      {
        service: dto.service,
        name: dto.name,
        ...columnsOf(config),
        secretsEnc: await this.destinations.seal(secrets),
        events,
        hideDetails: dto.hideDetails ?? false,
        locale: dto.locale ?? DEFAULT_LOCALE,
        status: dto.status ?? 'active',
        ...(await this.readerSettings(adapter, dto, { openToReaders: false, readerConfig: {} })),
      },
      CHANNEL_LIMITS.shared,
    );
    if (typeof row === 'string') throw limitReached(CHANNEL_LIMITS.shared);
    this.signals.changed();
    if (row.openToReaders) this.auditReaders(row, user, ip);
    return this.presentOne(row, visible);
  }

  async updateShared(id: number, dto: UpdateSharedChannelDto, user: RequestUser, ip?: string): Promise<SharedChannel> {
    const before = await this.findShared(id);
    const adapter = this.setup.adapterFor(before.service);
    const visible = await this.visibleTo(user);
    if (dto.events) assertMayChoose(before.events, dto.events, visible);
    let patch: ChannelPatch = {
      ...this.setup.forgetLearned(adapter, before),
      name: dto.name,
      events: dto.events,
      hideDetails: dto.hideDetails,
      locale: dto.locale,
      ...(await this.readerSettings(adapter, dto, before)),
    };
    let changed = false;
    if (dto[before.service as keyof ChannelDestinationInput] !== undefined) {
      const saved = await this.destinations.saved(before);
      const configured = await checked(() => adapter.configure(dto, saved));
      if (configured.changed && (await this.sendsHiddenBooks(dto.events ?? before.events, visible))) {
        const field = movedField(dto[before.service as keyof ChannelDestinationInput]!, configured, saved);
        throw refused(ConflictException, 'DESTINATION_LOCKED', 'This channel sends new books of a library you cannot see', { field });
      }
      patch = { ...patch, ...(await this.setup.destinationPatch(configured)) };
      ({ changed } = configured);
    }
    patch.status = this.setup.statusPatch(before, dto.status, changed);

    const updated = await this.channels.updateShared(id, withoutUndefined(patch), this.now(), { movedOn: changed });
    if (!updated) throw channelNotFound();
    const { row, paused } = updated;
    this.signals.changed();
    if (row.openToReaders !== before.openToReaders) this.auditReaders(row, user, ip);
    await this.pauses.announceAll(paused, 'base_unavailable');
    return this.presentOne(row, visible);
  }

  async deleteShared(id: number): Promise<void> {
    const deleted = await this.channels.deleteShared(id, this.now());
    if (!deleted) throw channelNotFound();
    this.signals.changed();
    await this.pauses.announceAll(deleted.paused, 'base_unavailable');
  }

  /**
   * Sends one test message and waits for the answer. What was not sent along comes from the saved
   * channel, under the rules of saving it: a saved secret never goes to an address it was not saved for.
   */
  async testShared(dto: TestSharedChannelDto, user: RequestUser): Promise<ChannelTestResult> {
    const adapter = this.setup.adapterFor(dto.service);
    const row = dto.channelId === undefined ? null : await this.findShared(dto.channelId);
    if (row && row.service !== dto.service) throw invalidDestination('CHANNEL_INVALID', 'service', 'The saved channel is for another service');
    // An adapter may ask its service about what is new.
    this.setup.countTest(user.id);
    const saved = row && (await this.destinations.saved(row));
    const { config, secrets, changed } = await checked(() => adapter.configure(dto, saved));

    const answer = await this.setup.test(
      { adapter, target: { config, secrets, allowPrivate: true } },
      { userId: user.id, channelId: row?.id ?? null, service: dto.service, locale: dto.locale ?? row?.locale ?? DEFAULT_LOCALE },
    );
    let restarted = false;
    // Only what is saved was tested, so only then is it known to work.
    if (answer.ok && row && !changed) {
      restarted = await this.channels.restartShared(row.id, this.now());
      this.signals.changed();
    }
    return { ...answer, restarted };
  }

  async listSharedDeliveries({ filter = 'all', channelId, limit = 50, cursor }: ListDeliveriesDto, user: RequestUser): Promise<ChannelDeliveryPage> {
    const before = cursor === undefined ? null : decodeDeliveryCursor(cursor);
    const channels = new Map((await this.channels.findAll(null)).map((row) => [row.id, row]));
    if (channelId !== undefined && !channels.has(channelId)) throw channelNotFound();
    const channelIds = channelId === undefined ? [...channels.keys()] : [channelId];
    const { rows, hasMore, counts } = await this.deliveries.findPage({ channelIds, show: filter }, limit, before);
    const last = rows.at(-1);
    const visible = await this.visibleTo(user);
    const now = this.now();
    return {
      items: rows.flatMap((row) => {
        const channel = channels.get(row.channelId);
        return channel ? [presentDelivery(row, channel, visible, now)] : [];
      }),
      nextCursor: hasMore && last ? encodeDeliveryCursor(last) : null,
      total: counts[filter],
      counts,
    };
  }

  async resendShared(deliveryId: string, user: RequestUser): Promise<ChannelDelivery> {
    const delivery = await this.deliveries.findById(deliveryId);
    if (!delivery) throw new NotFoundException('Message not found');
    const channel = await this.channels.findOne(null, delivery.channelId);
    if (!channel) throw new NotFoundException('Message not found');
    const visible = await this.visibleTo(user);
    if (isOutOfSight(delivery, visible)) throw libraryNotVisible();
    const now = this.now();
    const again = await this.deliveries.resend(deliveryId, channel.id, now);
    if (!again) {
      const current = await this.deliveries.findById(deliveryId);
      // On its way at this moment: there is nothing to ask for.
      if (current?.status === 'sending') return presentDelivery(current, channel, visible, now);
      throw refused(ConflictException, 'CHANNEL_NOT_ACTIVE', 'The channel is off or paused');
    }
    this.signals.queued();
    return presentDelivery(again, { ...channel, nextAttemptAt: null }, visible, now);
  }

  private async visibleTo(user: RequestUser): Promise<VisibleLibraries> {
    const ids = await this.libraryScope.visibleIdsOrAll(user);
    return ids && new Set(ids);
  }

  /** A library that was deleted sends nothing, so it stands in nobody's way. */
  private async sendsHiddenBooks(events: ChannelEvents, visible: VisibleLibraries): Promise<boolean> {
    const hidden = hiddenChoice(events, visible);
    return hidden === 'all' || (await this.newBooks.findExistingLibraryIds(hidden)).size > 0;
  }

  private async findShared(id: number): Promise<NotificationChannelRow> {
    const row = await this.channels.findOne(null, id);
    if (!row) throw channelNotFound();
    return row;
  }

  private async readerSettings(
    { sharing }: ChannelAdapter,
    { openToReaders, readerConfig }: { openToReaders?: boolean; readerConfig?: ChannelReaderConfig },
    before: ReaderSettings,
  ): Promise<Partial<ReaderSettings>> {
    if (!sharing) {
      if (openToReaders) throw refused(BadRequestException, 'SERVICE_NOT_SHAREABLE', 'Readers cannot use a channel of this service');
      return {};
    }
    if (openToReaders === undefined && readerConfig === undefined) return {};
    const open = openToReaders ?? before.openToReaders;
    return { openToReaders: open, readerConfig: await checked(() => sharing.readerConfig(readerConfig ?? before.readerConfig, open)) };
  }

  private auditReaders({ id, name, service, openToReaders }: NotificationChannelRow, user: RequestUser, ip?: string): void {
    this.auditEvents.emit(AUDIT_EVENT, {
      userId: user.id,
      actorUsername: user.username,
      action: openToReaders ? AuditAction.NotificationChannelOpenToReaders : AuditAction.NotificationChannelCloseToReaders,
      resource: AuditResource.NotificationChannel,
      resourceId: id,
      description: `${openToReaders ? 'Opened' : 'Closed'} notification channel '${name}' ${openToReaders ? 'to' : 'for'} readers`,
      ip,
      meta: { service },
    });
  }

  private async presentOne(row: NotificationChannelRow, visible: VisibleLibraries): Promise<SharedChannel> {
    const [channel] = await this.present([row], visible);
    return channel;
  }

  private async present(rows: NotificationChannelRow[], visible: VisibleLibraries): Promise<SharedChannel[]> {
    const shown = await this.setup.show(rows, visible);
    return Promise.all(
      rows.map(async (row) => ({
        ...shown.get(row.id)!,
        ...this.registry.find(row.service)?.view(await this.destinations.saved(row)),
        locale: row.locale ?? DEFAULT_LOCALE,
        openToReaders: row.openToReaders,
        readerConfig: row.readerConfig,
      })),
    );
  }
}

/** The first field that is not as it was, as the form names it. A chat is stored as more than its field, which comes last. */
function movedField(input: object, next: ConfiguredDestination, saved: SavedDestination): string {
  const [now, then]: Record<string, unknown>[] = [next, saved].map(({ config, secrets }) => ({ ...config, ...secrets }));
  const fields = Object.keys(input);
  return fields.find((field) => !isDeepStrictEqual(now[field], then[field])) ?? fields[fields.length - 1];
}
