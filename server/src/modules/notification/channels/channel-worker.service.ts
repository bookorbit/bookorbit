import { randomUUID } from 'crypto';
import { hostname } from 'os';
import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { queryFailureReason } from '../../../common/utils/db-error.utils';
import { IdlePoll } from '../../../common/utils/idle-poll';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { withDeadline } from '../../../common/utils/with-deadline.utils';
import type { NotificationChannelRow, NotificationDeliveryRow } from '../../../db/schema';
import type { SendResult } from './channel-adapter';
import { ChannelAdapterRegistry } from './channel-adapter.registry';
import { deliveryOutcome } from './channel-backoff';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { ChannelDestinations } from './channel-destinations.service';
import { ChannelOutgoing } from './channel-outgoing.service';
import { ChannelPauseNotifier } from './channel-pause-notifier.service';
import { ChannelReaders } from './channel-readers.service';
import { CHANNEL_CHANGED, CHANNEL_QUEUED, ChannelSignals } from './channel-signals.service';
import { NotificationChannelRepository } from './notification-channel.repository';
import { CHANNEL_PLACES, NotificationDeliveryRepository, type DeliveryOutcome, type StartedDelivery } from './notification-delivery.repository';

const TICK_MS = 15_000;
const TURN_MESSAGES = 20;
const TURN_MS = 60_000;
/** Renewed before each message, and longer than one can take. */
export const CHANNEL_LEASE_MS = 60_000;
const SEND_DEADLINE_MS = 45_000;
const SHUTDOWN_WAIT_MS = 10_000;
/** A service that fails because of a picture does not say so. After these the message goes without. */
const TRIES_WITH_PICTURE = 2;

/** Nothing was sent, since whoever it was for may not have it any more. That says nothing about the service. */
const WITHDRAWN: DeliveryOutcome = { status: 'dropped', responseStatus: null, errorCode: 'switched_off', channel: {} };
const BROWSER_MOVED = { kind: 'later', code: 'gone' } as const satisfies SendResult;

/**
 * Sends what waits. It takes a channel, not a message, so messages arrive in order. One service and
 * one reader only ever get a few of the places, so one that is down holds up nobody but itself. The
 * channel is leased: a worker that dies loses it after a minute, and the message it was at goes out
 * again.
 */
