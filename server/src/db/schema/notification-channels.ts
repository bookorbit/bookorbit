import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type {
  ChannelDeliveryStatus,
  ChannelErrorCode,
  ChannelEvent,
  ChannelEvents,
  ChannelFacts,
  ChannelReaderConfig,
  ChannelService,
  ChannelStatus,
  Locale,
  Permission,
} from '@bookorbit/types';

import { authSessions, users } from './auth';

/**
 * Where BookOrbit sends what happens to a service outside it. Without a `user_id` a channel is
 * shared: it belongs to the server and admins set it up. With one it is that reader's own.
 *
 * `config` holds what may be shown again. Everything else about the service is in `secrets_enc`,
 * one encrypted JSON object, and never leaves the server.
 */
export const notificationChannels = pgTable(
  'notification_channels',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
    service: varchar('service', { length: 20 }).$type<ChannelService>().notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    secretsEnc: text('secrets_enc'),

    /** The shared channel a personal one sends through. */
    baseChannelId: integer('base_channel_id').references((): AnyPgColumn => notificationChannels.id, { onDelete: 'set null' }),
    /** Stays true when the shared channel is gone, so the row is never taken for one with an address of its own. */
    usesShared: boolean('uses_shared').notNull().default(false),
    openToReaders: boolean('open_to_readers').notNull().default(false),
    readerConfig: jsonb('reader_config').$type<ChannelReaderConfig>().notNull().default({}),

    events: jsonb('events').$type<ChannelEvents>().notNull(),
    hideDetails: boolean('hide_details').notNull().default(false),
    /** The language of a shared channel. A personal one uses its reader's, and has none here. */
    locale: varchar('locale', { length: 16 }).$type<Locale>(),
    bodyTemplate: text('body_template'),

    status: varchar('status', { length: 12 }).$type<ChannelStatus>().notNull().default('active'),
    /** Whether its reader has shown that the address or chat is theirs. Until then it never runs, whatever else happens to it. */
    confirmed: boolean('confirmed').notNull().default(true),
    pauseReason: varchar('pause_reason', { length: 40 }).$type<ChannelErrorCode>(),
    pausedAt: timestamp('paused_at', { withTimezone: true }),

    /** The back-off belongs to the channel: while its service is down, all of its messages wait together. */
    failingSince: timestamp('failing_since', { withTimezone: true }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    failedTries: integer('failed_tries').notNull().default(0),
    rejectedInARow: integer('rejected_in_a_row').notNull().default(0),
    /** One worker sends for a channel at a time. A lease that ran out belongs to a worker that died. */
    leaseOwner: varchar('lease_owner', { length: 64 }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),

    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
    skippedCount: integer('skipped_count').notNull().default(0),

    /** Web Push: the sign-in it belongs to, and the browser it reaches. */
    sessionId: integer('session_id').references(() => authSessions.id, { onDelete: 'set null' }),
    endpointHash: varchar('endpoint_hash', { length: 64 }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('notification_channels_user_id_idx').on(t.userId),
    // Both set-null cascades walk these.
    index('notification_channels_base_channel_id_idx')
      .on(t.baseChannelId)
      .where(sql`${t.baseChannelId} is not null`),
    index('notification_channels_session_id_idx')
      .on(t.sessionId)
      .where(sql`${t.sessionId} is not null`),
    uniqueIndex('notification_channels_endpoint_hash_uidx').on(t.endpointHash),
    check(
      'notification_channels_service_chk',
      sql`${t.service} in ('webhook', 'ntfy', 'discord', 'pushover', 'apprise', 'telegram', 'email', 'web_push')`,
    ),
    check('notification_channels_status_chk', sql`${t.status} in ('active', 'off', 'paused', 'unconfirmed')`),
    check(
      'notification_channels_confirmed_chk',
      sql`case ${t.status} when 'active' then ${t.confirmed} when 'unconfirmed' then not ${t.confirmed} else true end`,
    ),
    check('notification_channels_web_push_personal_chk', sql`${t.service} <> 'web_push' or ${t.userId} is not null`),
    check('notification_channels_uses_shared_personal_chk', sql`not ${t.usesShared} or ${t.userId} is not null`),
    check('notification_channels_open_to_readers_shared_chk', sql`not ${t.openToReaders} or ${t.userId} is null`),
    check('notification_channels_counts_nonnegative_chk', sql`${t.failedTries} >= 0 and ${t.rejectedInARow} >= 0 and ${t.skippedCount} >= 0`),
  ],
);

/** What everybody an event was for had in common. */
export type DeliveryAudience = { libraryId: number } | { permission: Permission };

/**
 * One message to one channel: the queue while it waits, the log afterwards. It holds what happened,
 * never finished text, so the log reads in the language of whoever opens it.
 */
export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    /** Also the `webhook-id`, the same on every try. */
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: integer('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
    event: varchar('event', { length: 60 }).$type<ChannelEvent>().notNull(),
    /** The first five things the message stands for. */
    facts: jsonb('facts').$type<ChannelFacts[]>().notNull(),
    count: integer('count').notNull().default(1),
    /** Messages with the same key join while they wait. Null for one that always goes out by itself. */
    groupKey: varchar('group_key', { length: 160 }),
    /** Email: one row per address, so a failure at one never mails the others again. */
    recipient: varchar('recipient', { length: 320 }),
    /** Personal channels only: what the reader must still have when the message goes out. Null when it was for them by name. */
    audience: jsonb('audience').$type<DeliveryAudience>(),
    status: varchar('status', { length: 12 }).$type<ChannelDeliveryStatus>().notNull().default('waiting'),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    tries: integer('tries').notNull().default(0),
    responseStatus: integer('response_status'),
    errorCode: varchar('error_code', { length: 40 }).$type<ChannelErrorCode>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    // The queue: what a worker looks for, also after another one died in the middle of a message.
    index('notification_deliveries_open_idx')
      .on(t.channelId, t.dueAt)
      .where(sql`${t.status} in ('waiting', 'sending')`),
    // Nulls first, as a query with `desc()` asks for them. Otherwise it sorts although the index is in order.
    index('notification_deliveries_problems_idx')
      .on(t.channelId, t.createdAt.desc().nullsFirst())
      .where(sql`${t.status} in ('failed', 'dropped')`),
    index('notification_deliveries_channel_created_idx').on(t.channelId, t.createdAt.desc().nullsFirst()),
    index('notification_deliveries_created_idx').on(t.createdAt.desc().nullsFirst()),
    // What an event may join, or has to wait for: the open messages of its key, and those finished a moment ago.
    index('notification_deliveries_group_idx').on(t.channelId, t.groupKey, t.finishedAt),
    index('notification_deliveries_finished_idx')
      .on(t.finishedAt)
      .where(sql`${t.finishedAt} is not null`),
    uniqueIndex('notification_deliveries_waiting_group_uidx')
      .on(t.channelId, t.groupKey, sql`coalesce(${t.recipient}, '')`)
      .where(sql`${t.status} = 'waiting' and ${t.groupKey} is not null`),
    check('notification_deliveries_status_chk', sql`${t.status} in ('waiting', 'sending', 'delivered', 'failed', 'dropped')`),
    check('notification_deliveries_counts_chk', sql`${t.count} >= 1 and ${t.tries} >= 0`),
  ],
);

