import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission, type ChannelErrorCode, type PersonalChannel, type PersonalChannelList } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import type { confirmChannel, sendChannelCode } from '../api/email-channels'
import type { MyChannelsApi } from '../api/my-channels'
import {
  HOME_MAIL,
  HOME_NTFY,
  OUR_BOT,
  channelDelivery,
  ownEmailChannel,
  ownTelegramChannel,
  ownWebhookChannel,
  personalChannel,
  personalList,
} from '../testing/channel-fixtures'
import { later } from '../testing/channels-api'
import { button, pick, press, pressDelete, sheet, type } from '../testing/page'

const api = vi.hoisted(() => ({
  list: vi.fn<MyChannelsApi['list']>(),
  create: vi.fn<MyChannelsApi['create']>(),
  update: vi.fn<MyChannelsApi['update']>(),
  remove: vi.fn<MyChannelsApi['remove']>(),
  test: vi.fn<MyChannelsApi['test']>(),
}))
const toast = vi.hoisted(() => ({
  success: vi.fn<(title: string, options?: unknown) => void>(),
  error: vi.fn<(title: string, options?: unknown) => void>(),
}))
const account = vi.hoisted(() => ({ value: {} as object }))
const codes = vi.hoisted(() => ({ sendChannelCode: vi.fn<typeof sendChannelCode>(), confirmChannel: vi.fn<typeof confirmChannel>() }))
vi.mock('../api/my-channels', () => ({ myChannelsApi: api }))
vi.mock('../api/email-channels', () => codes)
vi.mock('vue-sonner', () => ({ toast }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: account, me: () => Promise.resolve() }) }))
vi.mock('@/features/whats-new/composables/useWhatsNew', () => ({
  useWhatsNew: () => ({ popupEnabled: { value: true }, setPopupEnabled: () => Promise.resolve(), loadPrefs: () => Promise.resolve() }),
}))

import NotificationSettings from './NotificationSettings.vue'

const NAME = 'settings-notifications'
const missing = () => new ApiError('Not found', 404, null, null)
let wrapper: VueWrapper

function open(tab: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: NAME, component: { template: '<div />' } }] })
  return router.push({ name: NAME, query: { tab } }).then(() => {
    wrapper = mount(NotificationSettings, { attachTo: document.body, global: { plugins: [router] } })
    return router
  })
}
async function mountPage(tab = 'channels') {
  const router = await open(tab)
  await flushPromises()
  return router
}
const list = () => wrapper.get('[data-testid="my-channels"]')
const row = (id: number) => wrapper.get(`[data-testid="channel-row-${id}"]`)
const bell = () => wrapper.find('section[aria-labelledby="notification-group-app"]')
const bellRows = () => wrapper.findAll('.settings-label').map((label) => label.text())