@Injectable()
export class ChannelWorker implements OnApplicationShutdown {
  private readonly logger = new Logger(ChannelWorker.name);
  private readonly instance = `${hostname().slice(0, 20)}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private readonly running = new Set<Promise<void>>();
  private readonly idlePoll = new IdlePoll();
  /** Channels that used up a turn and still have messages, the latest last. */
  private served: number[] = [];
  private filling: Promise<void> | null = null;
  private fillAgain = false;
  private stopped = false;
  private readonly onSignal = () => {
    this.idlePoll.wake();
    void this.tick();
  };

  constructor(
    private readonly channels: NotificationChannelRepository,
    private readonly deliveries: NotificationDeliveryRepository,
    private readonly registry: ChannelAdapterRegistry,
    private readonly destinations: ChannelDestinations,
    private readonly outgoing: ChannelOutgoing,
    private readonly readers: ChannelReaders,
    private readonly pauses: ChannelPauseNotifier,
    private readonly signals: ChannelSignals,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {
    this.signals.on(CHANNEL_QUEUED, this.onSignal);
    this.signals.on(CHANNEL_CHANGED, this.onSignal);
  }

  @Interval(TICK_MS)
  async tick(): Promise<void> {
    if (this.stopped) return;
    // One that comes while channels are being taken may be about a message that look has missed.
    this.fillAgain = true;
    this.filling ??= this.fill();
    await this.filling;
  }

  /** Waits until nothing is being sent any more, for tests. */
  async idle(): Promise<void> {
    while (this.filling || this.running.size > 0) await Promise.allSettled([this.filling, ...this.running]);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    this.signals.off(CHANNEL_QUEUED, this.onSignal);
    this.signals.off(CHANNEL_CHANGED, this.onSignal);
    await withDeadline(this.idle(), AbortSignal.timeout(SHUTDOWN_WAIT_MS)).catch(() => undefined);
  }

  private async fill(): Promise<void> {
    // Nothing is awaited between the last look at `fillAgain` and the end, so no call falls between two.
    while (this.fillAgain && !this.stopped) {
      this.fillAgain = false;
      try {
        await this.takeChannels();
      } catch (error) {
        this.logger.warn(`[notification_channels.take] [fail] ${describe(error)} - channels could not be looked at`);
      }
    }
    this.filling = null;
  }

  private async takeChannels(): Promise<void> {
    const deferIfIdle = this.idlePoll.begin();
    if (!deferIfIdle) return;
    const limits = this.registry.placesByService();
    while (this.running.size < CHANNEL_PLACES && !this.stopped) {
      const owner = `${this.instance}:${randomUUID().slice(0, 8)}`;
      const channel = await this.deliveries.takeChannel(owner, CHANNEL_LEASE_MS, this.now(), { served: this.served, limits });
      if (!channel) {
        // What waits for its time keeps the short tick, or a try after 30 seconds would come after a minute.
        if (this.running.size === 0 && !(await this.deliveries.hasOpen())) deferIfIdle();
        return;
      }
      this.start(channel, owner);
    }
  }

  private start(channel: NotificationChannelRow, owner: string): void {
    const turn = this.takeTurn(channel.id, owner)
      .catch((error: unknown) => {
        // Usually the database. The lease is left to lapse, and the message goes out again after it.
        this.logger.error(`[notification_channels.send] [fail] channelId=${channel.id} ${describe(error)} - turn of a channel was cut short`);
      })
      .finally(() => {
        this.running.delete(turn);
        this.onSlotFree();
      });
    this.running.add(turn);
  }

  /** The next channel may have been waiting for a place. */
  private onSlotFree(): void {
    if (!this.stopped) void this.tick();
  }

  private async takeTurn(channelId: number, owner: string): Promise<void> {
    const endsAt = this.now().getTime() + TURN_MS;
    let drained = false;
    for (let sent = 0; !drained && sent < TURN_MESSAGES && !this.stopped && this.now().getTime() < endsAt; sent += 1) {
      const next = await this.deliveries.startNext(channelId, owner, CHANNEL_LEASE_MS, this.now());
      drained = next === null || !(await this.deliver(next, owner));
    }
    this.served = this.served.filter((id) => id !== channelId);
    if (!drained) this.served.push(channelId);
    await this.deliveries.release(channelId, owner);
  }

  /** False when the channel cannot take another message now. */
  private async deliver(started: StartedDelivery, owner: string): Promise<boolean> {
    const { channel, delivery, refusalCounts } = started;
    const startedAt = performance.now();
    const result = await this.attempt(started);
    const now = this.now();
    if (result.kind === 'gone' && (await this.channels.letGoOfAddress(channel, now))) {
      this.logger.log(
        `[notification_channels.gone] [end] channelId=${channel.id} service=${channel.service} - browser takes no alerts at this address, channel waits for another one`,
      );
      this.signals.changed();
      return false;
    }

    // The browser has another address since, so the message is still to be sent, and `finish` puts it back.
    const answered = result.kind === 'gone' ? BROWSER_MOVED : result;
    const outcome = answered.kind === 'withdrawn' ? WITHDRAWN : deliveryOutcome(channel, { ...delivery, refusalCounts }, answered, now);
    const finished = await this.deliveries.finish(started, owner, outcome, now);
    const answer = `channelId=${channel.id} service=${channel.service} deliveryId=${delivery.id} type=${delivery.event} try=${delivery.tries} status=${outcome.responseStatus ?? 'none'}`;
    const durationMs = Math.round(performance.now() - startedAt);
    if (answered.kind === 'delivered') {
      this.logger.log(`[notification_channels.send] [end] ${answer} durationMs=${durationMs} - message delivered`);
    } else if (answered.kind === 'withdrawn') {
      this.logger.log(
        `[notification_channels.send] [end] ${answer} durationMs=${durationMs} - message left out, its reader may not have it any more`,
      );
    } else {
      this.logger.warn(
        `[notification_channels.send] [fail] ${answer} code=${answered.code} result=${finished === 'finished' ? outcome.status : finished} durationMs=${durationMs} - message not delivered`,
      );
    }
    if (finished === 'lost') return false;
    // What it was is no longer what it is: look at it again.
    if (finished === 'changed') return true;
    if (outcome.channel.status === 'paused') {
      this.signals.changed();
      await this.pauses.announce(channel, outcome.channel.pauseReason ?? 'unreachable');
      return false;
    }
    return !outcome.channel.nextAttemptAt;
  }

  private async attempt({ channel, delivery }: StartedDelivery): Promise<SendResult | { kind: 'withdrawn' }> {
    const allowed = channel.userId === null ? null : await this.readers.recheck(channel.userId, delivery);
    if (channel.userId !== null && !allowed) return { kind: 'withdrawn' };
    const resolved = await this.destinations.resolve(channel, allowed?.reader ?? null);
    if ('unusable' in resolved) return resolved.unusable;
    const { adapter, target } = resolved;
    // Taken out of the list while the message waited.
    const { recipient } = delivery;
    if (recipient !== null && !adapter.recipients?.(target.config).includes(recipient)) return { kind: 'withdrawn' };
    const deadline = AbortSignal.timeout(SEND_DEADLINE_MS);
    try {
      const { facts, count } = allowed ?? delivery;
      const message = await this.outgoing.compose(
        { ...delivery, facts, count },
        {
          locale: allowed ? allowed.reader.locale : channel.locale,
          hideDetails: channel.hideDetails,
          withPicture: adapter.wantsPicture(target.config) && !isStuck(delivery),
        },
      );
      const result = await withDeadline(adapter.send(target, message, deadline), deadline);
      if (result.kind !== 'delivered' || !result.config || !channel.usesShared) return result;
      // What was learned is saved with the channel, and here most of it is the shared one's, its address first.
      return { ...result, config: adapter.sharing?.learned?.(result.config) };
    } catch (error) {
      if (deadline.aborted) return { kind: 'retry', code: 'timed_out' };
      // Not the service's fault but this message's. Trying it again all day would hold up the ones behind it.
      this.logger.error(
        `[notification_channels.compose] [fail] channelId=${channel.id} deliveryId=${delivery.id} type=${delivery.event} ${describe(error)} - message could not be made`,
      );
      return { kind: 'rejected', code: 'bad_request' };
    }
  }
}

/** `tries` has the one that is about to begin in it. Being asked to wait says nothing about the message. */
const isStuck = ({ tries, errorCode }: NotificationDeliveryRow): boolean => tries > TRIES_WITH_PICTURE && errorCode !== 'rate_limited';

function describe(error: unknown): string {
  const reason = queryFailureReason(error) ?? (error instanceof Error ? error.message : String(error));
  return `errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(reason)}"`;
}
