import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadingHistoryItem } from '@bookorbit/types'
import { api } from '@/lib/api'
import HistoryReadNotes from '../components/HistoryReadNotes.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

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

function mountNotes(read: ReadingHistoryItem) {
  return mount(HistoryReadNotes, {
    props: { item: read, marks: undefined, ratingBusy: false },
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
