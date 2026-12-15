import { computed, ref } from 'vue'
import { Socket } from 'socket.io-client'
import { toast } from 'vue-sonner'
import { i18n } from '@/i18n'
import { formatRelativeTime as formatLocaleRelativeTime } from '@/i18n/formatters'
import { api } from '@/lib/api'
import { createAuthenticatedSocket } from '@/lib/socket'
import type { AchievementRarity, NotificationItem, NotificationPage } from '@bookorbit/types'
import { NOTIFICATION_TYPE_META, NotificationType, isProblemSeverity } from '@bookorbit/types'
import { showAchievementToast } from '@/features/achievements/utils/achievementToast'

const PAGE_SIZE = 20
const ATTENTION_LIMIT = 100
export const CLEAR_UNDO_MS = 8000
const ACHIEVEMENT_RARITIES: readonly AchievementRarity[] = ['common', 'rare', 'epic', 'legendary']

const notifications = ref<NotificationItem[]>([])
const unreadCount = ref(0)
const total = ref(0)
const loading = ref(false)
const socketConnected = ref(true)
let socket: Socket | null = null
let fetchPromise: Promise<void> | null = null
let loaded = false
let offset = 0

export type ClearScope = 'all' | 'read'

/** A clear that is hidden on screen but not sent yet, so it can still be undone. */
interface PendingClear {
  scope: ClearScope
  /** The newest moment the reader had seen; anything later survives. */
  through: string
  committing: boolean
}

/** Unread warnings and errors from anywhere in the history, not only the loaded pages. */
const attention = ref<NotificationItem[]>([])
const loadFailed = ref(false)
const pendingClear = ref<PendingClear | null>(null)
let attentionRequested = false
let clearTimer: ReturnType<typeof setTimeout> | null = null
let commitPromise: Promise<void> | null = null

export function needsAttention(item: NotificationItem): boolean {
  if (item.read) return false
  const meta = NOTIFICATION_TYPE_META[item.type]
  return meta ? isProblemSeverity(meta.severity) : false
}

function isBeingCleared(item: NotificationItem): boolean {
  const pending = pendingClear.value
  if (!pending) return false
  if (pending.scope === 'read' && !item.read) return false
  return Date.parse(item.updatedAt) <= Date.parse(pending.through)
}

const visibleNotifications = computed(() => notifications.value.filter((item) => !isBeingCleared(item)))

const needsYou = computed(() => {
  const loadedIds = new Set(notifications.value.map((item) => item.id))
  return [...notifications.value, ...attention.value.filter((item) => !loadedIds.has(item.id))]
    .filter((item) => needsAttention(item) && !isBeingCleared(item))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id - a.id)
})

const others = computed(() => {
  const claimed = new Set(needsYou.value.map((item) => item.id))
  return visibleNotifications.value.filter((item) => !claimed.has(item.id))
})

const visibleUnreadCount = computed(() =>
  pendingClear.value?.scope === 'all' ? visibleNotifications.value.filter((item) => !item.read).length : unreadCount.value,
)

function knownItems(): NotificationItem[] {
  return [...notifications.value, ...attention.value]
}

function findItem(id: number): NotificationItem | undefined {
  return knownItems().find((item) => item.id === id)
}

function setRead(id: number, read: boolean) {
  for (const item of knownItems()) {
    if (item.id === id) item.read = read
  }
}

const hasMore = computed(() => notifications.value.length < total.value)

function isAchievementRarity(value: unknown): value is AchievementRarity {
  return typeof value === 'string' && ACHIEVEMENT_RARITIES.includes(value as AchievementRarity)
}

function resolveAchievementToastPayload(item: NotificationItem): { name: string; rarity: AchievementRarity } {
  const meta = item.meta
  const metaRarity = meta?.['rarity']
  const metaName = meta?.['achievementName']

  const rarity = isAchievementRarity(metaRarity) ? metaRarity : 'common'
  const messageName = item.message?.trim() ?? ''
  const fallbackName = typeof metaName === 'string' ? metaName.trim() : ''

  return {
    name: messageName || fallbackName || 'New achievement',
    rarity,
  }
}

function requestNotifications(reset: boolean, markLoading: boolean): Promise<void> {
  if (fetchPromise) {
    return reset ? fetchPromise.then(() => requestNotifications(true, markLoading)) : fetchPromise
  }
  if (markLoading) loading.value = true
  if (reset) offset = 0

  fetchPromise = api(`/api/v1/notifications?limit=${PAGE_SIZE}&offset=${offset}`)
    .then(async (res) => {
      if (res.ok) {
        const data: NotificationPage = await res.json()
        if (reset) {
          notifications.value = data.items
        } else {
          notifications.value = [...notifications.value, ...data.items]
        }
        total.value = data.total
        offset = notifications.value.length
        loaded = true
      }
      loadFailed.value = !res.ok
    })
    .catch(() => {
      loadFailed.value = true
    })
    .finally(() => {
      if (markLoading) loading.value = false
      fetchPromise = null
    })
  return fetchPromise
}

