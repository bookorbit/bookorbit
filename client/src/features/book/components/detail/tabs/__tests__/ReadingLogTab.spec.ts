import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { createPinia } from 'pinia'
import { RouterLinkStub } from '@vue/test-utils'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import {
  Permission,
  type BookDetail,
  type BookReadingSession,
  type BookReadingSessionStats,
  type KoreaderBookSyncInfo,
  type ReadingAttempt,
} from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
  hasPermission: vi.fn<(...args: unknown[]) => boolean>(),
  toastError: vi.fn<(message: string) => void>(),
}))

vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))

vi.mock('@/lib/api', () => ({
  api: mocks.api,
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: mocks.hasPermission }),
}))

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user: ref(null) }),
}))

vi.mock('vue-echarts', () => ({
  default: { name: 'VChart', template: '<div />' },
}))

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: { template: '<div><slot /></div>' },
  DropdownMenuContent: { template: '<div><slot /></div>' },
  DropdownMenuItem: { template: '<button type="button"><slot /></button>' },
  DropdownMenuTrigger: { template: '<div><slot /></div>' },
}))

import { i18n } from '@/i18n'
import ReadingLogAttempts from '../../reading-log/ReadingLogAttempts.vue'
import ReadingLogTab from '../ReadingLogTab.vue'
import ResetReadingStateDialog from '@/features/book/components/ResetReadingStateDialog.vue'
import {
  dialogButton,
  dialogError,
  dialogOpen,
  dialogText,
  dialogTitle,
  field,
  hasDialogButton,
  hasField,
  noteOf,
  submitDialog,
} from '@/features/book/components/session/__tests__/dialog'

function makeHeldDevice(overrides: Partial<KoreaderBookSyncInfo['heldByReset'][number]> = {}) {
  return { device: 'Kindle Paperwhite', deviceId: 'kindle-device', percentage: 42, updatedAt: '2026-09-10T12:00:00.000Z', ...overrides }
}

function makeHeldProgress(overrides: Partial<KoreaderBookSyncInfo> = {}): KoreaderBookSyncInfo {
  return {
    bookId: 10,
    bookFileId: 17,
    canonicalPercentage: 0,
    canonicalChapterIndex: null,
    canonicalChapterTitle: null,
    canonicalSource: 'web_reader',
    canonicalUpdatedAt: '2026-09-10T12:00:00.000Z',
    devices: [],
    fileModifiedSinceLastSync: false,
    heldByReset: [makeHeldDevice()],
    ...overrides,
  }
}

function releaseButtons(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('button').filter((button) => button.text() === "Use this device's position")
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function makeBook(overrides: Partial<BookDetail> = {}): BookDetail {
  return {
    id: 10,
    libraryId: 1,
    libraryName: 'My Library',
    status: 'ok',
    folderPath: '/books',
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    title: 'Test Book',
    subtitle: null,
    description: null,
    isbn10: null,
    isbn13: null,
    publisher: null,
    publishedDate: null,
    publishedYear: null,
    language: null,
    pageCount: null,
    seriesName: null,
    seriesIndex: null,
    rating: null,
    personalNote: null,
    personalNoteUpdatedAt: null,
    communityRatings: [],
    coverSource: null,
    coverMedia: [],
    covers: { ebook: null, audio: null },
    coverVersion: 'legacy:2024-01-01T00:00:00.000Z',
    hardcoverEditionId: null,
    providerIds: {},
    authors: [],
    genres: [],
    tags: [],
    files: [],
    lastWrittenAt: null,
    metadataScore: null,
    readStatus: null,
    audioMetadata: null,
    readAloudSync: {
      mode: 'auto',
      state: 'unavailable',
      unavailableReason: 'no_media_overlay_epub',
      overlayFileId: null,
      audioDurationSeconds: null,
      overlayDurationSeconds: null,
      durationDifferenceSeconds: null,
      durationDifferenceRatio: null,
      koreaderDownloadAvailable: false,
    },
    formatPriority: [],
    comicMetadata: null,
    customMetadata: [],
    lockedFields: [],
    collections: [],
    ...overrides,
  }
}

function makeBookFile(overrides: Partial<BookDetail['files'][number]> = {}): BookDetail['files'][number] {
  return {
    id: 1,
    format: 'epub',
    role: 'primary',
    sizeBytes: 1,
    absolutePath: '/book.epub',
    createdAt: '2026-01-01T00:00:00.000Z',
    filename: 'book.epub',
    durationSeconds: null,
    ...overrides,
  }
}

function makeSession(overrides: Partial<BookReadingSession> = {}): BookReadingSession {
  return {
    id: 1,
    bookFileId: 17,
    startedAt: '2026-04-15T10:00:00.000Z',
    endedAt: '2026-04-15T10:30:00.000Z',
    durationSeconds: 1800,
    progressDelta: 5.5,
    endProgress: 42,
    format: 'epub',
    source: 'web',
    attemptId: null,
    ...overrides,
  }
}

function makeStats(items: BookReadingSession[]): BookReadingSessionStats {
  return {
    totalSessions: items.length,
    totalSeconds: 0,
    avgDurationSeconds: 0,
    firstSessionAt: null,
    lastSessionAt: null,
    dailySummary: [],
    paceProgressDelta: 0,
    paceDurationSeconds: 0,
    progressSummary: [],
    latestEndProgress: null,
    bySource: [],
    longestSessionSeconds: 0,
    longestSessionAt: null,
    backtrackCount: 0,
  }
}

function makeAttempt(overrides: Partial<ReadingAttempt> = {}): ReadingAttempt {
  return {
    id: 1,
    bookId: 10,
    startedOn: '2026-09-07',
    endedOn: null,
    outcome: null,
    origin: 'koreader',
    externalProvider: null,
    externalId: null,
    rating: null,
    totalSessions: 0,
    totalSeconds: 0,
    createdAt: '2026-09-07T00:00:00.000Z',
    updatedAt: '2026-09-07T00:00:00.000Z',
    ...overrides,
  }
}

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as Response
}

