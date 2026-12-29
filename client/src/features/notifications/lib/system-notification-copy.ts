import { NotificationType, channelErrorKeys } from '@bookorbit/types'

import { formatConjunctionList } from '@/i18n/formatters'

const KEY = 'notifications'

export interface SystemNotificationCopy {
  title: string
  message: string | null
}

interface Stored {
  type: string
  message: string | null
  meta: Record<string, unknown> | null
}

type Meta = Record<string, unknown>

function count(meta: Meta, key: string): number | null {
  const value = meta[key]
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function text(meta: Meta, key: string): string | null {
  const value = meta[key]
  return typeof value === 'string' && value.trim() ? value : null
}

/**
 * Words scans, fetches, email, files and the other server jobs in the reader's locale from a
 * notification's `meta`. Null for any other type, or one stored without the fields this needs; the
 * server's English text shows then. A failure keeps the server's message under a translated title,
 * because it is whatever the error said.
 */
export function systemNotificationCopy(
  notification: Stored,
  t: (key: string, values?: Record<string, unknown>) => string,
  te: (key: string) => boolean,
): SystemNotificationCopy | null {
  const meta = notification.meta ?? {}
  const titleOnly = (key: string): SystemNotificationCopy => ({ title: t(`${KEY}.${key}`), message: notification.message })

  switch (notification.type) {
    case NotificationType.ScanCompleted:
      return scanCompleted(meta, t)
    case NotificationType.ScanFailed:
      return titleOnly('scanning.failedTitle')
    case NotificationType.BooksUnavailable:
    case NotificationType.BooksRestored: {
      const books = count(meta, 'count')
      if (books === null) return null
      const kind = notification.type === NotificationType.BooksUnavailable ? 'unavailable' : 'restored'
      return { title: t(`${KEY}.scanning.${kind}Title`, { count: books }), message: t(`${KEY}.scanning.${kind}Message`, { count: books }) }
    }
    case NotificationType.MetadataFetchCompleted:
      return session(meta, t, 'metadata', false)
    case NotificationType.MetadataFetchFailed:
      return session(meta, t, 'metadata', true)
    case NotificationType.AuthorEnrichmentCompleted:
      return session(meta, t, 'authorEnrichment', false)
    case NotificationType.AuthorEnrichmentFailed:
      return session(meta, t, 'authorEnrichment', true)
    case NotificationType.EmailSent:
    case NotificationType.EmailFailed: {
      const recipient = text(meta, 'recipientEmail')
      if (!recipient) return null
      const kind = notification.type === NotificationType.EmailSent ? 'sent' : 'failed'
      return { title: t(`${KEY}.email.${kind}Title`), message: t(`${KEY}.email.${kind}Message`, { recipient }) }
    }
    case NotificationType.MigrationCompleted: {
      const matched = count(meta, 'matchedBooks')
      const unresolved = count(meta, 'unresolvedBooks')
      if (matched === null || unresolved === null) return null
      return { title: t(`${KEY}.migration.completedTitle`), message: t(`${KEY}.migration.completedMessage`, { matched, unresolved }) }
    }
    case NotificationType.MigrationFailed:
      return titleOnly('migration.failedTitle')
    case NotificationType.FileWriteBackCompleted: {
      if (!Array.isArray(meta.fieldsWritten)) return null
      return { title: t(`${KEY}.files.updatedTitle`), message: t(`${KEY}.files.updatedMessage`, { count: meta.fieldsWritten.length }) }
    }
    case NotificationType.FileWriteBackFailed:
      return titleOnly('files.writeFailedTitle')
    case NotificationType.FileRenameCompleted: {
      const name = text(meta, 'newPath')?.split(/[\\/]/).pop()
      return name ? { title: t(`${KEY}.files.renamedTitle`), message: t(`${KEY}.files.renamedMessage`, { name }) } : null
    }
    case NotificationType.FileRenameFailed:
      return titleOnly('files.renameFailedTitle')
    case NotificationType.BulkRenameCompleted:
    case NotificationType.BulkRenameFailed:
      return renameOrMove(notification, meta, t)
    case NotificationType.AchievementUnlocked: {
      const name = text(meta, 'achievementName')
      if (!name) return null
      const nameKey = `serverText.achievements.${text(meta, 'achievementKey')}.name`
      return { title: t(`${KEY}.achievements.unlockedTitle`), message: te(nameKey) ? t(nameKey) : name }
    }
    case NotificationType.BookDockFinalized:
    case NotificationType.BookDockFinalizedWithErrors:
      return dockFinalized(meta, t)
    case NotificationType.NotificationChannelPaused: {
      const name = text(meta, 'channelName')
      const reasonKey = channelErrorKeys(text(meta, 'service') ?? '', text(meta, 'code') ?? '').find((key) => te(key))
      return {
        title: name ? t(`${KEY}.channels.pausedTitle`, { name }) : t(`${KEY}.channels.pausedTitleUnknown`),
        message: reasonKey ? t(reasonKey) : t(`${KEY}.channels.pausedMessage`),
      }
    }
    default:
      return null
  }
}

/** A full scan reports what it found; the file watcher reports what came and went in one library. */
function scanCompleted(meta: Meta, t: (key: string, values?: Record<string, unknown>) => string): SystemNotificationCopy | null {
  const added = count(meta, 'addedCount')
  const updated = count(meta, 'updatedCount')
  const missing = count(meta, 'missingCount')
  if (added !== null && updated !== null && missing !== null) {
    return { title: t(`${KEY}.scanning.completedTitle`), message: t(`${KEY}.scanning.completedMessage`, { added, updated, missing }) }
  }

  const arrived = count(meta, 'added')
  const removed = count(meta, 'removed')
  if (arrived === null || removed === null) return null
  const library = text(meta, 'libraryName')
  const parts: string[] = []
  if (arrived > 0) parts.push(t(`${KEY}.scanning.added`, { count: arrived }))
  if (removed > 0) parts.push(t(`${KEY}.scanning.removed`, { count: removed }))
  return {
    title: library ? t(`${KEY}.scanning.watcherTitle`, { library }) : t(`${KEY}.scanning.watcherTitleUnknown`),
    message: formatConjunctionList(parts),
  }
}

function session(
  meta: Meta,
  t: (key: string, values?: Record<string, unknown>) => string,
  group: 'metadata' | 'authorEnrichment',
  withErrors: boolean,
): SystemNotificationCopy | null {
  const done = count(meta, 'sessionDone')
  const total = count(meta, 'sessionTotal')
  const failed = count(meta, 'failed')
  if (done === null || total === null || failed === null) return null
  return {
    title: t(`${KEY}.${group}.${withErrors ? 'withErrorsTitle' : 'completedTitle'}`),
    message: t(`${KEY}.${group}.${withErrors ? 'processedWithFailures' : 'processed'}`, { done, total, failed }),
  }
}

/** Bulk renames and book moves share these two types; what `meta` counts tells them apart. */
function renameOrMove(notification: Stored, meta: Meta, t: (key: string, values?: Record<string, unknown>) => string): SystemNotificationCopy | null {
  const failed = count(meta, 'failed')
  const moved = count(meta, 'moved')
  if (moved !== null) {
    const library = text(meta, 'targetLibraryName')
    if (!library || failed === null) return null
    return {
      title: t(`${KEY}.bulkRename.${failed > 0 ? 'moveWithErrorsTitle' : 'moveCompletedTitle'}`),
      message: t(`${KEY}.bulkRename.moveMessage`, { moved, library, failed }),
    }
  }

  const succeeded = count(meta, 'succeeded')
  if (succeeded !== null && failed !== null) {
    return {
      title: t(`${KEY}.bulkRename.${failed > 0 ? 'withErrorsTitle' : 'completedTitle'}`),
      message: t(`${KEY}.bulkRename.message`, { succeeded, failed }),
    }
  }
  if (notification.type !== NotificationType.BulkRenameFailed) return null
  return { title: t(`${KEY}.bulkRename.failedTitle`), message: notification.message }
}

/** A finalize somebody ran counts its results; auto-file names the one book it filed. */
function dockFinalized(meta: Meta, t: (key: string, values?: Record<string, unknown>) => string): SystemNotificationCopy | null {
  const succeeded = count(meta, 'succeeded')
  const failed = count(meta, 'failed')
  if (succeeded !== null && failed !== null) {
    return {
      title: t(`${KEY}.bookDock.${failed > 0 ? 'finalizedWithErrorsTitle' : 'finalizedTitle'}`),
      message: t(`${KEY}.bookDock.finalizedMessage`, { succeeded, failed }),
    }
  }
  const name = text(meta, 'fileName')
  return name ? { title: t(`${KEY}.bookDock.autoFinalizedTitle`), message: t(`${KEY}.bookDock.autoFinalizedMessage`, { name }) } : null
}
