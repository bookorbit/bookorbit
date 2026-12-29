import { describe, expect, it } from 'vitest'
import { NotificationType } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { systemNotificationCopy } from './system-notification-copy'

const copy = (type: string, meta: Record<string, unknown> | null, message: string | null = null) =>
  systemNotificationCopy({ type, meta, message }, i18n.global.t, i18n.global.te)

describe('systemNotificationCopy', () => {
  it('sums up a full scan and what the file watcher saw', () => {
    expect(copy(NotificationType.ScanCompleted, { addedCount: 1, updatedCount: 3, missingCount: 0 })).toEqual({
      title: 'Library scan completed',
      message: 'Added 1 book, updated 3, 0 missing',
    })
    expect(copy(NotificationType.ScanCompleted, { libraryName: 'Fiction', added: 2, removed: 1 })).toEqual({
      title: 'Fiction updated',
      message: '2 added and 1 removed',
    })
    expect(copy(NotificationType.ScanCompleted, { libraryName: null, added: 0, removed: 4 })).toEqual({
      title: 'Library updated',
      message: '4 removed',
    })
  })

  it('counts books that went away or came back', () => {
    expect(copy(NotificationType.BooksUnavailable, { count: 1 })).toEqual({
      title: 'Book unavailable',
      message: '1 book is no longer available on disk.',
    })
    expect(copy(NotificationType.BooksRestored, { count: 4 })).toEqual({ title: 'Books restored', message: '4 books were restored on disk.' })
  })

  it('says how far a metadata or author fetch got', () => {
    expect(copy(NotificationType.MetadataFetchFailed, { sessionDone: 9, sessionTotal: 10, failed: 2 })).toEqual({
      title: 'Metadata fetch completed with errors',
      message: 'Processed 9 of 10 books, 2 failed',
    })
    expect(copy(NotificationType.AuthorEnrichmentCompleted, { sessionDone: 1, sessionTotal: 1, failed: 0 })).toEqual({
      title: 'Author enrichment completed',
      message: 'Processed 1 of 1 author',
    })
  })

  it('tells a rename, a failed rename and a move apart', () => {
    expect(copy(NotificationType.BulkRenameCompleted, { succeeded: 3, failed: 0 })).toEqual({
      title: 'Bulk rename completed',
      message: '3 renamed, 0 failed',
    })
    expect(copy(NotificationType.BulkRenameFailed, { moved: 37, targetLibraryName: 'Manga', failed: 3 })).toEqual({
      title: 'Book move completed with errors',
      message: '37 moved to Manga, 3 failed',
    })
    expect(copy(NotificationType.BulkRenameFailed, { libraryId: 1 }, 'disk full')).toEqual({
      title: 'Bulk rename failed',
      message: 'disk full',
    })
    expect(copy(NotificationType.BulkRenameCompleted, { moved: 2, failed: 0 })).toBeNull()
  })

  it('keeps what the error said under a translated title', () => {
    expect(copy(NotificationType.ScanFailed, { jobId: 2 }, 'EACCES: permission denied')).toEqual({
      title: 'Library scan failed',
      message: 'EACCES: permission denied',
    })
    expect(copy(NotificationType.FileWriteBackFailed, null, 'file is read only')).toEqual({
      title: 'File write-back failed',
      message: 'file is read only',
    })
  })

  it('names the recipient, the renamed file, the filed book and the achievement', () => {
    expect(copy(NotificationType.EmailFailed, { recipientEmail: 'reader@example.test' })?.message).toBe('Failed to send to reader@example.test')
    expect(copy(NotificationType.FileRenameCompleted, { newPath: '/books/a {b}/Dune {1}.epub' })?.message).toBe('Renamed to: Dune {1}.epub')
    expect(copy(NotificationType.BookDockFinalized, { fileId: 1, fileName: 'dune.epub' })).toEqual({
      title: 'Book auto-finalized',
      message: '"dune.epub" was added to your library',
    })
    expect(copy(NotificationType.AchievementUnlocked, { achievementKey: 'books_finished_1', achievementName: 'stored' })?.message).toBe(
      'Ink Initiate',
    )
    expect(copy(NotificationType.AchievementUnlocked, { achievementKey: 'not_in_catalog', achievementName: 'Stored name' })?.message).toBe(
      'Stored name',
    )
  })

  it('leaves other types alone', () => {
    expect(copy(NotificationType.ReadAloudReady, { bookTitle: 'Emma' })).toBeNull()
  })
})
