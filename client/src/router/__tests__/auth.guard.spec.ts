import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { registerAuthGuard } from '../guards/auth.guard'

const { authState, statusState, sessionGate, openChangePasswordMock } = vi.hoisted(() => ({
  authState: { user: null as Record<string, unknown> | null },
  statusState: { publicDemo: false, needsSetup: false, allowRegistration: false, passwordLoginEnabled: true },
  sessionGate: { resolved: Promise.resolve() },
  openChangePasswordMock: vi.fn<(force: boolean) => void>(),
}))

vi.mock('@/features/auth/composables/useSessionBootstrap', () => ({
  whenSessionResolved: () => sessionGate.resolved,
}))

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user: ref(authState.user) }),
}))

vi.mock('@/features/auth/composables/useSetupStatus', () => ({
  useSetupStatus: () => ({
    allowRegistration: ref(statusState.allowRegistration),
    fetchSetupStatus: vi.fn<() => Promise<boolean>>(async () => statusState.needsSetup),
  }),
}))

vi.mock('@/features/auth/composables/useLoginOptions', () => ({
  useLoginOptions: () => {
    const options = {
      publicDemo: statusState.publicDemo,
      passwordLoginEnabled: statusState.passwordLoginEnabled,
      allowRegistration: statusState.passwordLoginEnabled && statusState.allowRegistration,
      oidcProviders: [],
    }
    return {
      loginOptions: ref(options),
      fetchLoginOptions: vi.fn<() => Promise<typeof options>>(async () => options),
    }
  },
}))

vi.mock('@/composables/useChangePasswordDialog', () => ({
  useChangePasswordDialog: () => ({ open: openChangePasswordMock }),
}))

const blank = { template: '<div />' }

function makeRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/read/:bookId/:fileId', name: 'reader', component: blank },
      { path: '/book/:bookId', name: 'book-detail', component: blank },
      { path: '/', name: 'home', component: blank },
      { path: '/login', name: 'login', component: blank, meta: { public: true } },
      { path: '/register', name: 'register', component: blank, meta: { public: true } },
      { path: '/setup', name: 'setup', component: blank, meta: { public: true } },
      { path: '/forgot-password', name: 'forgot-password', component: blank, meta: { public: true } },
      { path: '/reset-password', name: 'reset-password', component: blank, meta: { public: true } },
      { path: '/requests', name: 'book-requests', component: blank },
      { path: '/requests/:id', name: 'book-request-detail', component: blank },
      { path: '/settings/admin/requests', name: 'settings-admin-requests', component: blank },
      { path: '/settings/appearance/behavior', name: 'settings-appearance-behavior', component: blank },
      { path: '/annotations', name: 'annotations', component: blank },
      { path: '/timeline', name: 'reading-timeline', component: blank },
      { path: '/statistics', name: 'statistics', component: blank },
      { path: '/settings/reader/ebook', name: 'settings-reader-ebook', component: blank },
    ],
  })
  registerAuthGuard(router)
  return router
}

beforeEach(() => {
  vi.clearAllMocks()
  authState.user = null
  statusState.publicDemo = false
  statusState.needsSetup = false
  statusState.allowRegistration = false
  statusState.passwordLoginEnabled = true
  sessionGate.resolved = Promise.resolve()
})

