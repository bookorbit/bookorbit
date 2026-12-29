<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { BookOpen, Headphones } from '@lucide/vue'
import { hueColor, SECOND_HUE } from '@/features/statistics/shared/composables/useStatisticsColors'
import { timeText } from '../lib/timeline-format'

defineProps<{ readingSeconds: number; listeningSeconds: number }>()

const { t } = useI18n()
const listening = { color: hueColor(SECOND_HUE) }
</script>

<template>
  <span class="inline-flex items-center gap-2 text-[11.5px] font-medium whitespace-nowrap text-muted-foreground tabular-nums">
    <span class="inline-flex items-center gap-1">
      <BookOpen class="size-3 text-primary" aria-hidden="true" /><span class="sr-only">{{ t('readingTimeline.medium.reading') }}</span
      >{{ timeText(readingSeconds) }}
    </span>
    <span class="inline-flex items-center gap-1">
      <Headphones class="size-3" :style="listening" aria-hidden="true" /><span class="sr-only">{{ t('readingTimeline.medium.listening') }}</span
      >{{ timeText(listeningSeconds) }}
    </span>
  </span>
</template>
