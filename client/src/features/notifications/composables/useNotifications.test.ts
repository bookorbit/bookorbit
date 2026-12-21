import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { NotificationItem } from '@bookorbit/types'
import { NotificationType } from '@bookorbit/types'

const mockApi = vi.fn<(...args: unknown[]) => unknown>()
const mockGetAccessToken = vi.fn<(...args: unknown[]) => unknown>().mockReturnValue('token')
vi.mock('@/lib/api', () => ({
  api: (...args: unknown[]) => mockApi(...args),
  getValidToken: () => Promise.resolve(mockGetAccessToken()),
  refreshAccessToken: () => Promise.resolve(mockGetAccessToken()),
}))

const mockIo = vi.fn<(...args: unknown[]) => unknown>()
vi.mock('socket.io-client', () => ({
  io: (...args: unknown[]) => mockIo(...args),
}))

const mockShowAchievementToast = vi.fn<(...args: unknown[]) => unknown>()
vi.mock('@/features/achievements/utils/achievementToast', () => ({
  showAchievementToast: (...args: unknown[]) => mockShowAchievementToast(...args),
}))

function mockOk(data?: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(data) })
}

function mockFail() {
  return Promise.resolve({ ok: false, json: () => Promise.resolve({}) })
}

function makeNotification(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: 1,
    type: NotificationType.ScanCompleted,
    title: 'Scan done',
    message: null,
    actionUrl: null,
    meta: null,
    read: false,
    count: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeMockSocket() {
  return {
    on: vi.fn<(...args: unknown[]) => unknown>(),
    off: vi.fn<(...args: unknown[]) => unknown>(),
    disconnect: vi.fn<(...args: unknown[]) => unknown>(),
    emit: vi.fn<(...args: unknown[]) => unknown>(),
    connected: false,
  }
}

describe('useNotifications', () => {
  let mockSocket: ReturnType<typeof makeMockSocket>

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mockSocket = makeMockSocket()
    mockIo.mockReturnValue(mockSocket)
  })

  async function loadModule() {
    const mod = await import('./useNotifications')
    return mod.useNotifications
  }

  describe('isAchievementRarity (via resolveAchievementToastPayload behavior)', () => {
    it('returns correct rarity for valid rarities', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, notifications, markAllAsRead } = useNotifications()

      const achievementItem = makeNotification({
        id: 10,
        type: NotificationType.AchievementUnlocked,
        message: 'Epic Achiever',
        meta: { rarity: 'epic', achievementName: 'Some Name' },
      })

      mockApi.mockReturnValueOnce(mockOk({ items: [achievementItem], total: 1 }))
      await fetchNotifications(true)
      expect(notifications.value[0]?.id).toBe(10)

      mockApi.mockReturnValueOnce(mockOk())
      await markAllAsRead()
    })

    it('shows achievement toast with correct rarity for valid rarities', async () => {
      const useNotifications = await loadModule()
      const { subscribe } = useNotifications()
      subscribe()

      const notificationNewHandler = mockSocket.on.mock.calls.find(([event]: unknown[]) => event === 'notification:new')?.[1] as
        ((item: NotificationItem) => void) | undefined

      expect(notificationNewHandler).toBeDefined()

      for (const rarity of ['common', 'rare', 'epic', 'legendary'] as const) {
        mockShowAchievementToast.mockClear()
        notificationNewHandler!(
          makeNotification({
            id: 100,
            type: NotificationType.AchievementUnlocked,
            message: 'Badge Name',
            meta: { rarity, achievementName: 'Fallback' },
          }),
        )
        expect(mockShowAchievementToast).toHaveBeenCalledWith('Badge Name', rarity)
      }
    })

    it('defaults to common rarity for invalid rarity values', async () => {
      const useNotifications = await loadModule()
      const { subscribe } = useNotifications()
      subscribe()

      const notificationNewHandler = mockSocket.on.mock.calls.find(([event]: unknown[]) => event === 'notification:new')?.[1] as (
        item: NotificationItem,
      ) => void

      mockShowAchievementToast.mockClear()
      notificationNewHandler(
        makeNotification({
          id: 101,
          type: NotificationType.AchievementUnlocked,
          message: 'Badge',
          meta: { rarity: 'unknown', achievementName: 'Fallback' },
        }),
      )
      expect(mockShowAchievementToast).toHaveBeenCalledWith('Badge', 'common')
    })

    it('returns false for non-string and null rarity values', async () => {
      const useNotifications = await loadModule()
      const { subscribe } = useNotifications()
      subscribe()

      const notificationNewHandler = mockSocket.on.mock.calls.find(([event]: unknown[]) => event === 'notification:new')?.[1] as (
        item: NotificationItem,
      ) => void

      for (const invalidRarity of [42, null]) {
        mockShowAchievementToast.mockClear()
        notificationNewHandler(
          makeNotification({
            id: 102,
            type: NotificationType.AchievementUnlocked,
            message: 'Badge',
            meta: { rarity: invalidRarity, achievementName: 'Fallback' },
          }),
        )
        expect(mockShowAchievementToast).toHaveBeenCalledWith('Badge', 'common')
      }
    })
  })

  describe('resolveAchievementToastPayload', () => {
    async function getNotificationNewHandler() {
      const useNotifications = await loadModule()
      const { subscribe } = useNotifications()
      subscribe()
      return mockSocket.on.mock.calls.find(([event]: unknown[]) => event === 'notification:new')?.[1] as (item: NotificationItem) => void
    }

    it('uses message as name when present', async () => {
      const handler = await getNotificationNewHandler()
      handler(
        makeNotification({
          type: NotificationType.AchievementUnlocked,
          message: 'From message',
          meta: { rarity: 'rare', achievementName: 'From meta' },
        }),
      )
      expect(mockShowAchievementToast).toHaveBeenCalledWith('From message', 'rare')
    })

    it('falls back to meta achievementName when message is empty', async () => {
      const handler = await getNotificationNewHandler()
      handler(
        makeNotification({
          type: NotificationType.AchievementUnlocked,
          message: '',
          meta: { rarity: 'legendary', achievementName: 'From meta' },
        }),
      )
      expect(mockShowAchievementToast).toHaveBeenCalledWith('From meta', 'legendary')
    })

    it('falls back to "New achievement" when both message and meta name are empty', async () => {
      const handler = await getNotificationNewHandler()
      handler(
        makeNotification({
          type: NotificationType.AchievementUnlocked,
          message: '',
          meta: { rarity: 'common', achievementName: '' },
        }),
      )
      expect(mockShowAchievementToast).toHaveBeenCalledWith('New achievement', 'common')
    })

    it('uses whitespace-trimmed message (empty after trim uses meta)', async () => {
      const handler = await getNotificationNewHandler()
      handler(
        makeNotification({
          type: NotificationType.AchievementUnlocked,
          message: '   ',
          meta: { rarity: 'epic', achievementName: 'Meta name' },
        }),
      )
      expect(mockShowAchievementToast).toHaveBeenCalledWith('Meta name', 'epic')
    })
  })

  describe('fetchNotifications (load)', () => {
    it('calls api with correct URL for first page', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications } = useNotifications()
      mockApi.mockReturnValueOnce(mockOk({ items: [], total: 0 }))
      await fetchNotifications(true)
      expect(mockApi).toHaveBeenCalledWith('/api/v1/notifications?limit=20&offset=0')
    })

    it('populates notifications and total on success', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, notifications, total } = useNotifications()
      const item = makeNotification({ id: 5 })
      mockApi.mockReturnValueOnce(mockOk({ items: [item], total: 42 }))
      await fetchNotifications(true)
      expect(notifications.value).toHaveLength(1)
      expect(notifications.value[0]?.id).toBe(5)
      expect(total.value).toBe(42)
    })

    it('replaces notifications on reset=true', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, notifications } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 1 })], total: 2 }))
      await fetchNotifications(true)
      expect(notifications.value).toHaveLength(1)

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 2 })], total: 1 }))
      await fetchNotifications(true)
      expect(notifications.value).toHaveLength(1)
      expect(notifications.value[0]?.id).toBe(2)
    })

    it('appends notifications on reset=false', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, notifications } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 1 })], total: 2 }))
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 2 })], total: 2 }))
      await fetchNotifications(false)

      expect(notifications.value).toHaveLength(2)
      expect(notifications.value[0]?.id).toBe(1)
      expect(notifications.value[1]?.id).toBe(2)
    })

    it('swallows error gracefully when api returns non-ok', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, notifications } = useNotifications()
      mockApi.mockReturnValueOnce(mockFail())
      await expect(fetchNotifications(true)).resolves.toBeUndefined()
      expect(notifications.value).toEqual([])
    })

    it('toggles loading true then false', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, loading } = useNotifications()

      let resolveApi!: (v: unknown) => void
      mockApi.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveApi = resolve
        }),
      )

      const loadPromise = fetchNotifications(true)
      expect(loading.value).toBe(true)

      resolveApi({ ok: true, json: () => Promise.resolve({ items: [], total: 0 }) })
      await loadPromise
      expect(loading.value).toBe(false)
    })
  })

  describe('markAsRead', () => {
    it('calls PATCH with correct URL', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, markAsRead } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 7, read: false })], total: 1 }))
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockOk())
      await markAsRead(7)

      expect(mockApi).toHaveBeenCalledWith('/api/v1/notifications/7/read', { method: 'PATCH' })
    })

    it('optimistically sets notification.read to true', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, markAsRead, notifications } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 7, read: false })], total: 1 }))
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockOk())
      await markAsRead(7)

      expect(notifications.value.find((n) => n.id === 7)?.read).toBe(true)
    })

    it('reverts read to false when api fails', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, markAsRead, notifications } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 7, read: false })], total: 1 }))
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockFail())
      await markAsRead(7)

      expect(notifications.value.find((n) => n.id === 7)?.read).toBe(false)
    })
  })

  describe('markAllAsRead', () => {
    it('calls PATCH on read-all endpoint', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, markAllAsRead } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [], total: 0 }))
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockOk())
      await markAllAsRead()

      expect(mockApi).toHaveBeenCalledWith('/api/v1/notifications/read-all', { method: 'PATCH' })
    })

    it('sets all notifications.read to true and unreadCount to 0', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, markAllAsRead, notifications, unreadCount } = useNotifications()

      mockApi.mockReturnValueOnce(
        mockOk({
          items: [makeNotification({ id: 1, read: false }), makeNotification({ id: 2, read: false })],
          total: 2,
        }),
      )
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockOk())
      await markAllAsRead()

      expect(notifications.value.every((n) => n.read)).toBe(true)
      expect(unreadCount.value).toBe(0)
    })

    it('keeps notifications visible when all-read socket event arrives', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, notifications, subscribe, total, unreadCount } = useNotifications()

      mockApi.mockReturnValueOnce(
        mockOk({
          items: [makeNotification({ id: 1, read: false }), makeNotification({ id: 2, read: false })],
          total: 2,
        }),
      )
      await fetchNotifications(true)
      unreadCount.value = 2

      subscribe()
      const allReadHandler = mockSocket.on.mock.calls.find(([event]: unknown[]) => event === 'notification:all-read')?.[1] as (() => void) | undefined

      expect(allReadHandler).toBeDefined()
      allReadHandler!()

      expect(notifications.value).toHaveLength(2)
      expect(notifications.value.every((n) => n.read)).toBe(true)
      expect(total.value).toBe(2)
      expect(unreadCount.value).toBe(0)
    })
  })

  describe('dismiss', () => {
    it('calls DELETE with correct URL', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, dismiss } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 3 })], total: 1 }))
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockOk())
      await dismiss(3)

      expect(mockApi).toHaveBeenCalledWith('/api/v1/notifications/3', { method: 'DELETE' })
    })

    it('removes notification from list and decrements total', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, dismiss, notifications, total } = useNotifications()

      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 3 }), makeNotification({ id: 4 })], total: 2 }))
      await fetchNotifications(true)

      mockApi.mockReturnValueOnce(mockOk())
      await dismiss(3)

      expect(notifications.value.find((n) => n.id === 3)).toBeUndefined()
      expect(total.value).toBe(1)
    })
  })

  describe('clearing', () => {
    const older = '2026-01-01T00:00:00.000Z'
    const newer = '2026-01-02T00:00:00.000Z'

    async function loaded(items: NotificationItem[]) {
      const useNotifications = await loadModule()
      const notificationsApi = useNotifications()
      mockApi.mockReturnValueOnce(mockOk({ items, total: items.length }))
      await notificationsApi.fetchNotifications(true)
      mockApi.mockClear()
      return notificationsApi
    }

    beforeEach(() => {
      vi.useFakeTimers()
      mockApi.mockReset()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('hides everything at once but sends nothing while it can still be undone', async () => {
      const { requestClear, others, needsYou, visibleUnreadCount } = await loaded([
        makeNotification({ id: 1 }),
        makeNotification({ id: 2, type: NotificationType.ScanFailed }),
      ])

      await requestClear('all')

      expect(others.value).toEqual([])
      expect(needsYou.value).toEqual([])
      expect(visibleUnreadCount.value).toBe(0)
      expect(mockApi).not.toHaveBeenCalled()
    })

    it('brings everything back on undo', async () => {
      const { requestClear, undoClear, others } = await loaded([makeNotification({ id: 1 })])

      await requestClear('all')
      undoClear()
      await vi.advanceTimersByTimeAsync(60_000)

      expect(others.value).toHaveLength(1)
      expect(mockApi).not.toHaveBeenCalled()
    })

    it('sends the clear after the undo window, bounded to what was on screen', async () => {
      const { requestClear, notifications } = await loaded([
        makeNotification({ id: 1, updatedAt: newer }),
        makeNotification({ id: 2, updatedAt: older }),
      ])
      mockApi
        .mockReturnValueOnce(mockOk())
        .mockReturnValueOnce(mockOk({ items: [], total: 0 }))
        .mockReturnValueOnce(mockOk({ count: 0 }))

      await requestClear('all')
      await vi.advanceTimersByTimeAsync(8000)

      expect(mockApi).toHaveBeenNthCalledWith(1, `/api/v1/notifications?updatedThrough=${encodeURIComponent(newer)}`, {
        method: 'DELETE',
        keepalive: true,
      })
      expect(notifications.value).toEqual([])
    })

    it('keeps a notification that arrives during the undo window', async () => {
      const { requestClear, others, subscribe } = await loaded([makeNotification({ id: 1, updatedAt: older })])
      subscribe()
      const onNew = mockSocket.on.mock.calls.find(([event]: unknown[]) => event === 'notification:new')?.[1] as (item: NotificationItem) => void

      await requestClear('all')
      onNew(makeNotification({ id: 9, updatedAt: newer }))

      expect(others.value.map((n) => n.id)).toEqual([9])
    })

    it('clears only read ones, and sends that before marking anything else read', async () => {
      const { requestClear, markAsRead, others } = await loaded([makeNotification({ id: 1, read: true }), makeNotification({ id: 2 })])
      mockApi
        .mockReturnValueOnce(mockOk())
        .mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 2 })], total: 1 }))
        .mockReturnValueOnce(mockOk({ count: 1 }))
        .mockReturnValueOnce(mockOk())

      await requestClear('read')
      expect(others.value.map((n) => n.id)).toEqual([2])
      await markAsRead(2)

      expect(mockApi.mock.calls[0]?.[0]).toBe(`/api/v1/notifications?updatedThrough=${encodeURIComponent(older)}&readOnly=true`)
      expect(mockApi).toHaveBeenLastCalledWith('/api/v1/notifications/2/read', { method: 'PATCH' })
    })

    it('shows the items again when the server refuses', async () => {
      const { requestClear, others } = await loaded([makeNotification({ id: 1 })])
      mockApi.mockReturnValueOnce(mockFail())

      await requestClear('all')
      await vi.advanceTimersByTimeAsync(8000)

      expect(others.value).toHaveLength(1)
    })
  })

  describe('needs you', () => {
    async function open(page: NotificationItem[], unreadProblems: NotificationItem[]) {
      const useNotifications = await loadModule()
      const notificationsApi = useNotifications()
      mockApi.mockReset()
      mockApi
        .mockReturnValueOnce(mockOk({ items: page, total: 50 }))
        .mockReturnValueOnce(mockOk({ items: unreadProblems, total: unreadProblems.length }))
      await notificationsApi.fetchNotifications(true)
      await notificationsApi.fetchAttention()
      return notificationsApi
    }

    const problem = (id: number, updatedAt: string, overrides: Partial<NotificationItem> = {}) =>
      makeNotification({ id, type: NotificationType.ScanFailed, updatedAt, ...overrides })

    it('takes unread warnings and errors, including ones older than the loaded page', async () => {
      const loadedProblem = problem(3, '2026-01-03T00:00:00.000Z')
      const { needsYou, others } = await open(
        [loadedProblem, makeNotification({ id: 2 }), problem(1, '2026-01-01T00:00:00.000Z', { read: true })],
        [loadedProblem, problem(40, '2025-12-01T00:00:00.000Z')],
      )

      expect(mockApi).toHaveBeenLastCalledWith('/api/v1/notifications?needsAttention=true&limit=100')
      expect(needsYou.value.map((n) => n.id)).toEqual([3, 40])
      expect(others.value.map((n) => n.id)).toEqual([2, 1])
    })

    it('moves an item down once it is read', async () => {
      const item = problem(3, '2026-01-03T00:00:00.000Z')
      const { needsYou, others, markAsRead } = await open([item], [{ ...item }])
      mockApi.mockReturnValueOnce(mockOk())

      await markAsRead(3)

      expect(needsYou.value).toEqual([])
      expect(others.value.map((n) => n.id)).toEqual([3])
    })

    it('dismisses one that is older than the loaded page', async () => {
      const { needsYou, dismiss } = await open([], [problem(40, '2025-12-01T00:00:00.000Z')])
      mockApi.mockReturnValueOnce(mockOk())

      await dismiss(40)

      expect(mockApi).toHaveBeenLastCalledWith('/api/v1/notifications/40', { method: 'DELETE' })
      expect(needsYou.value).toEqual([])
    })
  })

  describe('load failure', () => {
    it('is reported, and forgotten once a load works', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, loadFailed } = useNotifications()
      mockApi.mockReset()

      mockApi.mockReturnValueOnce(Promise.reject(new Error('offline')))
      await fetchNotifications(true)
      expect(loadFailed.value).toBe(true)

      mockApi.mockReturnValueOnce(mockOk({ items: [], total: 0 }))
      await fetchNotifications(true)
      expect(loadFailed.value).toBe(false)
    })
  })

  describe('subscribe / disconnect', () => {
    it('subscribe calls io to create a socket', async () => {
      const useNotifications = await loadModule()
      const { subscribe } = useNotifications()
      subscribe()
      expect(mockIo).toHaveBeenCalledWith('/notifications', expect.objectContaining({ transports: ['websocket'] }))
    })

    it('disconnect calls socket.disconnect and clears socket', async () => {
      const useNotifications = await loadModule()
      const { subscribe, disconnect } = useNotifications()
      // The socket helper decorates `disconnect` on the instance; the original still has to run.
      const socketDisconnect = mockSocket.disconnect
      subscribe()
      disconnect()
      expect(socketDisconnect).toHaveBeenCalled()
    })

    it('subscribe is idempotent (socket created only once)', async () => {
      const useNotifications = await loadModule()
      const { subscribe } = useNotifications()
      subscribe()
      subscribe()
      expect(mockIo).toHaveBeenCalledTimes(1)
    })
  })

  describe('hasMore (computed)', () => {
    it('is true when notifications.length < total', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, hasMore } = useNotifications()
      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification()], total: 5 }))
      await fetchNotifications(true)
      expect(hasMore.value).toBe(true)
    })

    it('is false when all notifications are loaded', async () => {
      const useNotifications = await loadModule()
      const { fetchNotifications, hasMore } = useNotifications()
      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification()], total: 1 }))
      await fetchNotifications(true)
      expect(hasMore.value).toBe(false)
    })
  })
  describe('collapsed occurrences', () => {
    function handlersFor(mockSocket: { on: { mock: { calls: unknown[][] } } }) {
      const find = (event: string) => mockSocket.on.mock.calls.find(([name]: unknown[]) => name === event)?.[1] as (payload: never) => void
      return { onNew: find('notification:new'), onUpdated: find('notification:updated'), onRefresh: find('notification:refresh') }
    }

    it('replaces the row in place without moving the unread badge or the page total', async () => {
      const useNotifications = await loadModule()
      const { subscribe, notifications, unreadCount, total } = useNotifications()
      subscribe()

      const { onNew, onUpdated } = handlersFor(mockSocket)
      expect(onUpdated).toBeDefined()

      onNew(makeNotification({ id: 7, title: 'Library scan completed' }) as never)
      const unreadAfterNew = unreadCount.value
      const totalAfterNew = total.value

      onUpdated(makeNotification({ id: 7, title: 'Library scan completed', count: 12 }) as never)

      expect(notifications.value.filter((n) => n.id === 7)).toHaveLength(1)
      expect(notifications.value[0]!.count).toBe(12)
      expect(unreadCount.value).toBe(unreadAfterNew)
      expect(total.value).toBe(totalAfterNew)
    })

    it('surfaces the collapsed row to the top of the feed', async () => {
      const useNotifications = await loadModule()
      const { subscribe, notifications } = useNotifications()
      subscribe()

      const { onNew, onUpdated } = handlersFor(mockSocket)
      onNew(makeNotification({ id: 1 }) as never)
      onNew(makeNotification({ id: 2 }) as never)
      expect(notifications.value[0]!.id).toBe(2)

      onUpdated(makeNotification({ id: 1, count: 3 }) as never)

      expect(notifications.value[0]!.id).toBe(1)
      expect(notifications.value).toHaveLength(2)
    })

    it('surfaces an updated row that was outside the loaded page', async () => {
      const useNotifications = await loadModule()
      const { subscribe, notifications } = useNotifications()
      subscribe()

      const { onUpdated } = handlersFor(mockSocket)
      onUpdated(makeNotification({ id: 999, count: 5 }) as never)

      expect(notifications.value[0]!.id).toBe(999)
      expect(notifications.value[0]!.count).toBe(5)
    })

    it('advances the pagination offset when an unloaded row moves into the page', async () => {
      const useNotifications = await loadModule()
      const { subscribe, fetchNotifications } = useNotifications()
      mockApi.mockReturnValueOnce(
        mockOk({
          items: Array.from({ length: 20 }, (_, index) => makeNotification({ id: index + 1 })),
          total: 30,
        }),
      )
      await fetchNotifications(true)
      subscribe()

      handlersFor(mockSocket).onUpdated(makeNotification({ id: 25, count: 2 }) as never)
      mockApi.mockReturnValueOnce(mockOk({ items: [], total: 30 }))
      await fetchNotifications()

      expect(mockApi).toHaveBeenLastCalledWith('/api/v1/notifications?limit=20&offset=21')
    })

    it('refreshes the page and unread count after retention cleanup', async () => {
      const useNotifications = await loadModule()
      const { subscribe, notifications, unreadCount } = useNotifications()
      subscribe()
      mockApi.mockReturnValueOnce(mockOk({ items: [makeNotification({ id: 4 })], total: 1 })).mockReturnValueOnce(mockOk({ count: 1 }))

      const onRefresh = handlersFor(mockSocket).onRefresh
      onRefresh(undefined as never)

      await vi.waitFor(() => {
        expect(notifications.value[0]?.id).toBe(4)
        expect(unreadCount.value).toBe(1)
      })
    })
  })
})
