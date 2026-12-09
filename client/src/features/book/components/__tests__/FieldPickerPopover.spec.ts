import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import FieldPickerPopover from '../sort-filter/FieldPickerPopover.vue'

const passthrough = { template: '<div><slot /></div>' }

const stubs = {
  Popover: passthrough,
  PopoverTrigger: passthrough,
  PopoverContent: { name: 'PopoverContent', emits: ['closeAutoFocus'], template: '<div><slot /></div>' },
  FieldListbox: { name: 'FieldListbox', emits: ['pick'], template: '<div />' },
}

function mountPicker() {
  return mount(FieldPickerPopover, {
    props: { open: true, groups: [], title: 'Add filter', placeholder: 'Filter by', searchLabel: 'Find a field', listLabel: 'Fields' },
    slots: { trigger: '<button type="button">Add filter</button>' },
    global: { stubs },
  })
}

function close(wrapper: ReturnType<typeof mountPicker>) {
  const event = new Event('focusout', { cancelable: true })
  wrapper.getComponent({ name: 'PopoverContent' }).vm.$emit('closeAutoFocus', event)
  return event
}

describe('FieldPickerPopover', () => {
  it('lets focus return to its trigger when it closes without a pick', () => {
    expect(close(mountPicker()).defaultPrevented).toBe(false)
  })

  it('keeps focus where the host moves it after a pick, then returns it again on the next close without one', () => {
    const wrapper = mountPicker()

    wrapper.getComponent({ name: 'FieldListbox' }).vm.$emit('pick', 'title')

    expect(wrapper.emitted('pick')).toEqual([['title']])
    expect(close(wrapper).defaultPrevented).toBe(true)
    expect(close(wrapper).defaultPrevented).toBe(false)
  })
})
