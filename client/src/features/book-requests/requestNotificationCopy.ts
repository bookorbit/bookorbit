import { NotificationType } from '@bookorbit/types'

const KEY = 'notifications.bookRequests'
const REVIEW = 'notifications.review'

export interface RequestNotificationCopy {
  title: string
  message: string | null
}

function text(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key]
  return typeof value === 'string' && value.trim() ? value : null
}

/**
 * Words a book request notification in the reader's locale from its `meta`. Null for any other
 * type, or one stored without the book's title; the server's English text shows then. A reason the
 * server has not classified also stays as it wrote it.
 */
export function requestNotificationCopy(
  notification: { type: string; message: string | null; meta: Record<string, unknown> | null },
  t: (key: string, values?: Record<string, unknown>) => string,
  te: (key: string) => boolean,
): RequestNotificationCopy | null {
  const meta = notification.meta
  const title = meta && text(meta, 'bookTitle')
  if (!meta || !title) return null
  const detailed = (detail: string) => t(`${KEY}.detailMessage`, { title, detail })

  switch (notification.type) {
    case NotificationType.BookRequestSubmitted: {
      const name = text(meta, 'requesterName')
      if (!name) return null
      const key = meta.bothFormats === true ? 'submittedBothMessage' : 'submittedMessage'
      return { title: t(`${KEY}.submittedTitle`), message: t(`${KEY}.${key}`, { name, title }) }
    }
    case NotificationType.BookRequestApproved: {
      const name = text(meta, 'fetcherName')
      return {
        title: t(`${KEY}.approvedTitle`),
        message: name ? t(`${KEY}.approvedFetchingMessage`, { title, name }) : t(`${KEY}.approvedMessage`, { title }),
      }
    }
    case NotificationType.BookRequestRejected: {
      const note = text(meta, 'note')
      return { title: t(`${KEY}.rejectedTitle`), message: note ? detailed(note) : t(`${KEY}.rejectedMessage`, { title }) }
    }
    case NotificationType.BookRequestAvailable:
      return { title: t(`${KEY}.availableTitle`), message: t(`${KEY}.availableMessage`, { title }) }
    case NotificationType.BookRequestNeedsRelease:
      return { title: t(`${KEY}.needsReleaseTitle`), message: t(`${KEY}.needsReleaseMessage`, { title }) }
    case NotificationType.BookRequestNeedsReview: {
      const code = text(meta, 'reviewCode')
      const reasonKey = code && `${REVIEW}.${code}`
      const count = typeof meta.count === 'number' ? meta.count : 0
      return {
        title: t(`${KEY}.needsReviewTitle`),
        message: reasonKey && te(reasonKey) ? detailed(t(reasonKey, { count })) : notification.message,
      }
    }
    case NotificationType.BookRequestFailed: {
      if (meta.discarded === true) return { title: t(`${KEY}.discardedTitle`), message: t(`${KEY}.discardedMessage`, { title }) }
      const code = text(meta, 'code')
      const reasonKey = code && `bookRequests.handback.${code}`
      return {
        title: t(`${KEY}.failedTitle`),
        message: reasonKey && te(reasonKey) ? detailed(t(reasonKey, (meta.codeMeta ?? {}) as Record<string, unknown>)) : notification.message,
      }
    }
    default:
      return null
  }
}
