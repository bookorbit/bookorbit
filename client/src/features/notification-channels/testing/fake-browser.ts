import { vi } from 'vitest'

const KEY = `B${'k'.repeat(86)}`

interface FakeSubscription {
  endpoint: string
  options: { applicationServerKey: ArrayBuffer | null }
  toJSON: () => { keys: { p256dh: string; auth: string } }
  unsubscribe: () => Promise<boolean>
}

const bytes = (key: string): ArrayBuffer => Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)).buffer

/** A browser with push, which jsdom is not. `subscriptions` counts how often it was asked for an address. */
export function installFakeBrowser({
  permission = 'default',
  answer = 'granted',
  secure = true,
}: { permission?: NotificationPermission; answer?: NotificationPermission; secure?: boolean } = {}) {
  let subscription: FakeSubscription | null = null
  const browser = {
    subscriptions: 0,
    /** Every step in order, for what has to come first. */
    steps: [] as string[],
    serverKey: KEY,
    get subscription() {
      return subscription
    },
    /** As the browser does by itself, when its storage is cleaned or the permission is withdrawn. */
    loseSubscription: () => (subscription = null),
    notification: { permission, requestPermission: vi.fn<() => Promise<NotificationPermission>>() },
    subscribe: vi.fn<(options: { applicationServerKey: string }) => Promise<FakeSubscription>>(),
    messages: new EventTarget(),
    /** The alerts on the screen, by their titles, which are their tags as well. */
    shown: [] as string[],
    /** Those that Chrome on Android does not take away, because it was started again since. */
    stuck: new Set<string>(),
    replace: vi.fn<(title: string, options: NotificationOptions) => Promise<void>>(),
  }
  browser.notification.requestPermission.mockImplementation(() => {
    browser.steps.push('ask')
    browser.notification.permission = answer
    return Promise.resolve(answer)
  })
  browser.subscribe.mockImplementation(({ applicationServerKey }) => {
    browser.subscriptions++
    browser.steps.push('subscribe')
    const made: FakeSubscription = {
      endpoint: `https://push.example.com/send/${browser.subscriptions}`,
      options: { applicationServerKey: bytes(applicationServerKey) },
      toJSON: () => ({ keys: { p256dh: `p${browser.subscriptions}`, auth: 'auth' } }),
      unsubscribe: () => {
        browser.steps.push('unsubscribe')
        subscription = null
        return Promise.resolve(true)
      },
    }
    subscription = made
    return Promise.resolve(made)
  })
  browser.replace.mockImplementation((_, { tag = '' }) => {
    // It says so at once, and does it later.
    setTimeout(() => browser.stuck.delete(tag), 100)
    return Promise.resolve()
  })
  const close = (title: string) => {
    if (!browser.stuck.has(title)) browser.shown = browser.shown.filter((other) => other !== title)
  }
  const registration = {
    showNotification: browser.replace,
    pushManager: { getSubscription: () => Promise.resolve(subscription), subscribe: browser.subscribe },
    getNotifications: () => Promise.resolve(browser.shown.map((title) => ({ title, tag: title, close: () => close(title) }))),
  }
  const serviceWorker = Object.assign(browser.messages, {
    ready: Promise.resolve(registration),
    getRegistration: () => Promise.resolve(registration),
  })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker })
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', browser.notification)
  vi.stubGlobal('isSecureContext', secure)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  return browser
}

export type FakeBrowser = ReturnType<typeof installFakeBrowser>

export function removeFakeBrowser(): void {
  Reflect.deleteProperty(navigator, 'serviceWorker')
  vi.unstubAllGlobals()
  localStorage.clear()
}
