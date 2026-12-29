import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission } from '@bookorbit/types'

import { isCheckingDevice } from '../lib/device-check'
import { installFakeBrowser, removeFakeBrowser, type FakeBrowser } from '../testing/fake-browser'

const mocks = vi.hoisted(() => ({
  push: vi.fn<(to: string) => Promise<void>>(),
  checkAlerts: vi.fn<(userId: number, mayAskServer: boolean) => Promise<void>>(),
}))
const user = ref<{ id: number; permissions: string[]; isSuperuser: boolean } | null>(null)
vi.mock('@/router', () => ({ default: { push: mocks.push } }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('../lib/device-alerts', () => ({ checkAlerts: mocks.checkAlerts }))

import { useDeviceAlertsSync } from './useDeviceAlertsSync'

const reader = (id: number, permissions: string[] = [Permission.NotificationAccess]) => ({ id, permissions, isSuperuser: false })

describe('useDeviceAlertsSync', () => {
  let browser: FakeBrowser
  let wrapper: VueWrapper

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.checkAlerts.mockResolvedValue()
    user.value = null
    browser = installFakeBrowser()
    localStorage.setItem('bookorbit:device-alerts', JSON.stringify({ owner: 5, channels: { 5: 15 } }))
  })
  afterEach(() => {
    wrapper.unmount()
    removeFakeBrowser()
  })
  const start = () => (wrapper = mount({ setup: () => useDeviceAlertsSync(), template: '<div />' }))

  it('checks once for each sign-in, not when something else about the reader changes', async () => {
    start()
    await flushPromises()
    expect(mocks.checkAlerts).not.toHaveBeenCalled()

    user.value = reader(5)
    await flushPromises()
    user.value = { ...reader(5), permissions: [...reader(5).permissions] }
    await flushPromises()
    expect(mocks.checkAlerts).toHaveBeenCalledExactlyOnceWith(5, true)

    user.value = null
    await flushPromises()
    user.value = reader(5)
    await flushPromises()
    expect(mocks.checkAlerts).toHaveBeenCalledTimes(2)
  })

  it('does nothing for a reader who never turned alerts on here', async () => {
    localStorage.clear()
    user.value = reader(5)
    start()
    await flushPromises()
    expect(mocks.checkAlerts).not.toHaveBeenCalled()
  })

  it.each([
    ['without notifications', []],
    ['of a public demo', [Permission.NotificationAccess, Permission.DemoRestricted]],
  ])('ends those of the one before also for an account %s, which may not ask the server', async (_, permissions) => {
    user.value = reader(6, permissions)
    start()
    await flushPromises()
    expect(mocks.checkAlerts).toHaveBeenCalledExactlyOnceWith(6, false)
  })

  it('says while it checks, also when that fails', async () => {
    mocks.checkAlerts.mockRejectedValue(new Error('offline'))
    user.value = reader(5)
    start()
    await nextTick()
    expect(isCheckingDevice.value).toBe(true)
    await flushPromises()
    expect(isCheckingDevice.value).toBe(false)
  })

  describe('a click on an alert', () => {
    const answer = vi.fn<(message: string) => void>()
    const say = (data: unknown) => browser.messages.dispatchEvent(Object.assign(new Event('message'), { data, ports: [{ postMessage: answer }] }))

    it('opens its page in this window, and says so', () => {
      start()
      say({ type: 'bookorbit:open', path: '/requests/7?tab=all' })
      expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/requests/7?tab=all')
      expect(answer).toHaveBeenCalledExactlyOnceWith('opened')
    })

    it.each([
      null,
      'open',
      { type: 'other', path: '/' },
      { type: 'bookorbit:open' },
      { type: 'bookorbit:open', path: '//evil.example' },
      { type: 'bookorbit:open', path: 'https://evil.example' },
    ])('takes no notice of %j', (data) => {
      start()
      say(data)
      expect(mocks.push).not.toHaveBeenCalled()
      expect(answer).not.toHaveBeenCalled()
    })

    it('is over with the page', () => {
      start()
      wrapper.unmount()
      say({ type: 'bookorbit:open', path: '/' })
      expect(mocks.push).not.toHaveBeenCalled()
      start()
    })
  })
})
