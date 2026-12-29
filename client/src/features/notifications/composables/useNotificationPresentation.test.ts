import { describe, expect, it } from 'vitest'
import { NotificationType } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { notificationCopy } from './useNotificationPresentation'

const SERVER = { title: 'server title', message: 'server message' }

const copy = (type: NotificationType, meta: Record<string, unknown> | null) =>
  notificationCopy({ type, meta, ...SERVER }, i18n.global.t, i18n.global.te)

const session = { sessionDone: 5, sessionTotal: 5, failed: 0 }
const request = { requestId: 7, bookTitle: 'Dune' }

/** What the server stores with each type. A new type has to be added here, which is the point. */
const STORED: Record<NotificationType, Record<string, unknown>> = {
  scan_completed: { addedCount: 12, updatedCount: 3, missingCount: 0 },
  scan_failed: { libraryId: 1, jobId: 2 },
  books_unavailable: { count: 2 },
  books_restored: { count: 1 },
  metadata_fetch_completed: session,
  metadata_fetch_failed: { ...session, failed: 2 },
  book_dock_finalized: { total: 4, succeeded: 4, failed: 0 },
  book_dock_finalized_with_errors: { total: 4, succeeded: 3, failed: 1 },
  book_dock_digest: { dockId: 1, libraryName: 'Fiction', filed: 3, held: 0 },
  book_dock_digest_needs_review: { dockId: 1, libraryName: 'Fiction', filed: 3, held: 1 },
  book_request_submitted: { ...request, requesterName: 'Sam' },
  book_request_approved: request,
  book_request_rejected: request,
  book_request_available: request,
  book_request_needs_review: { ...request, reviewCode: 'held_on_request' },
  book_request_needs_release: request,
  book_request_failed: request,
  author_enrichment_completed: session,
  author_enrichment_failed: { ...session, failed: 1 },
  email_sent: { recipientEmail: 'reader@example.test' },
  email_failed: { recipientEmail: 'reader@example.test' },
  migration_completed: { matchedBooks: 10, unresolvedBooks: 1 },
  migration_failed: { runId: 1 },
  file_write_back_completed: { fieldsWritten: ['title', 'authors'] },
  file_write_back_failed: { bookId: 1 },
  file_rename_completed: { newPath: '/library/Frank Herbert/Dune.epub' },
  file_rename_failed: { bookId: 1 },
  bulk_rename_completed: { succeeded: 3, failed: 0 },
  bulk_rename_failed: { succeeded: 3, failed: 1 },
  achievement_unlocked: { achievementKey: 'books_finished_1', achievementName: 'Ink Initiate' },
  read_aloud_ready: { bookTitle: 'Dune' },
  read_aloud_needs_review: { bookTitle: 'Dune' },
  read_aloud_failed: { bookTitle: 'Dune' },
  read_aloud_review_expiring: { bookTitle: 'Dune' },
  story_guide_ready: { kind: 'build', bookTitle: 'Emma' },
  story_guide_failed: { kind: 'build', bookTitle: 'Emma' },
  story_guides_imported: { total: 1, attached: 1 },
  story_guides_imported_needs_review: { total: 2, choose: 2 },
  bulk_run_completed: { kind: 'x', total: 2 },
  bulk_run_completed_with_errors: { kind: 'x', total: 2, failed: 1 },
  bulk_run_failed: { kind: 'x' },
  bulk_run_interrupted: { kind: 'x' },
  notification_channel_paused: { channelId: 1, channelName: 'Home ntfy', service: 'ntfy', shared: true, code: 'forbidden' },
}

describe('notificationCopy', () => {
  it.each(Object.values(NotificationType))('words %s itself', (type) => {
    const worded = copy(type, STORED[type])
    expect(worded.title).not.toBe(SERVER.title)
    expect(worded.title).not.toContain('notifications.')
    expect(worded.message ?? '').not.toContain('notifications.')
  })

  it.each([
    NotificationType.ScanCompleted,
    NotificationType.BooksUnavailable,
    NotificationType.EmailSent,
    NotificationType.MetadataFetchCompleted,
    NotificationType.BookDockFinalized,
    NotificationType.BookRequestApproved,
    NotificationType.AchievementUnlocked,
    NotificationType.BulkRenameCompleted,
    NotificationType.FileRenameCompleted,
  ])('keeps the server text for a %s row stored without what it needs', (type) => {
    expect(copy(type, { requestId: 7, libraryId: 1 })).toEqual(SERVER)
    expect(copy(type, null)).toEqual(SERVER)
  })
})
