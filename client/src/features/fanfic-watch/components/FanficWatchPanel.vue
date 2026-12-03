<script setup lang="ts">
import { computed, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Bell, Download, EyeOff } from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { BookDetail } from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { useFanficWatch } from '../composables/useFanficWatch'

const props = defineProps<{ book: BookDetail }>()
const { t } = useI18n()
const bookRef = toRef(props, 'book')
const {
  canWatch,
  enabled,
  updateAvailable,
  pullUnsupported,
  pullPending,
  saving,
  pulling,
  dismissing,
  linkUrl,
  setEnabled,
  requestPull,
  dismissUpdate,
} = useFanficWatch(bookRef)

const watchId = computed(() => `fanfic-watch-${props.book.id}`)

async function handleToggleWatch(next: boolean) {
  try {
    await setEnabled(next)
    toast.success(next ? t('fanficWatch.enabledToast') : t('fanficWatch.disabledToast'))
  } catch {
    toast.error(t('fanficWatch.upsertFailed'))
  }
}

async function handlePullUpdate() {
  try {
    await requestPull()
    toast.success(t('fanficWatch.pullRequestedToast'))
  } catch {
    toast.error(t('fanficWatch.pullFailed'))
  }
}

async function handleDismiss() {
  try {
    await dismissUpdate()
    toast.success(t('fanficWatch.dismissedToast'))
  } catch {
    toast.error(t('fanficWatch.dismissFailed'))
  }
}
</script>

<template>
  <section v-if="canWatch" class="mt-6 pt-5 border-t border-border" data-testid="fanfic-watch-panel">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <p class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
          {{ t('fanficWatch.title') }}
        </p>
        <p class="mt-1 text-sm text-muted-foreground">
          {{ t('fanficWatch.description') }}
        </p>
        <a
          v-if="linkUrl"
          :href="linkUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="mt-1 inline-block text-xs text-primary hover:underline break-all"
        >
          {{ linkUrl }}
        </a>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <label :for="watchId" class="text-xs text-foreground">{{ t('fanficWatch.watch') }}</label>
        <ToggleSwitch :id="watchId" :model-value="enabled" :disabled="saving || pullUnsupported" @update:model-value="handleToggleWatch" />
      </div>
    </div>

    <p v-if="pullUnsupported" class="mt-3 text-xs text-amber-600 dark:text-amber-400">
      {{ t('fanficWatch.bookPerFileWarning') }}
    </p>

    <div v-if="enabled && updateAvailable" class="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2">
      <Bell class="size-4 text-primary shrink-0" aria-hidden="true" />
      <span class="text-sm text-foreground flex-1 min-w-[12rem]">{{ t('fanficWatch.newChapters') }}</span>
      <button
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        :disabled="pulling || pullUnsupported"
        data-testid="fanfic-pull-update"
        @click="handlePullUpdate"
      >
        <Download class="size-3.5" aria-hidden="true" />
        {{ pullPending ? t('fanficWatch.pullPending') : t('fanficWatch.pullUpdate') }}
      </button>
      <button
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs hover:bg-muted disabled:opacity-50"
        :disabled="dismissing"
        data-testid="fanfic-dismiss-update"
        @click="handleDismiss"
      >
        <EyeOff class="size-3.5" aria-hidden="true" />
        {{ t('fanficWatch.dismiss') }}
      </button>
    </div>
  </section>
</template>
