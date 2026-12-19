import type { DisplayPreferences } from '@bookorbit/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

function validDisplayPreferences(overrides: Partial<DisplayPreferences> = {}): DisplayPreferences {
  return {
    portraitCoverSize: 180,
    squareCoverSize: 160,
    coverSizeScope: 'per-view',
    gridGap: 28,
    portraitGridGap: 24,
    squareGridGap: 20,
    viewMode: 'grid',
    cardOverlays: ['progress-bar', 'format', 'rating'],
    showJumpRails: true,
    smartScopeFilterExpanded: true,
    authorCoverSize: 140,
    authorCoverShape: 'circle',
    authorRowDensity: 'comfortable',
    authorCoverFallback: false,
    tableZebraStriping: false,
    tableDensity: 'comfortable',
    bookSpineOverlay: 'subtle',
    showSpineOnComics: false,
    bookShadowStrength: 'strong',
    bookCoverDisplayMode: 'blurred-fit',
    bookDetailCoverTint: 'duotone',
    cardInfoMode: 'hover-overlay',
    seriesCardCoverMode: 'stack',
    gridCardPrimaryLabel: 'hidden',
    gridCardSecondaryLabel: 'hidden',
    thumbnailClickAction: 'reader',
    openHighlightsInPeek: false,
    placeholderCoverStyle: 'bauhaus',
    formatBadgeStyle: 'primary',
    ...overrides,
  }
}

async function loadModules(options: { syncEnabled?: boolean; token?: string | null } = {}) {
  vi.resetModules()
  localStorage.clear()

  const apiMock = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; json?: () => Promise<unknown> }>>()
  const toastErrorMock = vi.fn<() => void>()
  const authUser = ref({
    settings: { syncThemePreferences: options.syncEnabled ?? true },
  })

  vi.doMock('@/features/auth/composables/useAuth', () => ({
    useAuth: () => ({ user: authUser }),
  }))
  vi.doMock('@/lib/api', () => ({
    api: (...args: unknown[]) => apiMock(...args),
    getAccessToken: () => ('token' in options ? options.token : 'access-token'),
  }))
  vi.doMock('vue-sonner', () => ({
    toast: { error: toastErrorMock },
  }))

  const displaySettings = await import('../useDisplaySettings')
  const sync = await import('../useDisplaySettingsSync')

  return { apiMock, authUser, displaySettings, sync, toastErrorMock }
}

afterEach(() => {
  vi.useRealTimers()
  vi.resetModules()
  vi.unstubAllGlobals()
})

