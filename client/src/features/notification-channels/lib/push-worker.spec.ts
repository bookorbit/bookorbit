import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const source = readFileSync(resolve(process.cwd(), 'public/push-sw.js'), 'utf8')
const ORIGIN = 'https://books.example.com'

type Options = NotificationOptions & { data: { path: string } }
interface FakeWindow {
  /** Where it was loaded. It says nothing about the page that is open in it by now. */
  url: string
  frameType: 'top-level' | 'auxiliary' | 'nested'
  focused: boolean
  focus: () => Promise<FakeWindow>
  navigate: (url: string) => Promise<null>
  postMessage: (message: { type: string; path: string }, ports: MessagePort[]) => void
}

/** The part of a service worker the file uses. */
function startWorker() {
  const handlers = new Map<string, (event: object) => void>()
  const worker = {
    windows: [] as FakeWindow[],
    showNotification: vi.fn<(title: string, options?: Options) => Promise<void>>(() => Promise.resolve()),
    openWindow: vi.fn<(url: string) => Promise<null>>(() => Promise.resolve(null)),
    async dispatch(type: string, event: object): Promise<void> {
      let work: Promise<unknown> | undefined
      handlers.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => (work = promise) })
      expect(work, 'the worker may be stopped before it is done').toBeInstanceOf(Promise)
      await work
    },
    push: (text: string | null) =>
      worker.dispatch('push', { data: text === null ? null : { json: () => JSON.parse(text) as unknown, text: () => text } }),
    async click(path?: unknown) {
      const close = vi.fn<() => void>()
      await worker.dispatch('notificationclick', { notification: { close, data: path === undefined ? undefined : { path } } })
      expect(close).toHaveBeenCalledOnce()
    },
  }
  const self = {
    location: { origin: ORIGIN },
    registration: { showNotification: worker.showNotification },
    clients: { matchAll: () => Promise.resolve(worker.windows), openWindow: worker.openWindow },
    addEventListener: (type: string, handler: (event: object) => void) => handlers.set(type, handler),
  }
  new Function('self', source)(self)
  return worker
}

function appWindow(path: string, { answers = true, focused = false, frameType = 'top-level' as FakeWindow['frameType'] } = {}) {
  const opened: string[] = []
  const client: FakeWindow = {
    url: ORIGIN + path,
    frameType,
    focused,
    focus: vi.fn<FakeWindow['focus']>(() => Promise.resolve(client)),
    navigate: vi.fn<FakeWindow['navigate']>(() => Promise.resolve(null)),
    postMessage(message, [port]) {
      expect(message.type).toBe('bookorbit:open')
      if (!answers) return
      opened.push(message.path)
      port!.postMessage('opened')
    },
  }
  return { client, opened }
}

const MESSAGE = { id: 'm1', title: 'Dune is on its way', body: 'E-book', path: '/requests/7?tab=all', lang: 'he', dir: 'rtl' }

describe('push-sw.js', () => {
  let worker: ReturnType<typeof startWorker>
  beforeEach(() => {
    worker = startWorker()
  })

  describe('a message', () => {
    it('is shown as it was sent, in its language and direction', async () => {
      await worker.push(JSON.stringify(MESSAGE))
      expect(worker.showNotification).toHaveBeenCalledExactlyOnceWith('Dune is on its way', {
        body: 'E-book',
        icon: '/pwa-192x192.png',
        badge: '/push-badge-96x96.png',
        lang: 'he',
        dir: 'rtl',
        tag: 'm1',
        silent: false,
        data: { path: '/requests/7?tab=all' },
      })
    })

    it.each([
      ['nothing', null],
      ['an empty text', ''],
      ['something that is no JSON', '{"title":'],
      ['null', 'null'],
      ['a number', '7'],
      ['a list', '[]'],
      ['fields of another kind', '{"title":{"en":"Dune"},"body":7,"dir":"up","id":null,"path":["/"]}'],
    ])('is shown all the same when it holds %s', async (_, text) => {
      await worker.push(text)
      expect(worker.showNotification).toHaveBeenCalledExactlyOnceWith(
        'BookOrbit',
        expect.objectContaining({ body: '', dir: 'auto', data: { path: '' } }),
      )
    })

    it('is shown without its extras when the browser does not take them', async () => {
      worker.showNotification.mockRejectedValueOnce(new TypeError('unknown option'))
      await worker.push(JSON.stringify(MESSAGE))
      expect(worker.showNotification).toHaveBeenLastCalledWith('Dune is on its way')
    })

    it('makes no sound for somebody who looks at BookOrbit already', async () => {
      worker.windows = [appWindow('/').client, appWindow('/books', { focused: true }).client]
      await worker.push(JSON.stringify(MESSAGE))
      expect(worker.showNotification).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ silent: true }))
    })
  })

  describe('a click', () => {
    it('opens a window when there is none', async () => {
      await worker.click('/requests/7?tab=all')
      expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith(`${ORIGIN}/requests/7?tab=all`)
    })

    it('goes there within the window used last', async () => {
      const [last, older] = [appWindow('/books'), appWindow('/series')]
      worker.windows = [last.client, older.client]
      await worker.click('/requests/7?tab=all#top')
      expect(last.client.focus).toHaveBeenCalledOnce()
      expect(last.opened).toEqual(['/requests/7?tab=all#top'])
      expect(older.opened).toEqual([])
      expect(last.client.navigate).not.toHaveBeenCalled()
      expect(worker.openWindow).not.toHaveBeenCalled()
    })

    it('asks a window to go there that was loaded at this address, since it may show another page by now', async () => {
      const [last, loadedThere] = [appWindow('/books'), appWindow('/requests/7')]
      worker.windows = [loadedThere.client]
      await worker.click('/requests/7')
      expect(loadedThere.opened).toEqual(['/requests/7'])

      worker.windows = [last.client, loadedThere.client]
      await worker.click('/requests/7')
      expect(last.opened).toEqual(['/requests/7'])
      expect(loadedThere.client.focus).toHaveBeenCalledOnce()
    })

    it('goes there in the page, and not in the frame an open book is in', async () => {
      const [book, page] = [appWindow('/reader', { focused: true, frameType: 'nested' }), appWindow('/read/7', { frameType: 'auxiliary' })]
      worker.windows = [book.client, page.client]
      await worker.click('/requests/7')
      expect(book.client.focus).not.toHaveBeenCalled()
      expect(page.opened).toEqual(['/requests/7'])
    })

    it('loads the page in a window that is too old to answer, and in a new one when that does not work', async () => {
      const old = appWindow('/books', { answers: false })
      worker.windows = [old.client]
      await worker.click('/requests/7')
      expect(old.client.navigate).toHaveBeenCalledExactlyOnceWith(`${ORIGIN}/requests/7`)
      expect(worker.openWindow).not.toHaveBeenCalled()

      vi.mocked(old.client.navigate).mockRejectedValueOnce(new TypeError('not controlled'))
      await worker.click('/requests/7')
      expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith(`${ORIGIN}/requests/7`)
    })

    it.each([
      'https://evil.example/login',
      '//evil.example/login',
      '/\\evil.example',
      'javascript:alert(1)',
      'data:text/html,x',
      'http://[',
      7,
      undefined,
    ])('never leaves BookOrbit for %j', async (path) => {
      await worker.click(path)
      expect(worker.openWindow).toHaveBeenCalledExactlyOnceWith(`${ORIGIN}/`)
    })
  })
})
