<script setup lang="ts">
import { computed } from 'vue'
import type { ReadingStatsDevice } from '@bookorbit/types'
import { DEVICE_HUES } from '@/features/statistics/my-reading/lib/devices'
import { hueColor } from '@/features/statistics/shared/composables/useStatisticsColors'

const props = defineProps<{ device: ReadingStatsDevice }>()

const color = computed(() => {
  const hue = DEVICE_HUES[props.device]
  return hue === null ? 'var(--muted-foreground)' : hueColor(hue)
})
</script>

<template>
  <span class="size-[7px] shrink-0 rounded-full" :style="{ backgroundColor: color }" aria-hidden="true" />
</template>
