import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharedChannel, TelegramChats } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import type { findTelegramChats } from '../api/telegram-chats'
import { SHARED_FORM, telegramChannel } from '../testing/channel-fixtures'
import { later } from '../testing/channels-api'
import { button } from '../testing/page'
import { PROBLEM } from './channel-service'
import { telegramService, type TelegramDraft } from './telegram'

const api = vi.hoisted(() => ({ findTelegramChats: vi.fn<typeof findTelegramChats>() }))
vi.mock('../api/telegram-chats', () => api)

import TelegramForm from './TelegramForm.vue'

const TOKEN = '123456:good-token'
const FAMILY = { id: '-5', name: 'Family', kind: 'group', members: 3 } as const
const SAM = { id: '8', name: 'Sam', kind: 'private', members: null } as const
const answer = (chats: TelegramChats['chats'], bot = 'our_books_bot'): TelegramChats => ({ bot, chats })
const saved = telegramChannel()
let wrapper: VueWrapper
let draft: TelegramDraft

async function mountForm(channel: SharedChannel | null) {
  draft = telegramService.draft(channel, SHARED_FORM)
  wrapper = mount(TelegramForm, {
    attachTo: document.body,
    props: {
      draft,
      saved: channel,
      problems: {},
      context: { ...SHARED_FORM, channelId: channel?.id ?? null },
      'onUpdate:draft': (next: TelegramDraft) => {
        draft = next
        void wrapper.setProps({ draft })
      },
    },
  })
  await flushPromises()
}
async function enter(token: string) {
  await wrapper.get('#channel-telegram-token').setValue(token)
  await vi.advanceTimersByTimeAsync(500)
  await flushPromises()
}
const press = async (name: string) => {
  button(name, wrapper.element.parentElement!).click()
  await flushPromises()
}
const chats = () => wrapper.findAll('[role="radiogroup"] label').map((row) => row.text())

describe('TelegramForm', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    await activateI18nLocale('en')
  })
  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('looks once a whole token is there, and not for every letter of it', async () => {
    api.findTelegramChats.mockResolvedValue(answer([FAMILY, SAM]))
    await mountForm(null)
    await enter('123456')
    expect(api.findTelegramChats).not.toHaveBeenCalled()

    await wrapper.get('#channel-telegram-token').setValue('123456:good-toke')
    await enter(TOKEN)
    expect(api.findTelegramChats).toHaveBeenCalledExactlyOnceWith('shared', { token: TOKEN })
    expect(draft).toMatchObject({ bot: 'our_books_bot', chat: null })
    expect(chats()).toEqual(['FamilyGroup, 3 people', 'SamPrivate chat'])
  })

  it('picks the only chat there is', async () => {
    api.findTelegramChats.mockResolvedValue(answer([SAM]))
    await mountForm(null)
    await enter(TOKEN)

    expect(draft.chat).toEqual({ id: '8', name: 'Sam', kind: 'private' })
  })

  it('says that nobody wrote to the bot yet, and finds the chat on the next look', async () => {
    api.findTelegramChats.mockResolvedValueOnce(answer([])).mockResolvedValueOnce(answer([FAMILY]))
    await mountForm(null)
    expect(wrapper.text()).toContain('Enter the token first.')
    await enter(TOKEN)
    // Telegram never hands out what a new bot was sent before its token was first used, a "/start" included.
    await wrapper.setProps({ problems: { chatId: `${PROBLEM}.chatMissing` } })
    expect(wrapper.text()).toContain('Already pressed Start? Write something to the bot')

    await press('Look again')
    expect(draft.chat?.id).toBe('-5')
  })

  it('shows nothing that belongs to a token from before', async () => {
    const first = later<TelegramChats>()
    api.findTelegramChats.mockReturnValueOnce(first.promise).mockResolvedValueOnce(answer([SAM], 'other_bot'))
    await mountForm(null)
    await enter(TOKEN)
    await enter('999999:other-token')
    first.resolve(answer([FAMILY]))
    await flushPromises()

    expect(chats()).toEqual(['SamPrivate chat'])
    expect(draft.bot).toBe('other_bot')
  })

  it('looks with the saved token without sending one, and keeps the chat Telegram has forgotten', async () => {
    api.findTelegramChats.mockResolvedValue(answer([SAM]))
    await mountForm(saved)
    expect(api.findTelegramChats).not.toHaveBeenCalled()
    await press('Look for chats')

    expect(api.findTelegramChats).toHaveBeenCalledExactlyOnceWith('shared', { channelId: 4 })
    expect(chats()).toEqual(['FamilyGroup', 'SamPrivate chat'])
    expect(draft.chat?.name).toBe('Family')
  })

  it('drops the chat with another bot, and has both back with the saved token', async () => {
    api.findTelegramChats.mockResolvedValue(answer([], 'other_bot'))
    await mountForm(saved)
    await press('Replace')
    await enter(TOKEN)
    expect(draft).toMatchObject({ bot: 'other_bot', chat: null })

    await press('Keep the saved one')
    expect(draft).toMatchObject({ bot: 'our_books_bot', chat: { id: '-5' }, token: { keep: true } })
  })

  it('keeps the chat for a new token of the same bot, and names no bot until it is known whose token it is', async () => {
    api.findTelegramChats.mockResolvedValue(answer([SAM]))
    await mountForm(saved)
    expect(wrapper.text()).toContain('@our_books_bot')
    await press('Replace')
    await enter('123456:half')
    expect(wrapper.text()).not.toContain('@our_books_bot')

    await enter(TOKEN)
    expect(wrapper.text()).toContain('@our_books_bot')
    expect(draft).toMatchObject({ chat: { id: '-5' }, token: { keep: false } })
  })

  it('puts a refused token at its field, and says when another program reads the bot', async () => {
    api.findTelegramChats.mockRejectedValueOnce(new ApiError('no', 400, 'CHANNEL_INVALID', null, { field: 'token' }))
    await mountForm(null)
    await enter(TOKEN)
    expect(wrapper.get('[role="alert"]').text()).toBe('Telegram does not know this token.')
    // There is one, so it is not to be entered first.
    expect(wrapper.get('[role="radiogroup"]').text()).toBe('The chats show here once the token is right.')

    api.findTelegramChats.mockRejectedValueOnce(new ApiError('no', 409, 'BOT_IN_USE', null))
    await press('Look for chats')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('[role="radiogroup"]').text()).toContain('Another program reads what is written to this bot')
  })

  it('saves the chat that was chosen', async () => {
    api.findTelegramChats.mockResolvedValue(answer([FAMILY, SAM]))
    await mountForm(null)
    await enter(TOKEN)
    await wrapper.findAll('input[type="radio"]')[1]!.trigger('change')

    expect(telegramService.input(draft, null)).toEqual({ telegram: { token: TOKEN, chatId: '8' } })
  })
})
