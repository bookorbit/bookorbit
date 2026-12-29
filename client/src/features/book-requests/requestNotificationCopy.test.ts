import { describe, expect, it } from 'vitest'
import { NotificationType } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { requestNotificationCopy } from './requestNotificationCopy'

const copy = (type: string, meta: Record<string, unknown> | null, message: string | null = 'server message') =>
  requestNotificationCopy({ type, meta, message }, i18n.global.t, i18n.global.te)

describe('requestNotificationCopy', () => {
  it('names who asked, and that they asked for both formats', () => {
    expect(copy(NotificationType.BookRequestSubmitted, { bookTitle: 'Dune', requesterName: 'Sam' })).toEqual({
      title: 'New book request',
      message: 'Sam requested "Dune"',
    })
    expect(copy(NotificationType.BookRequestSubmitted, { bookTitle: 'Dune', requesterName: 'Sam', bothFormats: true })?.message).toBe(
      'Sam requested "Dune" as an ebook and an audiobook',
    )
  })

  it('words a decision, keeping the note somebody wrote', () => {
    expect(copy(NotificationType.BookRequestApproved, { bookTitle: 'Dune' })?.message).toBe('"Dune" was approved')
    expect(copy(NotificationType.BookRequestApproved, { bookTitle: 'Dune', fetcherName: 'Sam' })?.message).toBe(
      '"Dune" was approved: Sam is fetching it',
    )
    expect(copy(NotificationType.BookRequestRejected, { bookTitle: 'Dune', note: null })?.message).toBe('"Dune" was rejected')
    expect(copy(NotificationType.BookRequestRejected, { bookTitle: 'Dune', note: 'Already on order' })?.message).toBe('"Dune": Already on order')
  })

  it('translates a classified review reason and leaves any other as written', () => {
    expect(copy(NotificationType.BookRequestNeedsReview, { bookTitle: 'Dune', reviewCode: 'multiple_books', count: 2 })?.message).toBe(
      '"Dune": this release contains 2 separate books, so one has to be chosen',
    )
    expect(copy(NotificationType.BookRequestNeedsReview, { bookTitle: 'Dune' })).toEqual({
      title: 'Book request needs review',
      message: 'server message',
    })
  })

  it('tells a discarded import from a failed download', () => {
    expect(copy(NotificationType.BookRequestFailed, { bookTitle: 'Dune', discarded: true })).toEqual({
      title: 'Book request import discarded',
      message: '"Dune": the imported file was discarded during review',
    })
    expect(
      copy(NotificationType.BookRequestFailed, { bookTitle: 'Dune', code: 'DOWNLOAD_UNREADABLE', codeMeta: { path: '/downloads/Dune' } })?.message,
    ).toBe('"Dune": The download finished, but BookOrbit could not read it at /downloads/Dune')
    expect(copy(NotificationType.BookRequestFailed, { bookTitle: 'Dune' })).toEqual({
      title: 'Book request download failed',
      message: 'server message',
    })
  })

  it('leaves a row stored without the title, and any other type, to the server text', () => {
    expect(copy(NotificationType.BookRequestAvailable, { requestId: 7 })).toBeNull()
    expect(copy(NotificationType.BookRequestAvailable, null)).toBeNull()
    expect(copy(NotificationType.ReadAloudReady, { bookTitle: 'Dune' })).toBeNull()
  })
})
