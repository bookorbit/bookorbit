import { Injectable, Logger } from '@nestjs/common';
import { NOTIFICATION_TYPE_META, NotificationType, Permission, isNotificationAllowed, resolveNotificationLevel } from '@bookorbit/types';
import type { ChannelFacts, ChannelOnlyEvent, NotificationItem, NotificationPreferences } from '@bookorbit/types';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';

import { ChannelDispatcher } from './channels/channel-dispatcher.service';
import { NotificationGateway } from './notification.gateway';
import { NotificationRepository, type NotificationClearFilter } from './notification.repository';
import type { NewNotification } from '../../db/schema';

export type NotificationScope =
  | { kind: 'library'; libraryId: number }
  | { kind: 'user'; userId: number }
  | { kind: 'users'; userIds: number[] }
  | { kind: 'permission'; permission: Permission }
  | { kind: 'all' };

/** Notifications are a transient feed, not an audit trail; the audit log is the durable record. */
const NOTIFICATION_RETENTION_DAYS = 30;

const COALESCED_NOTIFICATION_TYPES: ReadonlySet<NotificationType> = new Set([
  NotificationType.ScanCompleted,
  NotificationType.ScanFailed,
  NotificationType.BooksUnavailable,
  NotificationType.BooksRestored,
  NotificationType.EmailSent,
  NotificationType.EmailFailed,
  NotificationType.FileWriteBackCompleted,
  NotificationType.FileWriteBackFailed,
  NotificationType.FileRenameCompleted,
  NotificationType.FileRenameFailed,
]);

export interface NotifyPayload {
  type: NotificationType;
  title: string;
  message?: string;
  actionUrl?: string;
  /** A link of their own for single people, who otherwise get `actionUrl`. */
  actionUrlFor?: ReadonlyMap<number, string>;
  /** The link for a shared channel, which nobody in particular reads. Falls back to `actionUrl`. */
  sharedActionUrl?: string;
  /** Whose own doing this is. The bell still tells them; their personal channels stay quiet. */
  causedByUserId?: number;
  meta?: Record<string, unknown>;
  /** What a notification channel may say about it. Never stored with the bell's row, and never returned by its API. */
  facts?: ChannelFacts;
  scope: NotificationScope;
}

