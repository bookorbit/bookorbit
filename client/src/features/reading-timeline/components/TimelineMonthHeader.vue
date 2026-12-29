<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReadingTimelineMonth } from '@bookorbit/types'
import { monthTitle, timeText } from '../lib/timeline-format'

const props = defineProps<{ month: ReadingTimelineMonth }>()

const { t } = useI18n()
const title = computed(() => monthTitle(props.month.month))
const facts = computed(() => {
  const out = [t('readingTimeline.month.daysRead', { count: props.month.daysRead })]
  if (props.month.finished) out.push(t('readingTimeline.month.finished', { count: props.month.finished }))
  return out
})
</script>

<template>
  <div class="flex h-[38px] items-center gap-2 bg-card px-1 @xl:px-2">
    <h2 class="text-[11px] font-bold tracking-[0.12em] shrink-0 whitespace-nowrap text-foreground uppercase">{{ title }}</h2>
    <span class="h-px flex-1 bg-border @xl:min-w-2" aria-hidden="true" />
    <!-- One line high: a fact there is no room for wraps out of sight. -->
    <span class="flex h-4 min-w-0 flex-wrap justify-end overflow-hidden text-[11.5px] leading-4 font-medium text-muted-foreground tabular-nums">
      <b class="font-bold whitespace-nowrap text-foreground">{{ timeText(month.seconds) }}</b>
      <span v-for="fact in facts" :key="fact" class="whitespace-pre"> · {{ fact }}</span>
    </span>
  </div>
</template>
