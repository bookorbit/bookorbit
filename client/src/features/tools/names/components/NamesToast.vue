<script setup lang="ts">
import { onScopeDispose, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleCheck, Undo2 } from '@lucide/vue'
import type { NamesNotice } from '../composables/useNameChanges'
import NamesButton from './NamesButton.vue'

const props = defineProps<{ notice: NamesNotice | null; phone: boolean; busy: boolean }>()
const emit = defineEmits<{ dismiss: [] }>()

const { t } = useI18n()

const WITH_UNDO_MS = 12_000
const PLAIN_MS = 5_000
let timer: ReturnType<typeof setTimeout> | undefined
const held = ref(false)

function arm() {
  clearTimeout(timer)
  if (!props.notice || held.value) return
  timer = setTimeout(() => emit('dismiss'), props.notice.undo ? WITH_UNDO_MS : PLAIN_MS)
}

/** Nobody loses the Undo while pointing at it or reaching it with the keyboard. */
function handleHold() {
  held.value = true
  arm()
}

function handleRelease() {
  held.value = false
  arm()
}

function handleUndo() {
  void props.notice?.undo?.()
}

watch(
  () => props.notice?.id,
  () => {
    held.value = false
    arm()
  },
  { immediate: true },
)
onScopeDispose(() => clearTimeout(timer))
</script>

<template>
  <div role="status" aria-live="polite">
    <div
      v-if="notice"
      class="fixed z-40 flex items-center gap-3 rounded-lg border border-success/40 bg-popover px-4 py-3 shadow-lg"
      :class="
        phone
          ? 'inset-x-4 bottom-[max(1rem,var(--tts-mini-player-clearance,0px),var(--now-playing-clearance,0px))]'
          : 'end-12 bottom-[max(2.5rem,var(--tts-mini-player-clearance,0px),var(--now-playing-clearance,0px))] w-[380px]'
      "
      @mouseenter="handleHold"
      @mouseleave="handleRelease"
      @focusin="handleHold"
      @focusout="handleRelease"
    >
      <CircleCheck :size="18" class="shrink-0 text-success" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p class="text-sm font-medium wrap-anywhere text-foreground">{{ notice.title }}</p>
        <p v-for="line in notice.detail" :key="line" class="text-xs wrap-anywhere text-muted-foreground">{{ line }}</p>
      </div>
      <NamesButton v-if="notice.undo" :label="t('common.undo')" size="row" :icon="Undo2" :busy="busy" @click="handleUndo" />
    </div>
  </div>
</template>