describe('useDisplaySettingsSync', () => {
  it('loads display settings from the server and applies sanitized values', async () => {
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ settings: validDisplayPreferences({ bookCoverDisplayMode: 'natural-bottom' }) }),
    })

    await sync.loadDisplaySettingsFromServer()

    expect(apiMock).toHaveBeenCalledWith('/api/v1/user-preferences/display')
    expect(displaySettings.useDisplaySettings().bookCoverDisplayMode.value).toBe('natural-bottom')
  })

  it('ignores missing or non-ok server display settings responses', async () => {
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, json: async () => ({ settings: null }) })

    await sync.loadDisplaySettingsFromServer()
    await sync.loadDisplaySettingsFromServer()

    expect(displaySettings.useDisplaySettings().bookCoverDisplayMode.value).toBe('blurred-fit')
  })

  it('seeds display settings to the server with the expected payload shape', async () => {
    const { apiMock, sync } = await loadModules()
    apiMock.mockResolvedValueOnce({ ok: true })
    const prefs = validDisplayPreferences({ bookCoverDisplayMode: 'fill-crop' })

    await sync.seedDisplaySettingsToServer(prefs)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ settings: prefs }),
      }),
    )
  })

  it('does not save when account preference sync is disabled', async () => {
    const { apiMock, sync } = await loadModules({ syncEnabled: false })

    await sync.saveDisplaySettingsToServer(validDisplayPreferences())

    expect(apiMock).not.toHaveBeenCalled()
  })

  it('shows a toast when a display settings save receives a non-ok response', async () => {
    const { apiMock, sync, toastErrorMock } = await loadModules()
    apiMock.mockResolvedValueOnce({ ok: false })

    await sync.saveDisplaySettingsToServer(validDisplayPreferences())

    expect(toastErrorMock).toHaveBeenCalledWith('Failed to save display preferences')
  })

  it('shows a toast when a display settings save throws', async () => {
    const { apiMock, sync, toastErrorMock } = await loadModules()
    apiMock.mockRejectedValueOnce(new Error('network down'))

    await sync.saveDisplaySettingsToServer(validDisplayPreferences())

    expect(toastErrorMock).toHaveBeenCalledWith('Failed to save display preferences')
  })

  it('debounces display setting changes before saving to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().bookCoverDisplayMode.value = 'fill-crop'

    await vi.advanceTimersByTimeAsync(1499)
    expect(apiMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.any(String),
      }),
    )

    const request = apiMock.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(request.body as string)).toMatchObject({
      settings: {
        authorRowDensity: 'comfortable',
        authorCoverFallback: false,
        bookCoverDisplayMode: 'fill-crop',
      },
    })
  })

  it('cancels a pending debounced save', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().bookCoverDisplayMode.value = 'natural-bottom'
    sync.cancelPendingDisplaySettingsSync()
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).not.toHaveBeenCalled()
  })

  it('does not queue watcher saves while sync is disabled', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules({ syncEnabled: false })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().bookCoverDisplayMode.value = 'fill-crop'
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).not.toHaveBeenCalled()
  })

  it('coalesces multiple display setting changes into one pending save', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().bookCoverDisplayMode.value = 'fill-crop'
    displaySettings.useDisplaySettings().bookShadowStrength.value = 'strong'
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        body: expect.stringContaining('"bookShadowStrength":"strong"'),
      }),
    )
  })

  it('syncs showJumpRails changes to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().showJumpRails.value = false
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"showJumpRails":false'),
      }),
    )
  })

  it('syncs authorRowDensity changes to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().authorRowDensity.value = 'compact'
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"authorRowDensity":"compact"'),
      }),
    )
  })

  it('syncs authorCoverFallback changes to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().authorCoverFallback.value = true
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"authorCoverFallback":true'),
      }),
    )
  })

  it('flushes a pending save with keepalive on pagehide', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn<() => Promise<Response>>().mockResolvedValue({ ok: true } as Response)
    vi.stubGlobal('fetch', fetchMock)
    const { apiMock, displaySettings, sync } = await loadModules({ token: 'pagehide-token' })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().bookCoverDisplayMode.value = 'natural-bottom'
    window.dispatchEvent(new Event('pagehide'))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        keepalive: true,
        headers: expect.objectContaining({ Authorization: 'Bearer pagehide-token' }),
        body: expect.stringContaining('"bookCoverDisplayMode":"natural-bottom"'),
      }),
    )
    await vi.advanceTimersByTimeAsync(1500)
    expect(apiMock).not.toHaveBeenCalled()
  })

  it('does not flush pagehide saves when no access token is available', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn<() => Promise<Response>>().mockResolvedValue({ ok: true } as Response)
    vi.stubGlobal('fetch', fetchMock)

    const { displaySettings, sync } = await loadModules({ token: null })
    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().bookCoverDisplayMode.value = 'natural-bottom'
    window.dispatchEvent(new Event('pagehide'))

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('syncs seriesCardCoverMode changes to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().seriesCardCoverMode.value = 'first-volume'
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"seriesCardCoverMode":"first-volume"'),
      }),
    )
  })

  it('loads seriesCardCoverMode from the server', async () => {
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ settings: validDisplayPreferences({ seriesCardCoverMode: 'latest-volume' }) }),
    })

    await sync.loadDisplaySettingsFromServer()

    expect(displaySettings.useDisplaySettings().seriesCardCoverMode.value).toBe('latest-volume')
  })

  it('syncs gridCardPrimaryLabel changes to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().gridCardPrimaryLabel.value = 'book-title'
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"gridCardPrimaryLabel":"book-title"'),
      }),
    )
  })

  it('syncs gridCardSecondaryLabel changes to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().gridCardSecondaryLabel.value = 'author'
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"gridCardSecondaryLabel":"author"'),
      }),
    )
  })

  it('loads gridCardPrimaryLabel and gridCardSecondaryLabel from the server', async () => {
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        settings: validDisplayPreferences({ gridCardPrimaryLabel: 'series-title', gridCardSecondaryLabel: 'author' }),
      }),
    })

    await sync.loadDisplaySettingsFromServer()

    const s = displaySettings.useDisplaySettings()
    expect(s.gridCardPrimaryLabel.value).toBe('series-title')
    expect(s.gridCardSecondaryLabel.value).toBe('author')
  })

  it('no longer sends the retired thumbnail click setting to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().cardInfoMode.value = 'below-cover'
    await vi.advanceTimersByTimeAsync(1500)

    const body = String((apiMock.mock.calls.at(-1)?.[1] as { body?: string } | undefined)?.body)
    expect(body).toContain('"cardInfoMode":"below-cover"')
    expect(body).not.toContain('thumbnailClickAction')
  })

  it('syncs openHighlightsInPeek changes to the server', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    displaySettings.useDisplaySettings().openHighlightsInPeek.value = true
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"openHighlightsInPeek":true'),
      }),
    )
  })

  it('loads openHighlightsInPeek from the server', async () => {
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ settings: validDisplayPreferences({ openHighlightsInPeek: true }) }),
    })

    await sync.loadDisplaySettingsFromServer()

    expect(displaySettings.useDisplaySettings().openHighlightsInPeek.value).toBe(true)
  })

  it('loads and syncs the book card primary action', async () => {
    vi.useFakeTimers()
    const { apiMock, displaySettings, sync } = await loadModules()
    apiMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ settings: validDisplayPreferences({ bookCardPrimaryAction: 'peek' }) }),
    })
    apiMock.mockResolvedValue({ ok: true })

    sync.initDisplaySettingsSync()
    await sync.loadDisplaySettingsFromServer()
    const { bookCardPrimaryAction } = displaySettings.useDisplaySettings()
    expect(bookCardPrimaryAction.value).toBe('peek')

    bookCardPrimaryAction.value = 'read'
    await vi.advanceTimersByTimeAsync(1500)

    expect(apiMock).toHaveBeenLastCalledWith(
      '/api/v1/user-preferences/display',
      expect.objectContaining({ method: 'PUT', body: expect.stringContaining('"bookCardPrimaryAction":"read"') }),
    )
  })
})
