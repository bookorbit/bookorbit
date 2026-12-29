import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import type { DashboardOptions } from '../../../composables/useDashboardDraft'

const state = vi.hoisted(() => ({ isDemo: null as unknown as { value: boolean } }))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({
    libraries: ref([
      { id: 1, name: 'Novels' },
      { id: 2, name: 'Comics' },
    ]),
  }),
}))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ isDemoRestrictedAccount: state.isDemo }) }))

import ArrangeOptions from '../ArrangeOptions.vue'

enableAutoUnmount(afterEach)

const slot = { template: '<div><slot /></div>' }
function show(overrides: Partial<DashboardOptions> = {}) {
  const options: DashboardOptions = { libraryIds: null, shelfLayout: 'wide', syncShelves: false, ...overrides }
  const wrapper = mount(ArrangeOptions, {
    props: {
      open: true,
      options,
      'onUpdate:options': (next: DashboardOptions) => wrapper.setProps({ options: next }),
    },
    global: { stubs: { Sheet: slot, SheetContent: slot, SheetHeader: slot, SheetTitle: slot, SheetDescription: slot } },
  })
  return wrapper
}
const boxes = (wrapper: ReturnType<typeof show>) => wrapper.findAll<HTMLInputElement>('input[type="checkbox"]')

describe('ArrangeOptions', () => {
  beforeEach(() => {
    state.isDemo = ref(false)
  })

  it('lists the libraries only once the dashboard follows a choice of them', async () => {
    const wrapper = show()
    expect(boxes(wrapper)).toHaveLength(0)

    await wrapper.get('[role="switch"][aria-label="All accessible libraries"]').trigger('click')

    expect(boxes(wrapper).map((box) => box.element.checked)).toEqual([true, true])
    await boxes(wrapper)[1]!.trigger('change')
    expect(wrapper.props('options')).toMatchObject({ libraryIds: [1] })
  })

  it('keeps the last library, since a dashboard of none is empty', () => {
    const [novels, comics] = boxes(show({ libraryIds: [1] }))

    expect(novels!.element.disabled).toBe(true)
    expect(comics!.element.disabled).toBe(false)
  })

  it('switches the shelf layout and the sync', async () => {
    const wrapper = show()

    await wrapper
      .findAll('button')
      .find((button) => button.text().startsWith('Two columns'))!
      .trigger('click')
    await wrapper.get('[role="switch"][aria-label="Sync shelves across sessions"]').trigger('click')

    expect(wrapper.props('options')).toMatchObject({ shelfLayout: 'two-columns', syncShelves: true })
  })

  it('offers no sync to the demo account', () => {
    state.isDemo.value = true

    expect(show().find('[aria-label="Sync shelves across sessions"]').exists()).toBe(false)
  })
})
