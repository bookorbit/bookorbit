import { ref, watch } from 'vue'
import type { AuthUser, AuthResponse } from '@bookorbit/types'
import {
  api,
  fetchWithAuthProxyRecovery,
  isServerUnavailableStatus,
  NetworkError,
  refreshAccessToken,
  setAccessToken,
  setOnAuthFailure,
} from '@/lib/api'
import router from '@/router'
import { setClockFormat } from '@/i18n/clock-format'
import { cancelPendingDisplaySettingsSync, initDisplaySettingsSync, loadDisplaySettingsFromServer } from '@/composables/useDisplaySettingsSync'
import { cancelPendingThemeSync, initThemeSync, loadFromServer } from '@/composables/useThemeSync'
import { cancelPendingLocaleSync, hydrateLocalePreference, initLocaleSync } from '@/composables/useLocaleSync'
import { useSetupStatus } from './useSetupStatus'
import { disconnectAuthorEnrichmentSocket } from '@/features/settings/composables/useAuthorEnrichmentStatus'
import { disconnectBookMetadataFetchSocket } from '@/features/book-metadata-fetch/composables/useBookMetadataFetchStatus'
import { disconnectStoryGuideSocket } from '@/features/story-guide/lib/story-guide-socket'
import { disconnectJobsSocket } from '@/features/jobs/lib/jobs-socket'
import { disconnectScanSocket } from '@/features/scanner/composables/useScanProgress'
import { resetWhatsNew } from '@/features/whats-new/composables/useWhatsNew'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import { resetSmartScopes } from '@/features/smart-scope/composables/useSmartScopes'
import { resetCollections } from '@/features/collection/composables/useCollections'
import { resetBrowseCounts } from '@/composables/useBrowseCounts'
import { resetBookRequestSummary } from '@/features/book-requests/composables/useBookRequestSummary'
import { resetRequestPreferences } from '@/features/book-requests/composables/useRequestDestinationDefault'
import { endAlertsBeforeSignOut, endAlertsOfNobody } from '@/features/notification-channels/lib/device-subscription'
import { clearReleaseSearchCache } from '@/features/book-requests/composables/useReleasePicker'

const SESSION_REFRESH_INTERVAL_MS = 5 * 60 * 1000

/** `unreachable` is no answer about the session at all, which is not the same as having none. */
export type SessionOutcome = 'authenticated' | 'anonymous' | 'unreachable'

const user = ref<AuthUser | null>(null)
const isLoading = ref(false)
let sessionRefreshTimer: number | null = null

// Sign-in, profile reloads, settings saves and sign-out all go through `user`. Synchronous, so no render
// pairs the new account with the previous account's clock.
watch(() => user.value?.settings?.clockFormat, setClockFormat, { flush: 'sync' })

function canRefreshSession() {
  return user.value && (typeof document === 'undefined' || document.visibilityState === 'visible')
}

function stopSessionRefresh() {
  if (sessionRefreshTimer !== null) {
    window.clearInterval(sessionRefreshTimer)
    sessionRefreshTimer = null
  }
}

function startSessionRefresh() {
  stopSessionRefresh()
  sessionRefreshTimer = window.setInterval(() => {
    if (!canRefreshSession()) return
    void refreshAccessToken().catch(() => {
      // Let the next foreground API request decide whether the session is gone.
    })
  }, SESSION_REFRESH_INTERVAL_MS)
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!canRefreshSession()) return
    void refreshAccessToken().catch(() => {
      // Best-effort refresh after a sleeping tab wakes up.
    })
  })
}

function clearAuth() {
  cancelPendingThemeSync()
  cancelPendingDisplaySettingsSync()
  cancelPendingLocaleSync()
  stopSessionRefresh()
  resetLibraries()
  resetSmartScopes()
  resetCollections()
  resetBrowseCounts()
  resetBookRequestSummary()
  resetRequestPreferences()
  clearReleaseSearchCache()
  user.value = null
  setAccessToken(null)
  disconnectAuthorEnrichmentSocket()
  disconnectBookMetadataFetchSocket()
  disconnectStoryGuideSocket()
  disconnectJobsSocket()
  disconnectScanSocket()
  resetWhatsNew()
}

setOnAuthFailure(() => {
  clearAuth()
  void endAlertsOfNobody()
  // Public pages are reached without a session, so a rejected request there is not a reason to
  // leave. Moving on would strand a reset or magic link, or drop the sign-in redirect.
  if (router.currentRoute.value.meta.public) return
  const { needsSetup } = useSetupStatus()
  router.push(needsSetup.value ? '/setup' : '/login')
})

