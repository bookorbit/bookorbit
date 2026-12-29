import { onBeforeUnmount } from 'vue'
import { useScriptTag } from '@vueuse/core'

interface Turnstile {
  render(
    element: HTMLElement,
    options: {
      sitekey: string
      action: string
      appearance: 'interaction-only'
      size: 'flexible'
      retry: 'never'
      callback: (token: string) => void
      'error-callback': () => void
      'expired-callback': () => void
      'timeout-callback': () => void
    },
  ): string
  remove(id: string): void
}

const scriptUrl = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

/** The Turnstile widget failed, expired, timed out or could not load in this browser. */
export class TurnstileVerificationError extends Error {
  constructor() {
    super('Turnstile verification failed')
  }
}

/** Runs Cloudflare Turnstile once per call and resolves with the token the server checks with Siteverify. */
export function useMagicLinkVerification() {
  const { load, unload } = useScriptTag(scriptUrl, undefined, { manual: true, referrerPolicy: 'no-referrer' })
  const browser = window as Window & { turnstile?: Turnstile }
  let cancel: (() => void) | undefined

  onBeforeUnmount(() => cancel?.())

  async function verify(container: HTMLElement, sitekey: string): Promise<string> {
    let widget: string | undefined
    let timeout: number | undefined
    try {
      return await new Promise<string>((resolve, reject) => {
        const fail = () => reject(new TurnstileVerificationError())
        cancel = fail
        timeout = window.setTimeout(fail, 120_000)

        function render() {
          if (cancel !== fail) return
          if (!browser.turnstile) return fail()
          widget = browser.turnstile.render(container, {
            sitekey,
            action: 'magic_link_login',
            appearance: 'interaction-only',
            size: 'flexible',
            retry: 'never',
            callback: resolve,
            'error-callback': fail,
            'expired-callback': fail,
            'timeout-callback': fail,
          })
        }

        if (browser.turnstile) render()
        else void load().then(render).catch(fail)
      })
    } finally {
      cancel = undefined
      window.clearTimeout(timeout)
      if (widget) browser.turnstile?.remove(widget)
      if (!browser.turnstile) unload()
    }
  }

  return { verify }
}