export type ChannelOnlyPayload = Pick<NotifyPayload, 'facts' | 'scope' | 'actionUrl' | 'causedByUserId'>;

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly repo: NotificationRepository,
    private readonly gateway: NotificationGateway,
    private readonly channels: ChannelDispatcher,
  ) {}

  /** For what the bell never shows: nobody gets a notification, and nothing is counted as unread. */
  tellChannels(event: ChannelOnlyEvent, payload: ChannelOnlyPayload): void {
    this.channels.dispatch({ ...payload, event });
  }

  async notify(payload: NotifyPayload): Promise<void> {
    const event = 'notification.notify';
    const scopeLabel = this.formatScope(payload.scope);
    this.logger.log(`[${event}] [start] type=${payload.type} ${scopeLabel} - notification dispatch started`);
    const startedAt = Date.now();
    // Before anything is said about the bell: a channel hears of an event also when the bell is off.
    this.channels.dispatch({ ...payload, event: payload.type });

    try {
      const targetUserIds = await this.resolveUserIds(payload.scope);
      if (targetUserIds.length === 0) {
        this.logger.log(
          `[${event}] [end] type=${payload.type} targetUsers=0 eligible=0 durationMs=${Date.now() - startedAt} - notification dispatch completed`,
        );
        return;
      }

      const settingsMap = await this.repo.findUserSettings(targetUserIds);
      const eligibleUserIds = targetUserIds.filter((uid) => this.isEnabled(settingsMap.get(uid), payload.type));

      if (eligibleUserIds.length === 0) {
        this.logger.log(
          `[${event}] [end] type=${payload.type} targetUsers=${targetUserIds.length} eligible=0 durationMs=${Date.now() - startedAt} - notification dispatch completed`,
        );
        return;
      }

      const groupKey = this.buildGroupKey(payload);
      const rows: NewNotification[] = eligibleUserIds.map((userId) => ({
        userId,
        type: payload.type,
        title: payload.title,
        message: payload.message ?? null,
        actionUrl: payload.actionUrlFor?.get(userId) ?? payload.actionUrl ?? null,
        meta: payload.meta ?? null,
        groupKey,
      }));
      const persisted = await this.repo.insertOrCollapse(rows);
      let insertedCount = 0;
      let collapsedCount = 0;

      for (const notification of persisted) {
        if (notification.count === 1) {
          insertedCount++;
          this.gateway.emitNew(notification.userId, this.toItem(notification));
        } else {
          collapsedCount++;
          this.gateway.emitUpdated(notification.userId, this.toItem(notification));
        }
      }

      this.logger.log(
        `[${event}] [end] type=${payload.type} targetUsers=${targetUserIds.length} eligible=${eligibleUserIds.length} inserted=${insertedCount} collapsed=${collapsedCount} durationMs=${Date.now() - startedAt} - notification dispatch completed`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.error(
        `[${event}] [fail] type=${payload.type} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - notification dispatch failed`,
      );
      throw error;
    }
  }

  async list(userId: number, limit: number, offset: number, needsAttention = false) {
    const { items, total } = await this.repo.findByUser(userId, limit, offset, needsAttention);
    return { items: items.map((n) => this.toItem(n)), total };
  }

  async markAsRead(userId: number, id: number): Promise<boolean> {
    const updated = await this.repo.setRead(id, userId);
    if (updated) {
      this.gateway.emitRead(userId, id);
      const count = await this.repo.countUnread(userId);
      this.gateway.emitCountUpdate(userId, count);
    }
    return updated;
  }

  async markAllAsRead(userId: number): Promise<void> {
    await this.repo.setAllRead(userId);
    const count = await this.repo.countUnread(userId);
    this.gateway.emitCountUpdate(userId, count);
    this.gateway.emitAllRead(userId);
  }

  async dismiss(userId: number, id: number): Promise<boolean> {
    const deleted = await this.repo.deleteOne(id, userId);
    if (deleted) {
      this.gateway.emitDismissed(userId, id);
      const count = await this.repo.countUnread(userId);
      this.gateway.emitCountUpdate(userId, count);
    }
    return deleted;
  }

  async clearAll(userId: number, filter: NotificationClearFilter = {}): Promise<void> {
    await this.repo.deleteAllForUser(userId, filter);
    // Open tabs empty themselves on `cleared`, so a partial clear asks them to reload instead.
    if (filter.readOnly || filter.updatedThrough) {
      this.gateway.emitCountUpdate(userId, await this.repo.countUnread(userId));
      this.gateway.emitRefresh(userId);
      return;
    }
    this.gateway.emitCountUpdate(userId, 0);
    this.gateway.emitCleared(userId);
  }

  async getUnreadCount(userId: number): Promise<number> {
    return this.repo.countUnread(userId);
  }

  async runRetentionCleanup(days: number = NOTIFICATION_RETENTION_DAYS): Promise<number> {
    const event = 'notification.retention_cleanup';
    const startedAt = Date.now();
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    this.logger.log(`[${event}] [start] retentionDays=${days} - notification retention cleanup started`);

    try {
      const { deleted, userIds } = await this.repo.deleteOlderThan(cutoff);
      for (const userId of userIds) this.gateway.emitRefresh(userId);
      this.logger.log(
        `[${event}] [end] retentionDays=${days} deleted=${deleted} durationMs=${Date.now() - startedAt} - notification retention cleanup completed`,
      );
      return deleted;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.error(
        `[${event}] [fail] retentionDays=${days} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - notification retention cleanup failed`,
      );
      throw err;
    }
  }

  private async resolveUserIds(scope: NotificationScope): Promise<number[]> {
    switch (scope.kind) {
      case 'user':
        return [scope.userId];
      case 'users':
        return [...new Set(scope.userIds.filter((userId) => Number.isSafeInteger(userId) && userId > 0))];
      case 'library':
        return this.repo.findUserIdsWithLibraryAccess(scope.libraryId);
      case 'permission':
        return this.repo.findUserIdsWithPermission(scope.permission);
      case 'all':
        return this.repo.findAllActiveUserIds();
    }
  }

  private buildGroupKey(payload: NotifyPayload): string | null {
    if (!COALESCED_NOTIFICATION_TYPES.has(payload.type)) return null;

    switch (payload.scope.kind) {
      case 'library':
        return `${payload.type}:library:${payload.scope.libraryId}`;
      case 'users':
        return null;
      case 'user':
        return `${payload.type}:user`;
      case 'permission':
        return `${payload.type}:permission:${payload.scope.permission}`;
      case 'all':
        return `${payload.type}:all`;
    }
  }

  private isEnabled(settings: Record<string, unknown> | undefined, type: NotificationType): boolean {
    const meta = NOTIFICATION_TYPE_META[type];
    if (!meta) return true;
    if (meta.category === 'bookRequests' && settings?.showBookRequests === false) return false;
    const prefs = settings?.notificationPreferences as NotificationPreferences | undefined;
    const level = resolveNotificationLevel(prefs?.[meta.category]);
    return isNotificationAllowed(level, meta.severity);
  }

  private toItem(n: {
    id: number;
    type: string;
    title: string;
    message: string | null;
    actionUrl: string | null;
    meta: unknown;
    read: boolean;
    count: number;
    createdAt: Date;
    updatedAt: Date;
  }): NotificationItem {
    return {
      id: n.id,
      type: n.type as NotificationType,
      title: n.title,
      message: n.message,
      actionUrl: n.actionUrl,
      meta: (n.meta as Record<string, unknown>) ?? null,
      read: n.read,
      count: n.count,
      createdAt: n.createdAt.toISOString(),
      updatedAt: n.updatedAt.toISOString(),
    };
  }

  private formatScope(scope: NotificationScope): string {
    switch (scope.kind) {
      case 'library':
        return `scope=library libraryId=${scope.libraryId}`;
      case 'user':
        return `scope=user userId=${scope.userId}`;
      case 'users':
        return `scope=users userCount=${scope.userIds.length}`;
      case 'permission':
        return `scope=permission permission=${scope.permission}`;
      case 'all':
        return 'scope=all';
    }
  }
}
