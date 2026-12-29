import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import { ArrowRightLeft, BookOpenCheck, FileDown, FolderSync, Mail, PackageOpen, TriangleAlert } from '@lucide/vue'
import {
  NOTIFICATION_TYPE_META,
  NotificationSeverity,
  type NotificationItem,
  NotificationType,
  Permission,
  type NotificationTypeMeta,
} from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { dockDigestNotificationCopy } from '@/features/book-dock/lib/dock-digest-notification-copy'
import { bulkRunNotificationCopy } from '@/features/jobs/lib/bulk-run-notification-copy'
import { requestNotificationCopy } from '@/features/book-requests/requestNotificationCopy'
import { readAloudNotificationCopy } from '@/features/read-aloud/lib/read-aloud'
import { storyGuideNotificationCopy } from '@/features/story-guide/lib/story-guide-notification-copy'
import { NOTIFICATION_CATEGORY_ICONS } from '../lib/notification-category-groups'
import { systemNotificationCopy } from '../lib/system-notification-copy'
import { useNotifications } from './useNotifications'

export type NotificationTone = 'error' | 'warning' | 'success'

// Only types whose icon should differ from their category's. Everything else falls back to the
// category icon, so a new type can never render as the wrong thing by being forgotten here.
const TYPE_ICON_OVERRIDES: Partial<Record<NotificationType, typeof FolderSync>> = {
  scan_completed: FolderSync,
  scan_failed: FolderSync,
  books_unavailable: TriangleAlert,
  books_restored: BookOpenCheck,
  book_dock_finalized: PackageOpen,
  book_dock_finalized_with_errors: PackageOpen,
  book_dock_digest: PackageOpen,
  book_dock_digest_needs_review: PackageOpen,
  email_sent: Mail,
  email_failed: Mail,
  migration_completed: ArrowRightLeft,
  migration_failed: ArrowRightLeft,
  file_write_back_completed: FileDown,
  file_write_back_failed: FileDown,
  file_rename_completed: FileDown,
  file_rename_failed: FileDown,
}

/** What the button on an item that needs you says. Anything not listed just says "View". */
const ACTION_LABELS: Partial<Record<NotificationType, string>> = {
  scan_failed: 'openLibrary',
  books_unavailable: 'openLibrary',
  book_dock_finalized_with_errors: 'review',
  book_dock_digest_needs_review: 'review',
  book_request_needs_review: 'review',
  book_request_needs_release: 'chooseRelease',
  book_request_failed: 'viewRequests',
  book_request_rejected: 'viewRequests',
  email_failed: 'emailSettings',
  read_aloud_needs_review: 'review',
  read_aloud_review_expiring: 'review',
  read_aloud_failed: 'openBook',
  story_guide_failed: 'openBook',
  story_guides_imported_needs_review: 'review',
  notification_channel_paused: 'channelSettings',
}

/** For types the server sends without a link but that have an obvious place to go. */
const FALLBACK_LINKS: Partial<Record<NotificationType, RouteLocationRaw>> = {
  email_failed: { name: 'settings-email' },
}

/** Worded from `meta` in the reader's locale; a row stored without what that needs shows the server's text. */
export function notificationCopy(
  item: Pick<NotificationItem, 'type' | 'title' | 'message' | 'meta'>,
  t: (key: string, values?: Record<string, unknown>) => string,
  te: (key: string) => boolean,
): { title: string; message: string | null } {
  return (
    readAloudNotificationCopy(item, t, te) ??
    bulkRunNotificationCopy(item, t, te) ??
    storyGuideNotificationCopy(item, t) ??
    dockDigestNotificationCopy(item, t) ??
    requestNotificationCopy(item, t, te) ??
    systemNotificationCopy(item, t, te) ?? { title: item.title, message: item.message }
  )
}

export function useNotificationPresentation(notification: () => NotificationItem) {
  const router = useRouter()
  const { hasPermission } = usePermissions()
  const { t, te } = useI18n()
  const { formatRelativeTime } = useNotifications()

  const copy = computed(() => notificationCopy(notification(), t, te))

  const meta = computed(() => (NOTIFICATION_TYPE_META as Partial<Record<string, NotificationTypeMeta>>)[notification().type])
  const icon = computed(
    () => TYPE_ICON_OVERRIDES[notification().type] ?? (meta.value ? NOTIFICATION_CATEGORY_ICONS[meta.value.category] : FolderSync),
  )
  const tone = computed<NotificationTone>(() => {
    if (meta.value?.severity === NotificationSeverity.Error) return 'error'
    return meta.value?.severity === NotificationSeverity.Warning ? 'warning' : 'success'
  })
  const time = computed(() => formatRelativeTime(notification().updatedAt))
  const link = computed<RouteLocationRaw | null>(() => notification().actionUrl ?? FALLBACK_LINKS[notification().type] ?? null)
  const opensAuthorReport = computed(
    () => notification().type === NotificationType.AuthorEnrichmentFailed && !link.value && hasPermission(Permission.ManageMetadataConfig),
  )
  const actionLabel = computed(() =>
    opensAuthorReport.value
      ? t('notifications.actions.viewFailedAuthors')
      : t(`notifications.actions.${ACTION_LABELS[notification().type] ?? 'view'}`),
  )

  /** Returns whether it went anywhere, so the panel knows to get out of the way. */
  function follow(): boolean {
    const target = link.value
    if (!target) return false
    if (typeof target === 'string' && !target.startsWith('/')) {
      window.open(target, '_blank', 'noopener')
    } else {
      void router.push(target)
    }
    return true
  }

  return { copy, icon, tone, time, link, opensAuthorReport, actionLabel, follow }
}
