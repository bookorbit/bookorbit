import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, shallowRef } from 'vue'
import { flushPromises } from '@vue/test-utils'
import * as names from '../../api/names'
import { parseNamesAddress } from '../lib/address'
import { useNamesList } from './useNamesList'

vi.mock('../../api/names', () => ({
  fetchBlockedGenres: vi.fn<() => unknown>(),
  fetchKeptApart: vi.fn<() => unknown>(),
  fetchLookAlikes: vi.fn<() => unknown>(),
  fetchNameRules: vi.fn<() => unknown>(),
  fetchNames: vi.fn<() => unknown>(),
  fetchNamesSummary: vi.fn<() => unknown>(),
  fetchSameNames: vi.fn<() => unknown>(),
}))
const api = vi.mocked(names)
const counts = { all: 3, same: 1, similar: 0, several: 0, empty: 0 }
const page = (total: number) => ({ items: [], total, page: 1, pageSize: 50, counts, checkedAt: '' })

describe('useNamesList', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchNames.mockResolvedValue(page(3))
    api.fetchSameNames.mockResolvedValue({ groups: [], total: 0, counts, checkedAt: '' })
    api.fetchNameRules.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50, rememberMerges: true })
  })

  function setup(query = {}) {
    const address = shallowRef(parseNamesAddress(query))
    const list = effectScope().run(() => useNamesList(address))!
    return { address, list }
  }

  it('asks for the page the address names', async () => {
    const { list } = setup({ type: 'genre', filter: 'empty', q: 'fan', page: '2' })
    await list.load()
    expect(api.fetchNames).toHaveBeenCalledWith(
      'genre',
      { filter: 'empty', search: 'fan', page: 2, pageSize: 50, sort: 'name', order: 'asc' },
      expect.any(AbortSignal),
    )
    expect(list.content.value).toMatchObject({ shape: 'rows', kind: 'genre', filter: 'empty', search: 'fan' })
    expect(list.counts.value).toEqual(counts)
  })

  it('does not load the list again when only the open name changes', async () => {
    const { address } = setup()
    address.value = { ...address.value, openId: 4 }
    await nextTick()
    expect(api.fetchNames).not.toHaveBeenCalled()
  })

  it('knows that the table still shows the last filter until the new one arrives', async () => {
    const { address, list } = setup()
    await list.load()
    expect(list.outdated.value).toBe(false)
    address.value = parseNamesAddress({ filter: 'same' })
    expect(list.outdated.value).toBe(true)
    await flushPromises()
    expect(list.outdated.value).toBe(false)
    expect(list.content.value!.shape).toBe('same')
  })

  it('shows the newest answer when an older one comes later', async () => {
    let answerOld!: (value: ReturnType<typeof page>) => void
    api.fetchNames.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)))
    const { address, list } = setup({ q: 'a' })
    const old = list.load()
    address.value = parseNamesAddress({ q: 'ab' })
    await flushPromises()
    answerOld(page(99))
    await old
    expect(list.content.value).toMatchObject({ search: 'ab', data: { total: 3 } })
    expect(list.loading.value).toBe(false)
  })

  it('keeps the numbers of the kind while another one loads, and says when loading failed', async () => {
    const { address, list } = setup()
    await list.load()
    address.value = parseNamesAddress({ type: 'merges' })
    await flushPromises()
    expect(list.content.value!.shape).toBe('merges')
    api.fetchNames.mockRejectedValueOnce(new Error('offline'))
    address.value = parseNamesAddress({ type: 'tag' })
    await flushPromises()
    expect(list.counts.value).toBeNull()
    expect(list.failed.value).toBe(true)
    expect(list.outdated.value).toBe(true)
  })
})
