<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReadingTimelineMonth } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { DEVICE_HUES, DEVICE_SHORT_LABEL_KEYS } from '@/features/statistics/my-reading/lib/devices'
import { monthName, monthOf } from '@/features/statistics/shared/lib/format'
import { hueColor, SECOND_HUE } from '@/features/statistics/shared/composables/useStatisticsColors'
import { dayDate, timeText } from '../lib/timeline-format'

const DEVICES_NAMED = 5

const props = defineProps<{ month: ReadingTimelineMonth }>()

const { t } = useI18n()

const facts = computed(() => {
  const { seconds, daysRead, books, finished, highlights, longestDay } = props.month
  return [
    { label: t('readingTimeline.summary.time'), value: timeText(seconds) },
    { label: t('readingTimeline.summary.daysRead', { count: daysRead }), value: formatNumber(daysRead) },
    { label: t('readingTimeline.summary.books', { count: books }), value: formatNumber(books) },
    { label: t('readingTimeline.summary.finished'), value: formatNumber(finished) },
    { label: t('readingTimeline.summary.highlights', { count: highlights }), value: formatNumber(highlights) },
    {
      label: longestDay ? t('readingTimeline.summary.longestOn', { date: dayDate(longestDay.day, 'short') }) : t('readingTimeline.summary.longest'),
      value: timeText(longestDay?.seconds ?? 0),
    },
  ]
})
const mediums = computed(() => {
  if (props.month.listeningSeconds < 1) return []
  return [
    { key: 'reading', seconds: props.month.readingSeconds, color: 'var(--primary)' },
    { key: 'listening', seconds: props.month.listeningSeconds, color: hueColor(SECOND_HUE) },
  ].filter((medium) => medium.seconds >= 1)
})
const devices = computed(() =>
  props.month.devices.map(({ device, seconds }) => {
    const hue = DEVICE_HUES[device]
    return { key: device, label: t(DEVICE_SHORT_LABEL_KEYS[device]), seconds, color: hue === null ? 'var(--muted-foreground)' : hueColor(hue) }
  }),
)
</script>

<template>
  <section class="border-t border-border px-3.5 pt-3 pb-3.5 text-xs xl:px-3 xl:pt-2.5 xl:pb-3">
    <h2 class="mb-2 text-[11px] font-bold tracking-[0.12em] text-muted-foreground uppercase">{{ monthName(monthOf(`${month.month}-15`)) }}</h2>
    <dl class="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-border bg-border">
      <div v-for="fact in facts" :key="fact.label" class="flex flex-col-reverse justify-end bg-card px-2 py-[7px]">
        <dt class="text-[11px] leading-[15px] text-muted-foreground">{{ fact.label }}</dt>
        <dd class="text-base leading-5 font-bold whitespace-nowrap text-foreground tabular-nums">{{ fact.value }}</dd>
      </div>
    </dl>
    <div v-if="mediums.length" class="mt-[11px]">
      <div class="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        <span
          v-for="medium in mediums"
          :key="medium.key"
          class="h-full min-w-px"
          :style="{ flex: `${medium.seconds} 1 0`, backgroundColor: medium.color }"
        />
      </div>
      <ul class="mt-[7px] flex flex-wrap gap-x-3 gap-y-[3px] text-[11px] leading-[15px] text-muted-foreground">
        <li v-for="medium in mediums" :key="medium.key" class="inline-flex items-center gap-[5px]">
          <span class="size-[7px] rounded-full" :style="{ backgroundColor: medium.color }" aria-hidden="true" />{{
            t(`readingTimeline.medium.${medium.key}`)
          }}
          <b class="font-semibold text-foreground tabular-nums">{{ timeText(medium.seconds) }}</b>
        </li>
      </ul>
    </div>
    <div v-if="devices.length" class="mt-[11px]">
      <div class="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        <span
          v-for="device in devices"
          :key="device.key"
          class="h-full min-w-px"
          :style="{ flex: `${device.seconds} 1 0`, backgroundColor: device.color }"
        />
      </div>
      <ul class="mt-[7px] flex flex-wrap gap-x-3 gap-y-[3px] text-[11px] leading-[15px] text-muted-foreground">
        <li v-for="device in devices.slice(0, DEVICES_NAMED)" :key="device.key" class="inline-flex items-center gap-[5px]">
          <span class="size-[7px] rounded-full" :style="{ backgroundColor: device.color }" aria-hidden="true" />{{ device.label }}
          <b class="font-semibold text-foreground tabular-nums">{{ timeText(device.seconds) }}</b>
        </li>
      </ul>
    </div>
  </section>
</template>
