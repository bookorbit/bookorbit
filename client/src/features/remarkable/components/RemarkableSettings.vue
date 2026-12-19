<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  ExternalLink,
  FolderOpen,
  Link2,
  Loader2,
  RefreshCw,
  Save,
  Tablet,
  Unlink,
  Wifi,
} from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { RemarkableTransportMode } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SettingsPageHeader from '@/features/settings/SettingsPageHeader.vue'
import { setRemarkableSettingsCache } from '../composables/useRemarkableSend'
import { useRemarkableSettings } from '../composables/useRemarkableSettings'

const props = withDefaults(defineProps<{ embedded?: boolean }>(), {
  embedded: false,
})

const { t } = useI18n()
const {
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
} = useRemarkableSettings()

const pairingUrl = 'https://my.remarkable.com/device/browser/connect'
const pairingCode = ref('')
const folderMode = ref<'root' | 'folder'>('root')
const form = reactive({
  transportMode: 'cloud' as RemarkableTransportMode,
  enabled: false,
  targetFolder: '',
  sshHost: '',
  sshPort: 22,
  sshUsername: 'root',
  sshPassword: '',
})

const isCloudPaired = computed(() => Boolean(settings.value?.cloudConfigured))
const isSshConfigured = computed(() => Boolean(settings.value?.sshConfigured))
const canEnableActiveMode = computed(() => (form.transportMode === 'ssh' ? isSshConfigured.value : isCloudPaired.value))
const showPreferencesCard = computed(() => isCloudPaired.value || isSshConfigured.value)
const lastSentFormatted = computed(() => {
  if (!settings.value?.lastSentAt) return null
  return new Date(settings.value.lastSentAt).toLocaleString()
})

function syncFormFromSettings() {
  form.transportMode = settings.value?.transportMode ?? 'cloud'
  form.enabled = settings.value?.enabled ?? false
  form.targetFolder = settings.value?.targetFolder ?? ''
  form.sshHost = settings.value?.sshHost ?? ''
  form.sshPort = settings.value?.sshPort ?? 22
  form.sshUsername = settings.value?.sshUsername ?? 'root'
  form.sshPassword = ''
  folderMode.value = form.targetFolder ? 'folder' : 'root'
  setRemarkableSettingsCache(settings.value)
}

onMounted(async () => {
  await loadSettings()
  syncFormFromSettings()
})

async function handleSelectMode(mode: RemarkableTransportMode) {
  form.transportMode = mode
  const ok = await saveSettings({
    transportMode: mode,
    ...(mode === 'ssh' && !isSshConfigured.value ? { enabled: false } : {}),
    ...(mode === 'cloud' && !isCloudPaired.value ? { enabled: false } : {}),
  })
  if (ok) {
    syncFormFromSettings()
  }
}

async function handlePair() {
  const code = pairingCode.value.trim()
  if (!code) {
    toast.error(t('settings.remarkable.codeRequired'))
    return
  }
  const ok = await pair(code)
  if (ok) {
    pairingCode.value = ''
    syncFormFromSettings()
    toast.success(t('settings.remarkable.pairedSuccess'))
  } else {
    toast.error(error.value ?? t('settings.remarkable.pairFailed'))
  }
}

async function handleDisconnect() {
  const ok = await disconnect()
  if (ok) {
    syncFormFromSettings()
    toast.success(t('settings.remarkable.disconnectedSuccess'))
  } else {
    toast.error(error.value ?? t('settings.remarkable.disconnectFailed'))
  }
}

async function handleSaveSsh() {
  const host = form.sshHost.trim()
  if (!host) {
    toast.error(t('settings.remarkable.sshHostRequired'))
    return
  }
  if (!settings.value?.sshHasPassword && !form.sshPassword) {
    toast.error(t('settings.remarkable.sshPasswordRequired'))
    return
  }
  const ok = await saveSettings({
    transportMode: 'ssh',
    sshHost: host,
    sshPort: Number(form.sshPort) || 22,
    sshUsername: form.sshUsername.trim() || 'root',
    ...(form.sshPassword ? { sshPassword: form.sshPassword } : {}),
    enabled: true,
  })
  if (ok) {
    syncFormFromSettings()
    toast.success(t('settings.remarkable.sshSavedSuccess'))
  } else {
    toast.error(error.value ?? t('settings.remarkable.saveFailed'))
  }
}