describe('NotificationSettings', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await activateI18nLocale('en')
    account.value = {
      id: 5,
      username: 'maya',
      isSuperuser: false,
      permissions: [Permission.NotificationAccess, Permission.BookRequestAccess],
      settings: { notificationPreferences: {} },
    }
    api.list.mockResolvedValue(personalList([personalChannel(), ownWebhookChannel()]))
  })
  afterEach(() => {
    wrapper.unmount()
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  describe('under the bell', () => {
    it('is there at once, with all its rows, and tells later how many channels there are', async () => {
      const answer = later<PersonalChannelList>()
      api.list.mockReturnValue(answer.promise)
      await open('bell')
      const before = bellRows()
      expect(before).toContain('Notification channels')

      answer.resolve(personalList([personalChannel()]))
      await flushPromises()
      expect(bellRows()).toEqual(before)
      expect(wrapper.findAll('[role="tab"]')[1]!.text()).toMatch(/Your channels\s*1/)
    })

    it('does not need the channels', async () => {
      api.list.mockRejectedValue(new Error('offline'))
      await mountPage('bell')
      expect(bell().exists()).toBe(true)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    })

    it('looks again for the channels when their tab is opened', async () => {
      await mountPage('bell')
      api.list.mockResolvedValue(personalList([personalChannel({ name: 'Added on the phone' })]))
      await wrapper.findAll('[role="tab"]')[1]!.trigger('click')
      await flushPromises()

      expect(list().text()).toContain('Added on the phone')
    })

    it('keeps what was changed there while the other tab is open', async () => {
      await mountPage('bell')
      const before = bell().element
      await wrapper.findAll('[role="tab"]')[1]!.trigger('click')
      await flushPromises()
      expect(list().text()).toContain('My phone')
      await wrapper.findAll('[role="tab"]')[0]!.trigger('click')
      await flushPromises()

      expect(bell().element).toBe(before)
    })
  })

  describe('the list', () => {
    it('names the shared channel, and says when something is wrong', async () => {
      const paused = ownWebhookChannel({ status: 'paused', pauseReason: 'forbidden', pausedAt: '2026-12-27T10:00:00.000Z' })
      api.list.mockResolvedValue(personalList([personalChannel(), paused]))
      await mountPage()

      expect(row(11).text()).toContain('Home ntfy')
      expect(row(11).text()).toContain('maya-7f3kq9xd')
      const besideTheName = (id: number) => row(id).get('p').element.parentElement!.textContent.trim()
      expect(besideTheName(11)).toBe('My phone')
      expect(besideTheName(12)).toContain('Paused')
    })

    it('says why there is none, and tries again', async () => {
      api.list.mockRejectedValueOnce(new ApiError('down', 502, null, null))
      await mountPage()
      expect(wrapper.get('[role="alert"]').text()).toContain('Your channels could not be loaded')

      await press('Retry')
      expect(list().text()).toContain('My phone')
    })

    it('switches a channel off, and leaves one alone whose shared channel is gone', async () => {
      const gone = personalChannel({ id: 13, status: 'paused', pauseReason: 'base_unavailable', sharedChannel: null })
      api.list.mockResolvedValue(personalList([personalChannel(), gone]))
      api.update.mockResolvedValue(personalChannel({ status: 'off' }))
      await mountPage()
      expect(row(13).get('[role="switch"]').attributes('aria-disabled')).toBe('true')
      await row(13).get('[role="switch"]').trigger('click')
      expect(api.update).not.toHaveBeenCalled()

      await row(11).get('[role="switch"]').trigger('click')
      await flushPromises()
      expect(api.update).toHaveBeenCalledWith(11, { status: 'off' })
    })

    it('switches once, however often it is pressed meanwhile', async () => {
      const answer = later<PersonalChannel>()
      api.update.mockReturnValue(answer.promise)
      await mountPage()
      const toggle = row(11).get('[role="switch"]')
      await toggle.trigger('click')
      expect(toggle.attributes('aria-disabled')).toBe('true')
      await toggle.trigger('click')
      expect(api.update).toHaveBeenCalledTimes(1)

      answer.resolve(personalChannel({ status: 'off' }))
      await flushPromises()
      expect(toggle.attributes()).toMatchObject({ 'aria-checked': 'false', 'aria-disabled': 'false' })
    })

    it('looks again when the shared channel was closed before the switch was pressed', async () => {
      const off = personalChannel({ status: 'off' })
      api.list.mockResolvedValue(personalList([off]))
      api.update.mockRejectedValue(new ApiError('closed', 409, 'SHARED_CHANNEL_UNAVAILABLE', null))
      await mountPage()
      api.list.mockResolvedValue(personalList([{ ...off, sharedChannel: null }], { offered: [] }))
      await row(11).get('[role="switch"]').trigger('click')
      await flushPromises()

      expect(toast.error).toHaveBeenCalled()
      expect(row(11).get('[role="switch"]').attributes()).toMatchObject({ 'aria-checked': 'false', 'aria-disabled': 'true' })
    })

    it('takes no more than the server does', async () => {
      api.list.mockResolvedValue(personalList([personalChannel()], { maxChannels: 1 }))
      await mountPage()

      expect(button('Add channel').disabled).toBe(true)
      expect(wrapper.text()).toContain('You can have 1 channel.')
    })
  })

  describe('a channel that waits for its code', () => {
    const PLACES = { offered: [HOME_MAIL, OUR_BOT] }
    const enter = async (code: string) => {
      await type('channel-code', code)
      await press('Confirm', sheet()!)
    }

    beforeEach(() => {
      codes.sendChannelCode.mockResolvedValue({ expiresAt: '2026-12-28T10:30:00.000Z', codesLeft: 4 })
    })

    it('is added, confirmed in the same sheet, and then in the list', async () => {
      api.list.mockResolvedValue(personalList([], PLACES))
      api.create.mockResolvedValue(ownEmailChannel())
      codes.confirmChannel.mockResolvedValue(ownEmailChannel({ status: 'active', confirmed: true }))
      await mountPage()
      await pick('email-3', wrapper.element.parentElement!)
      await type('channel-name', 'My mail')
      await type('channel-email-address', 'maya@example.com')
      expect(() => button('Send a test', sheet()!)).toThrow('no button')
      await press('Save', sheet()!)
      expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ sharedChannelId: 3, email: { address: 'maya@example.com' } }))
      expect(codes.sendChannelCode).toHaveBeenCalledExactlyOnceWith(13)
      expect(sheet()!.textContent).toContain('Not confirmed')

      api.list.mockResolvedValue(personalList([ownEmailChannel({ status: 'active', confirmed: true })], PLACES))
      await enter('123456')
      expect(codes.confirmChannel).toHaveBeenCalledWith(13, '123456')
      expect(sheet()).toBeNull()
      expect(row(13).text()).not.toContain('Not confirmed')
    })

    it('can be put off, says so in the list, and goes on where it was', async () => {
      api.list.mockResolvedValue(personalList([ownEmailChannel()], PLACES))
      await mountPage()
      expect(row(13).text()).toContain('Not confirmed')
      expect(row(13).get('[role="switch"]').attributes('aria-checked')).toBe('true')
      await press('Confirm My mail')

      expect(sheet()!.querySelector('#channel-code')).not.toBeNull()
      expect(codes.sendChannelCode).not.toHaveBeenCalled()
      await press('Not now', sheet()!)
      expect(sheet()).toBeNull()
    })

    it('offers to confirm in the list only what can be', async () => {
      const gone = ownEmailChannel({ id: 15, name: 'Old mail', sharedChannel: null })
      const off = ownEmailChannel({ id: 16, name: 'Off', status: 'off' })
      const done = ownEmailChannel({ id: 17, name: 'Done', status: 'active', confirmed: true })
      api.list.mockResolvedValue(personalList([ownEmailChannel(), ownTelegramChannel(), gone, off, done], PLACES))
      await mountPage()
      const names = wrapper.findAll('[data-testid="my-channels"] button').map((each) => each.attributes('aria-label'))
      expect(names.filter((name) => name?.startsWith('Confirm'))).toEqual(['Confirm My mail', 'Confirm My Telegram'])
    })

    it('has nothing where "Save" was a moment ago, for the second click of a double click', async () => {
      api.list.mockResolvedValue(personalList([ownEmailChannel()], PLACES))
      await mountPage()
      await press('Confirm My mail')
      const later = button('Not now', sheet()!)
      const footer = later.parentElement!
      expect([...footer.children].map((child) => child.textContent.trim())).toEqual(['Edit the channel', 'Not now'])
      expect(footer.classList).toContain('justify-end')

      // Nor does it matter where the second click lands, as long as it belongs to one of the step before.
      later.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }))
      await flushPromises()
      expect(sheet()).not.toBeNull()
    })

    it('can be corrected instead, with the way back to the code', async () => {
      api.list.mockResolvedValue(personalList([ownEmailChannel()], PLACES))
      await mountPage()
      await press('Confirm My mail')
      await press('Edit the channel', sheet()!)
      expect(document.activeElement?.id).toBe('channel-name')
      expect(sheet()!.textContent).toContain('Not confirmed yet.')

      await press('Confirm it', sheet()!)
      expect(document.activeElement?.id).toBe('channel-code')
    })

    it('opens its form with the pencil, as every other channel does', async () => {
      api.list.mockResolvedValue(personalList([ownEmailChannel()], PLACES))
      await mountPage()
      await press('Edit My mail')
      expect(sheet()!.querySelector('#channel-code')).toBeNull()
      expect(sheet()!.querySelector('#channel-email-address')).not.toBeNull()
    })

    it('announces that switching it on is not enough', async () => {
      const off = ownTelegramChannel({ status: 'off' })
      api.list.mockResolvedValue(personalList([off], PLACES))
      api.update.mockResolvedValue(ownTelegramChannel())
      await mountPage()
      await row(14).get('[role="switch"]').trigger('click')
      await flushPromises()

      const said = wrapper.findAll('[role="status"]').map((status) => status.text())
      expect(said).toContain('My Telegram still has to be confirmed. Nothing is sent to it yet.')
    })
  })

  describe('the first channel', () => {
    it('starts on the page, with what an admin shared before what needs an account', async () => {
      api.list.mockResolvedValue(personalList([]))
      await mountPage()

      expect(() => button('Add channel')).toThrow('no button')
      const cards = wrapper.findAll('[data-testid^="channel-service-"]').map((card) => card.attributes('data-testid'))
      expect(cards).toEqual(['channel-service-ntfy-1', 'channel-service-ntfy', 'channel-service-webhook'])
    })

    it('goes from the card to its form, and into the list', async () => {
      api.list.mockResolvedValue(personalList([]))
      api.create.mockResolvedValue(personalChannel())
      await mountPage()
      await pick('ntfy-1', wrapper.element.parentElement!)
      expect(document.activeElement?.id).toBe('channel-name')
      expect(sheet()!.textContent).toContain('Home ntfy, shared by this server')

      await type('channel-name', 'My phone')
      api.list.mockResolvedValue(personalList([personalChannel()]))
      await press('Save', sheet()!)
      expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ service: 'ntfy', sharedChannelId: 1, name: 'My phone' }))
      expect(sheet()).toBeNull()
      expect(list().text()).toContain('My phone')
      await vi.waitFor(() => expect(document.activeElement?.id).toBe('my-channels-heading'))
    })
  })

  describe('the sheet', () => {
    it('has nothing in it that only an admin decides', async () => {
      api.list.mockResolvedValue(personalList([personalChannel({ lastDelivery: channelDelivery() })]))
      await mountPage()
      await press('Edit My phone')

      expect(sheet()!.querySelector('#channel-locale')).toBeNull()
      expect(sheet()!.querySelector('#channel-open-to-readers')).toBeNull()
      expect(sheet()!.textContent).toContain('Last message')
      expect(sheet()!.textContent).not.toContain('Last messages')
      expect(sheet()!.textContent).not.toContain('delivery log')
      expect(sheet()!.textContent).toContain('https://ntfy.phone.test')
    })

    it('goes back to the card that was picked', async () => {
      const second = { ...HOME_NTFY, channelId: 2, name: 'Other ntfy' }
      api.list.mockResolvedValue(personalList([personalChannel()], { offered: [HOME_NTFY, second] }))
      await mountPage()
      await press('Add channel')
      await pick('ntfy-2', sheet()!)
      await press('Change', sheet()!)

      expect(document.activeElement?.getAttribute('data-testid')).toBe('channel-service-ntfy-2')
    })

    it('tells what a test came to without an address the reader does not know', async () => {
      const result = { ok: true, code: null, status: 200, host: null, durationMs: 12, restarted: false }
      api.test.mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, ok: false, code: 'forbidden', status: 403 })
      await mountPage()
      await press('Edit My phone')
      await press('Send a test', sheet()!)
      expect(sheet()!.textContent).toContain('The service took it in 12 ms.')

      await press('Send another', sheet()!)
      expect(sheet()!.textContent).toContain('The service answered 403 Forbidden.')
      expect(sheet()!.textContent).not.toContain('null')
    })

    it('offers no test, and says what can be done, once the shared channel is gone', async () => {
      const pausedAt = new Date().toISOString()
      const gone = personalChannel({
        status: 'paused',
        pauseReason: 'base_unavailable',
        pausedAt,
        sharedChannel: null,
        lastDelivery: channelDelivery(),
      })
      api.list.mockResolvedValue(personalList([gone]))
      await mountPage()
      await press('Edit My phone')

      expect(() => button('Send a test', sheet()!)).toThrow('no button')
      expect(sheet()!.textContent).toContain('delete this one and add another')
      expect(sheet()!.textContent).not.toContain('last tried')
    })

    it('says who can mend it when the shared service failed, and what to change when the reader can', async () => {
      const paused = (pauseReason: ChannelErrorCode, channel = personalChannel) =>
        channel({ status: 'paused', pauseReason, pausedAt: new Date().toISOString() })
      const hint = 'when an admin has the service running, or when a test from here arrives'
      for (const [channel, isTheirs] of [
        [paused('timed_out'), false],
        [paused('bad_request'), true],
        [paused('timed_out', ownWebhookChannel), true],
      ] as const) {
        api.list.mockResolvedValue(personalList([channel]))
        await mountPage()
        await press(`Edit ${channel.name}`)
        expect({ channel, isTheirs: !sheet()!.textContent.includes(hint) }).toEqual({ channel, isTheirs })
        wrapper.unmount()
      }
      await mountPage()
    })

    it('asks about what the reader may hear of now', async () => {
      const groups = async (...permissions: Permission[]) => {
        account.value = { ...account.value, permissions: [Permission.NotificationAccess, ...permissions] }
        await mountPage()
        await press('Edit My phone')
        const text = sheet()!.textContent
        wrapper.unmount()
        return text
      }
      const reader = await groups(Permission.BookRequestAccess)
      expect(reader).toContain('My requests')
      expect(reader).not.toContain('Library scanning')
      expect(reader).toContain('Leaves out the title, the author and the cover.')

      const manager = await groups(Permission.BookRequestAccess, Permission.ManageBookRequests, Permission.ManageLibraries)
      expect(manager).toContain('Library scanning')
      expect(manager).not.toContain('My requests')
      expect(manager).toContain('and who asked')
      expect(await groups()).not.toContain('My requests')

      account.value = { ...account.value, settings: { notificationPreferences: {}, showBookRequests: false } }
      expect(await groups(Permission.BookRequestAccess)).not.toContain('My requests')
      account.value = { ...account.value, settings: { notificationPreferences: {} } }
      await mountPage()
    })

    it('has the list right behind it when the shared channel was closed meanwhile', async () => {
      await mountPage()
      await press('Edit My phone')
      api.test.mockRejectedValue(new ApiError('closed', 409, 'SHARED_CHANNEL_UNAVAILABLE', null))
      api.list.mockResolvedValue(personalList([personalChannel({ status: 'paused', pauseReason: 'base_unavailable', sharedChannel: null })]))
      await press('Send a test', sheet()!)

      expect(sheet()).not.toBeNull()
      expect(row(11).get('[role="switch"]').attributes('aria-disabled')).toBe('true')
    })

    it('deletes one, and keeps the focus on the page', async () => {
      await mountPage()
      button('Edit My phone').focus()
      await press('Edit My phone')
      api.list.mockReturnValue(new Promise(() => {}))
      await pressDelete()
      await press('Delete channel', sheet()!)

      expect(api.remove).toHaveBeenCalledWith(11)
      expect(list().text()).not.toContain('My phone')
      await vi.waitFor(() => expect(document.activeElement?.id).toBe('my-channels-heading'))
    })

    it('takes a channel off the list that was deleted elsewhere', async () => {
      await mountPage()
      await press('Edit My phone')
      api.update.mockRejectedValue(missing())
      api.list.mockResolvedValue(personalList([ownWebhookChannel()]))
      await type('channel-name', 'Phone')
      await press('Save', sheet()!)

      expect(sheet()).toBeNull()
      expect(list().text()).not.toContain('My phone')
      expect(toast.error).toHaveBeenCalledWith('My phone is gone. It was deleted somewhere else.')
    })
  })
})
