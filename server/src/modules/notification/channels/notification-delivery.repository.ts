import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, min, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  channelWants,
  type ChannelDeliveryCounts,
  type ChannelDeliveryFilter,
  type ChannelErrorCode,
  type ChannelEvent,
  type ChannelFacts,
  type ChannelService,
} from '@bookorbit/types';

import { postgresErrorCode } from '../../../common/utils/db-error.utils';
import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import {
  notificationChannels,
  notificationDeliveries,
  type DeliveryAudience,
  type NewNotificationDeliveryRow,
  type NotificationChannelRow,
  type NotificationDeliveryRow,
} from '../../../db/schema';
import type { DeliveryCursor } from './channel-delivery-cursor';
import { joinChannelFacts } from './channel-grouping';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** What one channel may have waiting. Above it the oldest message makes room. */
export const MAX_WAITING_PER_CHANNEL = 1_000;
/** Everything that locks a channel is done within moments, so one that is held for longer than all waits is stuck. */
const LOCK_WAIT_MS = 2_000;
const LOCK_WAITS = 2;
/** Held for too long, or a deadlock: deleting an account locks its channels in any order. */
const TRY_AGAIN = new Set(['55P03', '40P01']);

/** Channels one worker sends for at once. They only wait for the network. */
export const CHANNEL_PLACES = 8;
/** What those that fail may take of it together, so that the others always find a place. */
const FAILING_PLACES = CHANNEL_PLACES / 2;
/** A shared channel and all that use it are one service, which may hang. */
const PLACES_PER_DESTINATION = 2;

export interface EnqueueTarget {
  channelId: number;
  facts: ChannelFacts;
  /** Messages of a channel with the same key join. Null for a channel that gets every event by itself. */
  groupKey: string | null;
  /** Personal channels only: what is looked at again when the message is sent. The same for all with one key. */
  audience?: DeliveryAudience | null;
  /** Email only: the one address this row is for. */
  recipient?: string;
}

export interface EnqueueRequest {
  event: ChannelEvent;
  windowMs: number;
  targets: readonly EnqueueTarget[];
}

export interface EnqueueResult {
  added: number;
  joined: number;
  /** Channels that were deleted, paused or switched off a moment ago. */
  skipped: number;
  /** Channels somebody held a lock on for so long that the event went out without them. */
  stuck: number[];
  /** Messages that made room, by channel. */
  overflow: Map<number, number>;
}

/** A channel this worker holds, and the message it sends next. */
export interface StartedDelivery {
  channel: NotificationChannelRow;
  delivery: NotificationDeliveryRow;
  /** Whether a refusal is one of the message and not of a single address: false while another address may still take it, or has. */
  refusalCounts: boolean;
}

type ChannelState = Partial<
  Pick<
    NotificationChannelRow,
    'config' | 'status' | 'pauseReason' | 'pausedAt' | 'failingSince' | 'nextAttemptAt' | 'failedTries' | 'rejectedInARow' | 'lastSuccessAt'
  >
>;

/** What a try came to, as the worker decided it. */
export interface DeliveryOutcome {
  status: 'delivered' | 'failed' | 'waiting' | 'dropped';
  responseStatus: number | null;
  errorCode: ChannelErrorCode | null;
  /** When this message alone is tried again. Left out, it goes as soon as its channel does. */
  dueAt?: Date;
  channel: ChannelState;
}

export type FinishResult =
  | 'finished'
  /** The channel was changed while the message was on its way, so a failure says nothing about it any more. */
  | 'changed'
  /** The channel is gone, or another worker holds it. */
  | 'lost';

const PROBLEMS = ['failed', 'dropped'] as const;

