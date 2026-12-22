import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MagicLinkLoginView from '../MagicLinkLoginView.vue'

interface WidgetOptions {
  callback: (proof: string) => void
  'error-callback': () => void
}

const { replace, login, options, route, LoginError } = vi.hoisted(() => ({
  replace: vi.fn<(target: string | { path: string; query: object }) => void>(),
  login: vi.fn<(token: string, proof?: string) => Promise<void>>(),
  options: { magicLinkTurnstileSiteKey: undefined as string | undefined },
  route: { query: { token: 'link' } },
  LoginError: class extends Error {
    constructor(readonly errorCode?: string) {
      super('rejected')
    }
  },
}))

vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ replace }) }))
vi.mock('../composables/useAuth', () => ({
  useAuth: () => ({ loginWithMagicLink: login }),
  LoginError,
}))
vi.mock('../composables/useLoginOptions', () => ({
  useLoginOptions: () => ({ fetchLoginOptions: async () => options }),
}))

function mountPage() {
  return mount(MagicLinkLoginView, {
    global: { stubs: { AuthShell: { template: '<main><slot /></main>' } } },
  })
}

describe('magic link verification', () => {
  const render = vi.fn<(_element: HTMLElement, config: WidgetOptions) => string>(() => 'widget')
  const remove = vi.fn<(id: string) => void>()

  beforeEach(() => {
    vi.clearAllMocks()
    route.query.token = 'link'
    options.magicLinkTurnstileSiteKey = 'public'
    vi.stubGlobal('turnstile', { render, remove })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('preserves the original sign-in without Cloudflare on an unconfigured server', async () => {
    options.magicLinkTurnstileSiteKey = undefined
    const page = mountPage()
    await flushPromises()
    expect(login).toHaveBeenCalledWith('link', undefined)
    expect(render).not.toHaveBeenCalled()
    page.unmount()
  })

  it('strips the URL first and signs in only with a proof', async () => {
    const page = mountPage()
    await vi.waitFor(() => expect(render).toHaveBeenCalledOnce())
    expect(replace).toHaveBeenCalledWith({ path: '/magic', query: {} })
    expect(replace.mock.invocationCallOrder[0]).toBeLessThan(render.mock.invocationCallOrder[0]!)
    const widget = render.mock.calls[0]![1]
    expect(widget).toMatchObject({ sitekey: 'public', action: 'magic_link_login', appearance: 'interaction-only' })
    expect(login).not.toHaveBeenCalled()
    widget.callback('proof')
    await flushPromises()
    expect(login).toHaveBeenCalledWith('link', 'proof')
    expect(remove).toHaveBeenCalledWith('widget')
    page.unmount()
  })

  it.each([
    ['invalid_link', 'This sign-in link is invalid or has expired.', false],
    ['rate_limited', 'Too many sign-in attempts. Wait a moment and try again.', true],
    ['magic_link_verification_failed', 'Verification failed. Check your connection and try again.', true],
    [undefined, 'Sign-in failed. Try again.', true],
  ])('explains a %s failure and offers a retry only when it can help', async (code, message, retry) => {
    options.magicLinkTurnstileSiteKey = undefined
    login.mockRejectedValueOnce(new LoginError(code))
    const page = mountPage()
    await flushPromises()
    expect(page.get('[role="alert"]').text()).toContain(message)
    expect(page.find('[role="alert"] button').exists()).toBe(retry)
    page.unmount()
  })

  it('retries with a fresh widget and discards callbacks after navigation', async () => {
    const page = mountPage()
    await vi.waitFor(() => expect(render).toHaveBeenCalledOnce())
    render.mock.calls[0]![1]['error-callback']()
    await flushPromises()
    await page.get('[role="alert"] button').trigger('click')
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2))
    page.unmount()
    render.mock.calls[1]![1].callback('late-proof')
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(2)
    expect(login).not.toHaveBeenCalled()
  })
})
