import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';
import { channelWants, isServiceFault, type ChannelErrorCode } from '@bookorbit/types';

import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import { notificationChannels, type NewNotificationChannelRow, type NotificationChannelRow } from '../../../db/schema';
import { NotificationDeliveryRepository, lockChannel } from './notification-delivery.repository';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The reader a channel belongs to, or null for a shared one. */
export type ChannelOwnerId = number | null;

/** What deciding about an event needs. No secret, so the list can stay in memory. */
const LISTENING = {
  id: notificationChannels.id,
  userId: notificationChannels.userId,
  service: notificationChannels.service,
  events: notificationChannels.events,
  hideDetails: notificationChannels.hideDetails,
  config: notificationChannels.config,
};

export type ListeningChannel = Pick<NotificationChannelRow, keyof typeof LISTENING>;

/** A paused channel that runs again starts with a clean slate. */
const NO_FAILURES = {
  pauseReason: null,
  pausedAt: null,
  failingSince: null,
  nextAttemptAt: null,
  failedTries: 0,
  rejectedInARow: 0,
} as const satisfies Partial<NotificationChannelRow>;

/** Reasons a channel to a browser stopped for that are over once the browser has reported back. */
const ENDED_BY_BROWSER = new Set<ChannelErrorCode | null>(['signed_out', 'secret_unreadable', 'no_https']);

/** Why alerts to a browser stop although nothing is wrong with them. */
type DeviceEnd = Extract<ChannelErrorCode, 'signed_out' | 'gone'>;

/** One browser of a reader, as it reported itself. */
export interface DeviceReport extends Required<Pick<NotificationChannelRow, 'sessionId' | 'endpointHash' | 'config' | 'secretsEnc'>> {
  sessionId: number;
  endpointHash: string;
  /** The channel it had before. */
  channelId: number | null;
  /** For a new channel, when a reader has just turned alerts on. Null for a browser that only reports back. */
  fresh: Pick<NewNotificationChannelRow, 'name' | 'events'> | null;
}

export type ChannelPatch = Partial<
  Pick<
    NotificationChannelRow,
    'name' | 'config' | 'secretsEnc' | 'confirmed' | 'events' | 'hideDetails' | 'locale' | 'openToReaders' | 'readerConfig' | 'bodyTemplate'
  >
> & {
  /** `active` also starts a paused channel, and forgets the failures of the past. One that is not confirmed waits for that first. */
  status?: 'active' | 'off';
};

/** What shows that a place is the reader's, or why it does not. Runs under the lock on their channel. */
export type ChannelProof<Refusal> = (tx: Tx, channel: NotificationChannelRow) => Promise<{ config?: Record<string, unknown> } | { refused: Refusal }>;

/** Nothing is ever sent to a place nobody has confirmed, whatever starts its channel. */
const runningIf = (confirmed: boolean): 'active' | 'unconfirmed' => (confirmed ? 'active' : 'unconfirmed');

