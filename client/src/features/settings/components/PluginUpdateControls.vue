<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CircleArrowUp, Download, Loader2, RefreshCw } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { PluginUpdateStatus } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { formatDateTime, formatRelativeTimeFromNow } from '@/i18n/formatters'

const props = defineProps<{
  updateable: boolean
  status?: PluginUpdateStatus
  busy?: boolean
  /** Names the plugin in the labels read aloud, because every plugin row carries the same buttons. */
  label?: string
}>()

const emit = defineEmits<{ review: []; check: []; install: []; automatic: [enabled: boolean] }>()
const { t } = useI18n()

type PendingAction = 'review' | 'check' | 'install'

/** Busy is shared by the whole page, so the spinner has to say which button was actually pressed. */
const pending = ref<PendingAction | null>(null)

watch(
  () => props.busy,
  (busy) => {
    if (!busy) pending.value = null
  },
)

const updateAvailable = computed(() => props.status?.state === 'available')

const checkedAtLabel = computed(() => {
  const checkedAt = props.status?.checkedAt
  if (!checkedAt) return ''
  return t('settings.system.requests.indexers.plugins.checkedAt', { time: formatRelativeTimeFromNow(checkedAt, { smallestUnit: 'minute' }) })
})

const checkedAtTitle = computed(() => {
  const checkedAt = props.status?.checkedAt
  return checkedAt ? formatDateTime(new Date(checkedAt)) : undefined
})

const installLabel = computed(() =>
  updateAvailable.value
    ? t('settings.system.requests.indexers.plugins.installVersion', { version: props.status?.latestVersion ?? '' })
    : t('settings.system.requests.indexers.plugins.checkAndInstall'),
)

const checkAria = computed(() => (props.label ? t('settings.system.requests.indexers.plugins.checkNowAria', { label: props.label }) : undefined))

const installAria = computed(() => {
  if (!props.label) return undefined
  return updateAvailable.value
    ? t('settings.system.requests.indexers.plugins.installVersionAria', { version: props.status?.latestVersion ?? '', label: props.label })
    : t('settings.system.requests.indexers.plugins.checkAndInstallAria', { label: props.label })
})

function handleReview() {
  pending.value = 'review'
  emit('review')
}

function handleCheck() {
  pending.value = 'check'
  emit('check')
}

function handleInstall() {
  pending.value = 'install'
  emit('install')
}

function handleAutomatic(enabled: boolean) {
  emit('automatic', enabled)
}
</script>

<template>
  <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
    <span v-if="status" role="status" class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      {{ t(`settings.system.requests.indexers.plugins.updateStates.${status.state}`, { version: status.latestVersion ?? '' }) }}
    </span>
    <span v-if="checkedAtLabel" class="text-xs text-muted-foreground" :title="checkedAtTitle">{{ checkedAtLabel }}</span>

    <Button v-if="updateAvailable" size="sm" variant="outline" :disabled="busy" @click="handleReview">
      <Loader2 v-if="busy && pending === 'review'" class="animate-spin" aria-hidden="true" />
      <Download v-else :size="13" aria-hidden="true" />
      {{ t('settings.system.requests.indexers.plugins.reviewUpdate') }}
    </Button>

    <template v-if="updateable">
      <Button size="sm" variant="outline" :disabled="busy" :aria-label="checkAria" @click="handleCheck">
        <Loader2 v-if="busy && pending === 'check'" class="animate-spin" aria-hidden="true" />
        <RefreshCw v-else :size="13" aria-hidden="true" />
        {{ t('settings.system.requests.indexers.plugins.checkNow') }}
      </Button>
      <Button size="sm" variant="outline" :disabled="busy" :aria-label="installAria" @click="handleInstall">
        <Loader2 v-if="busy && pending === 'install'" class="animate-spin" aria-hidden="true" />
        <CircleArrowUp v-else :size="13" aria-hidden="true" />
        {{ installLabel }}
      </Button>
    </template>

    <label v-if="updateable" class="flex items-center gap-2 text-xs text-foreground">
      <ToggleSwitch
        :model-value="status?.autoUpdate ?? false"
        :disabled="busy"
        :aria-label="t('settings.system.requests.indexers.plugins.autoUpdate')"
        @update:model-value="handleAutomatic"
      />
      {{ t('settings.system.requests.indexers.plugins.autoUpdate') }}
    </label>
  </div>
</template>
