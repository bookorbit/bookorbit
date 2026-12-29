import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import {
  channelPath,
  channelReaches,
  channelWants,
  cleanChannelFacts,
  currentChannelEvents,
  hideChannelDetails,
  NotificationType,
  type ChannelEvent,
  type ChannelFacts,
} from '@bookorbit/types';

import { chunk } from '../../../common/utils/batch.utils';
import { queryFailureReason } from '../../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { withDeadline } from '../../../common/utils/with-deadline.utils';
import type { DeliveryAudience } from '../../../db/schema';
import type { NotificationScope, NotifyPayload } from '../notification.service';
import { ChannelAdapterRegistry } from './channel-adapter.registry';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { channelGroupKey, groupWindowMs } from './channel-grouping';
import { ChannelReaders, mayHear, personalFacts } from './channel-readers.service';
import { CHANNEL_CHANGED, ChannelSignals } from './channel-signals.service';
import { NotificationChannelRepository, type ListeningChannel } from './notification-channel.repository';
import { NotificationDeliveryRepository, type EnqueueTarget } from './notification-delivery.repository';

/** How long a change made on another server can go unnoticed here. */
const CHANNELS_CACHE_MS = 30_000;
/** A thousand events at once can happen. This many only when the database has not answered for long. */
export const MAX_PENDING_EVENTS = 10_000;
const SHUTDOWN_WAIT_MS = 5_000;
/** Channels in one transaction. Its rows are parameters of one statement, which takes only so many. */
const CHANNELS_AT_ONCE = 1_000;

/** An event as the bell is told of it. Its title and message stay there. */
export interface ChannelAnnouncement extends Pick<
  NotifyPayload,
  'facts' | 'scope' | 'actionUrl' | 'actionUrlFor' | 'sharedActionUrl' | 'causedByUserId'
> {
  event: ChannelEvent;
  /**
   * What is left for readers who heard of a part of it as a request of their own, or null for nothing.
   * Under null what is left for shared channels, which hear of everybody's requests.
   * Counts for the channels that send such requests: the others said nothing of it.
   */
  withoutRequested?: ReadonlyMap<number | null, ChannelFacts | null>;
}

type OwnChannel = ListeningChannel & { userId: number };

interface PendingEvent extends Omit<ChannelAnnouncement, 'facts'> {
  facts: ChannelFacts;
  at: Date;
}

/**
 * Decides which channels hear of an event, and puts it into their queues. Events pass one at a time
 * and in their order, after the caller has gone on: neither the bell nor whoever caused the event
 * waits for a channel, and a burst takes one database connection and not all of them.
 */
@Injectable()
export class ChannelDispatcher implements OnApplicationShutdown {
  private readonly logger = new Logger(ChannelDispatcher.name);
  private readonly pending: PendingEvent[] = [];
  private running: Promise<void> | null = null;
  /** Events there was no room for since the last time nothing was pending. */
  private lost = 0;
  private listening: { channels: Promise<ListeningChannel[]>; until: number } | null = null;
  private readonly forget = () => {
    this.listening = null;
  };