@Injectable()
export class NotificationDeliveryRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * One event for every channel that wants it, in one transaction. The channels are locked in the
   * order of their ids, and `finish` takes the same lock, so an event that joins a waiting message
   * and a worker that puts one back never cross. One that is gone by now is left out, and so is one
   * that somebody holds for too long, or it would keep the event from all the others.
   */
  async enqueue(request: EnqueueRequest, now: Date): Promise<EnqueueResult> {
    for (let wait = 1; wait <= LOCK_WAITS; wait += 1) {
      try {
        return await this.enqueueOnce(request, now, 'wait');
      } catch (error) {
        if (!TRY_AGAIN.has(postgresErrorCode(error) ?? '')) throw error;
      }
    }
    return this.enqueueOnce(request, now, 'pass over');
  }

  private async enqueueOnce(request: EnqueueRequest, now: Date, held: 'wait' | 'pass over'): Promise<EnqueueResult> {
    const result: EnqueueResult = { added: 0, joined: 0, skipped: 0, stuck: [], overflow: new Map() };
    if (request.targets.length === 0) return result;
    return this.db.transaction(async (tx) => {
      const wanted = [...new Set(request.targets.map((target) => target.channelId))];
      const isWanted = and(inArray(notificationChannels.id, wanted), eq(notificationChannels.status, 'active'));
      await tx.execute(sql.raw(`set local lock_timeout = ${LOCK_WAIT_MS}`));
      const locked = await tx
        .select({ id: notificationChannels.id })
        .from(notificationChannels)
        .where(isWanted)
        .orderBy(asc(notificationChannels.id))
        .for('no key update', held === 'pass over' ? { skipLocked: true } : {});
      const active = new Set(locked.map((channel) => channel.id));
      if (held === 'pass over') {
        const all = await tx.select({ id: notificationChannels.id }).from(notificationChannels).where(isWanted);
        result.stuck = all.map(({ id }) => id).filter((id) => !active.has(id));
      }
      const targets = request.targets.filter((target) => active.has(target.channelId));
      result.skipped = request.targets.length - targets.length;
      if (targets.length === 0) return result;

      const newest = await this.newestOfGroup(tx, targets, new Date(now.getTime() - request.windowMs));
      const added: NewNotificationDeliveryRow[] = [];
      const joined: { id: string; facts: ChannelFacts[] }[] = [];
      for (const { channelId, facts, groupKey, audience = null, recipient = null } of targets) {
        const last = groupKey === null ? undefined : newest.get(groupMember(channelId, groupKey, recipient));
        if (last?.status === 'waiting') {
          joined.push({ id: last.id, facts: joinChannelFacts(request.event, last.facts, [facts]) });
          continue;
        }
        added.push({
          channelId,
          event: request.event,
          facts: [facts],
          groupKey,
          recipient,
          audience,
          dueAt: dueAfter(last, request.windowMs, now),
          createdAt: now,
        });
      }

      if (joined.length > 0) {
        await tx.execute(sql`
          update ${notificationDeliveries} as d
          set "count" = d."count" + 1, "facts" = v."facts"
          from jsonb_to_recordset(${JSON.stringify(joined)}::jsonb) as v("id" uuid, "facts" jsonb)
          where d."id" = v."id"`);
      }
      if (added.length > 0) {
        await tx.insert(notificationDeliveries).values(added);
        result.overflow = await this.makeRoom(tx, [...new Set(added.map((row) => row.channelId))], now);
      }
      result.added = added.length;
      result.joined = joined.length;
      return result;
    });
  }

  /**
   * Leases the active channel with the oldest due message, and puts back what a worker that died
   * left in the middle. `served` names channels that just had their turn, the latest last: they
   * come after the others, so one with a long queue does not hold up the rest. Those that fail come
   * last of all, the one whose try is overdue the longest first. How many run at once for one
   * service, one reader and all that fail is counted over every server.
   */
  async takeChannel(
    owner: string,
    leaseMs: number,
    now: Date,
    { served = [], limits = new Map() }: { served?: readonly number[]; limits?: ReadonlyMap<ChannelService, number> } = {},
  ): Promise<NotificationChannelRow | null> {
    return this.db.transaction(async (tx) => {
      // Held for moments, so that two servers never count the same free place.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('notification_channels:take'))`);
      const hasPlace = await this.placesLeft(tx, limits, now);
      const oldestDue = tx
        .select({ value: min(notificationDeliveries.dueAt) })
        .from(notificationDeliveries)
        .where(and(eq(notificationDeliveries.channelId, notificationChannels.id), openAndDue(now)));
      const [channel] = await tx
        .select()
        .from(notificationChannels)
        .where(
          and(
            eq(notificationChannels.status, 'active'),
            or(isNull(notificationChannels.nextAttemptAt), lte(notificationChannels.nextAttemptAt, now)),
            leaseIsFree(now),
            hasPlace,
            sql`exists (select 1 from ${notificationDeliveries} where ${notificationDeliveries.channelId} = ${notificationChannels.id} and ${openAndDue(now)})`,
          ),
        )
        .orderBy(
          sql`${notificationChannels.failingSince} is not null`,
          sql`case when ${notificationChannels.failingSince} is not null then ${notificationChannels.nextAttemptAt} end nulls first`,
          sql`array_position(${sql.param([...served])}::int[], ${notificationChannels.id}) nulls first`,
          sql`(${oldestDue})`,
          asc(notificationChannels.id),
        )
        .limit(1)
        .for('no key update', { of: notificationChannels, skipLocked: true });
      if (!channel) return null;

      const abandoned = await tx
        .select()
        .from(notificationDeliveries)
        .where(and(eq(notificationDeliveries.channelId, channel.id), eq(notificationDeliveries.status, 'sending')))
        .orderBy(asc(notificationDeliveries.createdAt));
      for (const delivery of abandoned) await this.putBack(tx, delivery, {});

      const [leased] = await tx
        .update(notificationChannels)
        .set({ leaseOwner: owner, leaseUntil: new Date(now.getTime() + leaseMs) })
        .where(eq(notificationChannels.id, channel.id))
        .returning();
      return leased ?? null;
    });
  }

  /**
   * Renews the lease and marks the oldest due message as being sent. Null when the channel has
   * nothing due, or is no longer this worker's to send for.
   */
  async startNext(channelId: number, owner: string, leaseMs: number, now: Date): Promise<StartedDelivery | null> {
    return this.db.transaction(async (tx) => {
      const [channel] = await tx
        .update(notificationChannels)
        .set({ leaseUntil: new Date(now.getTime() + leaseMs) })
        .where(and(eq(notificationChannels.id, channelId), eq(notificationChannels.leaseOwner, owner), eq(notificationChannels.status, 'active')))
        .returning();
      if (!channel) return null;
      const [next] = await tx
        .select({ id: notificationDeliveries.id })
        .from(notificationDeliveries)
        .where(
          and(eq(notificationDeliveries.channelId, channelId), eq(notificationDeliveries.status, 'waiting'), lte(notificationDeliveries.dueAt, now)),
        )
        .orderBy(asc(notificationDeliveries.createdAt), asc(notificationDeliveries.id))
        .limit(1);
      if (!next) return null;
      const [delivery] = await tx
        .update(notificationDeliveries)
        .set({ status: 'sending', tries: sql`${notificationDeliveries.tries} + 1` })
        .where(eq(notificationDeliveries.id, next.id))
        .returning();
      return delivery ? { channel, delivery, refusalCounts: await this.isLastWord(tx, delivery) } : null;
    });
  }

  /** A message has one row for each address. It counts once towards a pause, when the last of them is refused and none took it. */
  private async isLastWord(tx: Tx, { id, channelId, recipient, groupKey, createdAt }: NotificationDeliveryRow): Promise<boolean> {
    if (recipient === null) return true;
    // Sent again by hand, to one address out of several.
    if (groupKey === null) return false;
    const { status, createdAt: madeAt } = notificationDeliveries;
    const [elsewhere] = await tx
      .select({ id: notificationDeliveries.id })
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.channelId, channelId),
          eq(notificationDeliveries.groupKey, groupKey),
          ne(notificationDeliveries.id, id),
          or(
            and(eq(madeAt, createdAt), eq(status, 'delivered')),
            // One that waits for its address takes in what comes later, so it can be older than the message.
            and(lte(madeAt, createdAt), inArray(status, ['waiting', 'sending'])),
          ),
        ),
      )
      .limit(1);
    return !elsewhere;
  }

  /** Writes down what a try came to, for the message and for its channel. */
  async finish(started: StartedDelivery, owner: string, outcome: DeliveryOutcome, now: Date): Promise<FinishResult> {
    const { channel, delivery } = started;
    return this.db.transaction(async (tx) => {
      const current = await lockChannel(tx, channel.id);
      if (!current || current.leaseOwner !== owner) return 'lost';
      const changed = current.updatedAt.getTime() !== channel.updatedAt.getTime();

      if (outcome.status === 'delivered') {
        await this.end(tx, [delivery.id], 'delivered', outcome, now);
        // The service answers, whatever was changed meanwhile. Only what was learned about the old settings is out of date.
        await tx
          .update(notificationChannels)
          .set(changed ? { ...outcome.channel, config: undefined } : outcome.channel)
          .where(eq(notificationChannels.id, channel.id));
        return changed ? 'changed' : 'finished';
      }

      if (changed) {
        // Switched off meanwhile, its queue was ended, and this message with it: it stays ended, also when the channel is on again.
        if (await this.isBeingSent(tx, delivery.id)) {
          // Nor does it follow the channel to another address once the choice no longer has it.
          if (channelWants(current.events, delivery.event, delivery.facts[0] ?? {})) await this.putBack(tx, delivery, {});
          else await this.end(tx, [delivery.id], 'dropped', { responseStatus: null, errorCode: 'switched_off' }, now);
        }
        return 'changed';
      }

      const { status } = outcome;
      if (status !== 'waiting') await this.end(tx, [delivery.id], status, outcome, now);
      else await this.putBack(tx, delivery, { responseStatus: outcome.responseStatus, errorCode: outcome.errorCode, dueAt: outcome.dueAt });
      if (Object.keys(outcome.channel).length > 0) {
        await tx.update(notificationChannels).set(outcome.channel).where(eq(notificationChannels.id, channel.id));
      }
      if (outcome.channel.status === 'paused')
        await this.endWaiting(tx, [channel.id], status === 'dropped' ? status : 'failed', outcome.errorCode, now);
      return 'finished';
    });
  }

  /** Lets other workers have the channel. */
  async release(channelId: number, owner: string): Promise<void> {
    await this.db
      .update(notificationChannels)
      .set({ leaseOwner: null, leaseUntil: null })
      .where(and(eq(notificationChannels.id, channelId), eq(notificationChannels.leaseOwner, owner)));
  }

  /** Whether an active channel has a message that is not finished, due or not. */
  async hasOpen(): Promise<boolean> {
    const [open] = await this.db
      .select({ id: notificationChannels.id })
      .from(notificationChannels)
      .where(
        and(
          eq(notificationChannels.status, 'active'),
          sql`exists (select 1 from ${notificationDeliveries} where ${notificationDeliveries.channelId} = ${notificationChannels.id} and ${notificationDeliveries.status} in ('waiting', 'sending'))`,
        ),
      )
      .limit(1);
    return open !== undefined;
  }

  /** Ends everything that waits for channels. The caller holds the locks on them. */
  async endWaiting(
    tx: Tx,
    channelIds: readonly number[],
    status: 'failed' | 'dropped',
    errorCode: ChannelErrorCode | null,
    now: Date,
  ): Promise<void> {
    // One that is on its way as well: its worker may be dead, and nobody looks at a channel that is off. A living one
    // still writes down that the message arrived.
    await tx
      .update(notificationDeliveries)
      .set({ status, errorCode, finishedAt: now })
      .where(and(inArray(notificationDeliveries.channelId, [...channelIds]), inArray(notificationDeliveries.status, ['waiting', 'sending'])));
  }

  /** Drops waiting messages a channel no longer asks for. The caller holds the lock on it. */
  async dropUnwanted(tx: Tx, channelId: number, wants: (event: ChannelEvent, facts: ChannelFacts) => boolean, now: Date): Promise<number> {
    const waiting = await tx
      .select({ id: notificationDeliveries.id, event: notificationDeliveries.event, facts: notificationDeliveries.facts })
      .from(notificationDeliveries)
      .where(and(eq(notificationDeliveries.channelId, channelId), eq(notificationDeliveries.status, 'waiting')))
      .limit(MAX_WAITING_PER_CHANNEL);
    const unwanted = waiting.filter(({ event, facts }) => !wants(event, facts[0] ?? {})).map(({ id }) => id);
    if (unwanted.length > 0) await this.end(tx, unwanted, 'dropped', { responseStatus: null, errorCode: 'switched_off' }, now);
    return unwanted.length;
  }

  async findById(id: string): Promise<NotificationDeliveryRow | undefined> {
    const [row] = await this.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.id, id)).limit(1);
    return row;
  }

  /**
   * Sends a finished message once more, as a new row that joins nothing, or has one that still
   * waits tried right now. Null when the message is gone, is on its way, or its channel is not active.
   */
  async resend(id: string, channelId: number, now: Date): Promise<NotificationDeliveryRow | null> {
    return this.db.transaction(async (tx) => {
      const channel = await lockChannel(tx, channelId);
      if (channel?.status !== 'active') return null;
      const [delivery] = await tx
        .select()
        .from(notificationDeliveries)
        .where(and(eq(notificationDeliveries.id, id), eq(notificationDeliveries.channelId, channelId)));
      if (!delivery || delivery.status === 'sending') return null;
      if (channel.nextAttemptAt) {
        // Takes the place of the next planned try. Without giving it back, a few clicks would use up the whole day of tries.
        await tx
          .update(notificationChannels)
          .set({ nextAttemptAt: null, failedTries: sql`greatest(${notificationChannels.failedTries} - 1, 0)` })
          .where(eq(notificationChannels.id, channelId));
      }

      if (delivery.status === 'waiting') {
        const [hurried] = await tx.update(notificationDeliveries).set({ dueAt: now }).where(eq(notificationDeliveries.id, id)).returning();
        return hurried;
      }
      const { event, facts, count: things, recipient, audience } = delivery;
      const [again] = await tx
        .insert(notificationDeliveries)
        .values({ channelId, event, facts, count: things, recipient, audience, dueAt: now, createdAt: now })
        .returning();
      await this.makeRoom(tx, [channelId], now);
      return again;
    });
  }

  /** The newest messages, or those before `cursor`. */
  async findPage(
    filter: { channelIds: readonly number[]; show: ChannelDeliveryFilter },
    limit: number,
    cursor: DeliveryCursor | null = null,
  ): Promise<{ rows: NotificationDeliveryRow[]; hasMore: boolean; counts: ChannelDeliveryCounts }> {
    if (filter.channelIds.length === 0) return { rows: [], hasMore: false, counts: { all: 0, problems: 0, waiting: 0 } };
    const ofChannels = inArray(notificationDeliveries.channelId, [...filter.channelIds]);
    const before =
      cursor && sql`(${notificationDeliveries.createdAt}, ${notificationDeliveries.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`;
    const [rows, [counts]] = await Promise.all([
      this.db
        .select()
        .from(notificationDeliveries)
        .where(and(ofChannels, shownBy(filter.show), before ?? undefined))
        .orderBy(desc(notificationDeliveries.createdAt), desc(notificationDeliveries.id))
        .limit(limit + 1),
      this.db
        .select({
          all: count(),
          problems: sql<number>`count(*) filter (where ${shownBy('problems')})`.mapWith(Number),
          waiting: sql<number>`count(*) filter (where ${shownBy('waiting')})`.mapWith(Number),
        })
        .from(notificationDeliveries)
        .where(ofChannels),
    ]);
    return { rows: rows.slice(0, limit), hasMore: rows.length > limit, counts };
  }

  /** The newest message of each channel, for the list. */
  async findLatest(channelIds: readonly number[]): Promise<Map<number, NotificationDeliveryRow>> {
    if (channelIds.length === 0) return new Map();
    // One look into the index for each channel, instead of sorting all they had in a month.
    const latest = this.db
      .select({ id: notificationDeliveries.id })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.channelId, notificationChannels.id))
      // Of an email that went to several addresses, the one that needs somebody.
      .orderBy(desc(notificationDeliveries.createdAt), desc(eq(notificationDeliveries.status, 'failed')), desc(notificationDeliveries.id))
      .limit(1)
      .as('latest');
    const rows = await this.db
      .select()
      .from(notificationDeliveries)
      .where(
        inArray(
          notificationDeliveries.id,
          this.db
            .select({ id: latest.id })
            .from(notificationChannels)
            .crossJoinLateral(latest)
            .where(inArray(notificationChannels.id, [...channelIds])),
        ),
      );
    return new Map(rows.map((row) => [row.channelId, row]));
  }

  /** What waits for each channel, and what failed since the last message that arrived. */
  async countOpen(channelIds: readonly number[]): Promise<Map<number, { waiting: number; undelivered: number }>> {
    if (channelIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        channelId: notificationDeliveries.channelId,
        waiting: sql<number>`count(*) filter (where ${shownBy('waiting')})`.mapWith(Number),
        undelivered:
          sql<number>`count(*) filter (where ${notificationDeliveries.status} = 'failed' and ${notificationDeliveries.finishedAt} > coalesce(${notificationChannels.lastSuccessAt}, '-infinity'))`.mapWith(
            Number,
          ),
      })
      .from(notificationDeliveries)
      .innerJoin(notificationChannels, eq(notificationChannels.id, notificationDeliveries.channelId))
      .where(
        and(inArray(notificationDeliveries.channelId, [...channelIds]), inArray(notificationDeliveries.status, ['waiting', 'sending', 'failed'])),
      )
      .groupBy(notificationDeliveries.channelId);
    return new Map(rows.map(({ channelId, ...counts }) => [channelId, counts]));
  }

  /** What the message a channel keeps trying was last answered. Those that wait behind it know nothing of it. */
  async findFailures(channelIds: readonly number[]): Promise<Map<number, Pick<NotificationDeliveryRow, 'responseStatus' | 'errorCode'>>> {
    if (channelIds.length === 0) return new Map();
    const { channelId, responseStatus, errorCode, status, createdAt, id } = notificationDeliveries;
    const rows = await this.db
      .selectDistinctOn([channelId], { channelId, responseStatus, errorCode })
      .from(notificationDeliveries)
      .where(and(inArray(channelId, [...channelIds]), inArray(status, ['waiting', 'sending']), isNotNull(errorCode)))
      .orderBy(asc(channelId), asc(createdAt), asc(id));
    return new Map(rows.map(({ channelId: of, ...answer }) => [of, answer]));
  }

  /** Deletes messages that were finished before `before`, a batch at a time. Returns how many went. */
  async deleteFinishedBefore(before: Date, batchSize = 1_000): Promise<number> {
    let deleted = 0;
    for (;;) {
      const batch = this.db
        .select({ id: notificationDeliveries.id })
        .from(notificationDeliveries)
        .where(and(isNotNull(notificationDeliveries.finishedAt), lt(notificationDeliveries.finishedAt, before)))
        .limit(batchSize);
      const result = await this.db.delete(notificationDeliveries).where(inArray(notificationDeliveries.id, batch));
      deleted += result.rowCount ?? 0;
      if ((result.rowCount ?? 0) < batchSize) return deleted;
    }
  }

  /** What a channel must not be to get a place, going by those that have one. The caller keeps others from counting meanwhile. */
  private async placesLeft(tx: Tx, limits: ReadonlyMap<ChannelService, number>, now: Date): Promise<SQL | undefined> {
    const { id, userId, service, failingSince, leaseUntil } = notificationChannels;
    const destination = sql<number>`coalesce(${notificationChannels.baseChannelId}, ${id})`;
    const running = await tx.select({ destination, userId, service, failingSince }).from(notificationChannels).where(gt(leaseUntil, now));
    const timesOf = <T>(values: T[]) => values.reduce((times, value) => times.set(value, (times.get(value) ?? 0) + 1), new Map<T, number>());
    const full = [...timesOf(running.map((channel) => channel.destination))].flatMap(([value, times]) =>
      times >= PLACES_PER_DESTINATION ? value : [],
    );
    const readers = running.flatMap((channel) => channel.userId ?? []);
    const ofService = timesOf(running.map((channel) => channel.service));
    const busy = [...limits].flatMap(([value, places]) => ((ofService.get(value) ?? 0) >= places ? value : []));
    return and(
      full.length > 0 ? notInArray(destination, full) : undefined,
      readers.length > 0 ? or(isNull(userId), notInArray(userId, readers)) : undefined,
      busy.length > 0 ? notInArray(service, busy) : undefined,
      running.filter((channel) => channel.failingSince !== null).length >= FAILING_PLACES ? isNull(failingSince) : undefined,
    );
  }

  /** The newest message of each key that is open, or was finished after `since`: older ones hold nothing back. */
  private async newestOfGroup(tx: Tx, targets: readonly EnqueueTarget[], since: Date): Promise<Map<string, NotificationDeliveryRow>> {
    const channelIds = targets.filter(({ groupKey }) => groupKey !== null).map(({ channelId }) => channelId);
    if (channelIds.length === 0) return new Map();
    const groupKeys = [...new Set(targets.flatMap(({ groupKey }) => groupKey ?? []))];
    const recipient = sql`coalesce(${notificationDeliveries.recipient}, '')`;
    const rows = await tx
      .selectDistinctOn([notificationDeliveries.channelId, notificationDeliveries.groupKey, recipient])
      .from(notificationDeliveries)
      .where(
        and(
          inArray(notificationDeliveries.channelId, channelIds),
          inArray(notificationDeliveries.groupKey, groupKeys),
          or(isNull(notificationDeliveries.finishedAt), gt(notificationDeliveries.finishedAt, since)),
        ),
      )
      .orderBy(
        notificationDeliveries.channelId,
        notificationDeliveries.groupKey,
        recipient,
        sql`(${notificationDeliveries.status} = 'waiting') desc`,
        desc(notificationDeliveries.createdAt),
        desc(notificationDeliveries.id),
      );
    return new Map(rows.map((row) => [groupMember(row.channelId, row.groupKey, row.recipient), row]));
  }

  /**
   * A message that was being sent waits again. A later one with its key was made meanwhile, since
   * nothing joins a message on its way; two of them cannot wait, so this one takes it in.
   */
  private async putBack(
    tx: Tx,
    delivery: NotificationDeliveryRow,
    answer: Partial<Pick<NotificationDeliveryRow, 'responseStatus' | 'errorCode' | 'dueAt'>>,
  ): Promise<void> {
    let taken: Partial<Pick<NotificationDeliveryRow, 'facts' | 'count'>> = {};
    if (delivery.groupKey !== null) {
      const [later] = await tx
        .delete(notificationDeliveries)
        .where(
          and(
            eq(notificationDeliveries.channelId, delivery.channelId),
            eq(notificationDeliveries.groupKey, delivery.groupKey),
            eq(notificationDeliveries.status, 'waiting'),
            sql`${notificationDeliveries.recipient} is not distinct from ${delivery.recipient}`,
          ),
        )
        .returning();
      if (later) taken = { facts: joinChannelFacts(delivery.event, delivery.facts, later.facts), count: delivery.count + later.count };
    }
    await tx
      .update(notificationDeliveries)
      .set({ status: 'waiting', ...answer, ...taken })
      .where(eq(notificationDeliveries.id, delivery.id));
  }

  private async isBeingSent(tx: Tx, id: string): Promise<boolean> {
    const [row] = await tx.select({ status: notificationDeliveries.status }).from(notificationDeliveries).where(eq(notificationDeliveries.id, id));
    return row?.status === 'sending';
  }

  private async end(
    tx: Tx,
    ids: string[],
    status: 'delivered' | 'failed' | 'dropped',
    answer: Pick<DeliveryOutcome, 'responseStatus' | 'errorCode'>,
    now: Date,
  ): Promise<void> {
    await tx
      .update(notificationDeliveries)
      .set({ status, responseStatus: answer.responseStatus, errorCode: answer.errorCode, finishedAt: now })
      .where(inArray(notificationDeliveries.id, ids));
  }

  /** Keeps a dead service from filling the table: the oldest messages above the cap are dropped. */
  private async makeRoom(tx: Tx, channelIds: number[], now: Date): Promise<Map<number, number>> {
    const place = tx.$with('place').as(
      tx
        .select({
          id: notificationDeliveries.id,
          newer:
            sql<number>`row_number() over (partition by ${notificationDeliveries.channelId} order by ${notificationDeliveries.createdAt} desc, ${notificationDeliveries.id} desc)`.as(
              'newer',
            ),
        })
        .from(notificationDeliveries)
        .where(and(inArray(notificationDeliveries.channelId, channelIds), eq(notificationDeliveries.status, 'waiting'))),
    );
    const dropped = await tx
      .with(place)
      .update(notificationDeliveries)
      .set({ status: 'dropped', errorCode: 'queue_full', finishedAt: now })
      .where(inArray(notificationDeliveries.id, tx.select({ id: place.id }).from(place).where(gt(place.newer, MAX_WAITING_PER_CHANNEL))))
      .returning({ channelId: notificationDeliveries.channelId });

    const overflow = new Map<number, number>();
    for (const { channelId } of dropped) overflow.set(channelId, (overflow.get(channelId) ?? 0) + 1);
    for (const [channelId, lost] of overflow) {
      await tx
        .update(notificationChannels)
        .set({ skippedCount: sql`${notificationChannels.skippedCount} + ${lost}` })
        .where(eq(notificationChannels.id, channelId));
    }
    return overflow;
  }
}

