<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useElementSize } from '@vueuse/core'

import { formatDate, formatNumber } from '@/i18n/formatters'
import { formatSpan } from '@/features/statistics/shared/lib/format'
import { fetchReadingStreak } from '../../api/dashboard-widget.api'
import { useWidgetData } from '../../composables/useWidgetData'
import { readingCalendar, type CalendarDay, type ReadingLevel } from '../../lib/reading-calendar'
import WidgetCard from '../WidgetCard.vue'

const DAY_SIZE = 12.5
const DAY_GAP = 3
const MAX_WEEKS = 53
/** Room for the calendar in the narrowest card, until the card has been measured. */
const NARROW_CALENDAR = 328

const LEVEL_CLASS: Record<ReadingLevel, string> = {
  0: 'bg-muted-foreground/17',
  1: 'bg-primary/32',
  2: 'bg-primary/54',
  3: 'bg-primary/77',
  4: 'bg-primary',
}

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchReadingStreak)

const bodyEl = ref<HTMLElement | null>(null)
const { width } = useElementSize(bodyEl)
/** As many weeks as keep the days square. */
const weeks = computed(() => Math.min(MAX_WEEKS, Math.max(1, Math.floor(((width.value || NARROW_CALENDAR) + DAY_GAP) / (DAY_SIZE + DAY_GAP)))))
const calendar = computed(() => {
  const { startDate, dailyMinutes } = data.value ?? {}
  return startDate && dailyMinutes?.length ? readingCalendar(startDate, dailyMinutes, weeks.value) : null
})
const prompt = computed(() => {
  if (!data.value) return ''
  if (data.value.lastSevenDays.at(-1)) return t('dashboard.widgets.readingStreak.doneToday')
  const next = data.value.currentStreak + 1
  return next === 1 ? t('dashboard.widgets.readingStreak.startToday') : t('dashboard.widgets.readingStreak.readToday', { count: formatNumber(next) })
})

function dayText(day: CalendarDay): string {
  const date = formatDate(day.date, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  return day.minutes > 0
    ? t('dashboard.widgets.readingStreak.dayRead', { date, time: formatSpan(day.minutes * 60) })
    : t('dashboard.widgets.readingStreak.dayNone', { date })
}

function monthText(month: Date | null): string {
  return month ? formatDate(month, { month: 'short', timeZone: 'UTC' }) : ''
}
</script>

<template>
  <WidgetCard
    type="reading-streak"
    :title="t('dashboard.widgets.readingStreak.shortTitle')"
    :loading="loading && !data"
    :error="error && !data"
    skeleton="covers"
    @retry="refresh"
  >
    <template #side>
      <template v-if="data && data.longestStreak > 0">{{
        t('dashboard.widgets.readingStreak.bestDays', { count: data.longestStreak }, data.longestStreak)
      }}</template>
    </template>

    <div v-if="data" ref="bodyEl" class="flex min-h-0 flex-1 flex-col justify-between">
      <p class="flex items-baseline gap-1.5 text-[13px] leading-none text-foreground">
        <span class="text-[30px] leading-[0.8] font-[750] tracking-[-0.03em]">{{ formatNumber(data.currentStreak) }}</span>
        {{ t('dashboard.widgets.readingStreak.daysInARow', { count: data.currentStreak }, data.currentStreak) }}
        <span class="ms-auto text-[12.5px] text-muted-foreground">{{ prompt }}</span>
      </p>

      <div
        v-if="calendar"
        role="img"
        :aria-label="t('dashboard.widgets.readingStreak.calendar', { count: weeks }, weeks)"
        :style="{ '--weeks': weeks }"
      >
        <div class="mb-1.25 grid h-2.75 grid-cols-[repeat(var(--weeks),minmax(0,1fr))] gap-0.75 text-[11px] leading-none text-muted-foreground">
          <span v-for="(month, index) in calendar.months" :key="index" class="w-0 whitespace-nowrap">{{ monthText(month) }}</span>
        </div>
        <div class="grid grid-flow-col grid-cols-[repeat(var(--weeks),minmax(0,1fr))] grid-rows-[repeat(7,12.5px)] gap-0.75">
          <span
            v-for="day in calendar.days"
            :key="day.date.getTime()"
            :title="dayText(day)"
            class="rounded-[3px]"
            :class="[LEVEL_CLASS[day.level], day.isToday ? 'ring-[1.5px] ring-foreground ring-inset' : '']"
          />
        </div>
      </div>
    </div>
  </WidgetCard>
</template>