describe('auth guard: unreachable server at boot', () => {
  it('lets a public demo visitor read but keeps them on demo pages and book tabs', async () => {
    statusState.publicDemo = true
    authState.user = { permissions: [], settings: {}, publicDemo: true }
    const router = makeRouter()
    await router.push('/read/12/5')
    expect(router.currentRoute.value.fullPath).toBe('/read/12/5')
    await router.push('/book/42?tab=files')
    expect(router.currentRoute.value.fullPath).toBe('/book/42?tab=details')
    await router.push('/book/42?tab=highlights')
    expect(router.currentRoute.value.fullPath).toBe('/book/42?tab=highlights')
    for (const path of ['/annotations', '/timeline?order=oldest', '/statistics?tab=user', '/settings/reader/ebook']) {
      await router.push(path)
      expect(router.currentRoute.value.fullPath).toBe(path)
    }
    await router.push('/settings/appearance/behavior')
    expect(router.currentRoute.value.fullPath).toBe('/')
    await router.push('/requests')
    expect(router.currentRoute.value.fullPath).toBe('/')
  })

  it('leaves an admin on a public demo server the whole app', async () => {
    statusState.publicDemo = true
    authState.user = { isSuperuser: true, isDefaultPassword: false, permissions: ['*'], settings: {} }
    const router = makeRouter()
    await router.push('/requests')
    expect(router.currentRoute.value.fullPath).toBe('/requests')
    await router.push('/book/42?tab=files')
    expect(router.currentRoute.value.fullPath).toBe('/book/42?tab=files')
  })

  it('waits for the session instead of reading "no answer yet" as signed out', async () => {
    let release!: () => void
    sessionGate.resolved = new Promise((resolve) => {
      release = resolve
    })
    const router = makeRouter()

    const navigation = router.push('/requests')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(router.currentRoute.value.name).toBeUndefined()

    authState.user = { id: 1, isDefaultPassword: false, permissions: [], settings: {} }
    release()
    await navigation

    expect(router.currentRoute.value.name).toBe('book-requests')
  })
})

describe('auth guard: hidden book requests', () => {
  it.each(['/requests', '/requests/42', '/settings/admin/requests'])('redirects %s to the visibility setting', async (path) => {
    authState.user = { id: 1, isDefaultPassword: false, permissions: [], settings: { showBookRequests: false } }
    const router = makeRouter()
    await router.push(path)
    expect(router.currentRoute.value.name).toBe('settings-appearance-behavior')
  })

  it('preserves existing request links when the preference is absent', async () => {
    authState.user = { id: 1, isDefaultPassword: false, permissions: [], settings: {} }
    const router = makeRouter()
    await router.push('/requests')
    expect(router.currentRoute.value.name).toBe('book-requests')
  })
})

describe('auth guard: /register', () => {
  it('redirects a visitor to /login when self-registration is closed', async () => {
    const router = makeRouter()

    await router.push('/register')

    expect(router.currentRoute.value.path).toBe('/login')
  })

  it('allows a visitor through when self-registration is open', async () => {
    statusState.allowRegistration = true
    const router = makeRouter()

    await router.push('/register')

    expect(router.currentRoute.value.path).toBe('/register')
  })

  it('sends a signed-in user home instead of the sign-up page', async () => {
    statusState.allowRegistration = true
    authState.user = { id: 1, isDefaultPassword: false, settings: {} }
    const router = makeRouter()

    await router.push('/register')

    expect(router.currentRoute.value.path).toBe('/')
  })

  it('redirects a visitor to /login when password authentication is disabled', async () => {
    statusState.allowRegistration = true
    statusState.passwordLoginEnabled = false
    const router = makeRouter()

    await router.push('/register')

    expect(router.currentRoute.value.path).toBe('/login')
  })

  it('sends a signed-in user home even when registration is closed', async () => {
    authState.user = { id: 1, isDefaultPassword: false, settings: {} }
    const router = makeRouter()

    await router.push('/register')

    expect(router.currentRoute.value.path).toBe('/')
  })

  it('still forces initial setup ahead of the sign-up page', async () => {
    statusState.needsSetup = true
    statusState.allowRegistration = true
    const router = makeRouter()

    await router.push('/register')

    expect(router.currentRoute.value.path).toBe('/setup')
  })
})

describe('auth guard: password recovery', () => {
  it.each(['/forgot-password', '/reset-password?token=existing-token'])('redirects %s when password authentication is disabled', async (path) => {
    statusState.passwordLoginEnabled = false
    const router = makeRouter()

    await router.push(path)

    expect(router.currentRoute.value.path).toBe('/login')
  })

  it.each(['/forgot-password', '/reset-password?token=existing-token'])('allows %s when password authentication is enabled', async (path) => {
    const router = makeRouter()

    await router.push(path)

    expect(router.currentRoute.value.fullPath).toBe(path)
  })
})