async function handleTestConnection(mode: RemarkableTransportMode) {
  const result = await testConnection(mode)
  if (!result) {
    toast.error(error.value ?? t('settings.remarkable.testFailed'))
    return
  }
  if (result.ok) {
    toast.success(t('settings.remarkable.testSuccess'))
  } else {
    toast.error(result.message ?? t('settings.remarkable.testFailed'))
  }
}

async function handleLoadFolders() {
  await loadFolders(form.transportMode)
}

async function handleSyncProgress(mode: RemarkableTransportMode) {
  const result = await syncProgress(mode)
  if (!result) {
    toast.error(error.value ?? t('settings.remarkable.syncProgressFailed'))
    return
  }
  toast.success(
    t('settings.remarkable.syncProgressSuccess', {
      updated: result.updatedCount,
      matched: result.matchedDocuments,
    }),
  )
}

function handleSelectRootMode() {
  folderMode.value = 'root'
  form.targetFolder = ''
}

function handleSelectFolderMode() {
  folderMode.value = 'folder'
}

function handleFolderPick(event: Event) {
  const target = event.target as HTMLSelectElement
  if (target.value) {
    form.targetFolder = target.value
  }
}

async function handleSavePreferences() {
  const targetFolder = folderMode.value === 'folder' ? form.targetFolder.trim() : ''
  const ok = await saveSettings({
    transportMode: form.transportMode,
    enabled: canEnableActiveMode.value ? form.enabled : false,
    targetFolder,
  })
  if (ok) {
    syncFormFromSettings()
    toast.success(t('settings.remarkable.savedSuccess'))
  } else {
    toast.error(error.value ?? t('settings.remarkable.saveFailed'))
  }
}
</script>

