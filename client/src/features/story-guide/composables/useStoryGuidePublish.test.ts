import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copyDeferredText, type copyToClipboard } from '@/lib/clipboard'
import { formatDateTime } from '@/i18n/formatters'
import { downloadStoryGuideFile } from '../api/story-guide-files.api'
import { GUIDE_HUB_ORIGIN, guideHubStorageKey, type useGuideHubFrame } from '../lib/story-guide-hub'
import { useStoryGuidePublish } from './useStoryGuidePublish'

type GuideHubFrame = ReturnType<typeof useGuideHubFrame>

const frame = vi.hoisted(() => ({ request: vi.fn<GuideHubFrame['request']>(), reset: vi.fn<GuideHubFrame['reset']>() }))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: { value: { id: 7 } } }) }))
vi.mock('@/lib/clipboard', () => ({
  copyDeferredText: vi.fn<typeof copyDeferredText>(),
  copyToClipboard: vi.fn<typeof copyToClipboard>(),
}))
vi.mock('../api/story-guide-files.api', () => ({ downloadStoryGuideFile: vi.fn<typeof downloadStoryGuideFile>() }))
vi.mock('../lib/story-guide-hub', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/story-guide-hub')>()
  return { ...original, useGuideHubFrame: () => frame }
})

const book = { bookId: 12, fileId: 31, builtAt: '2026-12-01T12:00:00Z' }
const bookKey = `${book.bookId}/${book.fileId}/${book.builtAt}`
const id = 'abc123def4'
const url = `${GUIDE_HUB_ORIGIN}/guides/${id}`
const connection = { grant: 'publisher-grant', login: 'demo-reader' }

function saved(state?: 'public' | 'held') {
  localStorage.setItem(guideHubStorageKey(7), JSON.stringify({ connection, guides: state ? { [bookKey]: { id, state } } : {} }))
}

function open() {
  let card!: ReturnType<typeof useStoryGuidePublish>
  mount({
    setup() {
      card = useStoryGuidePublish(book)
      return () => null
    },
  })
  return card
}

describe('publishing from the Story Guide card', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    localStorage.clear()
    vi.mocked(copyDeferredText).mockImplementation(async (link) => (await link) === url)
  })

  afterEach(() => vi.useRealTimers())

  it('publishes without fixes and copies the public link from one action', async () => {
    saved()
    const file = new Blob(['guide'])
    vi.mocked(downloadStoryGuideFile).mockResolvedValue(file)
    frame.request.mockResolvedValueOnce({ status: 200, data: { public: true, guide: { id } } })
    const card = open()

    await card.handlePublish()

    expect(downloadStoryGuideFile).toHaveBeenCalledExactlyOnceWith(book.bookId, book.fileId, 'skip', expect.any(AbortSignal))
    expect(frame.request).toHaveBeenCalledExactlyOnceWith({ kind: 'publish', grant: connection.grant, file })
    expect(copyDeferredText).toHaveBeenCalledOnce()
    expect(card.copied.value).toBe(true)
    expect(card.guideLink.value).toBe(url)

    await vi.advanceTimersByTimeAsync(3000)
    expect(card.copied.value).toBe(false)
    expect(card.guideLink.value).toBe(url)
  })

  it('stops offering a previous public link when moderation holds the guide, then restores it after approval', async () => {
    saved('public')
    frame.request.mockResolvedValueOnce({ status: 200, data: { state: 'held' } }).mockResolvedValueOnce({ status: 200, data: { state: 'public' } })
    const card = open()

    await vi.advanceTimersByTimeAsync(0)
    expect(card.publication.value?.state).toBe('held')
    expect(card.guideLink.value).toBe('')

    await vi.advanceTimersByTimeAsync(20_000)
    expect(card.guideLink.value).toBe(url)
  })

  it('presents the Hub retry time when publishing is rate limited', async () => {
    vi.setSystemTime(new Date('2026-12-04T23:01:20Z'))
    saved()
    vi.mocked(downloadStoryGuideFile).mockResolvedValue(new Blob(['guide']))
    frame.request.mockResolvedValueOnce({ status: 429, retryAfter: 60 }).mockResolvedValueOnce({ status: 429 })
    const card = open()

    await card.handlePublish()
    expect(card.problem.value).toBe('rateLimited')
    expect(card.retryTime.value).toBe(formatDateTime(new Date('2026-12-04T23:03:00Z').getTime()))
    expect(card.guideLink.value).toBe('')

    await card.handlePublish()
    expect(card.problem.value).toBe('rateLimited')
    expect(card.retryTime.value).toBe('')
  })
})
