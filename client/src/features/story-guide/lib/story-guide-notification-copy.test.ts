import { describe, expect, it } from 'vitest'
import { NotificationType } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { storyGuideNotificationCopy } from './story-guide-notification-copy'

const copy = (type: string, meta: Record<string, unknown> | null) => storyGuideNotificationCopy({ type, meta }, i18n.global.t)

describe('storyGuideNotificationCopy', () => {
  it('sums up what came of files that were sent together', () => {
    const meta = { total: 34, attached: 28, choose: 3, waiting: 2, refused: 1, unchanged: 0 }
    expect(copy(NotificationType.StoryGuidesImportedNeedsReview, meta)).toEqual({
      title: '34 story guides imported',
      message: "28 added, 3 to choose about, 2 waiting for their books, and 1 can't be used",
    })
    expect(copy(NotificationType.StoryGuidesImported, { total: 1, unchanged: 1 })).toEqual({
      title: '1 story guide imported',
      message: 'Nothing new.',
    })
  })

  it('says that books arrived that guides had waited for', () => {
    expect(copy(NotificationType.StoryGuidesImported, { total: 2, attached: 2, arrived: true })).toEqual({
      title: 'Books arrived for imported story guides',
      message: '2 added',
    })
    expect(copy(NotificationType.StoryGuideReady, { kind: 'import', since: '2026-11-03T12:00:00.000Z', bookTitle: 'Emma' })).toEqual({
      title: 'Story guide ready: Emma',
      message: 'The imported guide had waited for this book since November 3.',
    })
    expect(copy(NotificationType.StoryGuideReady, { kind: 'import', since: 'x', bookTitle: ' ' })).toEqual({
      title: 'Story guide ready: Untitled book',
      message: null,
    })
  })

  it('names the book a guide was built for, or could not be', () => {
    expect(copy(NotificationType.StoryGuideReady, { kind: 'build', bookTitle: 'Emma' })).toEqual({ title: 'Story guide ready: Emma', message: null })
    expect(copy(NotificationType.StoryGuideFailed, { kind: 'build', bookTitle: null })).toEqual({
      title: 'Story guide failed: Untitled book',
      message: null,
    })
  })

  it('leaves everything else as the server wrote it', () => {
    expect(copy(NotificationType.StoryGuideReady, { kind: 'build' })).toBeNull()
    expect(copy(NotificationType.StoryGuidesImported, null)).toBeNull()
    expect(copy(NotificationType.StoryGuidesImported, { total: 'many' })).toBeNull()
    expect(copy('something_else', { total: 4 })).toBeNull()
  })
})
