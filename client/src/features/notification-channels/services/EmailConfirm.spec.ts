import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonalChannel } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import type { confirmChannel, sendChannelCode } from '../api/email-channels'
import { ownEmailChannel } from '../testing/channel-fixtures'
import { button } from '../testing/page'

const api = vi.hoisted(() => ({ sendChannelCode: vi.fn<typeof sendChannelCode>(), confirmChannel: vi.fn<typeof confirmChannel>() }))
vi.mock('../api/email-channels', () => api)
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(title: string) => void>() } }))

import EmailConfirm from './EmailConfirm.vue'

const refusal = (errorCode: string, status = 400, meta: Record<string, number> = {}) => new ApiError('no', status, errorCode, null, meta)
const confirmed = vi.fn<(channel: PersonalChannel) => void>()
const refused = vi.fn<(reason: unknown) => void>()
let wrapper: VueWrapper

async function mountStep(fresh = true) {
  wrapper = mount(EmailConfirm, {
    attachTo: document.body,
    props: { channel: ownEmailChannel(), fresh, onConfirmed: confirmed, onRefused: refused },
  })
  await flushPromises()
}
const field = () => wrapper.get<HTMLInputElement>('#channel-code')
async function enter(code: string) {
  await field().setValue(code)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}
const problem = () => wrapper.find('[role="alert"]')

describe('EmailConfirm', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await activateI18nLocale('en')
    api.sendChannelCode.mockResolvedValue({ expiresAt: '2026-12-28T10:30:00.000Z', codesLeft: 4 })
  })
  afterEach(() => wrapper.unmount())

  it('sends a code after saving, says where, and waits in the field for it', async () => {
    await mountStep()

    expect(api.sendChannelCode).toHaveBeenCalledExactlyOnceWith(13)
    expect(wrapper.text()).toContain('maya@example.com')
    expect(wrapper.get('[role="status"]').text()).toContain('4 more can be sent today.')
    expect(document.activeElement).toBe(field().element)
  })

  it('sends none when the step is only opened again: the one from before may still count', async () => {
    await mountStep(false)
    expect(api.sendChannelCode).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field().element)

    button('Send another code').click()
    await flushPromises()
    expect(api.sendChannelCode).toHaveBeenCalledOnce()
  })

  it('takes a code that was pasted with a space', async () => {
    const channel = ownEmailChannel({ status: 'active', confirmed: true })
    api.confirmChannel.mockResolvedValue(channel)
    await mountStep()
    await enter(' 123 456 ')

    expect(api.confirmChannel).toHaveBeenCalledExactlyOnceWith(13, '123456')
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(channel)
  })

  it('asks for six digits before it bothers the server', async () => {
    await mountStep()
    await enter('123')

    expect(api.confirmChannel).not.toHaveBeenCalled()
    expect(problem().text()).toBe('Enter the six digits.')
  })

  it('says how many tries are left, and leaves the wrong code selected', async () => {
    api.confirmChannel.mockRejectedValue(refusal('CODE_WRONG', 400, { left: 2 }))
    await mountStep()
    await enter('111111')

    expect(problem().text()).toBe('This is not the code. 2 tries left.')
    expect(document.activeElement).toBe(field().element)
    expect(field().element.selectionEnd! - field().element.selectionStart!).toBe(6)
    expect(refused).not.toHaveBeenCalled()
  })

  it('goes to "another code" when this one does not count any more', async () => {
    api.confirmChannel.mockRejectedValue(refusal('CODE_EXPIRED'))
    await mountStep()
    await enter('111111')

    expect(problem().text()).toContain('does not count any more')
    expect(document.activeElement).toBe(button('Send another code'))
    expect(field().element.value).toBe('')
  })

  it('says itself that there are no codes left today, and leaves a closed channel to the sheet', async () => {
    api.sendChannelCode.mockRejectedValueOnce(refusal('CODE_LIMIT_REACHED', 429))
    await mountStep()
    expect(problem().exists()).toBe(true)
    expect(refused).not.toHaveBeenCalled()

    const closed = refusal('SHARED_CHANNEL_UNAVAILABLE', 409)
    api.sendChannelCode.mockRejectedValueOnce(closed)
    button('Send another code').click()
    await flushPromises()
    expect(refused).toHaveBeenCalledExactlyOnceWith(closed)
  })
})
