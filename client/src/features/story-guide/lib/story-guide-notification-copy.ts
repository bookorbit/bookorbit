import { NotificationType } from '@bookorbit/types'

import { formatConjunctionList, formatDate } from '@/i18n/formatters'

const KEY = 'notifications.storyGuides'
const OUTCOMES = ['attached', 'choose', 'waiting', 'refused'] as const

function count(meta: Record<string, unknown>, key: string): number {
  const value = meta[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Words what came of imported story guides in the reader's locale from a notification's `meta`. Null for
 * any other type, or one stored without the fields this needs; the server's English text shows then.
 */
export function storyGuideNotificationCopy(
  notification: { type: string; message?: string | null; meta: Record<string, unknown> | null },
  t: (key: string, values?: Record<string, unknown>) => string,
): { title: string; message: string | null } | null {
  const { type, meta } = notification
  if (!meta) return null
  if (type === NotificationType.StoryGuideReady || type === NotificationType.StoryGuideFailed) {
    if (!('bookTitle' in meta)) return null
    const title = typeof meta.bookTitle === 'string' && meta.bookTitle.trim() ? meta.bookTitle : t(`${KEY}.untitledBook`)
    if (type === NotificationType.StoryGuideFailed) return { title: t(`${KEY}.failedTitle`, { title }), message: notification.message ?? null }
    if (meta.kind !== 'import') return { title: t(`${KEY}.readyTitle`, { title }), message: notification.message ?? null }
    if (typeof meta.since !== 'string') return null
    const since = new Date(meta.since)
    return {
      title: t(`${KEY}.readyTitle`, { title }),
      message: Number.isNaN(since.getTime()) ? null : t(`${KEY}.arrivedMessage`, { date: formatDate(since, { month: 'long', day: 'numeric' }) }),
    }
  }
  if (type !== NotificationType.StoryGuidesImported && type !== NotificationType.StoryGuidesImportedNeedsReview) return null
  const total = count(meta, 'total')
  if (total === 0) return null
  const parts = OUTCOMES.flatMap((outcome) => {
    const counted = count(meta, outcome)
    return counted > 0 ? [t(`${KEY}.${outcome === 'attached' ? 'added' : outcome}`, { count: counted })] : []
  })
  return {
    title: meta.arrived === true ? t(`${KEY}.arrivedTitle`) : t(`${KEY}.importedTitle`, { count: total }),
    message: parts.length > 0 ? formatConjunctionList(parts) : t(`${KEY}.nothingNew`),
  }
}