function makeKoreaderProgress(overrides: Partial<KoreaderBookSyncInfo> = {}): KoreaderBookSyncInfo {
  return {
    bookId: 10,
    bookFileId: 17,
    canonicalPercentage: 0,
    canonicalChapterIndex: null,
    canonicalChapterTitle: null,
    canonicalSource: 'web_reader',
    canonicalUpdatedAt: '1970-01-01T00:00:00.000Z',
    devices: [],
    fileModifiedSinceLastSync: false,
    heldByReset: [],
    ...overrides,
  }
}

const HELD_KINDLE = { device: 'Kindle', deviceId: 'kindle-1', percentage: 26.67, updatedAt: '2026-10-12T00:00:00.000Z' }

/** Routes each request the tab makes on mount: sessions, attempts, the progress reads and KOReader holds. */
function routeApi(
  options: {
    sessions?: BookReadingSession[]
    attempts?: ReadingAttempt[]
    koreader?: () => KoreaderBookSyncInfo
    koreaderProgress?: KoreaderBookSyncInfo | null
  } = {},
) {
  const sessions = options.sessions ?? []
  const attempts = options.attempts ?? []
  return (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/koreader/books/'))
      return Promise.resolve(jsonResponse(options.koreader?.() ?? options.koreaderProgress ?? makeKoreaderProgress()))
    if (url.includes('/reading-attempts')) return Promise.resolve(jsonResponse({ items: attempts, page: 1, pageSize: 50, total: attempts.length }))
    if (url.includes('/sessions')) {
      return Promise.resolve(jsonResponse({ items: sessions, total: sessions.length, page: 1, pageSize: 25, stats: makeStats(sessions) }))
    }
    if (url.startsWith('/api/v1/reading-progress')) return Promise.resolve(jsonResponse({ items: [] }))
    if (url.includes('/progress')) return Promise.resolve(jsonResponse([]))
    return Promise.resolve(jsonResponse({}))
  }
}

function mountTab(book = makeBook()) {
  return mount(ReadingLogTab, {
    props: { book },
    global: { plugins: [createPinia()], stubs: { RouterLink: RouterLinkStub } },
  })
}

enableAutoUnmount(afterEach)

