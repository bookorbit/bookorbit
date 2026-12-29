import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission, type ForgetDeviceRequest, type PersonalChannel, type PersonalChannelList, type SaveDeviceRequest } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import type { MyChannelsApi } from '../api/my-channels'
import { isCheckingDevice } from '../lib/device-check'
import { readDeviceRecord } from '../lib/device-subscription'
import { deviceChannel, ownWebhookChannel, personalList } from '../testing/channel-fixtures'
import { later } from '../testing/channels-api'
import { installFakeBrowser, removeFakeBrowser, type FakeBrowser } from '../testing/fake-browser'
import { button, press, pressDelete, sheet } from '../testing/page'

const api = vi.hoisted(() => ({
  list: vi.fn<MyChannelsApi['list']>(),
  create: vi.fn<MyChannelsApi['create']>(),
  update: vi.fn<MyChannelsApi['update']>(),
  remove: vi.fn<MyChannelsApi['remove']>(),
  test: vi.fn<MyChannelsApi['test']>(),
}))
const devices = vi.hoisted(() => ({
  findDeviceKey: vi.fn<() => Promise<{ publicKey: string }>>(),
  saveDevice: vi.fn<(request: SaveDeviceRequest) => Promise<PersonalChannel>>(),
  forgetDevice: vi.fn<(request: ForgetDeviceRequest) => Promise<void>>(),
}))
const toast = vi.hoisted(() => ({ success: vi.fn<(title: string) => void>(), error: vi.fn<(title: string, options?: unknown) => void>() }))
const account = vi.hoisted(() => ({ value: {} as object }))
vi.mock('../api/my-channels', () => ({ myChannelsApi: api }))
vi.mock('../api/devices', () => devices)
vi.mock('vue-sonner', () => ({ toast }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: account, me: () => Promise.resolve() }) }))
vi.mock('@/features/whats-new/composables/useWhatsNew', () => ({
  useWhatsNew: () => ({ popupEnabled: { value: true }, setPopupEnabled: () => Promise.resolve(), loadPrefs: () => Promise.resolve() }),
}))

import NotificationSettings from './NotificationSettings.vue'

const NAME = 'settings-notifications'
const PATH = '/settings/notifications?tab=channels'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'

