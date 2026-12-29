import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SharedChannel } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { SHARED_FORM, sharedChannel } from '../testing/channel-fixtures'
import { button } from '../testing/page'
import AppriseForm from './AppriseForm.vue'
import { appriseService, type AppriseDraft } from './apprise'

const saved = (hasPassword: boolean) =>
  sharedChannel({
    service: 'apprise',
    ntfy: undefined,
    apprise: { server: 'https://apprise.home.test', tags: '', username: hasPassword ? 'sam' : '', hasSecret: true, hasPassword },
  })
let wrapper: VueWrapper
let draft: AppriseDraft

function mountForm(channel: SharedChannel | null) {
  draft = appriseService.draft(channel, SHARED_FORM)
  wrapper = mount(AppriseForm, {
    attachTo: document.body,
    props: {
      draft,
      saved: channel,
      problems: {},
      context: SHARED_FORM,
      'onUpdate:draft': (next: AppriseDraft) => {
        draft = next
        void wrapper.setProps({ draft })
      },
    },
  })
}
const login = () => wrapper.find('#channel-apprise-username')

describe('AppriseForm', () => {
  beforeEach(() => activateI18nLocale('en'))
  afterEach(() => wrapper.unmount())

  it('asks for a login only when somebody says that the server wants one', async () => {
    mountForm(null)
    expect(login().exists()).toBe(false)
    button('This server asks for a login').click()
    await flushPromises()

    expect(document.activeElement).toBe(login().element)
  })

  it('shows the login that is saved, and the one a test found missing', async () => {
    mountForm(saved(true))
    expect(login().exists()).toBe(true)
    wrapper.unmount()

    mountForm(saved(false))
    expect(login().exists()).toBe(false)
    await wrapper.setProps({ problems: appriseService.testProblem!('unauthorized') })
    expect(login().exists()).toBe(true)
    expect(wrapper.get('[role="alert"]').text()).toContain('The server asks for a login')
  })

  it('says for which server the key was saved once another one is typed', async () => {
    mountForm(saved(false))
    await wrapper.get('#channel-apprise-server').setValue('https://elsewhere.test')

    expect(wrapper.text()).toContain('The saved key was for https://apprise.home.test.')
    expect(wrapper.get<HTMLInputElement>('#channel-apprise-key').attributes('readonly')).toBeUndefined()
  })
})