async function me(): Promise<void> {
  const res = await api('/api/v1/auth/me')
  if (!res.ok) throw isServerUnavailableStatus(res.status) ? new NetworkError(`me answered ${res.status}`) : new Error('Failed to load user')
  user.value = await res.json()
}

async function hydratePreferences(options: { refreshUser?: boolean } = {}): Promise<void> {
  if (options.refreshUser) {
    await me()
  }

  // A demo visitor's theme, layout and language stay in their browser, never the shared account's.
  const publicDemo = user.value?.publicDemo === true
  if (!publicDemo && user.value?.settings?.syncThemePreferences) {
    await loadFromServer()
    await loadDisplaySettingsFromServer()
  }
  if (!publicDemo) await hydrateLocalePreference()

  initThemeSync()
  initDisplaySettingsSync()
  initLocaleSync()
}

export class RegisterError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export class LoginError extends Error {
  constructor(
    public readonly errorCode: string | undefined,
    public readonly retryAfterSeconds: number | undefined,
    message: string,
  ) {
    super(message)
  }
}

export function useAuth() {
  async function init(): Promise<SessionOutcome> {
    isLoading.value = true
    let outcome: SessionOutcome = 'authenticated'
    try {
      await refreshAccessToken()
      await me()
      await hydratePreferences()
      startSessionRefresh()
    } catch (reason) {
      if (!user.value) outcome = reason instanceof NetworkError ? 'unreachable' : 'anonymous'
      if (outcome === 'anonymous') void endAlertsOfNobody()
    } finally {
      // An unreachable server is asked again, so the syncs start once, with whichever answer comes back.
      if (outcome !== 'unreachable') {
        initThemeSync()
        initDisplaySettingsSync()
        initLocaleSync()
      }
      isLoading.value = false
    }
    return outcome
  }

  async function login(username: string, password: string): Promise<void> {
    const res = await fetchWithAuthProxyRecovery('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new LoginError(err.errorCode, err.retryAfterSeconds, err.message ?? 'Invalid credentials')
    }

    const data: AuthResponse = await res.json()
    setAccessToken(data.accessToken)
    user.value = data.user
    await hydratePreferences({ refreshUser: true })
    startSessionRefresh()

    if (user.value?.isDefaultPassword) {
      router.push('/')
    } else {
      const redirect = router.currentRoute.value.query.redirect as string | undefined
      router.push(redirect ?? '/')
    }
  }

  async function setup(payload: { username: string; name: string; email: string; password: string; setupToken?: string }): Promise<void> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (payload.setupToken) {
      headers['x-setup-token'] = payload.setupToken
    }

    const res = await fetchWithAuthProxyRecovery('/api/v1/auth/setup', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({
        username: payload.username,
        name: payload.name,
        email: payload.email,
        password: payload.password,
      }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.message ?? 'Failed to complete setup')
    }

    const data: AuthResponse = await res.json()
    setAccessToken(data.accessToken)
    user.value = data.user
    await hydratePreferences()
    startSessionRefresh()

    useSetupStatus().markSetupComplete()
    router.push('/')
  }

  async function register(payload: { username: string; name: string; email: string; password: string }): Promise<void> {
    const res = await fetchWithAuthProxyRecovery('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new RegisterError(res.status, err.message ?? 'Failed to create account')
    }

    router.push({ path: '/login', query: { registered: '1' } })
  }

  async function logout(): Promise<void> {
    await endAlertsBeforeSignOut()
    try {
      await fetchWithAuthProxyRecovery('/api/v1/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => undefined)
    } finally {
      clearAuth()
      router.push('/login')
    }
  }

  async function loginWithMagicLink(token: string, turnstileToken?: string): Promise<void> {
    const res = await fetchWithAuthProxyRecovery('/api/v1/auth/magic-links/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ token, turnstileToken }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      const code = res.status === 429 ? 'rate_limited' : res.status === 401 ? 'invalid_link' : err.errorCode
      throw new LoginError(code, err.retryAfterSeconds, err.message ?? 'Magic link sign-in failed')
    }

    const data: AuthResponse = await res.json()
    setAccessToken(data.accessToken)
    user.value = data.user
    await hydratePreferences()
    startSessionRefresh()
    router.replace('/')
  }

  return { user, isLoading, init, login, loginWithMagicLink, logout, me, register, setup }
}
