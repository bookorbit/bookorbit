import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import { i18n } from '@/i18n'
import WidgetSwitch from './WidgetSwitch.vue'

function show(at: number, total: number) {
  return mount(WidgetSwitch, {
    props: { modelValue: at, total },
    global: { plugins: [i18n] },
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

describe('WidgetSwitch', () => {
  it.each([
    [0, 'Next', 1],
    [2, 'Next', 0],
    [1, 'Previous', 0],
    [0, 'Previous', 2],
  ])('goes from %i with "%s" to %i', async (at, name, next) => {
    const wrapper = show(at, 3)

    await wrapper.get(`button[aria-label="${name}"]`).trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([[next]])
  })

  it('says which one is shown', () => {
    expect(show(1, 3).text()).toBe('2 of 3')
  })

  it('is not there when there is nothing to go through', () => {
    expect(show(0, 1).find('button').exists()).toBe(false)
  })
})
