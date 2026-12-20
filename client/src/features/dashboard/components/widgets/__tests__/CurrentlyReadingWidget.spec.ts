import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { CurrentlyReadingBook, CurrentlyReadingWidgetData } from '@bookorbit/types'
import { i18n } from '@/i18n'
import CurrentlyReadingWidget from '../CurrentlyReadingWidget.vue'

const fetchCurrentlyReading = vi.fn<() => Promise<CurrentlyReadingWidgetData>>()

vi.mock('@/features/dashboard/api/dashboard-widget.api', () => ({
  fetchCurrentlyReading: () => fetchCurrentlyReading(),
}))
vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({ coverUrl: () => '/cover.jpg' }),
}))

const CoverSurfaceStub = {
  name: 'BookCoverSurface',
  props: ['isComic'],
  template: '<div data-testid="surface" :data-comic="isComic"><slot /></div>',
}
const CoverArtworkStub = {
  name: 'BookCoverArtwork',
  props: ['isComic'],
  template: '<div data-testid="artwork" :data-comic="isComic" />',
}

function book(fileFormat: string | null) {
  return {
    bookId: 1,
    title: 'Saga',
    authors: ['Brian K. Vaughan'],
    progress: 40,
    hasCover: true,
    fileId: 9,
    fileFormat,
    readFileId: 9,
    readFileFormat: fileFormat,
    readAlongFileId: null,
    hasAudio: false,
  }
}

function mountWidget(fileFormat: string | null, overrides: Partial<CurrentlyReadingBook> = {}) {
  fetchCurrentlyReading.mockResolvedValue({ books: [{ ...book(fileFormat), ...overrides }] })
  return mount(CurrentlyReadingWidget, {
    global: { stubs: { BookCoverSurface: CoverSurfaceStub, BookCoverArtwork: CoverArtworkStub, RouterLink: RouterLinkStub } },
  })
}

describe('CurrentlyReadingWidget comic spine flag', () => {
  it('marks comic books as comics for the cover surface and artwork', async () => {
    const wrapper = mountWidget('cbz')
    await flushPromises()

    expect(wrapper.find('[data-testid="surface"]').attributes('data-comic')).toBe('true')
    expect(wrapper.find('[data-testid="artwork"]').attributes('data-comic')).toBe('true')
  })

  it('does not mark non-comic books as comics', async () => {
    const wrapper = mountWidget('epub')
    await flushPromises()

    expect(wrapper.find('[data-testid="surface"]').attributes('data-comic')).toBe('false')
  })

  it('treats a null file format as non-comic', async () => {
    const wrapper = mountWidget(null)
    await flushPromises()

    expect(wrapper.find('[data-testid="surface"]').attributes('data-comic')).toBe('false')
  })
})

describe('CurrentlyReadingWidget credit line', () => {
  const july = {
    date: '1928-07-01',
    precision: 'month',
    endDate: null,
    number: '4',
    numberEnd: null,
    volume: '3',
    label: null,
    special: false,
  } as const

  it('says which issue of its magazine a book without authors is', async () => {
    i18n.global.locale.value = 'en'
    const wrapper = mountWidget('pdf', { title: 'scan', authors: [], seriesName: 'Amazing Stories', issue: july })
    await flushPromises()

    expect(wrapper.text()).toContain('Amazing Stories · July 1928')
  })

  it('keeps the authors where there are some, and no line where there is neither', async () => {
    const withAuthors = mountWidget('pdf', { seriesName: 'Amazing Stories', issue: july })
    await flushPromises()
    expect(withAuthors.text()).toContain('Brian K. Vaughan')
    expect(withAuthors.text()).not.toContain('July 1928')

    const without = mountWidget('epub', { authors: [] })
    await flushPromises()
    expect(without.findAll('p')).toHaveLength(1)
  })
})

describe('CurrentlyReadingWidget', () => {
  const HOUR = 3600

  async function mountBooks(books: Partial<CurrentlyReadingBook>[], dailySeconds = 0) {
    i18n.global.locale.value = 'en'
    fetchCurrentlyReading.mockResolvedValue({
      books: books.map((overrides, index) => ({ ...book('epub'), bookId: index + 1, title: `Book ${index + 1}`, ...overrides })),
      dailySeconds,
    } as CurrentlyReadingWidgetData)
    const wrapper = mount(CurrentlyReadingWidget, {
      global: { stubs: { BookCoverSurface: CoverSurfaceStub, BookCoverArtwork: CoverArtworkStub, RouterLink: RouterLinkStub } },
    })
    await flushPromises()
    return wrapper
  }

  const linkTo = (wrapper: Awaited<ReturnType<typeof mountBooks>>, label: string) =>
    wrapper
      .findAllComponents(RouterLinkStub)
      .find((link) => link.text() === label)
      ?.props('to')

  it('steps through the open books and comes round again', async () => {
    const wrapper = await mountBooks([{}, {}, {}])
    const title = () => wrapper.get('h3').text()

    expect(wrapper.text()).toContain('1 of 3')
    await wrapper.get('button[aria-label="Next"]').trigger('click')
    expect(title()).toBe('Book 2')
    expect(wrapper.text()).toContain('2 of 3')

    await wrapper.get('button[aria-label="Previous"]').trigger('click')
    await wrapper.get('button[aria-label="Previous"]').trigger('click')
    expect(title()).toBe('Book 3')
  })

  it('has no steps for a single book', async () => {
    expect((await mountBooks([{}])).find('button[aria-label="Next"]').exists()).toBe(false)
  })

  it('says how long is left and the day it ends at this pace', async () => {
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'))
    try {
      const wrapper = await mountBooks([{ secondsLeft: 3 * HOUR }], HOUR)

      expect(wrapper.text()).toContain('3h left')
      expect(wrapper.text()).toContain('Done by Thursday')
    } finally {
      vi.useRealTimers()
    }
  })

  it('names no day without a pace, or for a book that is months away', async () => {
    expect((await mountBooks([{ secondsLeft: 3 * HOUR }])).text()).not.toContain('Done by')
    const slow = await mountBooks([{ secondsLeft: 40 * HOUR }], 60)
    expect(slow.text()).not.toMatch(/Done by|About/)
  })

  it('falls back to the percentage when the time left is not known', async () => {
    expect((await mountBooks([{ progress: 41.6, secondsLeft: null }])).text()).toContain('42% read')
  })

  it('opens the text with Continue and the audio with Listen when a book has both', async () => {
    const wrapper = await mountBooks([{ readFileId: 9, readFileFormat: 'epub', audioFileId: 12, audioFileFormat: 'm4b' }])

    expect(linkTo(wrapper, 'Continue')).toEqual({ name: 'reader', params: { bookId: 1, fileId: 9 }, query: { format: 'epub' } })
    expect(linkTo(wrapper, 'Listen')).toEqual({ name: 'reader', params: { bookId: 1, fileId: 12 }, query: { format: 'm4b' } })
  })

  it('continues an audiobook without offering to listen to it twice', async () => {
    const wrapper = await mountBooks([{ readFileId: null, readFileFormat: null, audioFileId: 12, audioFileFormat: 'm4b' }])

    expect(linkTo(wrapper, 'Continue')).toEqual({ name: 'reader', params: { bookId: 1, fileId: 12 }, query: { format: 'm4b' } })
    expect(linkTo(wrapper, 'Listen')).toBeUndefined()
  })
})
