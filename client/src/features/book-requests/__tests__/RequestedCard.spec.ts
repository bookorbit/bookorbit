import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ref } from 'vue'
import type { BookRequestProgressEvent } from '@bookorbit/types'

const state = vi.hoisted(
  () =>
    ({
      api: vi.fn<(url: string) => Promise<unknown>>(),
      changed: null as (() => void) | null,
    }) as unknown as { api: ReturnType<typeof vi.fn>; changed: (() => void) | null; progress: Ref<Record<number, BookRequestProgressEvent>> },
)

vi.mock('@/lib/api', () => ({ api: state.api }))
vi.mock('../composables/useBookRequestProgress', async () => {
  const { ref } = await import('vue')
  state.progress = ref({})
  return {
    useBookRequestProgress: () => ({
      progressByRequest: state.progress,
      onRequestsChanged: (callback: () => void) => {
        state.changed = callback
      },
    }),
  }
})

import { i18n } from '@/i18n'
import RequestedCard from '../components/RequestedCard.vue'
import type { FollowedRequest } from '../followedRequest'

let rows: Record<number, unknown>

async function show(requests: FollowedRequest[]) {
  const wrapper = mount(RequestedCard, { props: { requests } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  rows = {}
  state.progress.value = {}
  state.api.mockReset().mockImplementation(async (url: string) => {
    const row = rows[Number(url.split('/').pop())]
    return { ok: row !== undefined, json: async () => row }
  })
})

describe('RequestedCard', () => {
  it('says what was asked for even before its details arrive', async () => {
    const wrapper = await show([{ id: 1, mediaKind: 'ebook', status: 'pending' }])
    expect(wrapper.text()).toContain('E-book requested')
    expect(wrapper.text()).toContain('Waiting for approval')
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('view')).toEqual([[1]])
  })

  it('shows a download and follows it live', async () => {
    const download = { id: 9, status: 'downloading', progressPercent: 12 }
    rows[1] = { id: 1, mediaKind: 'audiobook', status: 'downloading', download }
    const wrapper = await show([{ id: 1, mediaKind: 'audiobook', status: 'approved' }])
    expect(wrapper.text()).toContain('Audiobook on its way')
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('12')
    state.progress.value = { 1: { requestId: 1, downloadId: 9, status: 'downloading', progressPercent: 62 } as BookRequestProgressEvent }
    await flushPromises()
    expect(wrapper.text()).toContain('Downloading, 62%')
  })

  it('reads the request again when the server says it changed', async () => {
    rows[1] = { id: 1, mediaKind: 'ebook', status: 'pending', download: null }
    const wrapper = await show([{ id: 1, mediaKind: 'ebook', status: 'pending' }])
    rows[1] = { id: 1, mediaKind: 'ebook', status: 'rejected', download: null }
    state.changed!()
    await flushPromises()
    expect(wrapper.text()).toContain('E-book request stopped')
  })

  it('speaks for a pair with the half that has the most still to happen', async () => {
    rows[1] = { id: 1, mediaKind: 'ebook', status: 'available', download: null }
    rows[2] = { id: 2, mediaKind: 'audiobook', status: 'pending', download: null }
    const wrapper = await show([
      { id: 1, mediaKind: 'ebook', status: 'pending' },
      { id: 2, mediaKind: 'audiobook', status: 'pending' },
    ])
    expect(wrapper.text()).toContain('Both requested')
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('view')).toEqual([[2]])
  })

  it('opens the book once it has arrived, and keeps the request within reach', async () => {
    rows[1] = { id: 1, mediaKind: 'ebook', status: 'available', matchedBookId: 44, download: null }
    const wrapper = await show([{ id: 1, mediaKind: 'ebook', status: 'pending' }])
    const [viewRequest, openBook] = wrapper.findAll('button')
    expect([viewRequest!.text(), openBook!.text()]).toEqual(['View request', 'Open book'])
    await openBook!.trigger('click')
    expect(wrapper.emitted('openBook')).toEqual([[44]])
    await viewRequest!.trigger('click')
    expect(wrapper.emitted('view')).toEqual([[1]])
  })

  it('leads to the request when the book it arrived as is not known', async () => {
    rows[1] = { id: 1, mediaKind: 'ebook', status: 'available', matchedBookId: null, download: null }
    const wrapper = await show([{ id: 1, mediaKind: 'ebook', status: 'pending' }])
    expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['View request'])
  })
})