/**
 * One-time codes: the one mailed to confirm an address, and the one a Telegram link carries.
 * Deleting the channel leaves them, or it would reset how many a reader may ask for in a day.
 */
export const notificationChannelCodes = pgTable(
  'notification_channel_codes',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    channelId: integer('channel_id').references(() => notificationChannels.id, { onDelete: 'set null' }),
    kind: varchar('kind', { length: 20 }).$type<'email' | 'telegram'>().notNull(),
    codeHash: varchar('code_hash', { length: 64 }).notNull(),
    tries: integer('tries').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('notification_channel_codes_user_kind_created_idx').on(t.userId, t.kind, t.createdAt.desc().nullsFirst()),
    index('notification_channel_codes_channel_id_idx').on(t.channelId),
    index('notification_channel_codes_created_idx').on(t.createdAt),
    check('notification_channel_codes_kind_chk', sql`${t.kind} in ('email', 'telegram')`),
    check('notification_channel_codes_tries_chk', sql`${t.tries} >= 0`),
  ],
);

export type NotificationChannelRow = typeof notificationChannels.$inferSelect;
export type NewNotificationChannelRow = typeof notificationChannels.$inferInsert;
export type NotificationDeliveryRow = typeof notificationDeliveries.$inferSelect;
export type NewNotificationDeliveryRow = typeof notificationDeliveries.$inferInsert;
export type NotificationChannelCodeRow = typeof notificationChannelCodes.$inferSelect;
export type NewNotificationChannelCodeRow = typeof notificationChannelCodes.$inferInsert;
