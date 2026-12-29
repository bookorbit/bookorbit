import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { SharedChannel } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { SHARED_FORM, webhookChannel } from '../testing/channel-fixtures'
import WebhookForm from './WebhookForm.vue'
import { webhookService } from './webhook'

function mountForm(saved: SharedChannel | null, problems = {}, context = SHARED_FORM) {
  const wrapper = mount(WebhookForm, {
    attachTo: document.body,
    props: {
      draft: webhookService.draft(saved, context),
      saved,
      problems,
      context,
      'onUpdate:draft': (draft) => void wrapper.setProps({ draft }),
    },
  })
  return wrapper
}

const button = (wrapper: ReturnType<typeof mountForm>, name: string) =>
  wrapper.findAll('button').find((item) => [item.text(), item.attributes('aria-label')].includes(name))!

describe('WebhookForm', () => {
  beforeEach(async () => {
    document.body.innerHTML = ''
    await activateI18nLocale('en')
  })

  it('suggests a home address only where one can be reached', () => {
    const suggested = (context = SHARED_FORM) => mountForm(null, {}, context).get('#channel-webhook-url').attributes('placeholder')

    expect(suggested()).toContain('homeassistant.local')
    expect(suggested({ ...SHARED_FORM, kind: 'personal' })).toBe('https://hooks.example.com/books')
  })

  it('makes a new secret, says so at the field, and can go back to the saved one', async () => {
    const wrapper = mountForm(webhookChannel())
    await button(wrapper, 'Replace: Signing secret').trigger('click')
    await button(wrapper, 'Make a new secret').trigger('click')
    expect(wrapper.props('draft').signingSecret.value).toMatch(/^whsec_/)
    expect(wrapper.get('[role="status"]').text()).toBe('A new secret is filled in. Copy it to the receiver now: after saving, it is not shown again.')

    await wrapper.get('#channel-webhook-secret').setValue('whsec_other')
    expect(wrapper.get('[role="status"]').text()).toBe('')

    await button(wrapper, 'Keep the saved one').trigger('click')
    expect(wrapper.props('draft').signingSecret).toEqual({ keep: true, value: '' })
    await flushPromises()
    expect(document.activeElement?.id).toBe('channel-webhook-secret')
  })

  it('asks for the secret again once the address is another one', async () => {
    const wrapper = mountForm(webhookChannel())
    await button(wrapper, 'Replace: Address').trigger('click')

    expect(wrapper.get('#channel-webhook-secret').attributes('readonly')).toBeUndefined()
    expect(wrapper.findAll('button').filter((item) => item.text() === 'Keep the saved one')).toHaveLength(1)
    expect(wrapper.text()).toContain('The saved secrets belong to the other address.')
    expect(wrapper.text()).toContain('The saved one was for the other address.')
    expect(wrapper.text()).toContain('The saved values were for the other address.')
    expect(wrapper.get('#channel-header-1-value').attributes('aria-describedby')).toBe('channel-headers-hint')

    await button(wrapper, 'Keep the saved one').trigger('click')
    await flushPromises()
    expect(document.activeElement?.id).toBe('channel-webhook-url')
    expect(wrapper.text()).not.toContain('for the other address')
  })

  it('says of a new channel that the secret is shown only now', () => {
    expect(mountForm(null).text()).toContain('Copy it to the receiver now: after saving, it is not shown again.')
  })

  it('marks the values when only the server finds something wrong with the headers', () => {
    const wrapper = mountForm(webhookChannel(), { headers: 'notificationChannels.form.problems.headersInvalid' })

    expect(wrapper.get('#channel-header-1-value').attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('#channel-header-1-name').attributes('aria-invalid')).toBeUndefined()
  })

  it('moves the focus to a new header, and back when it is removed', async () => {
    const wrapper = mountForm(null)
    await button(wrapper, 'Add a header').trigger('click')
    expect(document.activeElement?.id).toBe('channel-header-1-name')

    await button(wrapper, 'Remove this header').trigger('click')
    expect(document.activeElement?.textContent).toContain('Add a header')
  })
})