describe('alerts on this device, on the page', () => {
  let browser: FakeBrowser
  let wrapper: VueWrapper

  const card = () => document.body.querySelector<HTMLElement>('[data-testid="device-alerts"]')
  const words = () => card()?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  const row = (id: number) => wrapper.get(`[data-testid="channel-row-${id}"]`)
  const turnOnButton = () => [...(card()?.querySelectorAll('button') ?? [])][0]

  async function open() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/notifications', name: NAME, component: { template: '<div />' } }],
    })
    await router.push(PATH)
    wrapper = mount(NotificationSettings, { attachTo: document.body, global: { plugins: [router] } })
    await flushPromises()
  }
  function looksLike(values: Partial<Record<'userAgent' | 'platform' | 'maxTouchPoints' | 'standalone', unknown>>) {
    for (const [key, value] of Object.entries(values)) Object.defineProperty(navigator, key, { configurable: true, value })
  }

  beforeEach(async () => {
    vi.resetAllMocks()
    await activateI18nLocale('en')
    browser = installFakeBrowser()
    account.value = {
      id: 5,
      username: 'maya',
      isSuperuser: false,
      permissions: [Permission.NotificationAccess, Permission.BookRequestAccess],
      settings: { notificationPreferences: {} },
    }
    api.list.mockResolvedValue(personalList([]))
    devices.findDeviceKey.mockImplementation(() => Promise.resolve({ publicKey: browser.serverKey }))
    devices.saveDevice.mockImplementation(() => {
      api.list.mockResolvedValue(personalList([deviceChannel()]))
      return Promise.resolve(deviceChannel())
    })
  })
  afterEach(() => {
    wrapper.unmount()
    document.body.innerHTML = ''
    for (const key of ['userAgent', 'platform', 'maxTouchPoints', 'standalone']) Reflect.deleteProperty(navigator, key)
    removeFakeBrowser()
    isCheckingDevice.value = false
  })

  it('is turned on with one click, and the card makes room for the channel', async () => {
    await open()
    expect(words()).toContain('Messages show up on this computer, also when BookOrbit is closed.')
    // The services to pick are still there, below it.
    expect(document.body.querySelector('[data-testid="channel-service-webhook"]')).not.toBeNull()

    turnOnButton()!.focus()
    turnOnButton()!.click()
    await flushPromises()
    expect(devices.saveDevice).toHaveBeenCalledOnce()
    expect(card()).toBeNull()
    expect(row(15).text()).toContain('This device')
    expect(row(15).text()).toContain('Alerts in this browser')
    expect(toast.success).toHaveBeenCalledWith('Alerts are on in this browser.')
    expect(document.activeElement?.textContent).toContain('Your channels')
  })

  it('says what it waits for while the browser asks, and a second click does nothing', async () => {
    const answer = later<NotificationPermission>()
    browser.notification.requestPermission.mockReturnValue(answer.promise)
    await open()
    turnOnButton()!.focus()
    turnOnButton()!.click()
    turnOnButton()!.click()
    await flushPromises()
    expect(card()!.querySelector('[role="status"]')!.textContent).toContain('Your browser asks whether BookOrbit may send notifications.')
    expect(turnOnButton()!.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(turnOnButton())
    expect(browser.notification.requestPermission).toHaveBeenCalledOnce()

    answer.resolve('default')
    await flushPromises()
    expect(words()).toContain('the question of the browser was closed')
    expect(turnOnButton()!.getAttribute('aria-disabled')).toBe('false')
    expect(document.activeElement).toBe(turnOnButton())
  })

  it('says that it is being turned on where the browser has no question', async () => {
    browser = installFakeBrowser({ permission: 'granted' })
    const key = later<{ publicKey: string }>()
    devices.findDeviceKey.mockReturnValue(key.promise)
    await open()
    turnOnButton()!.click()
    await flushPromises()
    expect(card()!.querySelector('[role="status"]')!.textContent).toBe('Turning alerts on.')
    key.resolve({ publicKey: browser.serverKey })
    await flushPromises()
    expect(card()).toBeNull()
  })

  it('explains a no, keeps the focus, and notices when it is allowed later', async () => {
    browser = installFakeBrowser({ answer: 'denied' })
    await open()
    turnOnButton()!.focus()
    turnOnButton()!.click()
    await flushPromises()
    expect(words()).toContain('This browser does not let BookOrbit show notifications.')
    expect(turnOnButton()).toBeUndefined()
    expect(document.activeElement?.textContent).toContain('Alerts on this device')

    browser.notification.permission = 'default'
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(turnOnButton()).toBeDefined()
  })

  it.each([
    [new ApiError('You can have 20 channels.', 409, 'CHANNEL_LIMIT_REACHED', null), 'You can have 20 channels.'],
    [new ApiError('x', 500, null, null), 'Alerts could not be turned on.'],
  ])('says when the server does not go along', async (reason, text) => {
    devices.saveDevice.mockRejectedValue(reason)
    await open()
    turnOnButton()!.click()
    await flushPromises()
    expect(words()).toContain(text)
    expect(turnOnButton()).toBeDefined()
  })

  describe('where it is not possible', () => {
    it('names the address, and links to the secure one', async () => {
      browser = installFakeBrowser({ secure: false })
      await open()
      expect(words()).toContain(`Browsers only allow this on a secure address (https). This server is open at ${window.location.origin}.`)
      expect(card()!.querySelector('a')!.getAttribute('href')).toBe(`https://books.home.test${PATH}`)
      expect(turnOnButton()).toBeUndefined()
    })

    it('has no link when the server knows no secure address', async () => {
      browser = installFakeBrowser({ secure: false })
      api.list.mockResolvedValue(personalList([], { linkBase: 'http://192.168.1.20:3000', deviceAlerts: false }))
      await open()
      expect(words()).toContain('Browsers only allow this on a secure address')
      expect(card()!.querySelector('a')).toBeNull()
    })

    it('says when only the server lacks its address', async () => {
      api.list.mockResolvedValue(personalList([], { deviceAlerts: false }))
      await open()
      expect(words()).toContain('An admin sets it as APP_URL.')
      expect(turnOnButton()).toBeUndefined()
    })

    it.each([
      ['iPhone', { userAgent: IPHONE }],
      ['iPad', { userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 }],
    ])('leads to the Home Screen on an %s in Safari, and not in the app from there', async (device, values) => {
      looksLike(values)
      await open()
      expect(words()).toContain(`On an ${device}, BookOrbit has to be on the Home Screen first.`)
      expect([...card()!.querySelectorAll('ol > li')]).toHaveLength(3)
      expect(turnOnButton()).toBeUndefined()
      wrapper.unmount()

      looksLike({ standalone: true })
      await open()
      expect(turnOnButton()).toBeDefined()
      expect(words()).toContain('Messages show up on this device')
    })

    it('names the version an old iPhone needs, which has no other browser that could', async () => {
      looksLike({ userAgent: IPHONE, standalone: true })
      Reflect.deleteProperty(window, 'PushManager')
      await open()
      expect(words()).toContain('This device needs iOS or iPadOS 16.4 or later')
      expect(words()).not.toContain('Another browser')
    })

    it('says so in a browser without push', async () => {
      Reflect.deleteProperty(navigator, 'serviceWorker')
      await open()
      expect(words()).toContain('This browser cannot show alerts of a website.')
    })
  })

  describe('in the list', () => {
    it('tells the devices apart', async () => {
      await browser.subscribe({ applicationServerKey: browser.serverKey })
      const phone = deviceChannel({ id: 16, name: 'iPhone', web_push: { thisDevice: false, installed: true, mobile: true } })
      const work = deviceChannel({ id: 17, name: 'Edge (Windows)', web_push: { thisDevice: false, installed: false, mobile: false } })
      api.list.mockResolvedValue(personalList([deviceChannel(), phone, work]))
      await open()
      expect(card()).toBeNull()
      expect([15, 16, 17].map((id) => row(id).text().includes('This device'))).toEqual([true, false, false])
      expect(row(16).text()).toContain('Alerts from the Home Screen app')
      expect(row(17).text()).toContain('Alerts in another browser')
    })

    it('offers it here when only another device has it, or when the browser has dropped it', async () => {
      const phone = deviceChannel({ id: 16, web_push: { thisDevice: false, installed: true, mobile: true } })
      api.list.mockResolvedValue(personalList([phone]))
      await open()
      expect(turnOnButton()).toBeDefined()
      wrapper.unmount()

      api.list.mockResolvedValue(personalList([deviceChannel()]))
      await open()
      expect(browser.subscription).toBeNull()
      expect(turnOnButton()).toBeDefined()
    })

    it('waits with the card while the browser is being checked, then reads the list again', async () => {
      isCheckingDevice.value = true
      await open()
      expect(card()).toBeNull()

      await browser.subscribe({ applicationServerKey: browser.serverKey })
      const list = later<PersonalChannelList>()
      api.list.mockReturnValue(list.promise)
      isCheckingDevice.value = false
      await flushPromises()
      expect(card()).toBeNull()
      list.resolve(personalList([deviceChannel()]))
      await flushPromises()
      expect(row(15).text()).toContain('This device')
      expect(card()).toBeNull()
    })

    it.each([
      ['a sign-in that has ended', 'signed_out', 'Signed out', 'You are signed out in that browser.'],
      ['a browser that takes none', 'gone', 'Takes no alerts', 'That browser takes no alerts at the moment.'],
    ] as const)('shows %s calmly, and starts or tests it nowhere but there', async (_, pauseReason, pill, title) => {
      const over = deviceChannel({
        status: 'paused',
        pauseReason,
        pausedAt: '2026-12-27T10:00:00.000Z',
        web_push: { thisDevice: false, installed: false, mobile: false },
      })
      api.list.mockResolvedValue(personalList([over]))
      await open()
      expect(row(15).text()).toContain(pill)
      expect(row(15).text()).not.toContain('Paused')
      expect(row(15).text()).toContain('Alerts in a browser')
      expect(row(15).get('[role="switch"]').attributes('aria-disabled')).toBe('true')

      await press('Edit Firefox (Linux)')
      expect(sheet()!.textContent).toContain(title)
      expect(sheet()!.textContent).toContain('Alerts start again when you open BookOrbit there.')
      expect(sheet()!.textContent).not.toContain('last tried')
      expect(sheet()!.textContent).not.toContain('Send a test')
    })

    it('does not look on where the browser has stopped it', async () => {
      browser = installFakeBrowser({ permission: 'denied' })
      await browser.subscribe({ applicationServerKey: browser.serverKey })
      api.list.mockResolvedValue(personalList([deviceChannel()]))
      await open()
      expect(row(15).text()).toContain('Stopped here')
      expect(row(15).text()).not.toContain('This device')

      browser.notification.permission = 'granted'
      window.dispatchEvent(new Event('focus'))
      await flushPromises()
      expect(row(15).text()).toContain('This device')
    })
  })

  describe('in the sheet', () => {
    beforeEach(async () => {
      await browser.subscribe({ applicationServerKey: browser.serverKey })
      localStorage.setItem('bookorbit:device-alerts', JSON.stringify({ owner: 5, channels: { 5: 15 } }))
      api.list.mockResolvedValue(personalList([deviceChannel(), ownWebhookChannel()]))
      await open()
    })

    it('has its name, what it sends and the message, and no address', async () => {
      await press('Edit Firefox (Linux)')
      expect(sheet()!.textContent).toContain('until you sign out there or have not opened BookOrbit there for 90 days.')
      expect(sheet()!.textContent).toContain('Leaves out the title and the author.')
      expect(sheet()!.querySelector('[data-testid="channel-preview"]')!.textContent).not.toContain('Open')
      const input = sheet()!.querySelector<HTMLInputElement>('#channel-name')!
      input.value = 'Kitchen'
      input.dispatchEvent(new Event('input'))
      api.update.mockResolvedValue(deviceChannel({ name: 'Kitchen' }))
      await flushPromises()
      button('Save', sheet()!).click()
      await flushPromises()
      expect(api.update).toHaveBeenCalledExactlyOnceWith(15, { name: 'Kitchen' })
    })

    it('ends them in the browser too when its channel is deleted, and only then', async () => {
      api.remove.mockResolvedValue()
      await press('Edit My script')
      await pressDelete()
      await press('Delete channel')
      expect(browser.subscription).not.toBeNull()

      api.list.mockResolvedValue(personalList([]))
      await press('Edit Firefox (Linux)')
      await pressDelete()
      await press('Delete channel')
      expect(browser.subscription).toBeNull()
      expect(readDeviceRecord()).toEqual({ owner: null, channels: {} })
      expect(turnOnButton()).toBeDefined()
    })
  })
})
