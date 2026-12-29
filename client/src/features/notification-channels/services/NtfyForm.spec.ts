import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { SharedChannel } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { SHARED_FORM, sharedChannel } from '../testing/channel-fixtures'
import NtfyForm from './NtfyForm.vue'
import { ntfyService } from './ntfy'

function mountForm(saved: SharedChannel | null) {
  const wrapper = mount(NtfyForm, {
    attachTo: document.body,
    props: {
      draft: ntfyService.draft(saved, SHARED_FORM),
      saved,
      problems: {},
      context: SHARED_FORM,
      'onUpdate:draft': (draft) => void wrapper.setProps({ draft }),
    },
  })
  return wrapper
}

type Form = ReturnType<typeof mountForm>
const button = (wrapper: Form, name: string) => wrapper.findAll('button').find((item) => [item.text(), item.attributes('aria-label')].includes(name))
async function press(wrapper: Form, name: string) {
  await button(wrapper, name)!.trigger('click')
  await flushPromises()
}
const token = (wrapper: Form) => wrapper.get<HTMLInputElement>('#channel-ntfy-token')

describe('NtfyForm', () => {
  beforeEach(async () => {
    document.body.innerHTML = ''
    await activateI18nLocale('en')
  })

  it('asks for the token at once when the server changes, and has it back with the old address', async () => {
    const wrapper = mountForm(sharedChannel())
    await wrapper.get('#channel-ntfy-server').setValue('http://ntfy.home.test')
    expect(token(wrapper).element.value).toBe('')
    expect(token(wrapper).attributes('readonly')).toBeUndefined()
    expect(wrapper.text()).toContain('The saved token was for https://ntfy.home.test.')

    await wrapper.get('#channel-ntfy-server').setValue('https://ntfy.home.test')
    expect(token(wrapper).attributes('readonly')).toBeDefined()
    expect(wrapper.props('draft').token.keep).toBe(true)
  })

  it('goes on without a token only when that is chosen', async () => {
    const wrapper = mountForm(sharedChannel())
    await wrapper.get('#channel-ntfy-server').setValue('https://elsewhere.test')
    await press(wrapper, 'Send without a token')

    expect(wrapper.props('draft').token).toEqual({ keep: false, value: '', none: true })
    expect(token(wrapper).element.value).toBe('No token')
    expect(document.activeElement).toBe(token(wrapper).element)
    expect(button(wrapper, 'Send without a token')).toBeUndefined()
  })

  it('goes back to the saved token, with the focus in its field', async () => {
    const wrapper = mountForm(sharedChannel())
    await press(wrapper, 'Replace: Access token')
    await press(wrapper, 'Keep the saved one')

    expect(wrapper.props('draft').token).toEqual({ keep: true, value: '' })
    expect(document.activeElement).toBe(token(wrapper).element)
  })

  it('asks nothing about a token for a new channel', () => {
    expect(button(mountForm(null), 'Send without a token')).toBeUndefined()
  })
})