<template>
  <div class="space-y-6">
    <SettingsPageHeader v-if="!props.embedded" :title="t('settings.remarkable.title')" :subtitle="t('settings.remarkable.subtitle')" />

    <div class="border border-border rounded-lg bg-card px-4 py-4 md:px-5 md:py-5 shadow-xs space-y-5">
      <div class="flex flex-col sm:flex-row sm:items-center gap-3">
        <div class="flex items-center gap-3">
          <Tablet class="size-5 text-primary shrink-0" />
          <div>
            <p class="font-medium text-sm">{{ t('settings.remarkable.modeTitle') }}</p>
            <p class="text-xs text-muted-foreground mt-0.5">{{ t('settings.remarkable.modeDescription') }}</p>
          </div>
        </div>
        <div class="flex gap-2 sm:ml-auto">
          <Button size="sm" :variant="form.transportMode === 'cloud' ? 'default' : 'outline'" :disabled="saving" @click="handleSelectMode('cloud')">
            <Cloud class="size-3.5 mr-1.5" />
            {{ t('settings.remarkable.modeCloud') }}
          </Button>
          <Button size="sm" :variant="form.transportMode === 'ssh' ? 'default' : 'outline'" :disabled="saving" @click="handleSelectMode('ssh')">
            <Wifi class="size-3.5 mr-1.5" />
            {{ t('settings.remarkable.modeSsh') }}
          </Button>
        </div>
      </div>

      <div v-if="error" class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2">
        <AlertCircle class="size-3.5 shrink-0 text-destructive mt-0.5" />
        <p class="text-xs text-destructive leading-relaxed">{{ error }}</p>
      </div>

      <div v-if="settings?.lastError && !error" class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2">
        <AlertCircle class="size-3.5 shrink-0 text-destructive mt-0.5" />
        <p class="text-xs text-destructive leading-relaxed">{{ settings.lastError }}</p>
      </div>

      <div v-if="form.transportMode === 'cloud'" class="space-y-4 pt-3 border-t border-border">
        <div class="flex items-center gap-2">
          <p class="font-medium text-sm">{{ t('settings.remarkable.connectionTitle') }}</p>
          <span v-if="isCloudPaired" class="ml-auto flex items-center gap-1.5 text-xs text-primary">
            <CheckCircle2 class="size-3.5" />
            {{ t('settings.remarkable.connected') }}
          </span>
        </div>

        <div v-if="!isCloudPaired" class="space-y-3">
          <div class="text-xs text-muted-foreground leading-relaxed space-y-1">
            <p>{{ t('settings.remarkable.pairingStep1') }}</p>
            <a
              :href="pairingUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 text-primary hover:underline font-medium"
            >
              {{ pairingUrl }}
              <ExternalLink class="size-3" />
            </a>
            <p>{{ t('settings.remarkable.pairingStep2') }}</p>
          </div>

          <div class="flex flex-col sm:flex-row gap-2">
            <input
              v-model="pairingCode"
              type="text"
              :placeholder="t('settings.remarkable.codePlaceholder')"
              autocomplete="off"
              spellcheck="false"
              class="flex-1 h-9 rounded-md border border-input bg-background px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <Button :disabled="pairing || loading" @click="handlePair">
              <Loader2 v-if="pairing" class="size-4 mr-2 animate-spin" />
              <Link2 v-else class="size-4 mr-2" />
              {{ t('settings.remarkable.pairButton') }}
            </Button>
          </div>
        </div>

        <div v-else class="flex flex-wrap items-center gap-2">
          <Button variant="outline" :disabled="testing" @click="handleTestConnection('cloud')">
            <Loader2 v-if="testing" class="size-4 mr-2 animate-spin" />
            <RefreshCw v-else class="size-4 mr-2" />
            {{ t('settings.remarkable.testButton') }}
          </Button>
          <Button variant="outline" :disabled="syncingProgress" @click="handleSyncProgress('cloud')">
            <Loader2 v-if="syncingProgress" class="size-4 mr-2 animate-spin" />
            <RefreshCw v-else class="size-4 mr-2" />
            {{ t('settings.remarkable.syncProgressButton') }}
          </Button>
          <Button variant="outline" class="text-destructive" :disabled="saving" @click="handleDisconnect">
            <Unlink class="size-4 mr-2" />
            {{ t('settings.remarkable.disconnectButton') }}
          </Button>
          <span v-if="lastSentFormatted" class="text-xs text-muted-foreground ml-auto">
            {{ t('settings.remarkable.lastSent', { date: lastSentFormatted }) }}
          </span>
        </div>
      </div>

      <div v-else class="space-y-4 pt-3 border-t border-border">
        <div class="flex items-center gap-2">
          <div>
            <p class="font-medium text-sm">{{ t('settings.remarkable.sshTitle') }}</p>
            <p class="text-xs text-muted-foreground mt-0.5">{{ t('settings.remarkable.sshDescription') }}</p>
          </div>
          <span v-if="isSshConfigured" class="ml-auto flex items-center gap-1.5 text-xs text-primary shrink-0">
            <CheckCircle2 class="size-3.5" />
            {{ t('settings.remarkable.connected') }}
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label class="sm:col-span-2 space-y-1">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.remarkable.sshHostLabel') }}</span>
            <input
              v-model="form.sshHost"
              type="text"
              :placeholder="t('settings.remarkable.sshHostPlaceholder')"
              autocomplete="off"
              spellcheck="false"
              class="w-full h-9 rounded-md border border-input bg-background px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </label>
          <label class="space-y-1">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.remarkable.sshPortLabel') }}</span>
            <input
              v-model.number="form.sshPort"
              type="number"
              min="1"
              max="65535"
              class="w-full h-9 rounded-md border border-input bg-background px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </label>
          <label class="space-y-1">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.remarkable.sshUsernameLabel') }}</span>
            <input
              v-model="form.sshUsername"
              type="text"
              autocomplete="off"
              spellcheck="false"
              class="w-full h-9 rounded-md border border-input bg-background px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </label>
          <label class="sm:col-span-2 space-y-1">
            <span class="text-xs font-medium text-muted-foreground">{{ t('settings.remarkable.sshPasswordLabel') }}</span>
            <input
              v-model="form.sshPassword"
              type="password"
              :placeholder="settings?.sshHasPassword ? t('settings.remarkable.sshPasswordSavedPlaceholder') : t('settings.remarkable.sshPasswordPlaceholder')"
              autocomplete="new-password"
              class="w-full h-9 rounded-md border border-input bg-background px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </label>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <Button :disabled="saving" @click="handleSaveSsh">
            <Loader2 v-if="saving" class="size-4 mr-2 animate-spin" />
            <Save v-else class="size-4 mr-2" />
            {{ t('settings.remarkable.sshSaveButton') }}
          </Button>
          <Button v-if="isSshConfigured" variant="outline" :disabled="testing" @click="handleTestConnection('ssh')">
            <Loader2 v-if="testing" class="size-4 mr-2 animate-spin" />
            <RefreshCw v-else class="size-4 mr-2" />
            {{ t('settings.remarkable.testButton') }}
          </Button>
          <Button v-if="isSshConfigured" variant="outline" :disabled="syncingProgress" @click="handleSyncProgress('ssh')">
            <Loader2 v-if="syncingProgress" class="size-4 mr-2 animate-spin" />
            <RefreshCw v-else class="size-4 mr-2" />
            {{ t('settings.remarkable.syncProgressButton') }}
          </Button>
          <span v-if="lastSentFormatted" class="text-xs text-muted-foreground ml-auto">
            {{ t('settings.remarkable.lastSent', { date: lastSentFormatted }) }}
          </span>
        </div>
      </div>
    </div>

    <div v-if="showPreferencesCard" class="border border-border rounded-lg bg-card px-4 py-4 md:px-5 md:py-5 shadow-xs space-y-5">
      <div class="flex items-center justify-between gap-4">
        <div>
          <p class="font-medium text-sm">{{ t('settings.remarkable.enableTitle') }}</p>
          <p class="text-xs text-muted-foreground mt-0.5">{{ t('settings.remarkable.enableDescription') }}</p>
        </div>
        <ToggleSwitch v-model="form.enabled" :disabled="!canEnableActiveMode" />
      </div>

      <div class="space-y-3 pt-2 border-t border-border">
        <div>
          <p class="font-medium text-sm">{{ t('settings.remarkable.destinationTitle') }}</p>
          <p class="text-xs text-muted-foreground mt-0.5">{{ t('settings.remarkable.destinationDescription') }}</p>
        </div>

        <div class="flex flex-wrap gap-2">
          <Button size="sm" :variant="folderMode === 'root' ? 'default' : 'outline'" @click="handleSelectRootMode">
            {{ t('settings.remarkable.modeRoot') }}
          </Button>
          <Button size="sm" :variant="folderMode === 'folder' ? 'default' : 'outline'" @click="handleSelectFolderMode">
            <FolderOpen class="size-3.5 mr-1.5" />
            {{ t('settings.remarkable.modeFolder') }}
          </Button>
        </div>

        <div v-if="folderMode === 'folder'" class="space-y-2">
          <div class="flex flex-col sm:flex-row gap-2">
            <input
              v-model="form.targetFolder"
              type="text"
              :placeholder="t('settings.remarkable.folderPlaceholder')"
              class="flex-1 h-9 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <Button variant="outline" size="sm" :disabled="loadingFolders || !canEnableActiveMode" @click="handleLoadFolders">
              <Loader2 v-if="loadingFolders" class="size-3.5 mr-1.5 animate-spin" />
              <FolderOpen v-else class="size-3.5 mr-1.5" />
              {{ t('settings.remarkable.browseFolders') }}
            </Button>
          </div>

          <select
            v-if="folders.length > 0"
            class="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            @change="handleFolderPick"
          >
            <option value="">{{ t('settings.remarkable.selectExistingFolder') }}</option>
            <option v-for="folder in folders" :key="folder.id" :value="folder.path">
              {{ folder.path }}
            </option>
          </select>
        </div>
      </div>

      <div class="flex justify-end pt-2 border-t border-border">
        <Button :disabled="saving" @click="handleSavePreferences">
          <Loader2 v-if="saving" class="size-4 mr-2 animate-spin" />
          <Save v-else class="size-4 mr-2" />
          {{ t('settings.remarkable.saveButton') }}
        </Button>
      </div>
    </div>
  </div>
</template>
