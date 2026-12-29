/*
 * What the service worker does with an alert. Loaded by the generated worker (`importScripts` in
 * vite.config.ts), which has the rest: the offline pages and its own update.
 *
 * Whatever arrives has to become a notification: a browser takes the permission away from a page
 * that receives messages and shows none.
 */
;(() => {
  const APP_NAME = 'BookOrbit'
  const ICON = '/pwa-192x192.png'
  /** Only its shape counts: Android draws it in one colour. */
  const BADGE = '/push-badge-96x96.png'
  /** Within the time a click may still open a window. */
  const ANSWER_MS = 400

  const text = (value) => (typeof value === 'string' ? value : '')

  /** A server that is older or newer than this file may say less or more. */
  function read(data) {
    try {
      const message = data ? data.json() : null
      return message && typeof message === 'object' ? message : {}
    } catch {
      return {}
    }
  }

  /** Only a page of this app, whatever the message says. */
  function pageOf(path) {
    try {
      const url = new URL(text(path) || '/', self.location.origin)
      return url.origin === self.location.origin ? url : new URL('/', self.location.origin)
    } catch {
      return new URL('/', self.location.origin)
    }
  }

  const windowsOf = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })

  async function show(data) {
    const message = read(data)
    const title = text(message.title) || APP_NAME
    // Somebody who has BookOrbit in front of them sees it anyway, so it makes no sound.
    const inFront = await windowsOf().then(
      (windows) => windows.some((client) => client.focused),
      () => false,
    )
    const options = {
      body: text(message.body),
      icon: ICON,
      badge: BADGE,
      lang: text(message.lang),
      dir: message.dir === 'ltr' || message.dir === 'rtl' ? message.dir : 'auto',
      data: { path: text(message.path) },
      silent: inFront,
      // One that arrives twice replaces itself.
      ...(text(message.id) ? { tag: message.id } : {}),
    }
    try {
      await self.registration.showNotification(title, options)
    } catch {
      await self.registration.showNotification(title)
    }
  }

  /** Lets the open page go there itself, which keeps what plays. False when it is too old to know how, or gone. */
  function goWithin(client, url) {
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel()
      const timer = setTimeout(() => resolve(false), ANSWER_MS)
      port1.onmessage = () => {
        clearTimeout(timer)
        resolve(true)
      }
      client.postMessage({ type: 'bookorbit:open', path: url.pathname + url.search + url.hash }, [port2])
    })
  }

  async function open(path) {
    const url = pageOf(path)
    // The one used last comes first. An open book is a frame of its own, and may come before its page.
    const client = (await windowsOf()).find(({ frameType }) => frameType !== 'nested')
    if (!client) return self.clients.openWindow(url.href)
    try {
      const focused = (await client.focus()) ?? client
      // Also when `url` says that it is there: that is the address it was loaded at, not the page it shows.
      if (await goWithin(focused, url)) return
      await focused.navigate(url.href)
    } catch {
      await self.clients.openWindow(url.href)
    }
  }

  self.addEventListener('push', (event) => {
    event.waitUntil(show(event.data))
  })

  self.addEventListener('notificationclick', (event) => {
    event.notification.close()
    event.waitUntil(open(event.notification.data && event.notification.data.path))
  })
})()
