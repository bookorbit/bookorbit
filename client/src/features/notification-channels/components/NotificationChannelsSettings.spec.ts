import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelDeliveryPage, ChannelTestResult } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import type { SharedChannelsApi } from '../api/shared-channels'
import { channelDelivery, channelList, sharedChannel, webhookChannel } from '../testing/channel-fixtures'
import { deliveryPage, later, messages } from '../testing/channels-api'
import { button, pick, press, pressDelete, sheet, type } from '../testing/page'

const api = vi.hoisted(() => ({
  list: vi.fn<SharedChannelsApi['list']>(),
  create: vi.fn<SharedChannelsApi['create']>(),
  update: vi.fn<SharedChannelsApi['update']>(),
  remove: vi.fn<SharedChannelsApi['remove']>(),
  test: vi.fn<SharedChannelsApi['test']>(),
  deliveries: vi.fn<SharedChannelsApi['deliveries']>(),
  resend: vi.fn<SharedChannelsApi['resend']>(),
}))
const toast = vi.hoisted(() => ({
  success: vi.fn<(title: string, options?: unknown) => void>(),
  error: vi.fn<(title: string, options?: unknown) => void>(),
}))
const account = vi.hoisted(() => ({ value: { username: 'sam', isSuperuser: true, permissions: [] as string[] } }))
const libraries = vi.hoisted(() => vi.fn<() => Promise<Response>>())
vi.mock('../api/shared-channels', () => ({ sharedChannelsApi: api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: account }) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api: libraries }))
vi.mock('vue-sonner', () => ({ toast }))

import NotificationChannelsSettings from './NotificationChannelsSettings.vue'

const NAME = 'settings-admin-notification-channels'
const good: ChannelTestResult = { ok: true, code: null, status: 200, host: 'ntfy.home.test', durationMs: 1204, restarted: false }
const missing = () => new ApiError('Not found', 404, null, null)
const paused = (overrides = {}) =>
  sharedChannel({
    status: 'paused',
    pauseReason: 'forbidden',
    pausedAt: '2026-12-27T10:00:00.000Z',
    undeliveredCount: 2,
    lastDelivery: channelDelivery({ status: 'failed', responseStatus: 403, errorCode: 'forbidden' }),
    ...overrides,
  })

let wrapper: VueWrapper

async function mountPage(tab = 'channels') {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: NAME, component: { template: '<div />' } }] })
  await router.push({ name: NAME, query: { tab } })
  wrapper = mount(NotificationChannelsSettings, { attachTo: document.body, global: { plugins: [router] } })
  await flushPromises()
  return router
}

async function toggle(index = 0) {
  wrapper.findAll<HTMLElement>('[role="switch"]')[index]!.element.click()
  await flushPromises()
}

