<script setup lang="ts">
import { computed } from 'vue'
import { Loader2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'

/** Files on their way and being checked, as one count. */
const props = defineProps<{
  done: number
  total: number
  /** Nothing to stop: these were decided about already. */
  stoppable: boolean
  /** Some files have yet to leave this browser. */
  sending: boolean
  stopping: boolean
}>()
const emit = defineEmits<{ stop: [] }>()

const { t } = useI18n()

const title = computed(() =>
  props.stoppable
    ? t('storyGuideImports.progress.checking', { done: formatNumber(props.done), total: formatNumber(props.total) })
    : t('storyGuideImports.progress.checkingCount', { count: props.total }),
)
const width = computed(() => `${props.total > 0 ? Math.min(100, (props.done / props.total) * 100) : 0}%`)

function handleStop() {
  emit('stop')
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border border-[color-mix(in_oklch,var(--pill-info)_45%,transparent)] bg-[color-mix(in_oklch,var(--pill-info)_8%,var(--card))] px-4 py-[11px]"
    data-testid="imported-guides-progress"
  >
    <div class="min-w-0 flex-1 sm:flex-none">
      <p class="flex items-center gap-2 text-sm font-semibold tabular-nums">
        <Loader2 class="size-4 shrink-0 animate-spin text-[var(--pill-info)] motion-reduce:animate-none" aria-hidden="true" />
        {{ title }}
      </p>
      <p class="text-[12.5px] leading-[17px] text-muted-foreground" role="status">
        {{ t(sending ? 'storyGuideImports.progress.sending' : 'storyGuideImports.progress.sent') }}
      </p>
    </div>
    <span
      v-if="stoppable"
      class="h-1.5 overflow-hidden rounded-full bg-surface-4 max-sm:order-3 max-sm:basis-full sm:flex-1"
      role="progressbar"
      aria-valuemin="0"
      :aria-valuemax="total"
      :aria-valuenow="done"
      :aria-label="title"
    >
      <span
        class="block h-full rounded-full bg-[var(--pill-info)] transition-[width] duration-500 motion-reduce:transition-none"
        :style="{ width }"
      />
    </span>
    <Button
      v-if="stoppable"
      type="button"
      variant="outline"
      size="sm"
      :disabled="stopping"
      :aria-label="t('storyGuideImports.progress.stopLabel')"
      data-testid="imported-guides-stop"
      @click="handleStop"
    >
      <Loader2 v-if="stopping" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {{ t('storyGuideImports.progress.stop') }}
    </Button>
  </div>
</template>
