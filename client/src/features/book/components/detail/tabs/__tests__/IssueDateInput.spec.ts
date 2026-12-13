import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import type { IssueDate } from '@bookorbit/types'
import IssueDateInput from '../IssueDateInput.vue'

const december: IssueDate = { date: '1930-12-01', precision: 'month', endDate: null }

function mountInput(modelValue: IssueDate | null = december) {
  const wrapper = mount(IssueDateInput, { props: { modelValue, 'onUpdate:modelValue': (value) => wrapper.setProps({ modelValue: value }) } })
  return wrapper
}

describe('IssueDateInput', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
  })

  it('writes the date as exactly as it is known', () => {
    const value = (date: IssueDate) => mountInput(date).get('input').element.value

    expect(value(december)).toBe('December 1930')
    expect(value({ date: '1927-03-12', precision: 'day', endDate: null })).toBe('Mar 12, 1927')
    expect(value({ date: '1927-01-01', precision: 'year', endDate: null })).toBe('1927')
  })

  it('reads what is typed and keeps the text while it is being typed', async () => {
    const wrapper = mountInput()
    const input = wrapper.get('input')

    await input.setValue('Mar 12, 1927')

    expect(wrapper.emitted('update:modelValue')!.at(-1)).toEqual([{ date: '1927-03-12', precision: 'day', endDate: null }])
    expect(input.element.value).toBe('Mar 12, 1927')
  })

  it('says what it cannot read, keeps the last date and lets the form know', async () => {
    const wrapper = mountInput()
    const input = wrapper.get('input')

    await input.setValue('sometime soon')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.emitted('update:invalid')).toEqual([[true]])
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(wrapper.get(`#${CSS.escape(input.attributes('aria-describedby')!)}`).attributes('role')).toBe('alert')

    await input.setValue('1930')
    expect(wrapper.emitted('update:invalid')!.at(-1)).toEqual([false])
  })

  it('clears the date when emptied and follows a reset from outside', async () => {
    const wrapper = mountInput()

    await wrapper.get('input').setValue('')
    expect(wrapper.emitted('update:modelValue')!.at(-1)).toEqual([null])

    await wrapper.setProps({ modelValue: december })
    expect(wrapper.get('input').element.value).toBe('December 1930')
  })
})
