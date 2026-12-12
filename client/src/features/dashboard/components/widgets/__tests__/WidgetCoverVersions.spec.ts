import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { CurrentlyReadingWidgetData, HighlightOfTheDayWidgetData, LongWaitWidgetData, NeglectedGemsWidgetData } from '@bookorbit/types'
import en from '@/locales/en.json'
import CurrentlyReadingWidget from '../CurrentlyReadingWidget.vue'
import HighlightOfTheDayWidget from '../HighlightOfTheDayWidget.vue'
import LongWaitWidget from '../LongWaitWidget.vue'
import NeglectedGemsWidget from '../NeglectedGemsWidget.vue'

const api = vi.hoisted(() => ({
  fetchCurrentlyReading: vi.fn<() => Promise<CurrentlyReadingWidgetData>>(),
  fetchHighlightOfTheDay: vi.fn<() => Promise<HighlightOfTheDayWidgetData | null>>(),
  fetchNeglectedGems: vi.fn<() => Promise<NeglectedGemsWidgetData>>(),
  fetchLongWait: vi.fn<() => Promise<LongWaitWidgetData | null>>(),
}))

vi.mock('@/features/dashboard/api/dashboard-widget.api', () => api)
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRouter: () => ({ push: vi.fn<(...args: unknown[]) => void>() }),
}))
vi.mock('@/features/book/composables/useBookStatus', () => ({
  useBookStatus: () => ({ setStatus: vi.fn<(bookId: number, status: string) => Promise<void>>() }),
}))

const stubs = {
  BookCoverSurface: { name: 'BookCoverSurface', template: '<div><slot /></div>' },
  BookCoverArtwork: { name: 'BookCoverArtwork', props: ['src'], template: '<div data-testid="artwork" :data-src="src" />' },
  RouterLink: RouterLinkStub,
}

function artworkSrc(wrapper: ReturnType<typeof mount>) {
  return wrapper.get('[data-testid="artwork"]').attributes('data-src')
}

const VERSIONED = (bookId: number, version: string) => `/api/v1/books/${bookId}/thumbnail?t=${encodeURIComponent(version)}`
const HIGHLIGHT: HighlightOfTheDayWidgetData = {
  text: 'A quote',
  note: null,
  bookTitle: 'Dune',
  bookId: 3,
  hasCover: true,
  coverVersion: 'ebook:v3:-',
  chapterTitle: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}

describe('dashboard widget cover urls', () => {
  it('requests the cover of a book being read by the version the server names', async () => {
    const data: CurrentlyReadingWidgetData = {
      books: [
        {
          bookId: 1,
          title: 'Saga',
          authors: [],
          progress: 40,
          hasCover: true,
          coverVersion: 'ebook:v1:-',
          fileId: 9,
          fileFormat: 'epub',
          readFileId: 9,
          readFileFormat: 'epub',
          readAlongFileId: null,
          hasAudio: false,
        },
      ],
    }
    api.fetchCurrentlyReading.mockResolvedValue(data)

    const wrapper = mount(CurrentlyReadingWidget, { global: { stubs } })
    await flushPromises()

    expect(artworkSrc(wrapper)).toBe(VERSIONED(1, 'ebook:v1:-'))
  })

  it('requests the cover of the highlight book by the version the server names', async () => {
    api.fetchHighlightOfTheDay.mockResolvedValue(HIGHLIGHT)

    const wrapper = mount(HighlightOfTheDayWidget, { global: { stubs } })
    await flushPromises()

    expect(artworkSrc(wrapper)).toBe(VERSIONED(3, 'ebook:v3:-'))
  })

  it('requests the cover of a neglected gem by the version the server names', async () => {
    const data: NeglectedGemsWidgetData = {
      gems: [{ bookId: 2, title: 'Gem', hasCover: true, coverVersion: 'ebook:v2:-', rating: 5, waitingDays: 100, genre: null }],
    }
    api.fetchNeglectedGems.mockResolvedValue(data)

    const wrapper = mount(NeglectedGemsWidget, { global: { stubs } })
    await flushPromises()

    expect(artworkSrc(wrapper)).toBe(VERSIONED(2, 'ebook:v2:-'))
  })

  it('requests the cover of the long-wait book by the version the server names', async () => {
    const data: LongWaitWidgetData = {
      bookId: 4,
      title: 'Old',
      hasCover: true,
      coverVersion: 'ebook:v4:-',
      addedAt: '2024-01-01',
      waitingDays: 120,
      pageCount: 200,
      genre: null,
      fileId: 9,
      fileFormat: 'epub',
    }
    api.fetchLongWait.mockResolvedValue(data)

    const wrapper = mount(LongWaitWidget, { global: { stubs } })
    await flushPromises()

    expect(artworkSrc(wrapper)).toBe(VERSIONED(4, 'ebook:v4:-'))
  })

  it('requests the bare path when the server names no version', async () => {
    api.fetchLongWait.mockResolvedValue({
      bookId: 4,
      title: 'Old',
      hasCover: true,
      addedAt: '2024-01-01',
      waitingDays: 120,
      pageCount: 200,
      genre: null,
      fileId: 9,
      fileFormat: 'epub',
    } satisfies LongWaitWidgetData)

    const wrapper = mount(LongWaitWidget, { global: { stubs } })
    await flushPromises()

    expect(artworkSrc(wrapper)).toBe('/api/v1/books/4/thumbnail')
  })
})

describe('Highlight of the Day', () => {
  it('previews the first 200 characters and opens the complete quote in a dismissible dialog', async () => {
    const prefix = 'a'.repeat(199) + '📚'
    const text = prefix + '\nThe rest of the quote.'
    api.fetchHighlightOfTheDay.mockResolvedValue({ ...HIGHLIGHT, text, annotationId: 19 })
    const wrapper = mount(HighlightOfTheDayWidget, { attachTo: document.body, global: { stubs } })
    try {
      await flushPromises()
      expect(wrapper.get('blockquote').text()).toBe(`"${prefix}…"`)
      expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({
        name: 'book-detail',
        params: { bookId: 3 },
        query: { tab: 'highlights', annotationId: 19 },
      })

      const trigger = wrapper.get('button[aria-haspopup="dialog"]')
      expect(trigger.text()).toBe(en.dashboard.widgets.highlightOfTheDay.readFull)
      await trigger.trigger('click')
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"] blockquote')?.textContent?.trim()).toBe(text))
      const dialog = document.querySelector('[role="dialog"]')!
      expect(dialog.querySelector('h2')?.textContent).toBe(HIGHLIGHT.bookTitle)

      dialog.querySelector('button')?.click()
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
      await vi.waitFor(() => expect(document.activeElement).toBe(trigger.element))
    } finally {
      wrapper.unmount()
    }
  })

  it('renders a compact quote in full and links older responses to the Highlights tab', async () => {
    const text = 'a'.repeat(200)
    api.fetchHighlightOfTheDay.mockResolvedValue({ ...HIGHLIGHT, text })
    const wrapper = mount(HighlightOfTheDayWidget, { global: { stubs } })
    try {
      await flushPromises()
      expect(wrapper.get('blockquote').text()).toBe(`"${text}"`)
      expect(wrapper.find('button[aria-haspopup="dialog"]').exists()).toBe(false)
      expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({
        name: 'book-detail',
        params: { bookId: 3 },
        query: { tab: 'highlights', annotationId: undefined },
      })
    } finally {
      wrapper.unmount()
    }
  })
})
