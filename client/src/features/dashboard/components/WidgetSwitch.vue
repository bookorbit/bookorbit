<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight } from '@lucide/vue'

import { formatNumber } from '@/i18n/formatters'
import { WIDGET_ICON_ACTION } from '../lib/widget-actions'

/** Goes through what a card shows one at a time, round and round. It belongs in the card's header. */
const props = defineProps<{ total: number }>()
const at = defineModel<number>({ required: true })

const { t } = useI18n()

function step(by: 1 | -1) {
  at.value = (at.value + by + props.total) % props.total
}

function handlePrevious() {
  step(-1)
}

function handleNext() {
  step(1)
}
</script>

<template>
  <div v-if="total > 1" class="-me-1.5 flex items-center gap-0.5">
    <button type="button" :aria-label="t('common.previous')" :class="WIDGET_ICON_ACTION" @click="handlePrevious">
      <ChevronLeft :size="16" class="rtl:rotate-180" aria-hidden="true" />
    </button>
    <span aria-live="polite">{{ t('dashboard.common.position', { current: formatNumber(at + 1), total: formatNumber(total) }) }}</span>
    <button type="button" :aria-label="t('common.next')" :class="WIDGET_ICON_ACTION" @click="handleNext">
      <ChevronRight :size="16" class="rtl:rotate-180" aria-hidden="true" />
    </button>
  </div>
</template>