function requestAttention(): Promise<void> {
  attentionRequested = true
  return api(`/api/v1/notifications?needsAttention=true&limit=${ATTENTION_LIMIT}`)
    .then(async (res) => {
      if (res.ok) {
        const data: NotificationPage = await res.json()
        attention.value = data.items
      }
    })
    .catch(() => {})
}

function stopClearTimer() {
  if (clearTimer) clearTimeout(clearTimer)
  clearTimer = null
  window.removeEventListener('pagehide', handlePageHide)
}

function discardPendingClear() {
  stopClearTimer()
  pendingClear.value = null
}

function commitClear(): Promise<void> {
  if (commitPromise) return commitPromise
  const pending = pendingClear.value
  if (!pending) return Promise.resolve()
  stopClearTimer()
  pendingClear.value = { ...pending, committing: true }

  const params = new URLSearchParams({ updatedThrough: pending.through })
  if (pending.scope === 'read') params.set('readOnly', 'true')

  commitPromise = api(`/api/v1/notifications?${params.toString()}`, { method: 'DELETE', keepalive: true })
    .then(async (res) => {
      if (!res.ok) throw new Error(`Clearing notifications failed with ${res.status}`)
      notifications.value = notifications.value.filter((item) => !isBeingCleared(item))
      attention.value = attention.value.filter((item) => !isBeingCleared(item))
      offset = notifications.value.length
      pendingClear.value = null
      await Promise.all([requestNotifications(true, false), requestUnreadCount()])
    })
    .catch(() => {
      toast.error(i18n.global.t('notifications.clearFailed'))
    })
    .finally(() => {
      pendingClear.value = null
      commitPromise = null
    })
  return commitPromise
}

function handlePageHide() {
  void commitClear()
}

function requestUnreadCount(): Promise<void> {
  return api('/api/v1/notifications/unread-count')
    .then(async (res) => {
      if (res.ok) {
        const data = await res.json()
        unreadCount.value = data.count
      }
    })
    .catch(() => {})
}

function getSocket(): Socket {
  if (!socket) {
    socket = createAuthenticatedSocket('/notifications', {
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    })

    socket.on('notification:new', (item: NotificationItem) => {
      notifications.value = [item, ...notifications.value]
      offset = notifications.value.length
      total.value++
      unreadCount.value++

      if (item.type === NotificationType.AchievementUnlocked) {
        const { name, rarity } = resolveAchievementToastPayload(item)
        showAchievementToast(name, rarity)
      }
    })

    // A collapsed occurrence: the row was already present and already counted, so neither the
    // unread badge nor the page total may move. Re-sort by updatedAt so it surfaces.
    socket.on('notification:updated', (item: NotificationItem) => {
      attention.value = attention.value.map((n) => (n.id === item.id ? item : n))
      const idx = notifications.value.findIndex((n) => n.id === item.id)
      if (idx === -1) {
        notifications.value = [item, ...notifications.value]
        offset = notifications.value.length
        return
      }
      const next = [...notifications.value]
      next.splice(idx, 1)
      notifications.value = [item, ...next]
      offset = notifications.value.length
    })

    socket.on('notification:refresh', () => {
      void requestNotifications(true, false)
      void requestUnreadCount()
      if (attentionRequested) void requestAttention()
    })

    socket.on('notification:unread-count', (data: { count: number }) => {
      unreadCount.value = data.count
    })

    socket.on('notification:read', (data: { id: number }) => {
      setRead(data.id, true)
    })

    socket.on('notification:dismissed', (data: { id: number }) => {
      attention.value = attention.value.filter((n) => n.id !== data.id)
      notifications.value = notifications.value.filter((n) => n.id !== data.id)
      offset = notifications.value.length
      total.value = Math.max(0, total.value - 1)
    })

    socket.on('notification:all-read', () => {
      knownItems().forEach((n) => (n.read = true))
      unreadCount.value = 0
    })

    socket.on('notification:cleared', () => {
      discardPendingClear()
      attention.value = []
      notifications.value = []
      offset = 0
      total.value = 0
      unreadCount.value = 0
    })

    socket.on('connect', () => {
      socketConnected.value = true
      requestNotifications(true, false)
      requestUnreadCount()
      if (attentionRequested) void requestAttention()
    })

    socket.on('disconnect', () => {
      socketConnected.value = false
    })
  }
  return socket
}

