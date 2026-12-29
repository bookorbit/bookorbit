import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { DISCOVERY_MAX_PICKED } from '@bookorbit/types'
import { i18n } from '@/i18n'
import DiscoverSeedPicker from '../components/page/DiscoverSeedPicker.vue'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>() }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/collection/composables/useCollections', () => ({
  useCollections: () => ({ collections: ref([{ id: 3, name: 'Autumn Reads' }]), loaded: ref(true), fetchCollections: vi.fn<() => Promise<void>>() }),
}))
vi.mock('@/features/smart-scope/composables/useSmartScopes', () => ({
  useSmartScopes: () => ({ smartScopes: ref([]), loaded: ref(true), fetchSmartScopes: vi.fn<() => Promise<void>>() }),
}))

const stubs = {
  Popover: { template: '<div><slot /></div>' },
  PopoverTrigger: { template: '<div><slot /></div>' },
  PopoverContent: { template: '<div data-testid="content"><slot /></div>' },
}
async function search(wrapper: ReturnType<typeof mount>, text: string) {
  await wrapper.get('input[type="search"]').setValue(text)
  await vi.advanceTimersByTimeAsync(300)
  await flushPromises()
}
const books = Array.from({ length: DISCOVERY_MAX_PICKED + 1 }, (_, index) => ({ id: index + 1, title: `Book ${index + 1}`, libraryName: 'Main' }))

describe('Discover seed picker', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
    vi.useFakeTimers()
    mocks.api.mockReset().mockResolvedValue({ ok: true, json: async () => books })
  })
  afterEach(() => vi.useRealTimers())

  it('marks a found book as chosen in its own row and keeps the way to use it in view', async () => {
    const wrapper = mount(DiscoverSeedPicker, { props: { choice: { kind: 'library' } }, global: { stubs } })
    expect(wrapper.find('[data-testid="discover-picked"]').exists()).toBe(false)
    await search(wrapper, 'book')
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/search?q=book&limit=8', expect.anything())

    const rows = () => wrapper.findAll('[data-testid="discover-found-book"]')
    await rows()[1]!.trigger('click')
    await rows()[0]!.trigger('click')
    expect(rows()[1]!.attributes('aria-pressed')).toBe('true')
    const footer = wrapper.get('[data-testid="discover-picked"]')
    expect(footer.text()).toContain('Book 2')
    expect(footer.text()).toContain('Use 2 books')

    await rows()[1]!.trigger('click')
    expect(rows()[1]!.attributes('aria-pressed')).toBe('false')
    await wrapper.get('[data-testid="discover-picked"] button.w-full').trigger('click')
    expect(wrapper.emitted('choose')).toEqual([[{ kind: 'books', ids: [1] }]])
  })

  it('stops adding at the most a lookup takes, but still lets a chosen book go', async () => {
    const wrapper = mount(DiscoverSeedPicker, { props: { choice: { kind: 'library' } }, global: { stubs } })
    await search(wrapper, 'book')
    const rows = () => wrapper.findAll('[data-testid="discover-found-book"]')
    for (const row of rows()) await row.trigger('click')
    expect(rows().filter((row) => row.attributes('aria-pressed') === 'true')).toHaveLength(DISCOVERY_MAX_PICKED)
    expect(rows().at(-1)!.attributes('disabled')).toBeDefined()
    expect(rows()[0]!.attributes('disabled')).toBeUndefined()
  })

  it('says when nothing in the library matches', async () => {
    mocks.api.mockResolvedValue({ ok: true, json: async () => [] })
    const wrapper = mount(DiscoverSeedPicker, { props: { choice: { kind: 'library' } }, global: { stubs } })
    await search(wrapper, 'gift')
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/search?q=gift&limit=8', expect.anything())
    expect(wrapper.text()).toContain('No books in your library match.')
  })
})
