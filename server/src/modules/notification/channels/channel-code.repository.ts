import { timingSafeEqual } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, max, min, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';

import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import { notificationChannelCodes, notificationChannels, type NotificationChannelCodeRow } from '../../../db/schema';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const DAY_MS = 24 * 60 * 60_000;

/** One whose mail failed ends the moment it was made, so nothing more has to be kept about it. */
const WAS_SENT = gt(notificationChannelCodes.expiresAt, notificationChannelCodes.createdAt);

export interface NewChannelCode extends Pick<NotificationChannelCodeRow, 'userId' | 'kind' | 'codeHash' | 'expiresAt'> {
  channelId: number;
}

/** Why a code that somebody typed does not count. `left` says how many tries it still has. */
export type CodeRefusal = { left: number } | 'expired';

@Injectable()
export class ChannelCodeRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Refused when the reader had `perDay` of them within a day, for whichever channel, or asked for
   * `askedPerDay` with those that were never sent. Two at once cannot both be the last.
   */
  async create(
    code: NewChannelCode,
    { perDay, askedPerDay = perDay }: { perDay: number; askedPerDay?: number },
    now: Date,
  ): Promise<{ id: number; left: number } | { limit: number; nextAt: Date }> {
    const { userId, kind } = code;
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`notification_channel_codes:${userId}`}))`);
      const [{ sent, firstSent, asked, firstAsked }] = await tx
        .select({
          sent: sql<number>`count(*) filter (where ${WAS_SENT})`.mapWith(Number),
          firstSent: sql<Date | null>`min(${notificationChannelCodes.createdAt}) filter (where ${WAS_SENT})`.mapWith(
            notificationChannelCodes.createdAt,
          ),
          asked: count(),
          firstAsked: min(notificationChannelCodes.createdAt),
        })
        .from(notificationChannelCodes)
        .where(
          and(
            eq(notificationChannelCodes.userId, userId),
            eq(notificationChannelCodes.kind, kind),
            gt(notificationChannelCodes.createdAt, new Date(now.getTime() - DAY_MS)),
          ),
        );
      if (asked >= askedPerDay) return { limit: askedPerDay, nextAt: new Date((firstAsked ?? now).getTime() + DAY_MS) };
      if (sent >= perDay) return { limit: perDay, nextAt: new Date((firstSent ?? now).getTime() + DAY_MS) };
      const [{ id }] = await tx
        .insert(notificationChannelCodes)
        .values({ ...code, createdAt: now })
        .returning({ id: notificationChannelCodes.id });
      return { id, left: Math.min(perDay - sent, askedPerDay - asked) - 1 };
    });
  }

  /** For a code that surely reached nobody: from now on it opens nothing, and only counts as one that was asked for. */
  async markUnsent(id: number): Promise<void> {
    await this.db
      .update(notificationChannelCodes)
      .set({ expiresAt: sql`${notificationChannelCodes.createdAt}` })
      .where(eq(notificationChannelCodes.id, id));
  }

  /** Tries a typed code against the newest one a channel was sent. Every try counts, also when several come at once. The caller holds the lock on the channel. */
  async spend(
    tx: Tx,
    { userId, channelId, codeHash, maxTries }: { userId: number; channelId: number; codeHash: string; maxTries: number },
    now: Date,
  ): Promise<{ refused: CodeRefusal } | Record<string, never>> {
    const [newest] = await tx
      .select()
      .from(notificationChannelCodes)
      .where(
        and(
          eq(notificationChannelCodes.channelId, channelId),
          eq(notificationChannelCodes.userId, userId),
          eq(notificationChannelCodes.kind, 'email'),
          WAS_SENT,
        ),
      )
      .orderBy(desc(notificationChannelCodes.id))
      .limit(1);
    if (!newest || newest.usedAt || newest.expiresAt <= now || newest.tries >= maxTries) return { refused: 'expired' };
    const isRight = timingSafeEqual(Buffer.from(newest.codeHash), Buffer.from(codeHash));
    const tries = newest.tries + 1;
    await tx
      .update(notificationChannelCodes)
      .set({ tries, ...(isRight ? { usedAt: now } : {}) })
      .where(eq(notificationChannelCodes.id, newest.id));
    if (isRight) return {};
    return { refused: tries >= maxTries ? 'expired' : { left: maxTries - tries } };
  }

  /** Of these codes, those that are open for a channel behind one Telegram bot. */
  async findOpenLinks(
    codeHashes: readonly string[],
    botId: string,
    now: Date,
  ): Promise<{ id: number; codeHash: string; userId: number; channelId: number }[]> {
    if (codeHashes.length === 0) return [];
    const shared = alias(notificationChannels, 'shared');
    return this.db
      .select({
        id: notificationChannelCodes.id,
        codeHash: notificationChannelCodes.codeHash,
        userId: notificationChannelCodes.userId,
        channelId: notificationChannels.id,
      })
      .from(notificationChannelCodes)
      .innerJoin(
        notificationChannels,
        and(eq(notificationChannels.id, notificationChannelCodes.channelId), eq(notificationChannels.userId, notificationChannelCodes.userId)),
      )
      .innerJoin(shared, eq(shared.id, notificationChannels.baseChannelId))
      .where(
        and(
          eq(shared.service, 'telegram'),
          sql`${shared.config}->>'botId' = ${botId}`,
          inArray(notificationChannelCodes.codeHash, [...codeHashes]),
          eq(notificationChannelCodes.kind, 'telegram'),
          isNull(notificationChannelCodes.usedAt),
          gt(notificationChannelCodes.expiresAt, now),
        ),
      )
      .orderBy(asc(notificationChannelCodes.id));
  }

  /**
   * Uses up a link, and with it the others that are still open for its channel: whoever opened one of
   * those later would take the channel over. False when it was used a moment ago.
   */
  async useLink(tx: Tx, id: number, channelId: number, now: Date): Promise<boolean> {
    const used = await tx
      .update(notificationChannelCodes)
      .set({ usedAt: now })
      .where(
        and(
          eq(notificationChannelCodes.channelId, channelId),
          eq(notificationChannelCodes.kind, 'telegram'),
          isNull(notificationChannelCodes.usedAt),
        ),
      )
      .returning({ id: notificationChannelCodes.id });
    return used.some((link) => link.id === id);
  }

  /** Whether a link of this channel was used since the last one was made. */
  async wasLinked(userId: number, channelId: number): Promise<boolean> {
    const [last] = await this.db
      .select({ used: max(notificationChannelCodes.usedAt), made: max(notificationChannelCodes.createdAt) })
      .from(notificationChannelCodes)
      .where(
        and(
          eq(notificationChannelCodes.channelId, channelId),
          eq(notificationChannelCodes.userId, userId),
          eq(notificationChannelCodes.kind, 'telegram'),
        ),
      );
    return last.used !== null && last.made !== null && last.used >= last.made;
  }

  /** They count for a day only. */
  async deleteBefore(before: Date): Promise<number> {
    const result = await this.db.delete(notificationChannelCodes).where(lt(notificationChannelCodes.createdAt, before));
    return result.rowCount ?? 0;
  }
}
