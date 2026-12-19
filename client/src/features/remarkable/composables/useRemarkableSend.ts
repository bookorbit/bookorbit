import { computed, ref } from 'vue'
import type { RemarkableFolder, RemarkableSettings, SendToRemarkablePayload, SendToRemarkableResult } from '@bookorbit/types'
import { fetchRemarkableFolders, fetchRemarkableSettings, sendBookToRemarkable } from '../api/remarkable.api'

const cachedSettings = ref<RemarkableSettings | null>(null)
let pendingSettingsPromise: Promise<RemarkableSettings | null> | null = null

export function resetRemarkableAvailabilityCache() {
  cachedSettings.value = null
  pendingSettingsPromise = null
}

export function setRemarkableSettingsCache(next: RemarkableSettings | null) {
  cachedSettings.value = next
}

export function hasRemarkableFormat(files?: { format?: string | null }[] | null): boolean {
  if (!files || files.length === 0) return false
  return files.some((file) => {
    const format = file.format?.toLowerCase()
    return format === 'epub' || format === 'pdf' || format === 'cbz' || format === 'cbr'
  })
}

export function useRemarkableSend() {
  const sending = ref(false)
  const loadingFolders = ref(false)
  const folders = ref<RemarkableFolder[]>([])
  const error = ref<string | null>(null)

  const canSendToRemarkable = computed(() => {
    if (!cachedSettings.value?.enabled) return false
    return cachedSettings.value.transportMode === 'ssh' ? cachedSettings.value.sshConfigured : cachedSettings.value.cloudConfigured
  })
  const defaultTargetFolder = computed(() => cachedSettings.value?.targetFolder ?? '')
  const activeTransportMode = computed(() => cachedSettings.value?.transportMode ?? 'cloud')

  async function ensureSettingsLoaded(force = false): Promise<RemarkableSettings | null> {
    if (!force && cachedSettings.value !== null) {
      return cachedSettings.value
    }
    if (!force && pendingSettingsPromise) {
      return pendingSettingsPromise
    }
    pendingSettingsPromise = fetchRemarkableSettings()
      .then((next) => {
        cachedSettings.value = next
        return next
      })
      .catch(() => null)
      .finally(() => {
        pendingSettingsPromise = null
      })
    return pendingSettingsPromise
  }

  async function loadFolders(): Promise<RemarkableFolder[]> {
    loadingFolders.value = true
    error.value = null
    try {
      folders.value = await fetchRemarkableFolders()
      return folders.value
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to load reMarkable folders'
      return []
    } finally {
      loadingFolders.value = false
    }
  }

  async function send(payload: SendToRemarkablePayload): Promise<SendToRemarkableResult | null> {
    sending.value = true
    error.value = null
    try {
      const result = await sendBookToRemarkable(payload)
      if (cachedSettings.value) {
        cachedSettings.value = {
          ...cachedSettings.value,
          lastSentAt: result.sentAt,
          lastError: null,
        }
      }
      return result
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to send book to reMarkable'
      return null
    } finally {
      sending.value = false
    }
  }

  return {
    sending,
    loadingFolders,
    folders,
    error,
    settings: cachedSettings,
    canSendToRemarkable,
    defaultTargetFolder,
    activeTransportMode,
    ensureSettingsLoaded,
    loadFolders,
    send,
  }
}
