import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import {
  CHANNEL_LIMITS,
  CHANNEL_TEST_EVENT,
  currentChannelEvents,
  hideChannelDetails,
  type ChannelDelivery,
  type ChannelDestinationView,
  type ChannelEvents,
  type ChannelFacts,
  type ChannelService,
  type ChannelTestResult,
  type Locale,
  type NotificationChannel,
} from '@bookorbit/types';

import { withDeadline } from '../../../common/utils/with-deadline.utils';
import type { NotificationChannelRow, NotificationDeliveryRow } from '../../../db/schema';
import type { ChannelAdapter, ConfiguredDestination, SendResult } from './channel-adapter';
import { ChannelAdapterRegistry } from './channel-adapter.registry';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { isOutOfSight, type VisibleLibraries } from './channel-libraries';
import { ChannelDestinations, columnsOf, type ResolvedTarget } from './channel-destinations.service';
import { ChannelOutgoing } from './channel-outgoing.service';
import { refused, tooMany } from './channel-request-errors';
import { ChannelTestLimiter, PER_MINUTE } from './channel-test-limiter';
import { NewBooksRepository } from './new-books.repository';
import type { ChannelPatch } from './notification-channel.repository';
import { NotificationDeliveryRepository } from './notification-delivery.repository';

/** One channel as the lists show it, without where it goes. */
export type ShownChannel = Omit<NotificationChannel, keyof ChannelDestinationView>;

/** What setting up, testing and showing a channel have in common, whoever it belongs to. */
@Injectable()
export class ChannelSetup {
  private readonly logger = new Logger(ChannelSetup.name);

