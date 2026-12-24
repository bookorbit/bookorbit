import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { activateI18nLocale } from '@/i18n'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import HistoryToolbar from '../components/HistoryToolbar.vue'

const server = vi.hoisted(() => ({ libraries: [] as { id: number; name: string }[] }))

vi.mock('@/lib/api', () => ({ api: async () => Response.json(server.libraries) }))

async function mountToolbar(libraryId: number | null = null) {
  const wrapper = mount(HistoryToolbar, {
    props: { outcomes: ['completed'], counts: null, sort: 'newest', view: 'list', bookTitle: null, libraryId, search: '' },
  })
  const list = () => wrapper.find<HTMLSelectElement>('select[aria-label="Library"]')
  const before = list().exists()
  await flushPromises()
  return { wrapper, list, before, options: () => [...list().element.options].map((option) => option.text) }
}

const chosen = (list: { element: HTMLSelectElement }) => list.element.selectedOptions[0]?.text

beforeEach(() => {
  activateI18nLocale('en')
  resetLibraries()
  server.libraries = [
    { id: 1, name: 'Novels' },
    { id: 2, name: 'Comics' },
  ]
})

describe('HistoryToolbar library filter', () => {
  it('lists every library the reader can see, with all of them chosen at first', async () => {
    const { list, options } = await mountToolbar()
    expect(options()).toEqual(['All libraries', 'Novels', 'Comics'])
    expect(chosen(list())).toBe('All libraries')
  })

  it('picks one, and goes back to all', async () => {
    const { wrapper, list } = await mountToolbar()
    await list().setValue('2')
    expect(wrapper.emitted('library')).toEqual([[2]])

    await wrapper.setProps({ libraryId: 2 })
    expect(chosen(list())).toBe('Comics')
    await list().setValue('')
    expect(wrapper.emitted('library')).toEqual([[2], [null]])
  })

  it('shows the library a link named once the names are there', async () => {
    const { list, before } = await mountToolbar(2)
    expect(before).toBe(true)
    expect(chosen(list())).toBe('Comics')
  })

  it('is left out with a single library, unless that one is chosen', async () => {
    server.libraries = [{ id: 1, name: 'Novels' }]
    expect((await mountToolbar()).list().exists()).toBe(false)
    resetLibraries()
    const { wrapper, list } = await mountToolbar(1)
    expect(chosen(list())).toBe('Novels')
    await list().setValue('')
    expect(wrapper.emitted('library')).toEqual([[null]])
  })
})