describe('NotificationChannelsSettings', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await activateI18nLocale('en')
    api.list.mockResolvedValue(channelList([sharedChannel(), webhookChannel()]))
    api.deliveries.mockResolvedValue(deliveryPage([]))
    account.value.isSuperuser = true
    resetLibraries()
    libraries.mockImplementation(async () => Response.json([{ id: 3, name: 'Novels' }]))
  })
  afterEach(() => {
    wrapper.unmount()
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  describe('the list', () => {
    it('says why there is none, and tries again', async () => {
      api.list.mockRejectedValueOnce(new Error('offline'))
      await mountPage()
      expect(wrapper.find('[role="alert"]').exists()).toBe(true)

      await press('Retry')
      expect(wrapper.find('[data-testid="channel-table"]').exists()).toBe(true)
    })

    it('mentions missing links only once there is a channel to miss them', async () => {
      api.list.mockResolvedValue(channelList([], { linkBase: null }))
      await mountPage()
      expect(wrapper.text()).not.toContain('APP_URL')
      wrapper.unmount()

      api.list.mockResolvedValue(channelList([sharedChannel()], { linkBase: null }))
      await mountPage()
      expect(wrapper.text()).toContain('APP_URL')
    })

    it('offers no channel to add when the server can send to nothing', async () => {
      api.list.mockResolvedValue(channelList([], { services: [] }))
      await mountPage()

      expect(() => button('Add channel')).toThrow('no button "Add channel"')
    })

    it('asks for attention for a paused channel, and only for that', async () => {
      await mountPage()
      expect(wrapper.text()).not.toContain('Needs attention')
      wrapper.unmount()

      api.list.mockResolvedValue(channelList([paused()]))
      await mountPage()
      expect(wrapper.text()).toContain('Needs attention')
      expect(wrapper.text()).toContain('2 messages were not delivered.')

      await press('Fix it: Home ntfy')
      expect(sheet()?.textContent).toContain('The service refused the message.')
    })

    it('announces that a channel was switched off', async () => {
      api.update.mockResolvedValue(sharedChannel({ status: 'off' }))
      await mountPage()
      await toggle()

      expect(api.update).toHaveBeenCalledWith(1, { status: 'off' })
      expect(wrapper.findAll('[role="status"]').some((status) => status.text().includes('Home ntfy'))).toBe(true)
    })

    it('says when a channel could not be switched, and takes one click at a time', async () => {
      const answer = later<never>()
      api.update.mockReturnValue(answer.promise)
      await mountPage()
      await toggle()
      await toggle()
      expect(api.update).toHaveBeenCalledOnce()
      answer.reject(new Error('offline'))
      await flushPromises()

      expect(toast.error).toHaveBeenCalledOnce()
      expect(wrapper.get('[data-testid="channel-table"]').text()).toContain('Home ntfy')
    })

    it('tells what a test from the list came to', async () => {
      await mountPage()
      api.test.mockResolvedValueOnce(good)
      await press('Send a test to Home ntfy')
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Home ntfy'), { description: expect.stringContaining('1,204 ms') })

      api.test.mockResolvedValueOnce({ ...good, ok: false, status: 403, code: 'forbidden' })
      await press('Send a test to Home ntfy')
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Home ntfy'), { description: expect.stringContaining('403 Forbidden') })
    })
  })

  describe('the sheet', () => {
    it('adds a channel, from the choice of a service to the list', async () => {
      const added = sharedChannel({ id: 3, name: 'Kitchen' })
      api.create.mockResolvedValue(added)
      await mountPage()
      await press('Add channel')
      await pick('ntfy')
      expect(document.activeElement?.id).toBe('channel-name')

      await type('channel-name', 'Kitchen')
      await type('channel-ntfy-server', 'http://ntfy.home.test')
      await type('channel-ntfy-topic', 'books')
      api.list.mockResolvedValue(channelList([sharedChannel(), webhookChannel(), added]))
      await press('Save', sheet()!)

      expect(api.create).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'ntfy', name: 'Kitchen', ntfy: { server: 'http://ntfy.home.test', topic: 'books' } }),
      )
      expect(sheet()).toBeNull()
      expect(wrapper.get('[data-testid="channel-table"]').text()).toContain('Kitchen')
    })

    it('goes to the first field that is not right', async () => {
      await mountPage()
      await press('Add channel')
      await pick('ntfy')
      await type('channel-name', 'Kitchen')
      button('Save', sheet()!).focus()
      await press('Save', sheet()!)

      expect(api.create).not.toHaveBeenCalled()
      expect(document.activeElement?.id).toBe('channel-ntfy-server')
      expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true')
    })

    it('lets a channel be saved although its test failed, and says why beside the buttons', async () => {
      api.test.mockResolvedValue({ ...good, ok: false, status: 403, code: 'forbidden' })
      await mountPage()
      await press('Edit Home ntfy')
      await press('Send a test', sheet()!)

      expect(() => button('Save anyway', sheet()!)).not.toThrow()
      const strip = [...sheet()!.querySelectorAll('[role="status"]')].map((item) => item.textContent).join(' ')
      expect(strip).toContain('403 Forbidden')
      expect(strip).toContain(sheet()!.querySelector('#channel-ntfy-token-error, [role="alert"]')!.textContent.trim())
    })

    it('says while a test is on its way', async () => {
      const answer = later<ChannelTestResult>()
      api.test.mockReturnValue(answer.promise)
      await mountPage()
      await press('Edit Home ntfy')
      await press('Send a test', sheet()!)
      expect(sheet()!.textContent).toContain('Sending a test')

      answer.resolve(good)
      await flushPromises()
      expect(sheet()!.textContent).not.toContain('Sending a test')
    })

    it.each(['Cancel', 'Open the delivery log'])('asks before changes are lost with "%s"', async (way) => {
      const lastDelivery = channelDelivery()
      api.list.mockResolvedValue(channelList([sharedChannel({ lastDelivery })]))
      api.deliveries.mockResolvedValue(deliveryPage([lastDelivery]))
      const router = await mountPage()
      await press('Edit Home ntfy')
      await type('channel-name', 'Kitchen')
      await press(way, sheet()!)

      expect(document.body.textContent).toContain('Discard your changes?')
      expect(router.currentRoute.value.query.tab).toBe('channels')
      expect(document.body.querySelector<HTMLInputElement>('#channel-name')?.value).toBe('Kitchen')
    })

    it('leads from a channel to its messages', async () => {
      const lastDelivery = channelDelivery()
      api.list.mockResolvedValue(channelList([sharedChannel({ lastDelivery })]))
      api.deliveries.mockResolvedValue(deliveryPage([lastDelivery]))
      const router = await mountPage()
      await press('Edit Home ntfy')
      await press('Open the delivery log', sheet()!)

      expect(router.currentRoute.value.query.tab).toBe('log')
      expect(api.deliveries).toHaveBeenLastCalledWith(expect.objectContaining({ filter: 'all', channelId: 1 }))
    })

    it('gives the reason of a failing channel', async () => {
      const failing = {
        failingSince: '2026-12-27T10:00:00.000Z',
        nextAttemptAt: '2026-12-27T12:00:00.000Z',
        waitingCount: 4,
        lastDelivery: channelDelivery({ status: 'waiting', tries: 0 }),
        lastFailure: { responseStatus: 500, errorCode: 'server_error' as const },
      }
      api.list.mockResolvedValue(channelList([sharedChannel(failing)]))
      await mountPage()
      await press('Edit Home ntfy')

      expect(sheet()!.textContent).toContain('The service reported an error of its own.')
      expect(sheet()!.textContent).toContain('500 Internal Server Error')
    })

    it('says that a paused channel starts again with Save, when the test was of other settings', async () => {
      api.test.mockResolvedValue(good)
      api.list.mockResolvedValue(channelList([paused()]))
      await mountPage()
      await press('Edit Home ntfy')
      await type('channel-ntfy-topic', 'other')
      await press('Send a test', sheet()!)

      expect(sheet()!.textContent).toContain('Save to start the channel again.')
    })

    it('reads the list again when a test started the channel', async () => {
      api.test.mockResolvedValue({ ...good, restarted: true })
      api.list.mockResolvedValue(channelList([paused()]))
      await mountPage()
      await press('Edit Home ntfy')
      api.list.mockResolvedValue(channelList([sharedChannel()]))
      await press('Send a test', sheet()!)

      expect(wrapper.text()).not.toContain('Needs attention')
    })

    it('takes a deleted channel off the list and keeps the focus on the page', async () => {
      await mountPage()
      button('Edit Home ntfy').focus()
      await press('Edit Home ntfy')
      api.list.mockReturnValue(new Promise(() => {}))
      await pressDelete()
      await press('Delete channel', sheet()!)

      expect(api.remove).toHaveBeenCalledWith(1)
      expect(wrapper.get('[data-testid="channel-table"]').text()).not.toContain('Home ntfy')
      await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('tab'))
    })
  })

  describe('opening one to readers', () => {
    const open = sharedChannel({ openToReaders: true, readerConfig: { server: 'https://ntfy.phone.test' } })
    const reader = () => sheet()!.querySelector<HTMLInputElement>('#channel-ntfy-reader-server')

    it('asks for the address readers use, and sends it with the switch', async () => {
      const intoView = vi.fn<() => void>()
      Element.prototype.scrollIntoView = intoView
      api.update.mockResolvedValue(open)
      await mountPage()
      await press('Edit Home ntfy')
      expect(reader()).toBeNull()
      sheet()!.querySelector<HTMLElement>('#channel-open-to-readers')!.click()
      await flushPromises()
      expect(intoView.mock.contexts).toContain(reader()!.closest('.scroll-mb-5'))
      await press('Save', sheet()!)
      expect(api.update).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(reader())

      await type('channel-ntfy-reader-server', 'https://ntfy.phone.test')
      await press('Save', sheet()!)
      expect(api.update).toHaveBeenCalledWith(1, { openToReaders: true, readerConfig: { server: 'https://ntfy.phone.test' } })
    })

    it('says at the field when the server does not take the address', async () => {
      api.list.mockResolvedValue(channelList([open]))
      api.update.mockRejectedValue(new ApiError('Not an address', 400, 'CHANNEL_INVALID', null, { field: 'readerConfig.server' }))
      await mountPage()
      await press('Edit Home ntfy')
      await type('channel-ntfy-reader-server', 'https://ntfy.elsewhere.test')
      await press('Save', sheet()!)

      expect(reader()!.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(reader())
    })

    it('is not possible for a service readers cannot use', async () => {
      await mountPage()
      await press('Edit Home Assistant')
      expect(sheet()!.querySelector('#channel-open-to-readers')).toBeNull()
    })

    it('says in the list which ones are, and tells before one is deleted that readers lose theirs', async () => {
      await mountPage()
      expect(wrapper.text()).not.toContain('open to')
      wrapper.unmount()

      api.list.mockResolvedValue(channelList([open, webhookChannel()]))
      await mountPage()
      expect(wrapper.get('[data-testid="channel-row-1"]').text()).toContain('Open to readers')
      expect(wrapper.get('[data-testid="channel-row-2"]').text()).not.toContain('Open to readers')
      expect(wrapper.text()).toContain('Home ntfy is open to them')

      await press('Edit Home ntfy')
      await pressDelete()
      expect(sheet()!.textContent).toContain('the channels of readers that use it stop')
    })
  })

  it.each([
    ['the switch', () => toggle()],
    ['a test from the list', () => press('Send a test to Home ntfy')],
    ['a test in the sheet', () => press('Edit Home ntfy').then(() => press('Send a test', sheet()!))],
  ])('says that a channel is gone, and takes it off the list, after %s', async (_, act) => {
    await mountPage()
    for (const call of [api.update, api.test]) call.mockRejectedValue(missing())
    api.list.mockResolvedValue(channelList([webhookChannel()]))
    await act()

    expect(sheet()).toBeNull()
    expect(toast.error).toHaveBeenCalledWith('Home ntfy is gone. Somebody else deleted it.')
    expect(wrapper.get('[data-testid="channel-table"]').text()).not.toContain('Home ntfy')
  })

  describe('a webhook text of its own', () => {
    const language = () => document.body.querySelector<HTMLSelectElement>('#channel-language')

    it('is saved with the language its words are in, which the standard one does not ask for', async () => {
      await mountPage()
      api.update.mockResolvedValue(webhookChannel())
      await press('Edit Home Assistant')
      expect(language()).toBeNull()

      await press('My own')
      await type('channel-webhook-body', '{"text": "{{title}}"}')
      language()!.value = 'de'
      language()!.dispatchEvent(new Event('change'))
      await flushPromises()
      await press('Save', sheet()!)

      expect(api.update).toHaveBeenCalledWith(2, {
        locale: 'de',
        webhook: { headers: [{ name: 'X-Room' }], bodyTemplate: '{"text": "{{title}}"}' },
      })
    })

    it('is not saved or tested while something is wrong with it, and leads to the box', async () => {
      await mountPage()
      await press('Edit Home Assistant')
      await press('My own')
      await type('channel-webhook-body', '{"text": "{{titel}}"}')
      for (const name of ['Send a test', 'Save']) {
        button(name, sheet()!).focus()
        await press(name, sheet()!)
        expect(document.activeElement?.id).toBe('channel-webhook-body')
      }

      expect(api.test).not.toHaveBeenCalled()
      expect(api.update).not.toHaveBeenCalled()
    })

    it('says at the box what only the server found', async () => {
      await mountPage()
      api.update.mockRejectedValue(new ApiError('no', 400, 'CHANNEL_INVALID', null, { field: 'bodyTemplate', reason: 'not_json' }))
      await press('Edit Home Assistant')
      await press('My own')
      await press('Save', sheet()!)

      expect(document.body.querySelector('[data-testid="channel-body-notice"]')!.textContent).toContain('is not valid yet')
      expect(document.activeElement?.id).toBe('channel-webhook-body')
    })
  })

  describe('for somebody who does not see every library', () => {
    beforeEach(() => {
      account.value.isSuperuser = false
    })

    it('adds a channel with the libraries they see', async () => {
      api.create.mockResolvedValue(sharedChannel({ id: 9 }))
      await mountPage()
      await press('Add channel')
      await pick('ntfy')
      await type('channel-name', 'Hall')
      await type('channel-ntfy-server', 'https://ntfy.home.test')
      await type('channel-ntfy-topic', 'books')
      await press('Save', sheet()!)

      expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ events: expect.objectContaining({ preset: 'custom', newBooks: [3] }) }))
    })

    it('says at the field that a channel with libraries they cannot see stays where it is', async () => {
      await mountPage()
      api.update.mockRejectedValue(new ApiError('no', 409, 'DESTINATION_LOCKED', null, { field: 'topic' }))
      await press('Edit Home ntfy')
      await type('channel-ntfy-topic', 'mine')
      await press('Save', sheet()!)

      expect(sheet()!.textContent).toContain('This channel sends new books of libraries that you cannot see.')
      expect(document.activeElement?.id).toBe('channel-ntfy-topic')
    })
  })

  describe('the log', () => {
    const failed = channelDelivery({ id: 'f', status: 'failed', responseStatus: 403, errorCode: 'forbidden' })
    const resend = 'Resend: Maya asked for Kidnapped'

    it('shows another filter without the messages of the one before', async () => {
      api.deliveries.mockResolvedValue(deliveryPage([failed]))
      await mountPage('log')
      const answer = later<ChannelDeliveryPage>()
      api.deliveries.mockReturnValue(answer.promise)
      wrapper.findAll('[role="group"] button')[2]!.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flushPromises()
      expect(wrapper.findAll('li')).toHaveLength(0)
      expect(wrapper.text()).toContain('Loading...')

      answer.reject(new Error('offline'))
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('offline')
      api.deliveries.mockResolvedValue(deliveryPage([failed]))
      await press('Retry')
      expect(wrapper.findAll('li')).toHaveLength(1)
    })

    it('says when a message could not be sent again', async () => {
      api.deliveries.mockResolvedValue(deliveryPage([failed]))
      await mountPage('log')
      api.resend.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(missing())
      await press(resend)
      await press(resend)

      expect(toast.error).toHaveBeenCalledTimes(2)
      expect(toast.error).toHaveBeenLastCalledWith('This message is no longer in the log.')
    })

    it('does not go on showing only a channel that was deleted', async () => {
      api.list.mockResolvedValue(channelList([sharedChannel({ lastDelivery: failed }), webhookChannel()]))
      api.deliveries.mockResolvedValue(deliveryPage([failed]))
      await mountPage()
      await press('Edit Home ntfy')
      await press('Open the delivery log', sheet()!)
      const row = wrapper.get('[data-testid="channel-delivery-f"] [data-row-menu]').element
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flushPromises()
      ;[...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent.includes('Edit the channel'))!.click()
      await flushPromises()
      api.list.mockResolvedValue(channelList([webhookChannel()]))
      await pressDelete()
      await press('Delete channel', sheet()!)

      expect(api.deliveries.mock.lastCall![0].channelId).toBeUndefined()
    })
  })

  describe('reading again', () => {
    const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000)
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => vi.restoreAllMocks())

    it('is quick while something waits, and slow while nothing does', async () => {
      await mountPage('log')
      api.list.mockClear()
      await seconds(29)
      expect(api.list).not.toHaveBeenCalled()
      api.list.mockResolvedValue(channelList([sharedChannel({ waitingCount: 1 })]))
      await seconds(1)
      expect(api.list).toHaveBeenCalledOnce()

      api.deliveries.mockClear()
      await seconds(20)
      expect(api.list).toHaveBeenCalledTimes(3)
      expect(api.deliveries).toHaveBeenCalledTimes(2)
    })

    it('waits while the page is not looked at, and comes at once when it is again', async () => {
      await mountPage()
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      api.list.mockClear()
      await seconds(120)
      expect(api.list).not.toHaveBeenCalled()

      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(api.list).toHaveBeenCalledOnce()
    })

    it('keeps the times right without an answer', async () => {
      const finishedAt = new Date().toISOString()
      api.list.mockResolvedValue(channelList([sharedChannel({ lastDelivery: channelDelivery({ finishedAt }) })]))
      await mountPage()
      api.list.mockRejectedValue(new Error('offline'))
      await seconds(180)

      expect(wrapper.get('[data-testid="channel-table"]').text()).toContain('3 minutes ago')
    })

    it('shows what arrived on top of the pages that were loaded', async () => {
      api.deliveries.mockResolvedValue(deliveryPage(messages(1, 3)))
      await mountPage('log')
      api.deliveries.mockResolvedValue(deliveryPage(messages(-1, 5)))
      await seconds(30)

      expect(wrapper.findAll('li').map((row) => row.attributes('data-testid'))[0]).toBe('channel-delivery-m-1')
      expect(wrapper.findAll('li')).toHaveLength(5)
    })
  })
})
