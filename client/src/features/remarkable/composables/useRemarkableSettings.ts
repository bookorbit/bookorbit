import { ref } from 'vue'
import type {
  RemarkableConnectionTestResult,
  RemarkableFolder,
  RemarkableProgressSyncResult,
  RemarkableSettings,
  RemarkableTransportMode,
  UpdateRemarkableSettingsPayload,
} from '@bookorbit/types'
import {
  disconnectRemarkable,
  fetchRemarkableFolders,
  fetchRemarkableSettings,
  pairRemarkable,
  syncRemarkableProgress,
  testRemarkableConnection,
  updateRemarkableSettings,
} from '../api/remarkable.api'

export function useRemarkableSettings() {
  const settings = ref<RemarkableSettings | null>(null)
  const folders = ref<RemarkableFolder[]>([])
  const loading = ref(false)
  const pairing = ref(false)
  const saving = ref(false)
  const testing = ref(false)
  const syncingProgress = ref(false)
  const loadingFolders = ref(false)
  const error = ref<string | null>(null)

  async function loadSettings(): Promise<RemarkableSettings | null> {
    loading.value = true
    error.value = null
    try {
      settings.value = await fetchRemarkableSettings()
      return settings.value
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to load reMarkable settings'
      return null
    } finally {
      loading.value = false
    }
  }

  async function pair(code: string): Promise<boolean> {
    pairing.value = true
    error.value = null
    try {
      settings.value = await pairRemarkable(code)
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to pair reMarkable'
      return false
    } finally {
      pairing.value = false
    }
  }

  async function disconnect(): Promise<boolean> {
    saving.value = true
    error.value = null
    try {
      settings.value = await disconnectRemarkable()
      folders.value = []
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to disconnect reMarkable'
      return false
    } finally {
      saving.value = false
    }
  }

  async function saveSettings(payload: UpdateRemarkableSettingsPayload): Promise<boolean> {
    saving.value = true
    error.value = null
    try {
      settings.value = await updateRemarkableSettings(payload)
      return true
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to save reMarkable settings'
      return false
    } finally {
      saving.value = false
    }
  }

  async function testConnection(mode?: RemarkableTransportMode): Promise<RemarkableConnectionTestResult | null> {
    testing.value = true
    error.value = null
    try {
      const result = await testRemarkableConnection(mode)
      if (settings.value) {
        settings.value = {
          ...settings.value,
          lastError: result.ok ? null : (result.message ?? 'Connection test failed'),
        }
      }
      return result
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to test reMarkable connection'
      return null
    } finally {
      testing.value = false
    }
  }

  async function loadFolders(mode?: RemarkableTransportMode): Promise<RemarkableFolder[]> {
    loadingFolders.value = true
    try {
      folders.value = await fetchRemarkableFolders(mode)
      return folders.value
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to load reMarkable folders'
      return []
    } finally {
      loadingFolders.value = false
    }
  }

  async function syncProgress(mode?: RemarkableTransportMode): Promise<RemarkableProgressSyncResult | null> {
    syncingProgress.value = true
    error.value = null
    try {
      return await syncRemarkableProgress(mode)
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to sync progress from reMarkable'
      return null
    } finally {
      syncingProgress.value = false
    }
  }

  return {
    settings,
    folders,
    loading,
    pairing,
    saving,
    testing,
    syncingProgress,
    loadingFolders,
    error,
    loadSettings,
    pair,
    disconnect,
    saveSettings,
    testConnection,
    syncProgress,
    loadFolders,
  }
}