/** The lock every change to a channel or its queue takes first. */
export async function lockChannel(tx: Tx, id: number, also?: SQL): Promise<NotificationChannelRow | undefined> {
  const [channel] = await tx
    .select()
    .from(notificationChannels)
    .where(and(eq(notificationChannels.id, id), also))
    .for('no key update');
  return channel;
}

const groupMember = (channelId: number, groupKey: string | null, recipient: string | null): string =>
  `${channelId}:${groupKey ?? ''}:${recipient ?? ''}`;

/** When a message goes out that found nothing waiting to join. Never later than a window from now, also when the clock was set back. */
function dueAfter(last: NotificationDeliveryRow | undefined, windowMs: number, now: Date): Date {
  const latest = now.getTime() + windowMs;
  if (last?.status === 'sending') return new Date(latest);
  if (last?.status !== 'delivered' || !last.finishedAt) return now;
  return new Date(Math.min(Math.max(now.getTime(), last.finishedAt.getTime() + windowMs), latest));
}

function openAndDue(now: Date): SQL {
  return sql`((${notificationDeliveries.status} = 'waiting' and ${notificationDeliveries.dueAt} <= ${now}) or ${notificationDeliveries.status} = 'sending')`;
}

function leaseIsFree(now: Date): SQL | undefined {
  return or(isNull(notificationChannels.leaseUntil), lte(notificationChannels.leaseUntil, now));
}

function shownBy(show: ChannelDeliveryFilter): SQL | undefined {
  if (show === 'problems') return inArray(notificationDeliveries.status, [...PROBLEMS]);
  if (show === 'waiting') return inArray(notificationDeliveries.status, ['waiting', 'sending']);
  return undefined;
}