  constructor(
    private readonly channels: NotificationChannelRepository,
    private readonly deliveries: NotificationDeliveryRepository,
    private readonly registry: ChannelAdapterRegistry,
    private readonly readers: ChannelReaders,
    private readonly signals: ChannelSignals,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {
    this.signals.on(CHANNEL_CHANGED, this.forget);
  }

  /** Never throws: a fault here must not cost anybody the bell. All of it is copied, so the caller may change its own afterwards. */
  dispatch({ event, facts, scope, actionUrl, actionUrlFor, sharedActionUrl, causedByUserId, withoutRequested }: ChannelAnnouncement): void {
    if (!channelReaches(event, 'personal')) return;
    if (this.pending.length >= MAX_PENDING_EVENTS) {
      if (this.lost === 0) {
        this.logger.warn(
          `[notification_channels.enqueue] [fail] type=${event} pending=${this.pending.length} - too many events at once, so some are left out`,
        );
      }
      this.lost += 1;
      return;
    }
    try {
      this.pending.push({
        event,
        facts: cleanChannelFacts(event, facts),
        scope: structuredClone(scope),
        actionUrl,
        actionUrlFor: actionUrlFor && new Map(actionUrlFor),
        sharedActionUrl,
        causedByUserId,
        withoutRequested:
          withoutRequested && new Map([...withoutRequested].map(([userId, left]) => [userId, left && cleanChannelFacts(event, left)])),
        at: this.now(),
      });
    } catch (error) {
      this.logFailure(event, error, 0);
      return;
    }
    this.running ??= this.run();
  }

  /** Whether any channel wants to hear of new books, for whoever would look something up first. Which libraries is up to the message. */
  async hearsOfNewBooks(): Promise<boolean> {
    return (await this.findListening()).some(({ events }) => currentChannelEvents(events, 'personal').newBooks !== 'off');
  }

  /** Waits until every event so far is in the queues. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  async onApplicationShutdown(): Promise<void> {
    await withDeadline(this.idle(), AbortSignal.timeout(SHUTDOWN_WAIT_MS)).catch(() => undefined);
    if (this.running) {
      const lost = this.pending.length + 1;
      this.logger.warn(`[notification_channels.enqueue] [fail] lost=${lost} - the server stopped before these events were queued for channels`);
    }
    this.signals.off(CHANNEL_CHANGED, this.forget);
  }

  private async run(): Promise<void> {
    for (let next = this.pending.shift(); next; next = this.pending.shift()) await this.queue(next);
    if (this.lost > 0) this.logger.warn(`[notification_channels.enqueue] [end] lost=${this.lost} - events were left out, and there is room again`);
    this.lost = 0;
    this.running = null;
  }

  private async queue(pending: PendingEvent): Promise<void> {
    const { event, at } = pending;
    const startedAt = Date.now();
    try {
      const listening = await this.findListening();
      const targets = [...this.sharedTargets(pending, listening), ...(await this.personalTargets(pending, listening))];
      if (targets.length === 0) return;

      const total = { added: 0, joined: 0, skipped: 0 };
      for (const part of chunk(targets, CHANNELS_AT_ONCE)) {
        const { added, joined, skipped, stuck, overflow } = await this.deliveries.enqueue(
          { event, windowMs: groupWindowMs(event), targets: part },
          at,
        );
        total.added += added;
        total.joined += joined;
        total.skipped += skipped;
        for (const [channelId, dropped] of overflow) {
          this.logger.warn(
            `[notification_channels.enqueue] [fail] channelId=${channelId} dropped=${dropped} - too many messages were waiting, so the oldest were dropped`,
          );
        }
        for (const channelId of stuck) {
          this.logger.warn(
            `[notification_channels.enqueue] [fail] channelId=${channelId} type=${event} - channel stayed locked, so the event was left out`,
          );
        }
      }
      if (total.added > 0) this.signals.queued();
      this.logger.log(
        `[notification_channels.enqueue] [end] type=${event} channels=${targets.length} added=${total.added} joined=${total.joined} skipped=${total.skipped} durationMs=${Date.now() - startedAt} - event queued for channels`,
      );
    } catch (error) {
      this.logFailure(event, error, Date.now() - startedAt);
    }
  }

  private sharedTargets(pending: PendingEvent, listening: readonly ListeningChannel[]): EnqueueTarget[] {
    const { event, facts, sharedActionUrl, actionUrl } = pending;
    if (!channelReaches(event, 'shared')) return [];
    const path = channelPath(sharedActionUrl ?? actionUrl) ?? defaultPath(facts);
    const groupKey = channelGroupKey(event, facts);
    return listening
      .filter((channel) => channel.userId === null && channelWants(channel.events, event, facts))
      .flatMap((channel) => {
        const told = factsFor(channel, pending);
        return told ? this.target(channel, { ...told, path }, groupKey) : [];
      });
  }

  /** The bell's audience, as far as it has channels that want this. Without one nothing is looked up. */
  private async personalTargets(pending: PendingEvent, listening: readonly ListeningChannel[]): Promise<EnqueueTarget[]> {
    const { event, facts, scope, actionUrl, actionUrlFor, causedByUserId } = pending;
    const wanted = listening.filter(
      (channel): channel is OwnChannel =>
        channel.userId !== null &&
        channel.userId !== causedByUserId &&
        mayBeMeant(scope, channel.userId) &&
        channelWants(channel.events, event, facts),
    );
    if (wanted.length === 0) return [];

    const audience = audienceOf(scope);
    const readers = await this.readers.whoMayHear([...new Set(wanted.map(({ userId }) => userId))], event, audience);
    const groupKey = channelGroupKey(event, facts, audience);
    return wanted.flatMap((channel) => {
      const reader = readers.get(channel.userId);
      if (!reader) return [];
      const told = mayHear(reader, NotificationType.BookRequestAvailable, null) ? factsFor(channel, pending) : facts;
      if (!told) return [];
      const path = channelPath(actionUrlFor?.get(reader.id) ?? actionUrl) ?? defaultPath(facts);
      return this.target(channel, personalFacts(reader, event, { ...told, path }), groupKey, audience);
    });
  }

  private target(channel: ListeningChannel, facts: ChannelFacts, groupKey: string, audience: DeliveryAudience | null = null): EnqueueTarget[] {
    const adapter = this.registry.find(channel.service);
    if (!adapter) return [];
    const target: EnqueueTarget = {
      channelId: channel.id,
      facts: channel.hideDetails ? hideChannelDetails(facts) : facts,
      groupKey: adapter.groups ? groupKey : null,
      audience,
    };
    // A reader's own has one place, and its settings here are only their part.
    const recipients = channel.userId === null ? adapter.recipients?.(channel.config) : undefined;
    return recipients ? recipients.map((recipient) => ({ ...target, recipient })) : [target];
  }

  private logFailure(event: ChannelEvent, error: unknown, durationMs: number): void {
    // Not the text of a failed query, which holds what the event was about.
    const reason = queryFailureReason(error) ?? (error instanceof Error ? error.message : String(error));
    this.logger.error(
      `[notification_channels.enqueue] [fail] type=${event} durationMs=${durationMs} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(reason)}" - event could not be queued for channels`,
    );
  }

  private findListening(): Promise<ListeningChannel[]> {
    const now = this.now().getTime();
    if (this.listening && this.listening.until > now) return this.listening.channels;
    const channels = this.channels.findListening();
    const listening = { channels, until: now + CHANNELS_CACHE_MS };
    this.listening = listening;
    channels.catch(() => {
      if (this.listening === listening) this.listening = null;
    });
    return channels;
  }
}

/** Without the books the channel already told of when they arrived as requests. Null when there are no others. */
function factsFor({ userId, events }: ListeningChannel, { facts, withoutRequested }: PendingEvent): ChannelFacts | null {
  const left = withoutRequested?.get(userId);
  return left === undefined || !channelWants(events, NotificationType.BookRequestAvailable) ? facts : left;
}

/** What has to hold of a reader besides being named. */
function audienceOf(scope: NotificationScope): DeliveryAudience | null {
  if (scope.kind === 'library') return { libraryId: scope.libraryId };
  return scope.kind === 'permission' ? { permission: scope.permission } : null;
}

function mayBeMeant(scope: NotificationScope, userId: number): boolean {
  if (scope.kind === 'user') return scope.userId === userId;
  return scope.kind !== 'users' || scope.userIds.includes(userId);
}

function defaultPath({ library, book, bookId }: ChannelFacts): string {
  if (library) return `/library/${library.id}`;
  const id = book?.id ?? bookId;
  return id === undefined ? '/' : `/book/${id}`;
}
