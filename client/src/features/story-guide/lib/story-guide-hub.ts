import { nextTick, onScopeDispose, ref, type Ref } from 'vue'

export const GUIDE_HUB_ORIGIN = 'https://guides.bookorbit.app'

export function guideHubStorageKey(userId: number) {
  return `bookorbit:guide-hub:${userId}`
}

/** What the browser remembers a publication under: the guide as it was built for this file. */
export function guideHubBookKey(bookId: number, fileId: number | null, builtAt: string): string {
  return `${bookId}/${fileId ?? ''}/${builtAt}`
}

/** The page of a guide on the hub, from its id. */
export function guideHubGuideLink(id: string): string {
  return `${GUIDE_HUB_ORIGIN}/guides/${id}`
}

/**
 * The link of a guide the person has published and the hub has made public, from what the browser
 * remembers. It asks the hub nothing, so the card can say so without waking the connection; a guide
 * still under review, a forgotten connection and a guide published elsewhere all read as none.
 */
export function storedGuideLink(userId: number, bookId: number, fileId: number | null, builtAt: string): string | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(guideHubStorageKey(userId)) ?? 'null')
    if (!saved || typeof saved !== 'object') return null
    const { connection, guides } = saved as { connection?: unknown; guides?: Record<string, { id?: unknown; state?: unknown }> }
    const publication = connection && guides ? guides[guideHubBookKey(bookId, fileId, builtAt)] : undefined
    if (publication?.state !== 'public' || typeof publication.id !== 'string' || !/^[a-z0-9]{10}$/.test(publication.id)) return null
    return guideHubGuideLink(publication.id)
  } catch {
    return null
  }
}

export function forgetGuideHubUser(userId: number) {
  try {
    localStorage.removeItem(guideHubStorageKey(userId))
  } catch {
    // Browser storage can be disabled.
  }
}

type Command =
  | { kind: 'start' }
  | { kind: 'redeem'; pair: string; proof: string }
  | { kind: 'status'; grant: string; guide: string }
  | { kind: 'publish'; grant: string; file: Blob }

interface Reply {
  status: number
  retryAfter?: number
  data?: {
    pair?: string
    proof?: string
    grant?: string
    login?: string
    state?: 'public' | 'held' | 'gone' | 'disconnected'
    public?: boolean
    underReview?: boolean
    guide?: { id: string }
    /** With a refusal: the page of the guide the hub already has, as `/guides/<id>`. */
    existing?: string
  }
}

const hubUnavailable: Reply = { status: 503 }

export function useGuideHubFrame(frame: Ref<HTMLIFrameElement | null>) {
  const address = ref<string | null>(null)
  const challenge = ref(false)
  let channel = ''
  let sequence = 0
  let ready = false
  let pending: { id: number; resolve: (reply: Reply) => void; timer: number; run: () => void } | null = null

  function finish(reply: Reply) {
    if (!pending) return
    const { resolve, timer } = pending
    pending = null
    window.clearTimeout(timer)
    challenge.value = false
    resolve(reply)
  }

  function receive(event: MessageEvent) {
    if (event.origin !== GUIDE_HUB_ORIGIN || event.source !== frame.value?.contentWindow || event.data?.channel !== channel) return
    if (event.data.kind === 'ready') {
      ready = true
      pending?.run()
      return
    }
    if (event.data.id !== pending?.id) return
    if (event.data.kind === 'challenge') challenge.value = event.data.visible === true
    if (event.data.kind === 'result' && Number.isInteger(event.data.status)) finish(event.data)
  }

  window.addEventListener('message', receive)
  onScopeDispose(() => {
    window.removeEventListener('message', receive)
    reset()
  })

  function reset() {
    finish(hubUnavailable)
    address.value = null
    ready = false
    channel = ''
  }

  async function request(command: Command): Promise<Reply> {
    if (pending) return hubUnavailable
    if (!address.value) {
      channel = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
      const url = new URL('/bookorbit/frame', GUIDE_HUB_ORIGIN)
      url.hash = new URLSearchParams({ origin: location.origin, channel, layout: 'compact' }).toString()
      address.value = url.href
    }
    const id = ++sequence
    return new Promise((resolve) => {
      function run() {
        if (pending?.id !== id) return
        const target = frame.value?.contentWindow
        if (!target) {
          finish(hubUnavailable)
          return
        }
        window.clearTimeout(pending.timer)
        pending.timer = window.setTimeout(
          () => {
            if (pending?.id === id) reset()
          },
          command.kind === 'publish' ? 190_000 : 15_000,
        )
        target.postMessage({ ...command, channel, id }, GUIDE_HUB_ORIGIN)
      }

      pending = { id, resolve, run, timer: window.setTimeout(reset, 10_000) }
      if (ready) void nextTick(run)
    })
  }

  return { address, challenge, request, reset }
}
