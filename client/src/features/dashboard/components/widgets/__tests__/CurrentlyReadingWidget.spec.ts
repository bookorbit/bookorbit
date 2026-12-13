import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { CurrentlyReadingBook, CurrentlyReadingWidgetData } from '@bookorbit/types'
import { i18n } from '@/i18n'
import CurrentlyReadingWidget from '../CurrentlyReadingWidget.vue'

const fetchCurrentlyReading = vi.fn<() => Promise<CurrentlyReadingWidgetData>>()

vi.mock('@/features/dashboard/api/dashboard-widget.api', () => ({
  fetchCurrentlyReading: () => fetchCurrentlyReading(),
}))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRouter: () => ({ push: vi.fn<(...args: unknown[]) => void>() }),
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

    expect(wrapper.get('p').text()).toBe('Amazing Stories · July 1928')
  })

  it('keeps the authors where there are some, and no line where there is neither', async () => {
    const withAuthors = mountWidget('pdf', { seriesName: 'Amazing Stories', issue: july })
    await flushPromises()
    expect(withAuthors.get('p').text()).toBe('Brian K. Vaughan')

    const without = mountWidget('epub', { authors: [] })
    await flushPromises()
    expect(without.find('p').exists()).toBe(false)
  })
})
