import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { activateI18nLocale } from '@/i18n'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import TimelineToolbar from '../components/TimelineToolbar.vue'
import type { TimelineFilters } from '../composables/useTimelineFilters'
import { button, findButton } from './fixtures'

vi.mock('@/lib/api', () => ({
  api: vi.fn<() => Promise<Response>>(async () =>
    Response.json([
      { id: 1, name: 'Novels' },
      { id: 2, name: 'Comics' },
    ]),
  ),
}))

const NONE: TimelineFilters = { libraryId: null, search: '', bookId: null, medium: null, device: null, order: 'newest' }

async function mountToolbar(filters: Partial<TimelineFilters> = {}, bookTitle: string | null = null) {
  const wrapper = mount(TimelineToolbar, { props: { filters: { ...NONE, ...filters }, search: filters.search ?? '', bookTitle } })
  await flushPromises()
  const list = (name: string) => wrapper.get<HTMLSelectElement>(`select[aria-label="${name}"]`)
  const options = (name: string) => [...list(name).element.options].map((option) => option.text)
  const chosen = (name: string) => list(name).element.selectedOptions[0]?.text
  return { wrapper, list, options, chosen, changes: () => wrapper.emitted('change') }
}

describe('TimelineToolbar', () => {
  beforeEach(() => {
    activateI18nLocale('en')
    resetLibraries()
  })

  it('takes a search over titles and authors, and clears it', async () => {
    const { wrapper } = await mountToolbar()
    const box = wrapper.get('input[aria-label="Search titles and authors"]')
    expect(findButton(wrapper, 'Clear search')).toBeUndefined()

    await box.setValue('dune')
    expect(wrapper.emitted('update:search')).toEqual([['dune']])

    await wrapper.setProps({ search: 'dune' })
    await button(wrapper, 'Clear search').trigger('click')
    expect(wrapper.emitted('update:search')).toEqual([['dune'], ['']])
  })

  it('names the one book shown in place of the search, and lets go of it', async () => {
    const { wrapper, changes } = await mountToolbar({ bookId: 10 }, 'Dune')
    expect(wrapper.find('input').exists()).toBe(false)
    const chip = button(wrapper, 'Show every book, not only Dune')
    expect(chip.text()).toBe('Dune')
    await chip.trigger('click')
    expect(changes()).toEqual([[{ bookId: null }]])
  })

  it('switches between all, read and listened', async () => {
    const { wrapper, changes } = await mountToolbar({ medium: 'reading' })
    const pressed = () => ['All', 'Read', 'Listened'].map((name) => button(wrapper, name).attributes('aria-pressed'))
    expect(wrapper.find('[role="group"][aria-label="Reading or listening"]').exists()).toBe(true)
    expect(pressed()).toEqual(['false', 'true', 'false'])

    await button(wrapper, 'Listened').trigger('click')
    await button(wrapper, 'All').trigger('click')
    expect(changes()).toEqual([[{ medium: 'listening' }], [{ medium: null }]])

    await wrapper.setProps({ filters: NONE })
    expect(pressed()).toEqual(['true', 'false', 'false'])
  })

  it('offers every library the reader sees', async () => {
    const { list, options, chosen, changes } = await mountToolbar()
    expect(options('Library')).toEqual(['All libraries', 'Novels', 'Comics'])
    expect(chosen('Library')).toBe('All libraries')
    await list('Library').setValue('2')
    await list('Library').setValue('')
    expect(changes()).toEqual([[{ libraryId: 2 }], [{ libraryId: null }]])
  })

  it('shows the library from the address once the libraries are there', async () => {
    expect((await mountToolbar({ libraryId: 2 })).chosen('Library')).toBe('Comics')
  })

  it('offers every device, sessions without one included', async () => {
    const { list, options, changes } = await mountToolbar()
    expect(options('Device')).toEqual([
      'All devices',
      'Web',
      'iPhone and iPad',
      'Apple Watch',
      'Android',
      'KOReader',
      'Added by hand',
      'Kobo',
      'Unknown device',
    ])
    await list('Device').setValue('watchos')
    await list('Device').setValue('unknown')
    await list('Device').setValue('')
    expect(changes()).toEqual([[{ device: 'watchos' }], [{ device: 'unknown' }], [{ device: null }]])
  })

  it('switches the order', async () => {
    const { list, options, chosen, changes } = await mountToolbar({ order: 'oldest' })
    expect(options('Order')).toEqual(['Newest first', 'Oldest first'])
    expect(chosen('Order')).toBe('Oldest first')
    await list('Order').setValue('newest')
    expect(changes()).toEqual([[{ order: 'newest' }]])
  })

  it('unfolds the filters on a narrow screen and counts those that are on', async () => {
    const { wrapper } = await mountToolbar({ libraryId: 2, device: 'kobo', search: 'dune', order: 'oldest' })
    const toggle = () => button(wrapper, /^Filters/)
    expect(toggle().text()).toMatch(/^Filters\s*2$/)
    expect(toggle().attributes('aria-expanded')).toBe('false')
    expect(wrapper.find(`[id="${toggle().attributes('aria-controls')}"]`).exists()).toBe(true)
    await toggle().trigger('click')
    expect(toggle().attributes('aria-expanded')).toBe('true')

    await wrapper.setProps({ filters: NONE })
    expect(toggle().text()).toBe('Filters')
  })
})
