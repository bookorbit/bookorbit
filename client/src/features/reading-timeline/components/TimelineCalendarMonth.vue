<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'
import { weekdayOf } from '@/features/statistics/shared/lib/format'
import { shadeLevel } from '../lib/timeline-rows'
import { dayDate, timeText } from '../lib/timeline-format'
import { SHADE_CLASSES } from '../lib/timeline-styles'

const props = defineProps<{
  /** `YYYY-MM`. */
  month: string
  /** Seconds of each day with something to show. */
  seconds: Map<string, number>
  today: string
  /** The day at the top of the list, when it falls in this month. */
  at: string | null
  /** The one day of the calendar the Tab key stops at; arrow keys move from there. */
  tabStop: string | null
  /** Large cells with their numbers, for touch. */
  large?: boolean
}>()

const emit = defineEmits<{ jump: [day: string] }>()

const { t } = useI18n()

const offset = computed(() => weekdayOf(`${props.month}-01`))
const days = computed(() => {
  const [year, month] = props.month.split('-').map(Number) as [number, number]
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return Array.from({ length }, (_, index) => {
    const day = `${props.month}-${String(index + 1).padStart(2, '0')}`
    const seconds = props.seconds.get(day)
    const date = dayDate(day, 'long')
    return {
      day,
      number: formatNumber(index + 1),
      later: day > props.today,
      level: shadeLevel(seconds ?? 0),
      // Something happened that day, though under a minute was read.
      event: seconds !== undefined && seconds < 60,
      label:
        seconds === undefined
          ? t('readingTimeline.calendar.nothing', { date })
          : seconds < 1
            ? t('readingTimeline.calendar.noTime', { date })
            : t('readingTimeline.calendar.day', { date, time: timeText(seconds) }),
    }
  })
})

function handleJump(event: MouseEvent) {
  const day = (event.currentTarget as HTMLElement).dataset.calendarDay
  if (day) emit('jump', day)
}
</script>

<template>
  <div class="grid" :class="large ? 'grid-cols-7 gap-1' : 'grid-cols-[repeat(7,11px)] gap-0.5'">
    <template v-for="(cell, index) in days" :key="cell.day">
      <span
        v-if="cell.later"
        class="border border-border/70"
        :class="large ? 'grid h-10 place-items-center rounded-lg text-[13px] font-semibold text-muted-foreground' : 'size-[11px] rounded-[3px]'"
        :style="index === 0 ? { gridColumnStart: offset + 1 } : undefined"
        aria-hidden="true"
        >{{ large ? cell.number : '' }}</span
      >
      <button
        v-else
        type="button"
        :data-calendar-day="cell.day"
        :tabindex="cell.day === tabStop ? 0 : -1"
        :title="cell.label"
        :aria-label="cell.label"
        :aria-current="cell.day === at ? 'date' : undefined"
        class="hover:outline hover:outline-offset-1 hover:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring aria-[current=date]:outline-2 aria-[current=date]:outline-offset-1 aria-[current=date]:outline-foreground"
        :class="[
          SHADE_CLASSES[cell.level],
          cell.event && 'ring-1 ring-primary/60 ring-inset',
          large ? 'grid h-10 place-items-center rounded-lg text-[13px] font-semibold' : 'size-[11px] rounded-[3px]',
          large && (cell.level > 2 ? 'text-primary-foreground' : 'text-foreground'),
        ]"
        :style="index === 0 ? { gridColumnStart: offset + 1 } : undefined"
        @click="handleJump"
      >
        {{ large ? cell.number : '' }}
      </button>
    </template>
  </div>
</template>
