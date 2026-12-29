<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReadingStatsDevice } from '@bookorbit/types'
import { DEVICE_SHORT_LABEL_KEYS } from '@/features/statistics/my-reading/lib/devices'
import { formatList } from '@/i18n/formatters'
import TimelineDeviceDot from './TimelineDeviceDot.vue'

const props = defineProps<{ devices: ReadingStatsDevice[] }>()

const { t } = useI18n()
const names = computed(() => formatList(props.devices.map((device) => t(DEVICE_SHORT_LABEL_KEYS[device]))))
const label = computed(() => (props.devices.length > 2 ? t('readingTimeline.row.devices', { count: props.devices.length }) : names.value))
</script>

<template>
  <span class="inline-flex min-w-0 items-center gap-1 text-xs whitespace-nowrap" :title="devices.length > 1 ? names : undefined">
    <TimelineDeviceDot v-for="device in devices" :key="device" :device="device" />
    <span class="ms-0.5 truncate">{{ label }}</span>
  </span>
</template>