describe('ReadingLogTab', () => {
  beforeEach(() => {
    mocks.api.mockReset()
    mocks.api.mockImplementation(routeApi())
    mocks.hasPermission.mockReset()
    mocks.hasPermission.mockReturnValue(true)
    mocks.toastError.mockReset()
    localStorage.clear()
    i18n.global.locale.value = 'en'
  })

  it('shows one explanation instead of four empty panels when nothing is logged', async () => {
    const wrapper = mountTab()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('Nothing logged for this book yet')
    expect(text).toContain('Sync KOReader')
    expect(text).not.toContain('No sessions recorded yet')
  })

  it('renders the ledger, attempts and band once the book has sessions', async () => {
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const wrapper = mountTab()
    await flushPromises()

    const text = wrapper.text()
    expect(text).not.toContain('Nothing logged for this book yet')
    expect(text).toContain('Sessions')
    expect(text).toContain('Attempts')
    expect(text).toContain('Progress over time')
  })

  it('renders the quick filter buttons', async () => {
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const wrapper = mountTab()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('All time')
    expect(text).toContain('Last 30 days')
    expect(text).toContain('Last 90 days')
    expect(text).toContain('This year')
  })

  it('shows a projected UTC-midnight lifecycle date on its canonical day west of UTC', async () => {
    const originalTimeZone = process.env.TZ
    process.env.TZ = 'America/Sao_Paulo'
    try {
      mocks.api.mockImplementation(routeApi({ attempts: [makeAttempt()] }))
      const wrapper = mountTab(
        makeBook({
          readStatus: {
            status: 'reading',
            source: 'auto',
            startedAt: '2026-09-07T00:00:00.000Z',
            finishedAt: null,
            updatedAt: '2026-09-07T00:00:00.000Z',
          },
        }),
      )
      await flushPromises()

      const startedDate = wrapper.get('button[aria-label="Edit the date you started this book"]')
      expect(new Date('2026-09-07T00:00:00.000Z').getDate()).toBe(6)
      expect(startedDate.text()).toContain('Sep 7, 2026')
      expect(startedDate.text()).not.toContain('Sep 6, 2026')
    } finally {
      process.env.TZ = originalTimeZone
    }
  })

  it('narrows the session request when a quick filter is chosen', async () => {
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const wrapper = mountTab()
    await flushPromises()

    mocks.api.mockClear()
    const last30 = wrapper.findAll('button').find((button) => button.text() === 'Last 30 days')
    await last30!.trigger('click')
    await flushPromises()

    const lastCall = mocks.api.mock.calls[mocks.api.mock.calls.length - 1]?.[0] as string
    expect(lastCall).toContain('dateFrom=')
  })

  it('drops the date filter again on all time', async () => {
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const wrapper = mountTab()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Last 90 days')!
      .trigger('click')
    await flushPromises()
    mocks.api.mockClear()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'All time')!
      .trigger('click')
    await flushPromises()

    const lastCall = mocks.api.mock.calls[mocks.api.mock.calls.length - 1]?.[0] as string
    expect(lastCall).not.toContain('dateFrom=')
  })

  it('offers a format filter only when the book has more than one format', async () => {
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const single = mountTab(makeBook({ files: [makeBookFile({ id: 1, format: 'epub', filename: 'a.epub', absolutePath: '/a.epub' })] }))
    await flushPromises()
    expect(single.find('select').exists()).toBe(false)

    const multiple = mountTab(
      makeBook({
        files: [
          makeBookFile({ id: 1, format: 'epub', filename: 'a.epub', absolutePath: '/a.epub' }),
          makeBookFile({ id: 2, format: 'pdf', filename: 'a.pdf', absolutePath: '/a.pdf' }),
        ],
      }),
    )
    await flushPromises()
    expect(multiple.find('select').exists()).toBe(true)
  })

  it('reloads the log and the attempts after a reading state reset', async () => {
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const wrapper = mountTab()
    await flushPromises()

    const resetButton = wrapper.findAll('button').find((button) => button.text() === 'Reset reading state')
    expect(resetButton).toBeDefined()
    await resetButton!.trigger('click')

    const dialog = wrapper.findComponent(ResetReadingStateDialog)
    expect(dialog.props('open')).toBe(true)

    const readStatus = {
      status: 'unread',
      source: 'manual',
      startedAt: null,
      finishedAt: null,
      updatedAt: '2026-07-09T12:00:00.000Z',
    }
    mocks.api.mockReset()
    mocks.api.mockImplementation((input) => {
      const url = String(input)
      if (url.includes('reset-reading-state')) return Promise.resolve(jsonResponse({ readStatus }))
      return routeApi({ sessions: [makeSession()] })(input)
    })

    dialog.vm.$emit('confirm')
    await flushPromises()

    const urls = mocks.api.mock.calls.map((call) => String(call[0]))
    expect(urls[0]).toBe('/api/v1/books/10/reset-reading-state')
    expect(urls.some((url) => url.includes('/api/v1/books/10/sessions?'))).toBe(true)
    expect(urls.some((url) => url.includes('/api/v1/books/10/reading-attempts'))).toBe(true)
    expect(wrapper.emitted('saved')?.[0]).toEqual([expect.objectContaining({ readStatus })])
  })

  describe('KOReader reset hold', () => {
    function holdRows(wrapper: ReturnType<typeof mountTab>) {
      return wrapper.findAll('[data-testid="koreader-reset-hold"]')
    }

    it('explains a held device inside the vitals card', async () => {
      mocks.api.mockImplementation(
        routeApi({
          sessions: [makeSession({ source: 'koreader', endProgress: 26.67 })],
          koreader: () => makeKoreaderProgress({ heldByReset: [HELD_KINDLE] }),
        }),
      )
      const wrapper = mountTab()
      await flushPromises()

      expect(mocks.api).toHaveBeenCalledWith('/api/v1/koreader/books/10/progress')
      const vitals = wrapper.get('section[aria-label]')
      const rows = vitals.findAll('[data-testid="koreader-reset-hold"]')
      expect(rows).toHaveLength(1)
      expect(rows[0]!.text()).toContain('Kindle still has the old position (27%)')
      expect(rows[0]!.text()).toContain("Use this device's position")
    })

    it('shows the notice on an otherwise blank log, where a reset leaves it', async () => {
      mocks.api.mockImplementation(routeApi({ koreader: () => makeKoreaderProgress({ heldByReset: [HELD_KINDLE] }) }))
      const wrapper = mountTab()
      await flushPromises()

      expect(wrapper.text()).toContain('Nothing logged for this book yet')
      expect(holdRows(wrapper)).toHaveLength(1)
    })

    it('shows nothing when no device is held', async () => {
      mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
      const wrapper = mountTab()
      await flushPromises()

      expect(holdRows(wrapper)).toHaveLength(0)
      expect(wrapper.text()).not.toContain('still has the old position')
    })

    it('neither asks for nor shows holds without the KOReader permission', async () => {
      mocks.hasPermission.mockImplementation((permission) => permission !== 'koreader_sync')
      mocks.api.mockImplementation(routeApi({ sessions: [makeSession()], koreader: () => makeKoreaderProgress({ heldByReset: [HELD_KINDLE] }) }))
      const wrapper = mountTab()
      await flushPromises()

      expect(mocks.api.mock.calls.some((call) => String(call[0]).includes('/koreader/'))).toBe(false)
      expect(holdRows(wrapper)).toHaveLength(0)
    })

    it('ignores a hold answered for a different book', async () => {
      mocks.api.mockImplementation(
        routeApi({ sessions: [makeSession()], koreader: () => makeKoreaderProgress({ bookId: 99, heldByReset: [HELD_KINDLE] }) }),
      )
      const wrapper = mountTab()
      await flushPromises()

      expect(holdRows(wrapper)).toHaveLength(0)
    })

    it('checks for a hold again once a reset from this tab completes', async () => {
      let held: (typeof HELD_KINDLE)[] = []
      mocks.api.mockImplementation((input) => {
        const url = String(input)
        if (url.includes('reset-reading-state')) {
          held = [HELD_KINDLE]
          return Promise.resolve(
            jsonResponse({
              readStatus: { status: 'unread', source: 'manual', startedAt: null, finishedAt: null, updatedAt: '2026-10-12T00:00:00.000Z' },
            }),
          )
        }
        return routeApi({ sessions: [makeSession()], koreader: () => makeKoreaderProgress({ heldByReset: held }) })(input)
      })
      const wrapper = mountTab()
      await flushPromises()
      expect(holdRows(wrapper)).toHaveLength(0)

      wrapper.findComponent(ResetReadingStateDialog).vm.$emit('confirm')
      await flushPromises()

      expect(holdRows(wrapper)).toHaveLength(1)
    })

    it('accepts the device position and refreshes everything it moves', async () => {
      let held = [HELD_KINDLE]
      mocks.api.mockImplementation((input) => {
        const url = String(input)
        if (url.endsWith('/reset-hold/release')) {
          held = []
          return Promise.resolve({ ok: true, status: 204, json: async () => ({}) } as Response)
        }
        if (url === '/api/v1/reading-progress?bookId=10')
          return Promise.resolve(jsonResponse({ items: held.length ? [] : [{ fileId: 17, percentage: 26.67 }] }))
        return routeApi({ sessions: [makeSession({ source: 'koreader' })], koreader: () => makeKoreaderProgress({ heldByReset: held }) })(input)
      })
      const wrapper = mountTab()
      await flushPromises()
      mocks.api.mockClear()

      await holdRows(wrapper)[0]!.get('button').trigger('click')
      await flushPromises()

      const releaseCall = mocks.api.mock.calls.find((call) => String(call[0]).endsWith('/reset-hold/release'))
      expect(releaseCall?.[0]).toBe('/api/v1/koreader/books/10/reset-hold/release')
      expect(releaseCall?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ deviceId: 'kindle-1' }) })

      const urls = mocks.api.mock.calls.map((call) => String(call[0]))
      expect(urls).toContain('/api/v1/reading-progress?bookId=10')
      expect(urls.some((url) => url.startsWith('/api/v1/books/10/sessions?'))).toBe(true)
      expect(urls.some((url) => url.includes('/api/v1/books/10/reading-attempts'))).toBe(true)
      expect(wrapper.emitted('refetch')).toHaveLength(1)
      expect(holdRows(wrapper)).toHaveLength(0)
      expect(wrapper.get('section[aria-label]').text()).toContain('27%')
    })

    it('keeps the notice and reports the failure when the release is refused', async () => {
      mocks.api.mockImplementation((input) => {
        if (String(input).endsWith('/reset-hold/release')) return Promise.resolve({ ok: false, status: 404, json: async () => ({}) } as Response)
        return routeApi({ sessions: [makeSession()], koreader: () => makeKoreaderProgress({ heldByReset: [HELD_KINDLE] }) })(input)
      })
      const wrapper = mountTab()
      await flushPromises()

      await holdRows(wrapper)[0]!.get('button').trigger('click')
      await flushPromises()

      expect(holdRows(wrapper)).toHaveLength(1)
      expect(wrapper.get('[role="alert"]').text()).toBe('Could not use this position. Try again.')
      expect(wrapper.emitted('refetch')).toBeUndefined()
    })

    it('rechecks the hold when the kept-alive tab is shown again', async () => {
      let held: (typeof HELD_KINDLE)[] = []
      mocks.api.mockImplementation(routeApi({ sessions: [makeSession()], koreader: () => makeKoreaderProgress({ heldByReset: held }) }))
      const visible = ref(true)
      const Host = defineComponent({
        setup() {
          return () => h(KeepAlive, null, [visible.value ? h(ReadingLogTab, { book: makeBook() }) : h('div')])
        },
      })
      const wrapper = mount(Host, { global: { plugins: [createPinia()], stubs: { RouterLink: RouterLinkStub } } })
      await flushPromises()
      expect(holdRows(wrapper as unknown as ReturnType<typeof mountTab>)).toHaveLength(0)

      held = [HELD_KINDLE]
      visible.value = false
      await nextTick()
      visible.value = true
      await flushPromises()

      expect(holdRows(wrapper as unknown as ReturnType<typeof mountTab>)).toHaveLength(1)
    })
  })

  it('hides the reset action without the metadata-edit permission', async () => {
    mocks.hasPermission.mockReturnValue(false)
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const wrapper = mountTab()
    await flushPromises()

    expect(wrapper.findAll('button').some((button) => button.text() === 'Reset reading state')).toBe(false)
  })
  it('shows a held device and recovery action even when the reading log is empty', async () => {
    mocks.api.mockImplementation(routeApi({ koreaderProgress: makeHeldProgress() }))
    const wrapper = mountTab()
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/koreader/books/10/progress')
    expect(wrapper.get('[role="status"]').text()).toContain('Kindle Paperwhite still has the old position (42%)')
    expect(releaseButtons(wrapper)).toHaveLength(1)
    expect(wrapper.text()).toContain('Nothing logged for this book yet')
  })

  it.each([null, makeHeldProgress({ heldByReset: [] }), { ...makeHeldProgress(), heldByReset: undefined }])(
    'does not show a notice without held devices, including responses from older servers (%j)',
    async (progress) => {
      mocks.api.mockImplementation(routeApi({ koreaderProgress: progress as KoreaderBookSyncInfo | null }))
      const wrapper = mountTab()
      await flushPromises()
      expect(wrapper.find('[role="status"]').exists()).toBe(false)
      expect(releaseButtons(wrapper)).toHaveLength(0)
    },
  )

  it('gates the hold read and release action on KOReader permission rather than metadata permission', async () => {
    mocks.hasPermission.mockImplementation((permission) => permission !== Permission.KoreaderSync)
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()], koreaderProgress: makeHeldProgress() }))
    const wrapper = mountTab()
    await flushPromises()

    expect(mocks.api.mock.calls.some(([input]) => String(input).startsWith('/api/v1/koreader/'))).toBe(false)
    expect(releaseButtons(wrapper)).toHaveLength(0)
    expect(wrapper.findAll('button').some((button) => button.text() === 'Reset reading state')).toBe(true)
  })

  it('releases the selected device, refreshes its hold, and leaves the ledger usable', async () => {
    let progress = makeHeldProgress()
    mocks.api.mockImplementation((input) => {
      if (String(input).endsWith('/reset-hold/release')) {
        progress = makeHeldProgress({ heldByReset: [], canonicalPercentage: 42 })
        return Promise.resolve(jsonResponse(null))
      }
      return routeApi({ sessions: [makeSession()], koreaderProgress: progress })(input)
    })
    const wrapper = mountTab()
    await flushPromises()
    await releaseButtons(wrapper)[0]!.trigger('click')
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledWith(
      '/api/v1/koreader/books/10/reset-hold/release',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ deviceId: 'kindle-device' }) }),
    )
    expect(releaseButtons(wrapper)).toHaveLength(0)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Sessions')
  })

  it('disables only the releasing device and prevents duplicate releases while its request is pending', async () => {
    const progress = makeHeldProgress({
      heldByReset: [makeHeldDevice(), makeHeldDevice({ device: 'Kobo Clara', deviceId: 'kobo-device', percentage: 17 })],
    })
    const pending = deferred<Response>()
    mocks.api.mockImplementation((input) =>
      String(input).endsWith('/reset-hold/release') ? pending.promise : routeApi({ koreaderProgress: progress })(input),
    )
    const wrapper = mountTab()
    await flushPromises()
    await releaseButtons(wrapper)[0]!.trigger('click')

    const releasing = wrapper.get('button:disabled')
    expect(releasing.text()).toBe('Releasing...')
    expect(releaseButtons(wrapper)).toHaveLength(1)
    expect(releaseButtons(wrapper)[0]!.attributes('disabled')).toBeUndefined()
    await releasing.trigger('click')
    expect(mocks.api.mock.calls.filter(([input]) => String(input).endsWith('/reset-hold/release'))).toHaveLength(1)
    pending.resolve({ ok: false, status: 500 } as Response)
    await flushPromises()
    expect(releaseButtons(wrapper)).toHaveLength(2)
  })

  it.each(['http', 'network'] as const)('keeps the notice and offers a retry after a %s release failure', async (failure) => {
    let fail = true
    mocks.api.mockImplementation((input) => {
      if (String(input).endsWith('/reset-hold/release')) {
        if (fail) return failure === 'network' ? Promise.reject(new Error('Offline')) : Promise.resolve({ ok: false, status: 404 } as Response)
        return Promise.resolve(jsonResponse(null))
      }
      return routeApi({ koreaderProgress: makeHeldProgress({ heldByReset: fail ? [makeHeldDevice()] : [] }) })(input)
    })
    const wrapper = mountTab()
    await flushPromises()
    await releaseButtons(wrapper)[0]!.trigger('click')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toBe('Could not use this position. Try again.')
    expect(releaseButtons(wrapper)[0]!.attributes('disabled')).toBeUndefined()
    fail = false
    await releaseButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(releaseButtons(wrapper)).toHaveLength(0)
  })

  it('keeps the recovery notice if the release succeeds but refreshing progress fails', async () => {
    let released = false
    mocks.api.mockImplementation((input) => {
      if (String(input).endsWith('/reset-hold/release')) {
        released = true
        return Promise.resolve(jsonResponse(null))
      }
      if (String(input) === '/api/v1/koreader/books/10/progress' && released) return Promise.reject(new Error('Offline'))
      return routeApi({ koreaderProgress: makeHeldProgress() })(input)
    })
    const wrapper = mountTab()
    await flushPromises()
    await releaseButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Could not use this position. Try again.')
    expect(releaseButtons(wrapper)).toHaveLength(1)
  })

  it('refreshes held devices after resetting reading state from this tab', async () => {
    let reset = false
    mocks.api.mockImplementation((input) => {
      if (String(input).endsWith('/reset-reading-state')) {
        reset = true
        return Promise.resolve(jsonResponse({ readStatus: { status: 'unread' } }))
      }
      return routeApi({ sessions: reset ? [] : [makeSession()], koreaderProgress: reset ? makeHeldProgress() : null })(input)
    })
    const wrapper = mountTab()
    await flushPromises()
    wrapper.findComponent(ResetReadingStateDialog).vm.$emit('confirm')
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toContain('Kindle Paperwhite')
    expect(releaseButtons(wrapper)).toHaveLength(1)
    expect(wrapper.text()).toContain('Nothing logged for this book yet')
  })

  it('refreshes a kept-alive tab after a device syncs while another tab is open', async () => {
    let progress: KoreaderBookSyncInfo | null = null
    mocks.api.mockImplementation((input) => routeApi({ koreaderProgress: progress })(input))
    const visible = ref(true)
    const book = makeBook()
    const host = defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => (visible.value ? h(ReadingLogTab, { book }) : null) }) })
    const wrapper = mount(host, { global: { plugins: [createPinia()], stubs: { RouterLink: RouterLinkStub } } })
    await flushPromises()
    expect(mocks.api.mock.calls.filter(([input]) => String(input) === '/api/v1/koreader/books/10/progress')).toHaveLength(1)
    visible.value = false
    await flushPromises()
    progress = makeHeldProgress()
    visible.value = true
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toContain('Kindle Paperwhite')
    expect(mocks.api.mock.calls.filter(([input]) => String(input) === '/api/v1/koreader/books/10/progress')).toHaveLength(2)
  })

  it('does not show a late hold response for the previous book', async () => {
    const previous = deferred<Response>()
    mocks.api.mockImplementation((input) => (String(input) === '/api/v1/koreader/books/10/progress' ? previous.promise : routeApi()(input)))
    const wrapper = mountTab()
    await flushPromises()
    await wrapper.setProps({ book: makeBook({ id: 20 }) })
    await flushPromises()
    previous.resolve(jsonResponse(makeHeldProgress()))
    await flushPromises()
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/koreader/books/20/progress')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(releaseButtons(wrapper)).toHaveLength(0)
  })

  it('allows KOReader recovery without the metadata-edit permission', async () => {
    mocks.hasPermission.mockImplementation((permission) => permission === Permission.KoreaderSync)
    mocks.api.mockImplementation(routeApi({ koreaderProgress: makeHeldProgress() }))
    const wrapper = mountTab()
    await flushPromises()
    expect(releaseButtons(wrapper)).toHaveLength(1)
  })

  it('updates the notice when KOReader permission is granted or revoked', async () => {
    const allowed = ref(false)
    mocks.hasPermission.mockImplementation((permission) => (permission === Permission.KoreaderSync ? allowed.value : true))
    mocks.api.mockImplementation(routeApi({ koreaderProgress: makeHeldProgress() }))
    const wrapper = mountTab()
    await flushPromises()
    expect(releaseButtons(wrapper)).toHaveLength(0)
    allowed.value = true
    await flushPromises()
    expect(releaseButtons(wrapper)).toHaveLength(1)
    mocks.api.mockClear()
    allowed.value = false
    await flushPromises()
    expect(releaseButtons(wrapper)).toHaveLength(0)
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it('does not attach an old release failure to the next book', async () => {
    const release = deferred<Response>()
    mocks.api.mockImplementation((input) =>
      String(input).endsWith('/reset-hold/release')
        ? release.promise
        : routeApi({ koreaderProgress: makeHeldProgress({ bookId: String(input).includes('/20/') ? 20 : 10 }) })(input),
    )
    const wrapper = mountTab()
    await flushPromises()
    await releaseButtons(wrapper)[0]!.trigger('click')
    await wrapper.setProps({ book: makeBook({ id: 20 }) })
    await flushPromises()
    release.resolve({ ok: false, status: 404 } as Response)
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(releaseButtons(wrapper)[0]!.attributes('disabled')).toBeUndefined()
  })

  it('refreshes held devices after starting a reread with a progress reset', async () => {
    let reset = false
    mocks.api.mockImplementation((input) => {
      if (String(input).endsWith('/start-reread')) {
        reset = true
        return Promise.resolve(jsonResponse({ status: 'reading' }))
      }
      return routeApi({ sessions: [makeSession()], koreaderProgress: reset ? makeHeldProgress() : null })(input)
    })
    const wrapper = mountTab()
    await flushPromises()
    wrapper.findComponent(ReadingLogAttempts).vm.$emit('start-reread', true)
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toContain('Kindle Paperwhite')
    expect(releaseButtons(wrapper)).toHaveLength(1)
  })

  describe('adding and changing sessions', () => {
    const RECORDED = { startedAt: '2026-04-15T10:00:00.000Z', endedAt: '2026-04-15T10:30:00.000Z' }

    async function mountLogged(session: Partial<BookReadingSession> = {}, book: Partial<BookDetail> = {}) {
      mocks.api.mockImplementation(routeApi({ sessions: [makeSession({ ...RECORDED, ...session })] }))
      const wrapper = mountTab(makeBook({ title: 'Dune', pageCount: 400, ...book }))
      await flushPromises()
      mocks.api.mockClear()
      return wrapper
    }

    const edit = (wrapper: ReturnType<typeof mountTab>) => wrapper.get('button[aria-label="Edit session"]').trigger('click')

    const add = (wrapper: ReturnType<typeof mountTab>) =>
      wrapper
        .findAll('button')
        .find((button) => button.text() === 'Add session')!
        .trigger('click')

    /** Answers a change with a refusal, and everything else as before. */
    function refuse(message: string) {
      const before = mocks.api.getMockImplementation()!
      mocks.api.mockImplementation((input, init) =>
        init?.method ? Promise.resolve({ ok: false, status: 400, json: async () => ({ message }) } as Response) : before(input, init),
      )
    }

    const changes = () =>
      mocks.api.mock.calls.filter(([, init]) => init?.method).map(([url, init]) => [init!.method, url, JSON.parse(init!.body as string) as unknown])

    const asked = (part: string) => mocks.api.mock.calls.filter(([url, init]) => !init?.method && String(url).includes(part))

    it('adds a session to this book without asking which one', async () => {
      const wrapper = await mountLogged()
      await add(wrapper)
      expect(dialogTitle()).toBe('Add session')
      expect(hasField('Book')).toBe(false)

      const startedAt = new Date(2026, 3, 1, 21, 15)
      await field('Date').setValue('2026-04-01')
      await field('Started at').setValue('21:15')
      await field('Progress at the end').setValue('30')
      await submitDialog()
      await flushPromises()
      expect(changes()).toEqual([['POST', '/api/v1/books/10/sessions', { startedAt: startedAt.toISOString(), durationMinutes: 30, endProgress: 30 }]])
      expect(dialogOpen()).toBe(false)
    })

    it('offers the formats of the book, once each', async () => {
      const files = [
        makeBookFile({ id: 1, format: 'epub', filename: 'a.epub', absolutePath: '/a.epub' }),
        makeBookFile({ id: 2, format: 'pdf', filename: 'a.pdf', absolutePath: '/a.pdf' }),
      ]
      await add(await mountLogged({}, { files }))
      const options = [...(field('Format').element as unknown as HTMLSelectElement).options].map((option) => option.text)
      expect(options).toEqual(['No specific format', 'EPUB', 'PDF'])
    })

    it('changes a session from its row with the page count of the book', async () => {
      await edit(await mountLogged())
      expect(dialogTitle()).toBe('Edit session')
      expect(field('Minutes').element.value).toBe('30')
      expect(field('Progress at the end').element.value).toBe('42')
      await dialogButton('Page').trigger('click')
      expect(field('Pages in this copy').element.value).toBe('400')

      await field('Page').setValue('200')
      await submitDialog()
      await flushPromises()
      expect(changes()).toEqual([['PATCH', '/api/v1/books/10/sessions/1', { endProgress: 50 }]])
      expect(dialogOpen()).toBe(false)
    })

    it('reads the start in the zone the ledger shows it in', async () => {
      const originalTimeZone = process.env.TZ
      process.env.TZ = 'America/Sao_Paulo'
      try {
        await edit(await mountLogged())
        expect(field('Started at').element.value).toBe('07:00')
        await field('Started at').setValue('08:00')
        await submitDialog()
        expect(changes()).toEqual([['PATCH', '/api/v1/books/10/sessions/1', { startedAt: '2026-04-15T11:00:00.000Z' }]])
      } finally {
        process.env.TZ = originalTimeZone
      }
    })

    it.each(['add', 'edit', 'delete'] as const)('fetches the attempts and the book again after an %s, whose dates may follow', async (kind) => {
      const wrapper = await mountLogged()
      if (kind === 'delete') {
        await wrapper.get('button[aria-label="Delete session"]').trigger('click')
        await wrapper.get('button[aria-label="Confirm delete session"]').trigger('click')
      } else {
        await (kind === 'add' ? add : edit)(wrapper)
        await field('Minutes').setValue('20')
        await submitDialog()
      }
      await flushPromises()
      expect(asked('/sessions?')).toHaveLength(1)
      expect(asked('/reading-attempts')).toHaveLength(1)
      expect(wrapper.emitted('refetch')).toHaveLength(1)
    })

    it.each([
      ['add', 'The session could not be added. Try again.'],
      ['edit', 'The session could not be changed. Try again.'],
    ] as const)('says that an %s failed, keeps what was typed, and fetches nothing', async (kind, message) => {
      const wrapper = await mountLogged()
      refuse('startedAt cannot be in the future')
      await (kind === 'add' ? add : edit)(wrapper)
      await field('Minutes').setValue('20')
      await submitDialog()
      await flushPromises()
      expect(dialogError()).toBe(message)
      expect(field('Minutes').element.value).toBe('20')
      expect(wrapper.emitted('refetch')).toBeUndefined()
      expect(asked('/')).toHaveLength(0)

      await dialogButton('Cancel').trigger('click')
      await (kind === 'add' ? add : edit)(wrapper)
      expect(dialogError()).toBeNull()
    })

    it.each([
      ['kobo', null, 'Kobo'],
      ['ios', null, 'iOS app'],
      ['koreader', null, 'KOReader'],
      ['koreader', { deviceId: 'a', model: null, name: 'Bedside reader' }, 'Bedside reader'],
    ] as const)('names the device of a session from %s (%j), which may send it again', async (source, device, name) => {
      await edit(await mountLogged({ source, device }))
      expect(noteOf('Progress at the end')).toBe(`Came from ${name}. This change stays, even when the device syncs again.`)
    })

    it.each(['web', 'manual', null] as const)('names no device for a session from %s', async (source) => {
      await edit(await mountLogged({ source }))
      expect(dialogText()).not.toContain('Came from')
    })

    it('has no pages for a session that was listened to', async () => {
      await edit(await mountLogged({ sessionType: 'listen', format: 'm4b' }))
      expect(hasDialogButton('Page')).toBe(false)
    })
  })

  it('leads to this book on the Timeline once it has sessions', async () => {
    mocks.api.mockImplementation(routeApi({ sessions: [makeSession()] }))
    const wrapper = mountTab()
    await flushPromises()
    const link = wrapper.findAllComponents(RouterLinkStub).find((candidate) => candidate.text() === 'Timeline')
    expect(link?.props('to')).toEqual({ name: 'reading-timeline', query: { book: '10' } })

    mocks.api.mockImplementation(routeApi())
    const blank = mountTab()
    await flushPromises()
    expect(blank.findAllComponents(RouterLinkStub).some((candidate) => candidate.text() === 'Timeline')).toBe(false)
  })

  describe('merging attempts', () => {
    const reads = [makeAttempt({ id: 5, startedOn: '2026-09-01' }), makeAttempt({ id: 6, startedOn: '2026-09-21' })]

    async function mergeWith(status: number) {
      mocks.api.mockImplementation((input) =>
        String(input).endsWith('/merge')
          ? Promise.resolve(new Response(null, { status }))
          : routeApi({ sessions: [makeSession()], attempts: reads })(input),
      )
      const wrapper = mountTab()
      await flushPromises()
      mocks.api.mockClear()
      wrapper.findComponent(ReadingLogAttempts).vm.$emit('merge', 6, 5)
      await flushPromises()
      return { wrapper, urls: mocks.api.mock.calls.map(([input]) => String(input)) }
    }

    it('fetches the attempts, the sessions and the book again', async () => {
      const { wrapper, urls } = await mergeWith(204)

      expect(urls[0]).toBe('/api/v1/books/10/reading-attempts/6/merge')
      expect(urls.some((url) => url.includes('/reading-attempts?'))).toBe(true)
      expect(urls.some((url) => url.includes('/sessions?'))).toBe(true)
      expect(wrapper.emitted('refetch')).toHaveLength(1)
      expect(mocks.toastError).not.toHaveBeenCalled()
    })

    it('says that it was refused, and fetches it all again since the page was out of date', async () => {
      const { wrapper, urls } = await mergeWith(409)

      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('The attempts could not be merged. Check the list and try again.')
      expect(urls.some((url) => url.includes('/reading-attempts?'))).toBe(true)
      expect(urls.some((url) => url.includes('/sessions?'))).toBe(true)
      expect(wrapper.emitted('refetch')).toHaveLength(1)
    })
  })

  describe('CAWPILE on a read', () => {
    const scored = { variant: 'fiction' as const, scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }
    const request = { variant: scored.variant, scores: scored.scores }

    function routeWrite(answer: () => Promise<Response>) {
      const reads = [makeAttempt({ id: 5, outcome: 'completed', endedOn: '2026-09-20' })]
      mocks.api.mockImplementation((input) =>
        String(input) === '/api/v1/reading-history/5/cawpile' ? answer() : routeApi({ sessions: [makeSession()], attempts: reads })(input),
      )
    }

    function readsCard(wrapper: ReturnType<typeof mountTab>) {
      return wrapper.findComponent(ReadingLogAttempts)
    }

    it('shows the saved stars and scores on the read and fetches the book again when its rating changed', async () => {
      routeWrite(() => Promise.resolve(jsonResponse({ rating: 4, bookRatingChanged: true, cawpile: scored })))
      const wrapper = mountTab()
      await flushPromises()

      await expect(readsCard(wrapper).props('persistCawpile')!(5, request)).resolves.toBe(true)
      await flushPromises()

      const attempts = readsCard(wrapper).props('attempts')
      expect(attempts.find((read) => read.id === 5)).toMatchObject({ rating: 4, cawpile: scored })
      expect(wrapper.emitted('refetch')).toHaveLength(1)
    })

    it('leaves the book alone when the read is not its latest finish', async () => {
      routeWrite(() => Promise.resolve(jsonResponse({ rating: 4, bookRatingChanged: false, cawpile: scored })))
      const wrapper = mountTab()
      await flushPromises()

      await expect(readsCard(wrapper).props('persistCawpile')!(5, request)).resolves.toBe(true)

      expect(wrapper.emitted('refetch')).toBeUndefined()
    })

    it('marks the read busy for its stars and chip until the save answers', async () => {
      const answer = deferred<Response>()
      routeWrite(() => answer.promise)
      const wrapper = mountTab()
      await flushPromises()

      const saving = readsCard(wrapper).props('persistCawpile')!(5, request)
      await nextTick()
      expect(readsCard(wrapper).props('ratingBusyIds')?.has(5)).toBe(true)

      answer.resolve(jsonResponse({ rating: 4, bookRatingChanged: false, cawpile: scored }))
      await saving
      await flushPromises()
      expect(readsCard(wrapper).props('ratingBusyIds')?.has(5)).toBe(false)
    })

    it('reports a failed save without fetching the book', async () => {
      routeWrite(() => Promise.resolve({ ok: false, status: 500, json: async () => ({}) } as Response))
      const wrapper = mountTab()
      await flushPromises()

      await expect(readsCard(wrapper).props('persistCawpile')!(5, null)).resolves.toBe(false)

      expect(wrapper.emitted('refetch')).toBeUndefined()
    })
  })
})