const NARROW: Intl.RelativeTimeFormatOptions = { numeric: 'auto', style: 'narrow' }

function formatRelativeTime(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime()
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return formatLocaleRelativeTime(0, 'second', NARROW)
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return formatLocaleRelativeTime(-minutes, 'minute', NARROW)
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return formatLocaleRelativeTime(-hours, 'hour', NARROW)
  const days = Math.floor(hours / 24)
  if (days < 14) return formatLocaleRelativeTime(-days, 'day', NARROW)
  const weeks = Math.floor(days / 7)
  return formatLocaleRelativeTime(-weeks, 'week', NARROW)
}

export function useNotifications() {
  async function fetchNotifications(reset = false): Promise<void> {
    if (!reset && loaded && !hasMore.value) return
    return requestNotifications(reset, true)
  }

  async function fetchUnreadCount(): Promise<void> {
    return requestUnreadCount()
  }

  async function fetchAttention(): Promise<void> {
    return requestAttention()
  }

  async function markAsRead(id: number): Promise<void> {
    // "Clear read" was aimed at what was read then, so it goes out before anything else becomes read.
    if (pendingClear.value?.scope === 'read') await commitClear()
    const item = findItem(id)
    if (!item || item.read) return
    setRead(id, true)
    unreadCount.value = Math.max(0, unreadCount.value - 1)
    const revert = () => {
      setRead(id, false)
      unreadCount.value++
    }
    try {
      const res = await api(`/api/v1/notifications/${id}/read`, { method: 'PATCH' })
      if (!res.ok) revert()
    } catch {
      revert()
    }
  }

  async function markAllAsRead(): Promise<void> {
    if (pendingClear.value?.scope === 'read') await commitClear()
    const previousStates = knownItems().map((n) => ({ id: n.id, read: n.read }))
    const previousUnread = unreadCount.value
    knownItems().forEach((n) => (n.read = true))
    unreadCount.value = 0
    const revert = () => {
      previousStates.forEach((state) => setRead(state.id, state.read))
      unreadCount.value = previousUnread
    }
    try {
      const res = await api('/api/v1/notifications/read-all', { method: 'PATCH' })
      if (!res.ok) revert()
    } catch {
      revert()
    }
  }

  async function dismiss(id: number): Promise<void> {
    const removed = findItem(id)
    if (!removed) return
    const index = notifications.value.findIndex((n) => n.id === id)
    const attentionIndex = attention.value.findIndex((n) => n.id === id)
    const attentionItem = attention.value[attentionIndex]

    notifications.value = notifications.value.filter((n) => n.id !== id)
    attention.value = attention.value.filter((n) => n.id !== id)
    offset = notifications.value.length
    total.value = Math.max(0, total.value - 1)
    if (!removed.read) unreadCount.value = Math.max(0, unreadCount.value - 1)

    const revert = () => {
      if (index !== -1) notifications.value.splice(index, 0, removed)
      if (attentionItem) attention.value.splice(attentionIndex, 0, attentionItem)
      offset = notifications.value.length
      total.value++
      if (!removed.read) unreadCount.value++
    }
    try {
      const res = await api(`/api/v1/notifications/${id}`, { method: 'DELETE' })
      if (!res.ok) revert()
    } catch {
      revert()
    }
  }

  async function requestClear(scope: ClearScope): Promise<void> {
    await commitClear()
    const through = knownItems().reduce((newest, n) => (!newest || Date.parse(n.updatedAt) > Date.parse(newest) ? n.updatedAt : newest), '')
    if (!through) return
    pendingClear.value = { scope, through, committing: false }
    clearTimer = setTimeout(() => void commitClear(), CLEAR_UNDO_MS)
    window.addEventListener('pagehide', handlePageHide)
  }

  function undoClear() {
    if (!pendingClear.value || pendingClear.value.committing) return
    discardPendingClear()
  }

  function subscribe() {
    getSocket()
  }

  function disconnect() {
    discardPendingClear()
    if (socket) {
      socket.disconnect()
      socket = null
    }
  }

  return {
    notifications,
    unreadCount,
    total,
    loading,
    hasMore,
    socketConnected,
    loadFailed,
    needsYou,
    others,
    visibleUnreadCount,
    pendingClear,
    fetchNotifications,
    fetchAttention,
    fetchUnreadCount,
    markAsRead,
    markAllAsRead,
    dismiss,
    requestClear,
    undoClear,
    subscribe,
    disconnect,
    formatRelativeTime,
  }
}
