import { reactive, readonly, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type {
  DiscoverReason,
  DiscoverSuggestion,
  DiscoveryDismissal,
  DiscoveryHideReason,
  DiscoveryMuteChange,
  DiscoveryMuteKind,
  DiscoverySave,
  DiscoverySavedCount,
  DiscoverySeedExclusion,
} from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { api } from '@/lib/api'
import { nameKey, toWork } from '../lib/works'

/**
 * What the reader hid, muted, saved or set aside during this session, shared by every Discover
 * surface so a book hidden on the dashboard is gone from the Discover page too. The server applies
 * the same choices to every later answer.
 */
const hidden = reactive(new Set<string>())
const muted = reactive(new Set<string>())
/** Library books the reader asked Discover not to start from. */
const setAside = reactive(new Set<number>())
/** Saved or unsaved here, over what the server said when it sent the suggestion. */
const savedState = reactive(new Map<string, boolean>())
/** How many books the Saved tab lists, once a page that shows it has asked. */
const savedCount = ref<number | null>(null)
let countsSaved = false
/** The newest count asked for or changed here, so an older answer never lands over it. */
let countTurn = 0
let savesPending = 0
let owner: number | undefined

function clear() {
  hidden.clear()
  muted.clear()
  setAside.clear()
  savedState.clear()
  savedCount.value = null
  countsSaved = false
  countTurn++
}

export function forgetDiscoveryMarks() {
  clear()
  owner = undefined
}

function muteId(kind: DiscoveryMuteKind, name: string) {
  return kind + ':' + nameKey(name)
}

async function send(path: string, change: DiscoveryDismissal | DiscoveryMuteChange | DiscoverySave | DiscoverySeedExclusion) {
  try {
    const response = await api('/api/v1/discover/' + path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    })
    return response.ok
  } catch {
    return false
  }
}

