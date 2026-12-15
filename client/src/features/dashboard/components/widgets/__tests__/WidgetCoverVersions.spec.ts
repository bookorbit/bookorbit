import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { CurrentlyReadingWidgetData, HighlightOfTheDayWidgetData } from '@bookorbit/types'
import en from '@/locales/en.json'
import CurrentlyReadingWidget from '../CurrentlyReadingWidget.vue'
import HighlightOfTheDayWidget from '../HighlightOfTheDayWidget.vue'

const api = vi.hoisted(() => ({
  fetchCurrentlyReading: vi.fn<() => Promise<CurrentlyReadingWidgetData>>(),
  fetchHighlightOfTheDay: vi.fn<() => Promise<HighlightOfTheDayWidgetData | null>>(),
}))

vi.mock('@/features/dashboard/api/dashboard-widget.api', () => api)
const fit = vi.hoisted(() => ({ fits: true }))
vi.mock('@/features/dashboard/composables/useFitText', async () => {
  const { ref } = await import('vue')
  return { useFitText: () => ({ fits: ref(fit.fits) }) }
})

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

  it('requests the bare path when the server names no version', async () => {
    api.fetchHighlightOfTheDay.mockResolvedValue({ ...HIGHLIGHT, coverVersion: undefined })

    const wrapper = mount(HighlightOfTheDayWidget, { global: { stubs } })
    await flushPromises()

    expect(artworkSrc(wrapper)).toBe('/api/v1/books/3/thumbnail')
  })
})

describe('Highlight of the Day', () => {
  it('opens a quote too long for the card in a dismissible dialog', async () => {
    const text = `${'A long passage. '.repeat(60)}The end.`
    fit.fits = false
    api.fetchHighlightOfTheDay.mockResolvedValue({ ...HIGHLIGHT, text, annotationId: 19 })
    const wrapper = mount(HighlightOfTheDayWidget, { attachTo: document.body, global: { stubs } })
    try {
      await flushPromises()
      expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({
        name: 'book-detail',
        params: { bookId: 3 },
        query: { tab: 'highlights', annotationId: 19 },
      })

      const trigger = wrapper.get('button[aria-haspopup="dialog"]')
      expect(trigger.attributes('aria-label')).toBe(en.dashboard.widgets.highlightOfTheDay.readFull)
      await trigger.trigger('click')
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"] blockquote')?.textContent?.trim()).toBe(text))
      const dialog = document.querySelector('[role="dialog"]')!
      expect(dialog.querySelector('h2')?.textContent).toBe(HIGHLIGHT.bookTitle)

      dialog.querySelector('button')?.click()
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
      await vi.waitFor(() => expect(document.activeElement).toBe(trigger.element))
    } finally {
      fit.fits = true
      wrapper.unmount()
    }
  })

  it('shows a quote that fits in full, with no dialog, and links older responses to the Highlights tab', async () => {
    api.fetchHighlightOfTheDay.mockResolvedValue(HIGHLIGHT)
    const wrapper = mount(HighlightOfTheDayWidget, { global: { stubs } })
    await flushPromises()

    expect(wrapper.get('blockquote').text()).toBe('A quote')
    expect(wrapper.find('button[aria-haspopup="dialog"]').exists()).toBe(false)
    expect(wrapper.find(`button[aria-label="${en.dashboard.widgets.highlightOfTheDay.another}"]`).exists()).toBe(false)
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({
      name: 'book-detail',
      params: { bookId: 3 },
      query: { tab: 'highlights', annotationId: undefined },
    })
  })

  it('goes round the other passages of the day on request', async () => {
    api.fetchHighlightOfTheDay.mockResolvedValue({ ...HIGHLIGHT, others: [{ ...HIGHLIGHT, text: 'Another', bookTitle: 'Emma', bookId: 4 }] })
    const wrapper = mount(HighlightOfTheDayWidget, { global: { stubs } })
    await flushPromises()
    const another = wrapper.get(`button[aria-label="${en.dashboard.widgets.highlightOfTheDay.another}"]`)

    await another.trigger('click')
    expect(wrapper.get('blockquote').text()).toBe('Another')
    expect(wrapper.text()).toContain('Emma')

    await another.trigger('click')
    expect(wrapper.get('blockquote').text()).toBe('A quote')
  })
})