  constructor(
    private readonly deliveries: NotificationDeliveryRepository,
    private readonly registry: ChannelAdapterRegistry,
    private readonly destinations: ChannelDestinations,
    private readonly outgoing: ChannelOutgoing,
    private readonly testLimiter: ChannelTestLimiter,
    private readonly newBooks: NewBooksRepository,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  adapterFor(service: ChannelService): ChannelAdapter {
    const adapter = this.registry.find(service);
    if (!adapter) throw refused(BadRequestException, 'SERVICE_UNAVAILABLE', 'This server cannot send to this service');
    return adapter;
  }

  /** Saving a channel asks its service anew: what was learned about it, as that it takes no pictures, may be out of date. */
  forgetLearned(adapter: ChannelAdapter, { config }: NotificationChannelRow): Pick<ChannelPatch, 'config'> {
    const settings = adapter.withoutLearned?.(config);
    return settings === undefined || isDeepStrictEqual(settings, config) ? {} : { config: settings };
  }

  /** What a new destination, or the same one saved again, changes about a channel. */
  async destinationPatch({ config, secrets, changed }: ConfiguredDestination): Promise<Pick<ChannelPatch, 'config' | 'secretsEnc' | 'bodyTemplate'>> {
    return { ...columnsOf(config), ...(changed ? { secretsEnc: await this.destinations.seal(secrets) } : {}) };
  }

  /** The status to save, or undefined to leave it: a form that sends the one it was opened with changes nothing about it. */
  statusPatch(before: NotificationChannelRow, wanted: 'active' | 'off' | undefined, changed: boolean): 'active' | 'off' | undefined {
    // Whatever was wrong was wrong with the old settings.
    const status = wanted ?? (changed && before.status !== 'off' ? 'active' : undefined);
    return status !== before.status || changed ? status : undefined;
  }

  /** Before anything is called or looked up for a test, or for a new address, which says something about the network as well. */
  countTest(userId: number, what: keyof typeof PER_MINUTE = 'test'): void {
    const waitMs = this.testLimiter.take(userId, what);
    const limit = PER_MINUTE[what];
    if (waitMs !== null) throw tooMany('TEST_LIMIT_REACHED', limit, `At most ${limit} a minute`, waitMs);
  }

  /** Sends one test message and waits for the answer. */
  async test(
    resolved: ResolvedTarget,
    { userId, channelId, service, locale }: { userId: number; channelId: number | null; service: ChannelService; locale: Locale },
  ): Promise<Omit<ChannelTestResult, 'restarted'>> {
    const startedAt = performance.now();
    const result = 'unusable' in resolved ? resolved.unusable : await this.send(resolved, locale);
    const durationMs = Math.round(performance.now() - startedAt);
    const answer = {
      ok: result.kind === 'delivered',
      code: 'code' in result ? result.code : result.kind === 'gone' ? 'gone' : null,
      status: ('status' in result ? result.status : null) ?? null,
      durationMs,
      host: 'unusable' in resolved ? null : resolved.adapter.host(resolved.target.config),
    };
    this.logger.log(
      `[notification_channels.test] [end] userId=${userId} channelId=${channelId ?? 'none'} service=${service} ok=${answer.ok} status=${answer.status ?? 'none'} code=${answer.code ?? 'none'} durationMs=${durationMs} - test message sent`,
    );
    return answer;
  }

  async show(rows: readonly NotificationChannelRow[], visible: VisibleLibraries): Promise<Map<number, ShownChannel>> {
    const ids = rows.map((row) => row.id);
    const failing = rows.filter((row) => row.status === 'active' && row.failingSince !== null).map((row) => row.id);
    const [latest, open, failures, libraryIds] = await Promise.all([
      this.deliveries.findLatest(ids),
      this.deliveries.countOpen(ids),
      this.deliveries.findFailures(failing),
      this.newBooks.findExistingLibraryIds([...new Set(rows.flatMap(({ events: { newBooks } }) => (Array.isArray(newBooks) ? newBooks : [])))]),
    ]);
    const now = this.now();
    return new Map(
      rows.map((row) => {
        const last = latest.get(row.id);
        const counts = open.get(row.id);
        // With nothing left to try there is no next try, and what happened is in the last message.
        const isWaiting = row.status !== 'active' || (counts?.waiting ?? 0) > 0;
        return [
          row.id,
          {
            id: row.id,
            service: row.service,
            name: row.name,
            status: row.status,
            pauseReason: row.pauseReason,
            pausedAt: isoOrNull(row.pausedAt),
            failingSince: isWaiting ? isoOrNull(row.failingSince) : null,
            nextAttemptAt: isWaiting ? isoOrNull(row.nextAttemptAt) : null,
            lastFailure: failures.get(row.id) ?? null,
            lastSuccessAt: isoOrNull(row.lastSuccessAt),
            events: withoutDeletedLibraries(currentChannelEvents(row.events, row.userId === null ? 'shared' : 'personal'), libraryIds),
            hideDetails: row.hideDetails,
            skippedCount: row.skippedCount,
            waitingCount: counts?.waiting ?? 0,
            undeliveredCount: counts?.undelivered ?? 0,
            lastDelivery: last ? presentDelivery(last, row, visible, now) : null,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          },
        ];
      }),
    );
  }

  private async send({ adapter, target }: Exclude<ResolvedTarget, { unusable: unknown }>, locale: Locale): Promise<SendResult> {
    const message = await this.outgoing.compose(
      { id: randomUUID(), event: CHANNEL_TEST_EVENT, facts: [], count: 1, createdAt: this.now(), recipient: null },
      { locale, hideDetails: false, withPicture: false },
    );
    const deadline = AbortSignal.timeout(CHANNEL_LIMITS.testTimeoutMs);
    return withDeadline(adapter.send(target, message, deadline), deadline).catch((): SendResult => ({
      kind: 'retry',
      code: deadline.aborted ? 'timed_out' : 'bad_request',
    }));
  }
}

export function presentDelivery(
  row: NotificationDeliveryRow,
  channel: NotificationChannelRow,
  visible: VisibleLibraries,
  now: Date,
): ChannelDelivery {
  const willGoOut = row.status === 'waiting' && channel.status === 'active';
  const outOfSight = isOutOfSight(row, visible);
  return {
    id: row.id,
    channelId: row.channelId,
    event: row.event,
    // What waits for a reader, or was withdrawn, may name what they must not see any more.
    facts:
      channel.userId === null && !outOfSight ? row.facts.map((facts) => shownFacts(channel.hideDetails ? hideChannelDetails(facts) : facts)) : [],
    outOfSight,
    count: row.count,
    status: row.status,
    tries: row.tries,
    recipient: channel.userId === null ? row.recipient : null,
    responseStatus: row.responseStatus,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    nextAttemptAt: willGoOut ? new Date(Math.max(row.dueAt.getTime(), channel.nextAttemptAt?.getTime() ?? 0)).toISOString() : null,
    // Behind a service that fails it waits for that, and no longer for its time.
    held: willGoOut && channel.failingSince === null && row.tries === 0 && row.dueAt > now,
    finishedAt: isoOrNull(row.finishedAt),
  };
}

/** Where a picture was found is nobody's business but the sender's. */
function shownFacts(facts: ChannelFacts): ChannelFacts {
  const shown = { ...facts };
  delete shown.cover;
  return shown;
}

/** The choice stays saved as it was made: a library that is gone sends nothing anyway. */
function withoutDeletedLibraries(events: ChannelEvents, existing: ReadonlySet<number>): ChannelEvents {
  if (!Array.isArray(events.newBooks)) return events;
  const left = events.newBooks.filter((id) => existing.has(id));
  return { ...events, newBooks: left.length > 0 ? left : 'off' };
}

const isoOrNull = (date: Date | null): string | null => date?.toISOString() ?? null;

export function withoutUndefined<T extends object>(values: T): T {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as T;
}
