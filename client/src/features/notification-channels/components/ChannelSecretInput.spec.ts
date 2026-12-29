import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import { activateI18nLocale } from '@/i18n'
import { SECRET_INPUT_ATTRS } from '@/lib/secret-input'

const copyToClipboard = vi.hoisted(() => vi.fn<(text: string) => Promise<boolean>>())
vi.mock('@/lib/clipboard', () => ({ copyToClipboard }))
vi.mock('vue-sonner', () => ({
  toast: { success: vi.fn<(title: string, options?: unknown) => void>(), error: vi.fn<(title: string, options?: unknown) => void>() },
}))

import ChannelSecretInput from './ChannelSecretInput.vue'

function mountInput(props: Partial<InstanceType<typeof ChannelSecretInput>['$props']> = {}) {
  const wrapper = mount(ChannelSecretInput, {
    attachTo: document.body,
    props: {
      modelValue: { keep: false, value: '' },
      inputId: 'secret',
      label: 'Access token',
      saved: false,
      'onUpdate:modelValue': (modelValue) => void wrapper.setProps({ modelValue }),
      ...props,
    },
  })
  return wrapper
}

const button = (wrapper: ReturnType<typeof mountInput>, name: string) =>
  wrapper.findAll('button').find((item) => (item.attributes('aria-label') ?? item.text()) === name)!

describe('ChannelSecretInput', () => {
  beforeEach(() => activateI18nLocale('en'))

  it('shows a saved secret as set, and offers only to replace it', async () => {
    const wrapper = mountInput({ saved: true, modelValue: { keep: true, value: '' } })
    expect(wrapper.get('input').attributes('readonly')).toBeDefined()
    expect(wrapper.findAll('button')).toHaveLength(1)

    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.props('modelValue')).toEqual({ keep: false, value: '' })
    expect(document.activeElement).toBe(wrapper.get('input').element)
    wrapper.unmount()
  })

  it('hides what is typed until it is asked to show it', async () => {
    const wrapper = mountInput()
    await wrapper.get('input').setValue('tk_1')
    expect(wrapper.get('input').classes()).toContain('input-secret')

    await button(wrapper, 'Show: Access token').trigger('click')
    expect(wrapper.get('input').classes()).not.toContain('input-secret')
    wrapper.unmount()
  })

  it('keeps browsers and password managers from storing it', () => {
    const wrapper = mountInput()
    expect(wrapper.get('input').attributes()).toMatchObject({ type: 'text', ...SECRET_INPUT_ATTRS })
    wrapper.unmount()
  })

  it('says when there is none on purpose, and lets one be typed after all', async () => {
    const wrapper = mountInput({ noneText: 'No token', modelValue: { keep: false, value: '', none: true } })
    expect(wrapper.get('input').element.value).toBe('No token')
    expect(wrapper.get('input').attributes('readonly')).toBeDefined()

    await button(wrapper, 'Replace: Access token').trigger('click')
    expect(wrapper.props('modelValue')).toEqual({ keep: false, value: '' })
    wrapper.unmount()
  })

  it('copies what is in the field', async () => {
    copyToClipboard.mockResolvedValue(true)
    const wrapper = mountInput({ copyable: true, modelValue: { keep: false, value: 'whsec_1' } })
    await button(wrapper, 'Copy').trigger('click')

    expect(copyToClipboard).toHaveBeenCalledWith('whsec_1')
    wrapper.unmount()
  })
})