@Injectable()
export class NotificationChannelRepository {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly deliveries: NotificationDeliveryRepository,
  ) {}

  async findListening(): Promise<ListeningChannel[]> {
    return this.db
      .select(LISTENING)
      .from(notificationChannels)
      .where(eq(notificationChannels.status, 'active'))
      .orderBy(asc(notificationChannels.id));
  }

  /** The channels of one reader, or the shared ones. */
  async findAll(owner: ChannelOwnerId): Promise<NotificationChannelRow[]> {
    return this.db.select().from(notificationChannels).where(ownedBy(owner)).orderBy(asc(notificationChannels.id));
  }

  async findOne(owner: ChannelOwnerId, id: number): Promise<NotificationChannelRow | undefined> {
    const [row] = await this.db
      .select()
      .from(notificationChannels)
      .where(and(eq(notificationChannels.id, id), ownedBy(owner)))
      .limit(1);
    return row;
  }

  /** What readers can use: shared channels that are open to them. Also one that is switched off, which only stops its own messages. */
  async findOffered(): Promise<NotificationChannelRow[]> {
    return this.db
      .select()
      .from(notificationChannels)
      .where(and(isNull(notificationChannels.userId), eq(notificationChannels.openToReaders, true)))
      .orderBy(asc(notificationChannels.id));
  }

  /** Of these Telegram chats, those a reader has linked through a shared channel of this bot. */
  async findLinkedChats(botId: string, chatIds: readonly string[]): Promise<Set<string>> {
    if (chatIds.length === 0) return new Set();
    const shared = alias(notificationChannels, 'shared');
    const chatId = sql<string>`${notificationChannels.config}->'chat'->>'id'`;
    const rows = await this.db
      .select({ chatId })
      .from(notificationChannels)
      .innerJoin(shared, eq(shared.id, notificationChannels.baseChannelId))
      .where(and(eq(shared.service, 'telegram'), sql`${shared.config}->>'botId' = ${botId}`, inArray(chatId, [...chatIds])));
    return new Set(rows.map((row) => row.chatId));
  }

  /** Refused when there are `max` of them already. Two at once cannot both take the last place. */
  async create(
    owner: ChannelOwnerId,
    values: Omit<NewNotificationChannelRow, 'userId'>,
    max: number,
  ): Promise<NotificationChannelRow | 'limit' | 'shared_unavailable'> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`notification_channels:${owner ?? 'shared'}`}))`);
      const [{ value }] = await tx.select({ value: count() }).from(notificationChannels).where(ownedBy(owner));
      if (value >= max) return 'limit';
      if (values.baseChannelId && !(await this.holdOpen(tx, values.baseChannelId))) return 'shared_unavailable';
      const status = values.status === 'off' ? 'off' : runningIf(values.confirmed ?? true);
      const [row] = await tx
        .insert(notificationChannels)
        .values({ ...values, status, userId: owner })
        .returning();
      return row;
    });
  }

  /**
   * Changes a reader's channel and its queue together. Switching it off, or taking an event away,
   * drops what waits. `updatedAt` moves with every change, so a worker can tell that a channel was
   * changed under it. One that uses a shared channel is only started while that one is open.
   */
  async updateOwn(owner: number, id: number, patch: ChannelPatch, now: Date): Promise<NotificationChannelRow | 'shared_unavailable' | undefined> {
    return this.db.transaction(async (tx) => {
      if (patch.status === 'active' && !(await this.holdBase(tx, owner, id))) return 'shared_unavailable';
      const before = await lockChannel(tx, id, ownedBy(owner));
      return before && this.change(tx, before, patch, now);
    });
  }

  /**
   * A reader shows that the place of their channel is theirs, and it starts, unless they switched it
   * off. One that waits for its shared channel starts with that.
   */
  async confirmOwn<Refusal>(
    owner: number,
    id: number,
    prove: ChannelProof<Refusal>,
    now: Date,
  ): Promise<NotificationChannelRow | { refused: Refusal } | undefined> {
    return this.db.transaction(async (tx) => {
      const canRun = await this.holdBase(tx, owner, id);
      const before = await lockChannel(tx, id, ownedBy(owner));
      if (!before) return undefined;
      const proof = await prove(tx, before);
      if ('refused' in proof) return proof;
      return this.change(tx, before, { ...proof, confirmed: true, status: canRun && before.status !== 'off' ? 'active' : undefined }, now);
    });
  }

  /**
   * The same for a shared channel, and with it those of readers that use it. Closed to readers, theirs
   * are paused, and `paused` names them. Opened again, started again itself, or sending to
   * somewhere new, those that had stopped for its sake run again.
   */
  async updateShared(
    id: number,
    patch: ChannelPatch,
    now: Date,
    { movedOn = false }: { movedOn?: boolean } = {},
  ): Promise<{ row: NotificationChannelRow; paused: NotificationChannelRow[] } | undefined> {
    return this.db.transaction(async (tx) => {
      const [before, users] = await this.lockWithUsers(tx, id, 'no key update');
      if (!before) return undefined;
      const row = await this.change(tx, before, patch, now);
      if (before.openToReaders && !row.openToReaders) return { row, paused: await this.stopUsers(tx, users, {}, now) };
      if (patch.status === 'active' || movedOn) await this.startUsers(tx, row, users, now);
      else if (row.openToReaders && !before.openToReaders) {
        await this.start(
          tx,
          users.filter((user) => user.pauseReason === 'base_unavailable'),
          now,
        );
      }
      return { row, paused: [] };
    });
  }

  /** Deletes a shared channel. The ones of readers that used it are paused, and returned. */
  async deleteShared(id: number, now: Date): Promise<{ paused: NotificationChannelRow[] } | undefined> {
    return this.db.transaction(async (tx) => {
      const [before, users] = await this.lockWithUsers(tx, id, 'update');
      if (!before) return undefined;
      const paused = await this.stopUsers(tx, users, { baseChannelId: null }, now);
      await tx.delete(notificationChannels).where(eq(notificationChannels.id, id));
      return { paused };
    });
  }

  /**
   * The service is known to answer: a paused channel runs again, and one that waits for its next
   * try need not wait. True when it was paused.
   */
  async restartOwn(owner: number, id: number, now: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await this.holdBase(tx, owner, id))) return false;
      return this.runAgain(tx, await lockChannel(tx, id, ownedBy(owner)), now);
    });
  }

  /** The same for a shared channel, and for those of readers that use it. */
  async restartShared(id: number, now: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [shared, users] = await this.lockWithUsers(tx, id, 'no key update');
      if (shared) await this.startUsers(tx, shared, users, now);
      return this.runAgain(tx, shared, now);
    });
  }

  /** Its messages go with it. A shared channel has users, and goes with `deleteShared`. */
  async deleteOwn(owner: number, id: number): Promise<boolean> {
    const result = await this.db.delete(notificationChannels).where(and(eq(notificationChannels.id, id), ownedBy(owner)));
    return (result.rowCount ?? 0) > 0;
  }

  /** The push service has ended this address, and the browser gets another one when it is back. False when it has reported that already. */
  async letGoOfAddress({ id, userId, endpointHash }: NotificationChannelRow, now: Date): Promise<boolean> {
    if (userId === null || endpointHash === null) return false;
    return this.db.transaction(async (tx) => {
      const channel = await lockChannel(tx, id, and(ownedBy(userId), eq(notificationChannels.endpointHash, endpointHash)));
      if (!channel) return false;
      await this.letGo(tx, [channel], 'gone', now);
      return true;
    });
  }

  /** Browsers that have stopped before `before`, and where nobody came back to them. Returns how many went. */
  async deleteLeftDevices(before: Date): Promise<number> {
    const { status, pauseReason, pausedAt, secretsEnc, updatedAt } = notificationChannels;
    const stopped = and(eq(status, 'paused'), inArray(pauseReason, ['signed_out', 'gone']), lt(pausedAt, before));
    // Switched off by its reader, and then the browser went.
    const off = and(eq(status, 'off'), isNull(secretsEnc), lt(updatedAt, before));
    const result = await this.db.delete(notificationChannels).where(and(isDevice, or(stopped, off)));
    return result.rowCount ?? 0;
  }

  /** The channels of a reader for this browser: by the address, the sign-in, or the number it kept. */
  async findDevice(
    owner: number,
    { channelId, endpointHash, sessionId }: Pick<DeviceReport, 'channelId' | 'endpointHash' | 'sessionId'>,
  ): Promise<NotificationChannelRow[]> {
    return this.db
      .select()
      .from(notificationChannels)
      .where(and(ownedBy(owner), isDevice, isThisBrowser({ channelId, endpointHash, sessionId })))
      .orderBy(asc(notificationChannels.id));
  }

  /**
   * Binds a browser to one channel of the reader who is signed in there. Whatever else went to the
   * same browser stops in the same moment: a second channel of theirs is deleted, and one of
   * another account waits until that signs in there again.
   */
  async saveDevice(owner: number, report: DeviceReport, now: Date, max: number): Promise<NotificationChannelRow | 'limit' | undefined> {
    const { sessionId, endpointHash, config, secretsEnc, fresh } = report;
    return this.db.transaction(async (tx) => {
      // Two reports of one browser, or of two accounts in it, must not both find that it has no channel yet.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`notification_channels:device:${endpointHash}`}))`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`notification_channels:${owner}`}))`);
      const found = await tx
        .select()
        .from(notificationChannels)
        .where(and(isDevice, or(eq(notificationChannels.endpointHash, endpointHash), and(ownedBy(owner), isThisBrowser(report)))))
        .orderBy(asc(notificationChannels.id))
        .for('update');
      const own = found.filter((channel) => channel.userId === owner);
      const before =
        own.find((channel) => channel.id === report.channelId) ??
        own.find((channel) => channel.endpointHash === endpointHash) ??
        own.find((channel) => channel.sessionId === sessionId);
      if (!before && !fresh) return undefined;

      const others = found.filter((channel) => channel !== before);
      await this.letGo(
        tx,
        others.filter((channel) => channel.userId !== owner),
        'signed_out',
        now,
      );
      const doubles = others.filter((channel) => channel.userId === owner).map(({ id }) => id);
      if (doubles.length > 0) await tx.delete(notificationChannels).where(inArray(notificationChannels.id, doubles));

      const place = { sessionId, endpointHash, config, secretsEnc };
      if (!before) {
        const [{ value }] = await tx.select({ value: count() }).from(notificationChannels).where(ownedBy(owner));
        if (value >= max) return 'limit';
        const [row] = await tx
          .insert(notificationChannels)
          .values({ ...fresh!, ...place, service: 'web_push', userId: owner })
          .returning();
        return row;
      }
      // One its reader switched off stays off, until they turn alerts on again in this browser.
      const starts =
        fresh !== null ||
        (before.status !== 'off' &&
          (before.endpointHash !== endpointHash || (before.status === 'paused' && ENDED_BY_BROWSER.has(before.pauseReason))));
      const [row] = await tx
        .update(notificationChannels)
        .set({ ...place, ...(starts ? { ...NO_FAILURES, status: 'active' } : {}), updatedAt: laterThan(before.updatedAt, now) })
        .where(eq(notificationChannels.id, before.id))
        .returning();
      return row;
    });
  }

  /** A browser has given this address up. A channel of `owner` goes with it; one of another account waits until that is back. */
  async forgetDevice(owner: number, endpointHash: string, now: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [channel] = await tx
        .select()
        .from(notificationChannels)
        .where(and(isDevice, eq(notificationChannels.endpointHash, endpointHash)))
        .for('update');
      if (!channel) return false;
      if (channel.userId === owner) await tx.delete(notificationChannels).where(eq(notificationChannels.id, channel.id));
      else await this.letGo(tx, [channel], 'signed_out', now);
      return true;
    });
  }

  /** Pauses channels whose sign-in was found to be over, unless they belong to another one by now. */
  async pauseSignedOut(channels: readonly NotificationChannelRow[], now: Date): Promise<void> {
    if (channels.length === 0) return;
    await this.db.transaction(async (tx) => {
      const ids = channels.map(({ id }) => id);
      const locked = await tx
        .select()
        .from(notificationChannels)
        .where(and(inArray(notificationChannels.id, ids), eq(notificationChannels.status, 'active')))
        .orderBy(asc(notificationChannels.id))
        .for('no key update');
      const sessions = new Map(channels.map(({ id, sessionId }) => [id, sessionId]));
      // The session may have been deleted since, but another one means that somebody signed in.
      const over = locked.filter(({ id, sessionId }) => sessionId === null || sessionId === sessions.get(id));
      await this.pauseDevices(
        tx,
        over.map(({ id }) => id),
        'signed_out',
        now,
      );
    });
  }

  /** The browser belongs to somebody else now, or takes nothing at its address any more. Nothing of where it was is kept, and all its reader has set is. */
  private async letGo(tx: Tx, channels: readonly NotificationChannelRow[], reason: DeviceEnd, now: Date): Promise<void> {
    if (channels.length === 0) return;
    // The hash of an address that was ended is kept, to tell the browser if it comes back with that one.
    const place = { sessionId: null, secretsEnc: null, ...(reason === 'gone' ? {} : { endpointHash: null }) };
    await tx
      .update(notificationChannels)
      .set({ ...place, updatedAt: laterThanStored(now) })
      .where(
        inArray(
          notificationChannels.id,
          channels.map(({ id }) => id),
        ),
      );
    await this.pauseDevices(
      tx,
      channels.filter(({ status }) => status !== 'off').map(({ id }) => id),
      reason,
      now,
    );
  }

  /** Nothing went wrong, so what waits is left out, and not failed. */
  private async pauseDevices(tx: Tx, ids: readonly number[], reason: DeviceEnd, now: Date): Promise<void> {
    if (ids.length === 0) return;
    await tx
      .update(notificationChannels)
      .set({ ...NO_FAILURES, status: 'paused', pauseReason: reason, pausedAt: now, updatedAt: laterThanStored(now) })
      .where(inArray(notificationChannels.id, [...ids]));
    await this.deliveries.endWaiting(tx, ids, 'dropped', reason, now);
  }

  private async change(tx: Tx, before: NotificationChannelRow, { status, ...patch }: ChannelPatch, now: Date): Promise<NotificationChannelRow> {
    const next = status === 'active' || (!status && before.status === 'active') ? runningIf(patch.confirmed ?? before.confirmed) : status;
    const [row] = await tx
      .update(notificationChannels)
      .set({
        ...patch,
        ...(status ? NO_FAILURES : {}),
        ...(next ? { status: next } : {}),
        updatedAt: laterThan(before.updatedAt, now),
      })
      .where(eq(notificationChannels.id, before.id))
      .returning();
    if (row.status !== 'active') await this.deliveries.endWaiting(tx, [row.id], 'dropped', 'switched_off', now);
    else if (patch.events) await this.deliveries.dropUnwanted(tx, row.id, (event, facts) => channelWants(row.events, event, facts), now);
    return row;
  }

  /**
   * In the order of the ids, as an event locks the same channels; any other order, and the two could
   * wait for each other. The shared one is older than all that use it, so it comes first, and in a
   * statement of its own: whoever was just making a channel that uses it is waited for, and theirs is seen.
   */
  private async lockWithUsers(
    tx: Tx,
    id: number,
    strength: 'update' | 'no key update',
  ): Promise<[NotificationChannelRow | undefined, NotificationChannelRow[]]> {
    const [shared] = await tx
      .select()
      .from(notificationChannels)
      .where(and(eq(notificationChannels.id, id), ownedBy(null)))
      .for(strength);
    if (!shared) return [undefined, []];
    const users = await tx
      .select()
      .from(notificationChannels)
      .where(eq(notificationChannels.baseChannelId, id))
      .orderBy(asc(notificationChannels.id))
      .for('no key update');
    return [shared, users];
  }

  /** Pauses them, and returns those that were running. One its reader switched off stays off. */
  private async stopUsers(
    tx: Tx,
    users: readonly NotificationChannelRow[],
    also: { baseChannelId?: null },
    now: Date,
  ): Promise<NotificationChannelRow[]> {
    const ids = users.map((user) => user.id);
    if (ids.length === 0) return [];
    if (also.baseChannelId === null) await tx.update(notificationChannels).set(also).where(inArray(notificationChannels.id, ids));
    const stopped = users.filter((user) => user.status !== 'off');
    if (stopped.length === 0) return [];
    const stoppedIds = stopped.map((user) => user.id);
    await tx
      .update(notificationChannels)
      .set({ ...NO_FAILURES, status: 'paused', pauseReason: 'base_unavailable', pausedAt: now, updatedAt: laterThanStored(now) })
      .where(inArray(notificationChannels.id, stoppedIds));
    await this.deliveries.endWaiting(tx, stoppedIds, 'failed', 'base_unavailable', now);
    return stopped.filter((user) => user.status === 'active');
  }

  private async runAgain(tx: Tx, channel: NotificationChannelRow | undefined, now: Date): Promise<boolean> {
    if (!channel) return false;
    const waits = channel.status === 'active' && (channel.failingSince !== null || channel.nextAttemptAt !== null);
    if (channel.status === 'paused' || waits) await this.start(tx, [channel], now);
    return channel.status === 'paused';
  }

  /** The shared service is on again, and with it those that failed or stopped because of it. What is wrong with a reader's own part still is. */
  private async startUsers(tx: Tx, shared: NotificationChannelRow, users: readonly NotificationChannelRow[], now: Date): Promise<void> {
    if (!shared.openToReaders) return;
    const stoppedByService = (user: NotificationChannelRow) =>
      user.status === 'paused' ? isServiceFault(user.pauseReason) : user.status === 'active' && user.failingSince !== null;
    await this.start(tx, users.filter(stoppedByService), now);
  }

  private async start(tx: Tx, channels: readonly NotificationChannelRow[], now: Date): Promise<void> {
    if (channels.length === 0) return;
    const ids = channels.map((channel) => channel.id);
    await tx
      .update(notificationChannels)
      .set({
        ...NO_FAILURES,
        status: sql`case when ${notificationChannels.confirmed} then 'active' else 'unconfirmed' end`,
        updatedAt: laterThanStored(now),
      })
      .where(inArray(notificationChannels.id, ids));
  }

  /** False when a reader's channel uses a shared one that is closed or gone. Comes before the lock on their own, which is the younger. */
  private async holdBase(tx: Tx, owner: number, id: number): Promise<boolean> {
    const [own] = await tx
      .select({ usesShared: notificationChannels.usesShared, baseChannelId: notificationChannels.baseChannelId })
      .from(notificationChannels)
      .where(and(eq(notificationChannels.id, id), ownedBy(owner)));
    return !own?.usesShared || this.holdOpen(tx, own.baseChannelId);
  }

  /** Whether a shared channel is open to readers. It then stays open until this transaction is over. */
  private async holdOpen(tx: Tx, id: number | null): Promise<boolean> {
    if (id === null) return false;
    const [open] = await tx
      .select({ id: notificationChannels.id })
      .from(notificationChannels)
      .where(and(eq(notificationChannels.id, id), isNull(notificationChannels.userId), eq(notificationChannels.openToReaders, true)))
      .for('share');
    return open !== undefined;
  }
}

/** Every look at a channel says whose it is. */
const ownedBy = (owner: ChannelOwnerId): SQL => (owner === null ? isNull(notificationChannels.userId) : eq(notificationChannels.userId, owner));

const isDevice = eq(notificationChannels.service, 'web_push');

const isThisBrowser = ({ channelId, endpointHash, sessionId }: Pick<DeviceReport, 'channelId' | 'endpointHash' | 'sessionId'>) =>
  or(
    eq(notificationChannels.endpointHash, endpointHash),
    eq(notificationChannels.sessionId, sessionId),
    channelId === null ? undefined : eq(notificationChannels.id, channelId),
  );

/** Two changes within a millisecond still count as two. */
const laterThan = (previous: Date, now: Date): Date => new Date(Math.max(now.getTime(), previous.getTime() + 1));
const laterThanStored = (now: Date): SQL => sql`greatest(${now}::timestamptz, ${notificationChannels.updatedAt} + interval '1 millisecond')`;