export function useDiscoveryMarks() {
  const { t } = useI18n()
  const { user } = useAuth()

  /** The reader these marks belong to, starting afresh when someone else signs in. */
  function reader() {
    const id = user.value?.id
    if (id !== owner) {
      clear()
      owner = id
    }
    return id
  }

  function isShown(item: DiscoverSuggestion) {
    reader()
    if (hidden.has(item.workKey)) return false
    // Suggested only because of books set aside: they would not come back from the server either.
    if (setAside.size && item.reasons.length && item.reasons.every((reason) => setAside.has(reason.bookId))) return false
    if (!muted.size) return true
    return !item.authors.some((name) => muted.has(muteId('author', name))) && !(item.seriesName && muted.has(muteId('series', item.seriesName)))
  }

  async function loadSavedCount() {
    const id = reader()
    if (!id) return
    countsSaved = true
    const turn = ++countTurn
    try {
      const response = await api('/api/v1/discover/saved/count')
      if (!response.ok) return
      const { total } = (await response.json()) as DiscoverySavedCount
      if (turn === countTurn) savedCount.value = total
    } catch {
      // The tab works without its number.
    }
  }

  /** Moves the count at once, and lets the server settle it when the change is through, whichever way that went. */
  async function whileSaving(by: number, change: Promise<boolean>) {
    countTurn++
    savesPending++
    if (savedCount.value !== null) savedCount.value = Math.max(0, savedCount.value + by)
    try {
      return await change
    } finally {
      if (!--savesPending && countsSaved) void loadSavedCount()
    }
  }

  /** Offers to take back a change the server already saved; `revert` undoes it there, `restore` here. */
  function withUndo(id: number, message: string, revert: () => Promise<boolean>, restore: () => void, failed: string) {
    async function undo() {
      if (user.value?.id !== id) return
      if (await revert()) {
        if (user.value?.id === id) restore()
      } else toast.error(failed, { action: { label: t('common.retry'), onClick: undo } })
    }
    toast(message, { duration: 8000, action: { label: t('common.undo'), onClick: undo } })
  }

  async function hide(item: DiscoverSuggestion, reason: DiscoveryHideReason = 'hidden') {
    const id = reader()
    const { workKey } = item
    if (!id || hidden.has(workKey)) return
    const wasSaved = isSaved(item)
    hidden.add(workKey)
    savedState.set(workKey, false)
    const dismissal = send('dismissal', { workKey, dismissed: true, reason, work: toWork(item) })
    const saved = await (wasSaved ? whileSaving(-1, dismissal) : dismissal)
    if (user.value?.id !== id) return
    if (!saved) {
      hidden.delete(workKey)
      savedState.set(workKey, wasSaved)
      toast.error(t('discover.hideFailed'))
      return
    }
    withUndo(
      id,
      reason === 'read' ? t('discover.markedRead') : t('discover.hidden'),
      () => send('dismissal', { workKey, dismissed: false }),
      () => hidden.delete(workKey),
      t('discover.undoFailed'),
    )
  }

  async function mute(kind: DiscoveryMuteKind, name: string) {
    const id = reader()
    const key = muteId(kind, name)
    if (!id || muted.has(key)) return
    muted.add(key)
    const saved = await send('mute', { kind, name, muted: true })
    if (user.value?.id !== id) return
    if (!saved) {
      muted.delete(key)
      toast.error(t('discover.muteFailed'))
      return
    }
    withUndo(
      id,
      kind === 'author' ? t('discover.mutedAuthor', { name }) : t('discover.mutedSeries', { name }),
      () => send('mute', { kind, name, muted: false }),
      () => muted.delete(key),
      t('discover.undoFailed'),
    )
  }

  function isSaved(item: { workKey: string; saved?: boolean }) {
    reader()
    return savedState.get(item.workKey) ?? item.saved === true
  }

  /** Saving a hidden book brings it back, as the server does. */
  async function toggleSaved(item: DiscoverSuggestion) {
    const id = reader()
    if (!id) return
    const { workKey } = item
    const next = !isSaved(item)
    savedState.set(workKey, next)
    const ok = await whileSaving(next ? 1 : -1, send('saved', { workKey, saved: next, ...(next ? { work: toWork(item) } : {}) }))
    if (user.value?.id !== id) return
    if (!ok) {
      savedState.set(workKey, !next)
      toast.error(t('discover.saveFailed'))
      return
    }
    if (next) hidden.delete(workKey)
    toast(next ? t('discover.savedToast') : t('discover.unsavedToast'))
  }

  async function setAsideSeed({ bookId, title }: DiscoverReason) {
    const id = reader()
    if (!id || setAside.has(bookId)) return
    setAside.add(bookId)
    const ok = await send('seed-exclusion', { bookId, excluded: true })
    if (user.value?.id !== id) return
    if (!ok) {
      setAside.delete(bookId)
      toast.error(t('discover.muteFailed'))
      return
    }
    withUndo(
      id,
      t('discover.setAsideToast', { title }),
      () => send('seed-exclusion', { bookId, excluded: false }),
      () => setAside.delete(bookId),
      t('discover.undoFailed'),
    )
  }

  /** For the Hidden list: each returns whether the server took it back. */
  async function restoreBook(workKey: string) {
    const ok = await send('dismissal', { workKey, dismissed: false })
    if (ok) hidden.delete(workKey)
    return ok
  }
  async function unmute(kind: DiscoveryMuteKind, name: string) {
    const ok = await send('mute', { kind, name, muted: false })
    if (ok) muted.delete(muteId(kind, name))
    return ok
  }
  async function allowSeed(bookId: number) {
    const ok = await send('seed-exclusion', { bookId, excluded: false })
    if (ok) setAside.delete(bookId)
    return ok
  }
  /** After "Restore all": nothing this session hid stays hidden. */
  function forgetHidden() {
    hidden.clear()
  }

  return {
    isShown,
    hide,
    mute,
    isSaved,
    toggleSaved,
    savedCount: readonly(savedCount),
    loadSavedCount,
    setAsideSeed,
    restoreBook,
    unmute,
    allowSeed,
    forgetHidden,
  }
}
