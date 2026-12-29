import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { CawpileRating, ReadingHistoryItem } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { api } from '@/lib/api'
import type { CawpilePersist } from '@/features/book/lib/cawpile'
import HistoryReadNotes from '../components/HistoryReadNotes.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

const auth = vi.hoisted(() => ({ settings: {} as { cawpileRatings?: boolean } }))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1, settings: auth.settings }) }) }))

beforeEach(() => {
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async () => Response.json({ personalNote: null }))
})

function item(overrides: Partial<ReadingHistoryItem>): ReadingHistoryItem {
  return {
    id: 1,
    bookId: 10,
    title: 'A Time to Kill',
    startedOn: '2025-12-15',
    endedOn: '2026-01-10',
    rating: null,
    highlightCount: 0,
    journalCount: 0,
    ...overrides,
  } as ReadingHistoryItem
}

function mountNotes(read: ReadingHistoryItem, persistCawpile?: CawpilePersist) {
  return mount(HistoryReadNotes, {
    props: { item: read, marks: undefined, ratingBusy: false, persistCawpile },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

describe('HistoryReadNotes', () => {
  it('asks for the notes of a read that has some', () => {
    const wrapper = mountNotes(item({ id: 130, highlightCount: 31 }))

    expect(wrapper.emitted('load')).toEqual([[130]])
  })

  it('does not ask for a read without notes', () => {
    const wrapper = mountNotes(item({ id: 7 }))

    expect(wrapper.emitted('load')).toBeUndefined()
  })

  it('asks again when the panel switches to another read with notes', async () => {
    const wrapper = mountNotes(item({ id: 7 }))

    await wrapper.setProps({ item: item({ id: 130, highlightCount: 31 }) })

    expect(wrapper.emitted('load')).toEqual([[130]])
  })

  it('shows the current review on a read without highlights or journal entries', async () => {
    const note = 'A private review.\n\nA second paragraph.'
    vi.mocked(api).mockResolvedValueOnce(Response.json({ personalNote: note }))
    const wrapper = mountNotes(item({ id: 7 }))
    await flushPromises()

    expect(api).toHaveBeenCalledWith('/api/v1/books/10/personal-note', { signal: expect.any(AbortSignal) })
    expect(wrapper.emitted('load')).toBeUndefined()
    const review = wrapper.get('section[aria-labelledby]')
    expect(review.get('p.line-clamp-3').element.textContent).toBe(note)
    expect(review.find('textarea').exists()).toBe(false)
  })

  it('cancels the previous request when a different read opens', async () => {
    let finishFirst: (response: Response) => void = () => {}
    vi.mocked(api)
      .mockReturnValueOnce(new Promise<Response>((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce(Response.json({ personalNote: 'Second review' }))
    const wrapper = mountNotes(item({}))
    const firstSignal = vi.mocked(api).mock.calls[0]?.[1]?.signal

    await wrapper.setProps({ item: item({ id: 2, bookId: 11 }) })
    finishFirst(Response.json({ personalNote: 'First review' }))
    await flushPromises()

    expect(firstSignal?.aborted).toBe(true)
    expect(wrapper.text()).toContain('Second review')
    expect(wrapper.text()).not.toContain('First review')
  })

  it('omits the review on a removed book', () => {
    const wrapper = mountNotes(item({ bookId: null }))

    expect(api).not.toHaveBeenCalled()
    expect(wrapper.find('section[aria-labelledby]').exists()).toBe(false)
  })
})

describe('HistoryReadNotes link to the Timeline', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
  })

  const timeline = (read: Partial<ReadingHistoryItem>) =>
    mountNotes(item(read))
      .findAllComponents(RouterLinkStub)
      .find((link) => link.text() === 'Timeline')
      ?.props('to') as unknown

  it('opens on the day the read began and runs forwards to its end', () => {
    expect(timeline({})).toEqual({ name: 'reading-timeline', query: { book: '10', order: 'oldest', day: '2025-12-15' } })
  })

  it('opens on the finish when the start is not known, and on the book alone without any date', () => {
    expect(timeline({ startedOn: null })).toEqual({ name: 'reading-timeline', query: { book: '10', order: 'oldest', day: '2026-01-10' } })
    expect(timeline({ startedOn: null, endedOn: null })).toEqual({ name: 'reading-timeline', query: { book: '10', order: 'oldest' } })
  })

  it('opens on the finish day of a read whose book was removed, and is left out when that has none', () => {
    expect(timeline({ bookId: null })).toEqual({ name: 'reading-timeline', query: { day: '2026-01-10' } })
    expect(timeline({ bookId: null, endedOn: null })).toBeUndefined()
  })
})

describe('HistoryReadNotes CAWPILE', () => {
  const scored: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }
  const persist = vi.fn<CawpilePersist>().mockResolvedValue(true)

  function setCawpile(on: boolean) {
    auth.settings = on ? { cawpileRatings: true } : {}
  }

  beforeEach(() => {
    i18n.global.locale.value = 'en'
  })

  it('shows no chip while the setting is off', () => {
    setCawpile(false)
    const wrapper = mountNotes(item({ rating: 4, cawpile: scored }), persist)

    expect(wrapper.find('[data-cawpile-chip]').exists()).toBe(false)
  })

  it('shows the chip beside the stars of an open read in every state', () => {
    setCawpile(true)

    expect(
      mountNotes(item({ rating: 4, cawpile: scored }), persist)
        .get('[data-cawpile-chip]')
        .attributes('aria-label'),
    ).toBe('CAWPILE score 8.4 out of 10')
    expect(
      mountNotes(item({ rating: null, cawpile: null }), persist)
        .get('[data-cawpile-chip]')
        .attributes('aria-label'),
    ).toBe('Rate with CAWPILE')
    expect(
      mountNotes(item({ rating: 5, cawpile: scored }), persist)
        .get('[data-cawpile-chip]')
        .attributes('aria-label'),
    ).toBe('CAWPILE score 8.4 out of 10, stars changed by hand')
  })
})
