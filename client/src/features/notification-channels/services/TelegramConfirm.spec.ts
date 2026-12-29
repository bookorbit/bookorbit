import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonalChannel } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import type { checkTelegramLink, createTelegramLink } from '../api/telegram-chats'
import { ownTelegramChannel } from '../testing/channel-fixtures'
import { button } from '../testing/page'

const api = vi.hoisted(() => ({
  createTelegramLink: vi.fn<typeof createTelegramLink>(),
  checkTelegramLink: vi.fn<typeof checkTelegramLink>(),
}))
vi.mock('../api/telegram-chats', () => api)
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(title: string) => void>() } }))

import TelegramConfirm from './TelegramConfirm.vue'

const URL = 'https://t.me/our_books_bot?start=abc'
const channel = ownTelegramChannel()
const confirmed = vi.fn<(channel: PersonalChannel) => void>()
const refused = vi.fn<(reason: unknown) => void>()
let wrapper: VueWrapper

async function mountStep(props: Partial<PersonalChannel> = {}) {
  wrapper = mount(TelegramConfirm, {
    attachTo: document.body,
    props: { channel: ownTelegramChannel(props), fresh: true, onConfirmed: confirmed, onRefused: refused },
  })
  await flushPromises()
}
const link = () => wrapper.get<HTMLAnchorElement>('a')
/** jsdom does not follow links, and must not try. */
async function openLink() {
  link().element.addEventListener('click', (event) => event.preventDefault(), { once: true })
  await link().trigger('click')
}
async function comeBack() {
  window.dispatchEvent(new Event('blur'))
  await flushPromises()
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
}
const press = async (name: string) => {
  button(name).click()
  await flushPromises()
}

describe('TelegramConfirm', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: new Date('2026-12-28T10:00:00.000Z') })
    await activateI18nLocale('en')
    api.createTelegramLink.mockResolvedValue({ url: URL, expiresAt: '2026-12-28T10:30:00.000Z' })
    api.checkTelegramLink.mockResolvedValue({ found: false, channel })
  })
  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('makes a link, and has the focus on it from the start', async () => {
    await mountStep()

    expect(api.createTelegramLink).toHaveBeenCalledExactlyOnceWith(14)
    expect(link().attributes()).toMatchObject({ href: URL, target: '_blank', rel: 'noopener noreferrer' })
    expect(document.activeElement).toBe(link().element)
  })

  it('looks by itself when the reader comes back from Telegram, and only then', async () => {
    await mountStep()
    await comeBack()
    expect(api.checkTelegramLink).not.toHaveBeenCalled()

    const found = ownTelegramChannel({ status: 'active', confirmed: true })
    api.checkTelegramLink.mockResolvedValue({ found: true, channel: found })
    await openLink()
    await comeBack()
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(found)
  })

  it('says that nothing arrived yet, and can be asked again', async () => {
    await mountStep()
    await press('I pressed Start')
    expect(wrapper.get('[role="status"]').text()).toContain('Nothing arrived yet.')
    expect(confirmed).not.toHaveBeenCalled()

    await press('I pressed Start')
    expect(api.checkTelegramLink).toHaveBeenCalledTimes(2)
  })

  it('takes an old link away and makes a new one', async () => {
    await mountStep()
    await vi.advanceTimersByTimeAsync(30 * 60_000 + 10)
    expect(link().attributes('href')).toBeUndefined()
    expect(wrapper.text()).toContain('This link is too old.')

    await press('Make a new link')
    expect(api.createTelegramLink).toHaveBeenCalledTimes(2)
    expect(link().attributes('href')).toBe(URL)
    expect(document.activeElement).toBe(link().element)
  })

  it('tells a reader who has a chat that messages go there until the other one is linked', async () => {
    await mountStep({ readerPart: { telegram: { chat: { name: 'Maya', kind: 'private' } } } })

    expect(wrapper.text()).toContain('Until then, messages go to the chat you have.')
  })

  it('says itself when the bot is read by another program, and leaves a missing channel to the sheet', async () => {
    api.createTelegramLink.mockRejectedValueOnce(new ApiError('Another program reads this bot.', 409, 'BOT_IN_USE', null))
    await mountStep()
    expect(wrapper.get('[role="status"]').text()).not.toBe('')
    expect(refused).not.toHaveBeenCalled()

    const missing = new ApiError('Not found', 404, null, null)
    api.checkTelegramLink.mockRejectedValueOnce(missing)
    await press('I pressed Start')
    expect(refused).toHaveBeenCalledExactlyOnceWith(missing)
  })
})
