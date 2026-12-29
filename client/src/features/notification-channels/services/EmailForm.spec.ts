import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharedChannel } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import type { listMailServers } from '../api/email-channels'
import { SHARED_FORM, emailChannel } from '../testing/channel-fixtures'
import { button } from '../testing/page'
import type { FieldProblems } from './channel-service'
import { emailService, type EmailDraft } from './email'

const api = vi.hoisted(() => ({ listMailServers: vi.fn<typeof listMailServers>() }))
vi.mock('../api/email-channels', () => api)

import EmailForm from './EmailForm.vue'

const HOUSE = { id: 4, name: 'House mail', isSystem: false }
const SYSTEM = { id: 7, name: 'Server mail', isSystem: true }
let wrapper: VueWrapper
let draft: EmailDraft
const settled = vi.fn<(draft: EmailDraft) => void>()
const typed = vi.fn<(draft: EmailDraft) => void>()

async function mountForm(saved: SharedChannel | null, problems: FieldProblems = {}) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'settings-email', component: { template: '<div />' } }] })
  draft = emailService.draft(saved, SHARED_FORM)
  const take = (report: typeof settled) => (next: EmailDraft) => {
    report(next)
    draft = next
    void wrapper.setProps({ draft })
  }
  wrapper = mount(EmailForm, {
    attachTo: document.body,
    global: { plugins: [router] },
    props: { draft, saved, problems, context: SHARED_FORM, 'onUpdate:draft': take(typed), onSettle: take(settled) },
  })
  await flushPromises()
}
const addresses = () => wrapper.get<HTMLInputElement>('#channel-email-addresses')

describe('EmailForm', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await activateI18nLocale('en')
    api.listMailServers.mockResolvedValue([HOUSE, SYSTEM])
  })
  afterEach(() => wrapper.unmount())

  it('starts with the mail server BookOrbit itself uses, which is nothing anybody typed', async () => {
    await mountForm(null)

    expect(settled).toHaveBeenCalledExactlyOnceWith({ mailServerId: 7, addresses: [] })
    expect(typed).not.toHaveBeenCalled()
    expect(wrapper.get('option:checked').text()).toBe("Server mail (the server's own)")
  })

  it('leaves the choice open among several that are nobody’s own, and takes the only one', async () => {
    api.listMailServers.mockResolvedValue([HOUSE, { ...HOUSE, id: 5, name: 'Other' }])
    await mountForm(null)
    expect(settled).not.toHaveBeenCalled()
    wrapper.unmount()

    api.listMailServers.mockResolvedValue([HOUSE])
    await mountForm(null)
    expect(draft.mailServerId).toBe(4)
  })

  it('keeps the one a channel was saved with, and has it picked again when that is gone', async () => {
    await mountForm(emailChannel())
    expect(settled).not.toHaveBeenCalled()
    wrapper.unmount()

    api.listMailServers.mockResolvedValue([SYSTEM])
    await mountForm(emailChannel())
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mailServerId: null }))
  })

  it('says what is missing when there is no mail server at all', async () => {
    api.listMailServers.mockResolvedValue([])
    await mountForm(null)

    expect(wrapper.find('select').exists()).toBe(false)
    expect(wrapper.text()).toContain('There is no mail server yet.')
    expect(wrapper.get('a').text()).toBe('Set one up under Email')
  })

  it('can read the list again when that failed', async () => {
    api.listMailServers.mockRejectedValueOnce(new ApiError('The mail servers could not be loaded.', 500, null, null))
    await mountForm(null)
    expect(wrapper.get('[role="alert"]').text()).toBe('The mail servers could not be loaded.')

    button('Retry', wrapper.element.parentElement!).click()
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(draft.mailServerId).toBe(7)
  })

  it('takes an address that was only typed, without Enter', async () => {
    await mountForm(null)
    await addresses().setValue('sam@example.com')
    expect(draft.addresses).toEqual([])

    await addresses().trigger('focusout')
    expect(draft.addresses).toEqual(['sam@example.com'])
  })

  it('takes the same address only once, however it is written', async () => {
    await mountForm(emailChannel())
    await addresses().setValue('mailto:SAM@example.com')
    await addresses().trigger('keydown', { key: 'Enter' })

    expect(draft.addresses).toEqual(['sam@example.com', 'maya@example.com'])
  })

  it('names the address that is wrong', async () => {
    await mountForm(emailChannel({ email: { mailServerId: 4, addresses: ['sam@example.com', 'maya'] } }), {
      addresses: 'notificationChannels.form.problems.addressesInvalid',
    })

    expect(wrapper.get('[role="alert"]').text()).toBe('maya is not an email address.')
  })
})
