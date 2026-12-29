import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForgetDeviceRequest, PersonalChannel, SaveDeviceRequest } from '@bookorbit/types'

import { ApiError } from '@/lib/api-json'
import { deviceChannel } from '../testing/channel-fixtures'
import { installFakeBrowser, removeFakeBrowser, type FakeBrowser } from '../testing/fake-browser'
import { presetEvents, SHARED_EVENT_SCOPE } from './channel-events'

const server = vi.hoisted(() => ({
  findDeviceKey: vi.fn<() => Promise<{ publicKey: string }>>(),
  saveDevice: vi.fn<(request: SaveDeviceRequest) => Promise<PersonalChannel>>(),
  forgetDevice: vi.fn<(request: ForgetDeviceRequest) => Promise<void>>(),
}))
vi.mock('../api/devices', () => server)

import { checkAlerts, dropAlerts, turnOnAlerts } from './device-alerts'
import { endAlertsBeforeSignOut, endAlertsOfNobody, readDeviceRecord } from './device-subscription'

const MAYA = 5
const TOM = 6
const EVENTS = presetEvents('problems', SHARED_EVENT_SCOPE)
const refused = (status: number, errorCode: string | null = null) => new ApiError('no', status, errorCode, null)

describe('alerts in this browser', () => {
  let browser: FakeBrowser

  beforeEach(() => {
    vi.resetAllMocks()
    browser = installFakeBrowser()
    server.findDeviceKey.mockImplementation(() => Promise.resolve({ publicKey: browser.serverKey }))
    server.saveDevice.mockImplementation(({ channelId }) => {
      browser.steps.push('save')
      return Promise.resolve(deviceChannel({ id: channelId ?? 15 }))
    })
    server.forgetDevice.mockResolvedValue()
  })
  afterEach(removeFakeBrowser)

  const turnOn = (userId = MAYA) => turnOnAlerts(userId, EVENTS, () => {})
  const saved = () => server.saveDevice.mock.calls.map(([request]) => request)

  describe('turning them on', () => {
    it('asks first, while the click still counts, then subscribes with the key of the server and reports it', async () => {
      const allowed = vi.fn<() => void>()
      await expect(turnOnAlerts(MAYA, EVENTS, allowed)).resolves.toMatchObject({ id: 15 })
      expect(allowed).toHaveBeenCalledOnce()
      expect(browser.steps).toEqual(['ask', 'subscribe', 'save'])
      expect(browser.subscribe).toHaveBeenCalledExactlyOnceWith({ userVisibleOnly: true, applicationServerKey: browser.serverKey })
      expect(saved()).toEqual([
        {
          endpoint: 'https://push.example.com/send/1',
          keys: { p256dh: 'p1', auth: 'auth' },
          serverKey: browser.serverKey,
          events: EVENTS,
          installed: false,
          mobile: false,
        },
      ])
      expect(readDeviceRecord()).toEqual({ owner: MAYA, channels: { [MAYA]: 15 } })
    })

    it.each([
      ['denied', 'blocked'],
      ['default', 'dismissed'],
    ] as const)('asks the server for nothing when the answer is %s', async (answer, reason) => {
      browser = installFakeBrowser({ answer })
      await expect(turnOn()).rejects.toMatchObject({ reason })
      expect(server.findDeviceKey).not.toHaveBeenCalled()
      expect(browser.subscriptions).toBe(0)
    })

    it('says that the browser refused, such as in one without a push service', async () => {
      browser.subscribe.mockRejectedValueOnce(new DOMException('push service error', 'AbortError'))
      await expect(turnOn()).rejects.toMatchObject({ reason: 'refused' })
      expect(server.saveDevice).not.toHaveBeenCalled()
    })

    it('does not wait for ever for a service worker that never comes', async () => {
      vi.useFakeTimers()
      Object.assign(navigator.serviceWorker, { ready: new Promise(() => {}) })
      const refusal = turnOn().catch((reason: unknown) => reason)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await refusal).toMatchObject({ reason: 'notReady' })
      vi.useRealTimers()
    })

    it('leaves no address behind that the server does not know', async () => {
      server.saveDevice.mockRejectedValueOnce(refused(409, 'CHANNEL_LIMIT_REACHED'))
      await expect(turnOn()).rejects.toBeInstanceOf(ApiError)
      expect(browser.subscription).toBeNull()
      expect(readDeviceRecord()).toEqual({ owner: null, channels: {} })
    })

    it('takes a new address, and names the channel this reader had here before', async () => {
      await turnOn()
      await turnOn()
      expect(browser.steps).toEqual(['ask', 'subscribe', 'save', 'ask', 'unsubscribe', 'subscribe', 'save'])
      expect(saved()[1]).toMatchObject({ endpoint: 'https://push.example.com/send/2', channelId: 15, events: EVENTS })
    })
  })

  describe('when BookOrbit starts', () => {
    it('asks for nothing where alerts were never turned on', async () => {
      await checkAlerts(MAYA, true)
      for (const call of Object.values(server)) expect(call).not.toHaveBeenCalled()
      expect(browser.subscriptions).toBe(0)
    })

    it('reports the same address once, and never turns on what was switched off', async () => {
      await turnOn()
      await checkAlerts(MAYA, true)
      expect(browser.subscriptions).toBe(1)
      expect(server.findDeviceKey).toHaveBeenCalledOnce()
      expect(saved()[1]).toMatchObject({ endpoint: 'https://push.example.com/send/1', serverKey: browser.serverKey, channelId: 15 })
      expect(saved()[1]).not.toHaveProperty('events')
    })

    it('gets a new address when the browser lost the old one', async () => {
      await turnOn()
      browser.loseSubscription()
      await checkAlerts(MAYA, true)
      expect(saved()[1]).toMatchObject({ endpoint: 'https://push.example.com/send/2', channelId: 15 })
    })

    it('subscribes again when the server has a new key, or the push service has forgotten the address', async () => {
      await turnOn()
      browser.serverKey = `B${'n'.repeat(86)}`
      server.saveDevice.mockRejectedValueOnce(refused(409, 'DEVICE_ADDRESS_OUTDATED'))
      await checkAlerts(MAYA, true)
      expect(browser.subscription?.endpoint).toBe('https://push.example.com/send/2')
      expect(saved().at(-1)).toMatchObject({ serverKey: browser.serverKey, channelId: 15 })
    })

    it('gets one new address when two tabs start together', async () => {
      await turnOn()
      await endAlertsBeforeSignOut()
      let last: Promise<unknown> = Promise.resolve()
      const request = (_: string, work: () => Promise<unknown>) => (last = last.then(work, work))
      Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
      try {
        await Promise.all([checkAlerts(MAYA, true), checkAlerts(MAYA, true)])
      } finally {
        Reflect.deleteProperty(navigator, 'locks')
      }
      expect(browser.subscriptions).toBe(2)
      expect(
        saved()
          .slice(1)
          .map(({ endpoint }) => endpoint),
      ).toEqual([browser.subscription!.endpoint, browser.subscription!.endpoint])
    })

    it('ends them when the channel was deleted elsewhere', async () => {
      await turnOn()
      server.saveDevice.mockRejectedValueOnce(refused(404))
      await checkAlerts(MAYA, true)
      expect(browser.subscription).toBeNull()
      expect(readDeviceRecord()).toEqual({ owner: null, channels: {} })
    })

    it('keeps everything for the next start when the server does not answer', async () => {
      await turnOn()
      server.saveDevice.mockRejectedValueOnce(refused(503))
      await expect(checkAlerts(MAYA, true)).rejects.toBeInstanceOf(ApiError)
      expect(browser.subscription).not.toBeNull()
      expect(readDeviceRecord()).toEqual({ owner: MAYA, channels: { [MAYA]: 15 } })
    })

    it('does not ask for the permission again when it was taken away', async () => {
      await turnOn()
      browser.notification.permission = 'denied'
      browser.loseSubscription()
      await checkAlerts(MAYA, true)
      expect(browser.notification.requestPermission).toHaveBeenCalledOnce()
      expect(saved()).toHaveLength(1)
    })
  })

  describe('signing out', () => {
    it('ends them in the browser, and the next sign-in of the same reader brings them back', async () => {
      await turnOn()
      await endAlertsBeforeSignOut()
      expect(browser.subscription).toBeNull()

      await checkAlerts(MAYA, true)
      expect(browser.subscription?.endpoint).toBe('https://push.example.com/send/2')
      expect(saved()[1]).toMatchObject({ channelId: 15 })
      expect(browser.notification.requestPermission).toHaveBeenCalledOnce()
    })

    it('does not wait for a browser that hangs, nor fail with one that refuses', async () => {
      await turnOn()
      vi.useFakeTimers()
      browser.subscription!.unsubscribe = () => new Promise(() => {})
      const done = vi.fn<() => void>()
      const leaving = endAlertsBeforeSignOut().then(done)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(done).toHaveBeenCalledOnce()
      await leaving
      vi.useRealTimers()

      browser.subscription!.unsubscribe = () => Promise.reject(new Error('no'))
      await expect(endAlertsBeforeSignOut()).resolves.toBeUndefined()
      removeFakeBrowser()
      await expect(endAlertsBeforeSignOut()).resolves.toBeUndefined()
    })

    it('also ends them where storage is switched off', async () => {
      const blocked = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError')
      })
      await turnOn()
      await endAlertsBeforeSignOut()
      expect(browser.subscription).toBeNull()
      blocked.mockRestore()
    })
  })

  describe('the alerts still on the screen', () => {
    it.each([
      ['somebody signs out', endAlertsBeforeSignOut],
      ['nobody is signed in any more', endAlertsOfNobody],
      ['another account is', () => checkAlerts(TOM, true)],
      ['the channel is deleted', () => dropAlerts(MAYA)],
    ])('are closed once %s, with one that came in meanwhile', async (_, end) => {
      await turnOn()
      browser.shown = ['Dune was approved']
      const unsubscribe = browser.subscription!.unsubscribe
      browser.subscription!.unsubscribe = () => {
        browser.shown.push('Emma was approved')
        return unsubscribe()
      }
      await end()
      expect(browser.subscription).toBeNull()
      expect(browser.shown).toEqual([])
    })

    it('stay while the same reader goes on', async () => {
      await turnOn()
      browser.shown = ['Dune was approved']
      await checkAlerts(MAYA, true)
      expect(browser.shown).toEqual(['Dune was approved'])
    })

    it('are closed also where the address is lost already, or cannot be given up', async () => {
      await turnOn()
      browser.shown = ['Dune was approved']
      browser.subscription!.unsubscribe = () => Promise.reject(new Error('no'))
      await endAlertsBeforeSignOut()
      expect(browser.shown).toEqual([])

      browser.loseSubscription()
      browser.shown = ['Emma was approved']
      await endAlertsOfNobody()
      expect(browser.shown).toEqual([])
    })

    describe('at Chrome on Android, which was started again since', () => {
      beforeEach(async () => {
        await turnOn()
        browser.shown = ['Dune was approved', 'Emma was approved']
        browser.stuck = new Set(['Dune was approved'])
        vi.useFakeTimers()
      })
      afterEach(() => {
        vi.useRealTimers()
        vi.restoreAllMocks()
      })
      const signOut = async () => {
        const leaving = endAlertsBeforeSignOut()
        await vi.advanceTimersByTimeAsync(1_000)
        await leaving
      }
      const onAndroid = () => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 16) Chrome/159.0 Mobile')

      it('are replaced without a sound by one that says nothing, and closed', async () => {
        onAndroid()
        await signOut()
        expect(browser.shown).toEqual([])
        expect(browser.replace.mock.calls).toEqual([
          ['BookOrbit', { tag: 'Dune was approved', silent: true }],
          ['BookOrbit', { tag: 'Emma was approved', silent: true }],
        ])
      })

      it('are closed as far as possible when they cannot be replaced', async () => {
        onAndroid()
        browser.replace.mockRejectedValue(new TypeError('No notification permission'))
        await signOut()
        expect(browser.shown).toEqual(['Dune was approved'])
        expect(browser.subscription).toBeNull()
      })

      it('are not replaced anywhere else', async () => {
        await signOut()
        expect(browser.replace).not.toHaveBeenCalled()
      })
    })

    it('do not keep the address when they cannot be closed', async () => {
      await turnOn()
      Object.assign((await navigator.serviceWorker.getRegistration())!, { getNotifications: () => Promise.reject(new Error('no')) })
      await endAlertsBeforeSignOut()
      expect(browser.subscription).toBeNull()
    })
  })

  describe('nobody signed in any more', () => {
    it('ends them without a word to the server, and signing in again brings them back', async () => {
      await turnOn()
      await endAlertsOfNobody()
      expect(server.forgetDevice).not.toHaveBeenCalled()
      expect(readDeviceRecord()).toEqual({ owner: null, channels: { [MAYA]: 15 } })

      await checkAlerts(MAYA, true)
      expect(browser.subscription?.endpoint).toBe('https://push.example.com/send/2')
      expect(saved().at(-1)).toMatchObject({ channelId: 15 })
      expect(browser.notification.requestPermission).toHaveBeenCalledOnce()
    })

    it('does nothing where alerts were never on, or cannot be', async () => {
      await expect(endAlertsOfNobody()).resolves.toBeUndefined()
      removeFakeBrowser()
      await expect(endAlertsOfNobody()).resolves.toBeUndefined()
    })
  })

  describe('another account in the same browser', () => {
    it('ends those of the one before, tells the server, and turns nothing on by itself', async () => {
      await turnOn(MAYA)
      await checkAlerts(TOM, true)
      expect(browser.subscription).toBeNull()
      expect(server.forgetDevice).toHaveBeenCalledExactlyOnceWith({ endpoint: 'https://push.example.com/send/1' })
      expect(saved()).toHaveLength(1)
      expect(readDeviceRecord()).toEqual({ owner: null, channels: { [MAYA]: 15 } })
    })

    it('ends them also when that account may not have channels, without asking the server', async () => {
      await turnOn(MAYA)
      await checkAlerts(TOM, false)
      expect(browser.subscription).toBeNull()
      expect(server.forgetDevice).not.toHaveBeenCalled()
    })

    it('gives each their own channel back', async () => {
      await turnOn(MAYA)
      server.saveDevice.mockResolvedValueOnce(deviceChannel({ id: 16 }))
      await checkAlerts(TOM, true)
      await turnOn(TOM)
      await checkAlerts(MAYA, true)
      expect(saved().at(-1)).toMatchObject({ channelId: 15, endpoint: browser.subscription!.endpoint })
      await checkAlerts(TOM, true)
      expect(saved().at(-1)).toMatchObject({ channelId: 16, endpoint: browser.subscription!.endpoint })
      expect(new Set(saved().map(({ endpoint }) => endpoint)).size).toBe(4)
    })
  })

  it('has nothing left once the channel was deleted here', async () => {
    await turnOn()
    await dropAlerts(MAYA)
    expect(browser.subscription).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it.each(['not json', '7', '{"owner":"5","channels":{"5":"x"}}', 'null'])('is not confused by %s in its storage', async (content) => {
    localStorage.setItem('bookorbit:device-alerts', content)
    expect(readDeviceRecord()).toEqual({ owner: null, channels: {} })
  })
})
