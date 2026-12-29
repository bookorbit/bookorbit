<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints, useElementSize } from '@vueuse/core'
import { CalendarDays } from '@lucide/vue'
import type { ReadingCalendarResponse } from '@bookorbit/types'
import { READING_STATS_ROLLING_PERIOD } from '@bookorbit/types'
import { formatDate } from '@/i18n/formatters'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { useHoverTip, type HoverTipContent } from '../../shared/composables/useHoverTip'
import { useReadingDayDrawer } from '../composables/useReadingDayDrawer'
import {
  CALENDAR_OPACITIES,
  OTHER_CATEGORY,
  buildBreakdown,
  calendarLevel,
  leadingCategory,
  longestRun,
  type CalendarBreakdown,
  type CalendarDimension,
} from '../lib/calendar'
import { DEVICE_HUES, DEVICE_LABEL_KEYS, isKnownDevice } from '../lib/devices'
import {
  addDays,
  formatCount,
  formatHours,
  formatHoursOrLess,
  formatLongDay,
  formatShortDay,
  formatSpan,
  monthName,
  monthOf,
  parseDay,
  weekdayName,
  weekdayOf,
} from '../../shared/lib/format'

type ColourBy = 'time' | CalendarDimension

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<ReadingCalendarResponse>('reading-calendar')
const colors = useStatisticsColors()
const tip = useHoverTip()
const drawer = useReadingDayDrawer()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')

const by = ref<ColourBy>('time')
const isolated = ref<string | null>(null)
watch(by, () => {
  isolated.value = null
})

const byOptions = computed(() => [
  { value: 'time' as const, label: t('statistics.myReading.calendar.by.time') },
  { value: 'medium' as const, label: t('statistics.myReading.calendar.by.medium') },
  { value: 'device' as const, label: t('statistics.myReading.calendar.by.device') },
  { value: 'format' as const, label: t('statistics.myReading.calendar.by.format') },
])

const period = computed(() => data.value?.period ?? null)
const dayMap = computed(() => new Map((data.value?.days ?? []).map((d) => [d.day, d])))
const hasData = computed(() => (data.value?.days.length ?? 0) > 0)
const totalOf = (day: string) => {
  const d = dayMap.value.get(day)
  return d ? d.readingSeconds + d.listeningSeconds : 0
}

const breakdowns = computed(() => {
  const parts = data.value?.parts ?? []
  return {
    medium: buildBreakdown(parts, 'medium'),
    device: buildBreakdown(parts, 'device'),
    format: buildBreakdown(parts, 'format'),
  } satisfies Record<CalendarDimension, CalendarBreakdown>
})
const breakdown = computed(() => (by.value === 'time' ? null : breakdowns.value[by.value]))

const FORMAT_HUES = [0, 51, 103, 154, 206, 257, 309]
const categoryColors = computed(() => {
  const c = colors.value
  const result = new Map<string, string>()
  const b = breakdown.value
  if (!b) return result
  let next = 0
  for (const key of b.categories) {
    if (b.dimension === 'medium') result.set(key, key === 'listening' ? c.second : c.accent)
    else if (key === OTHER_CATEGORY) result.set(key, withAlpha(c.mutedForeground, 0.55))
    else if (b.dimension === 'device') {
      const hue = isKnownDevice(key) ? DEVICE_HUES[key] : null
      result.set(key, hue === null ? withAlpha(c.mutedForeground, 0.8) : c.hue(hue))
    } else if (key === 'unknown') result.set(key, withAlpha(c.mutedForeground, 0.8))
    else result.set(key, c.hue(FORMAT_HUES[next++ % FORMAT_HUES.length]!))
  }
  return result
})

function categoryLabel(key: string): string {
  const b = breakdown.value
  if (!b) return key
  if (key === OTHER_CATEGORY) return t(`statistics.myReading.calendar.more.${b.dimension}`, { count: b.foldedCount })
  if (b.dimension === 'medium') return t(`statistics.myReading.medium.${key === 'listening' ? 'listening' : 'reading'}`)
  if (b.dimension === 'device') return t(isKnownDevice(key) ? DEVICE_LABEL_KEYS[key] : DEVICE_LABEL_KEYS.unknown)
  return key === 'unknown' ? t('statistics.myReading.calendar.unknownFormat') : key.toUpperCase()
}

const allDays = computed(() => {
  const p = period.value
  if (!p) return []
  const days: string[] = []
  for (let day = p.startDay; day <= p.endDay; day = addDays(day, 1)) days.push(day)
  return days
})

function fillFor(day: string): string {
  const c = colors.value
  const p = period.value
  if (!p || day > p.today || day < p.startDay) return withAlpha(c.muted, 0.35)
  const b = breakdown.value
  if (!b) {
    const level = calendarLevel(totalOf(day))
    return level < 0 ? c.muted : withAlpha(c.accent, CALENDAR_OPACITIES[level]!)
  }
  const values = b.byDay.get(day)
  if (isolated.value) {
    const level = calendarLevel(values?.get(isolated.value) ?? 0)
    return level < 0 ? c.muted : withAlpha(categoryColors.value.get(isolated.value) ?? c.accent, CALENDAR_OPACITIES[level]!)
  }
  if (!values) return c.muted
  const top = leadingCategory(values)
  const level = calendarLevel(totalOf(day))
  return level < 0 || top === null ? c.muted : withAlpha(categoryColors.value.get(top) ?? c.accent, Math.max(0.45, CALENDAR_OPACITIES[level]!))
}

function sessionsLine(day: string): string {
  const d = dayMap.value.get(day)
  if (!d) return ''
  return t('statistics.myReading.calendar.tipTotal', {
    time: formatSpan(d.readingSeconds + d.listeningSeconds),
    sessions: t('statistics.myReading.sessionCount', { count: d.sessionsCount }),
  })
}

function tipFor(day: string): HoverTipContent {
  const d = dayMap.value.get(day)
  const title = formatLongDay(day)
  if (!d) return { title, lines: [{ text: t('statistics.myReading.calendar.noReading'), muted: true }] }
  const lines: HoverTipContent['lines'] = [{ text: sessionsLine(day) }]
  const b = breakdown.value
  if (!b) {
    const split = d.listeningSeconds
      ? t('statistics.myReading.calendar.tipSplit', { reading: formatSpan(d.readingSeconds), listening: formatSpan(d.listeningSeconds) })
      : t('statistics.myReading.calendar.tipReading', { reading: formatSpan(d.readingSeconds) })
    lines.push({ text: split, muted: true })
    return { title, lines }
  }
  const values = [...(b.byDay.get(day) ?? new Map<string, number>()).entries()].sort((x, y) => y[1] - x[1]).slice(0, 5)
  for (const [key, seconds] of values) lines.push({ text: categoryLabel(key), detail: formatSpan(seconds), swatch: categoryColors.value.get(key) })
  return { title, lines }
}

function ariaFor(day: string): string {
  const d = dayMap.value.get(day)
  return d ? `${formatLongDay(day)}: ${sessionsLine(day)}` : `${formatLongDay(day)}: ${t('statistics.myReading.calendar.noReading')}`
}

// ---- Desktop: one row per weekday, one column per week ----
const wrap = useTemplateRef<HTMLElement>('wrap')
const { width: wrapWidth } = useElementSize(wrap)
const LABEL_X = 30
const TOP = 18

const grid = computed(() => {
  const p = period.value
  if (!p) return null
  const offset = weekdayOf(p.startDay)
  const columns = Math.ceil((allDays.value.length + offset) / 7)
  const pitch = Math.min(22, ((wrapWidth.value || 1000) - LABEL_X) / columns)
  const size = pitch - 3
  const cells = allDays.value.map((day, index) => {
    const column = Math.floor((index + offset) / 7)
    const row = (index + offset) % 7
    return { day, x: (LABEL_X + column * pitch).toFixed(1), y: (TOP + row * pitch).toFixed(1) }
  })
  const months: Array<{ key: string; x: number; label: string }> = []
  for (let index = 0; index < allDays.value.length; index++) {
    const day = allDays.value[index]!
    if (day.endsWith('-01') || index === 0) {
      const column = Math.floor((index + offset) / 7)
      months.push({ key: day, x: LABEL_X + column * pitch, label: monthName(monthOf(day), 'short') })
    }
  }
  if (months.length > 1 && !allDays.value[0]!.endsWith('-01') && (months[1]!.x - months[0]!.x) / pitch < 3) months.shift()
  const weekdays = [1, 3, 5].map((row) => ({ row, y: TOP + row * pitch + size - 3, label: weekdayName(row, 'short') }))
  return { width: LABEL_X + columns * pitch, height: TOP + 7 * pitch, size: size.toFixed(1), cells, months, weekdays }
})

// ---- Phone: stacked month grids, two per row ----
const phoneMonths = computed(() => {
  const p = period.value
  if (!p) return []
  const spansYears = p.startDay.slice(0, 4) !== p.endDay.slice(0, 4)
  const result: Array<{ key: string; label: string; lead: number; days: string[] }> = []
  let cursor = `${p.startDay.slice(0, 7)}-01`
  while (cursor <= p.endDay) {
    const month = cursor.slice(0, 7)
    const days: string[] = []
    for (let day = cursor; day.startsWith(month); day = addDays(day, 1)) days.push(day)
    const label = spansYears ? formatDate(parseDay(cursor), { timeZone: 'UTC', month: 'long', year: 'numeric' }) : monthName(monthOf(cursor))
    result.push({ key: month, label, lead: weekdayOf(cursor), days })
    cursor = addDays(days[days.length - 1]!, 1)
  }
  return result
})

// ---- Keyboard: one day in the tab order; arrows move it ----
const focusDay = ref<string | null>(null)
const rovingDay = computed(() => {
  const p = period.value
  if (!p) return null
  if (focusDay.value && focusDay.value >= p.startDay && focusDay.value <= p.endDay) return focusDay.value
  if (drawer.selectedDay.value && drawer.selectedDay.value >= p.startDay && drawer.selectedDay.value <= p.endDay) return drawer.selectedDay.value
  return p.today <= p.endDay ? p.today : p.endDay
})

function isClickable(day: string): boolean {
  const p = period.value
  return !!p && day >= p.startDay && day <= p.today
}

function dayFromEvent(event: Event): string | null {
  const target = (event.target as Element | null)?.closest?.('[data-day]')
  return target?.getAttribute('data-day') ?? null
}

function handleOver(event: MouseEvent) {
  const day = dayFromEvent(event)
  if (day) tip.show(event, tipFor(day))
  else tip.hide()
}

function handleMove(event: MouseEvent) {
  tip.move(event)
}

function handleLeave() {
  tip.hide()
}

function handleClick(event: MouseEvent) {
  const day = dayFromEvent(event)
  if (!day || !isClickable(day)) return
  focusDay.value = day
  drawer.openDay(day)
}

async function handleKeydown(event: KeyboardEvent) {
  const day = dayFromEvent(event)
  const p = period.value
  if (!day || !p) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (isClickable(day)) drawer.openDay(day)
    return
  }
  const steps: Record<string, number> = isPhone.value
    ? { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7 }
    : { ArrowDown: 1, ArrowUp: -1, ArrowRight: 7, ArrowLeft: -7 }
  const step = steps[event.key]
  if (step === undefined) return
  event.preventDefault()
  const next = addDays(day, step)
  if (next < p.startDay || next > p.endDay) return
  focusDay.value = next
  await nextTick()
  wrap.value?.querySelector<HTMLElement | SVGElement>(`[data-day="${next}"]`)?.focus()
}

// ---- Footer ----
const yearDays = computed(() => (data.value?.days ?? []).filter((d) => d.readingSeconds + d.listeningSeconds > 0))
const footStats = computed(() => {
  if (!yearDays.value.length) return null
  let busiest = yearDays.value[0]!
  const monthTotals = new Map<string, number>()
  for (const d of yearDays.value) {
    const total = d.readingSeconds + d.listeningSeconds
    if (total > busiest.readingSeconds + busiest.listeningSeconds) busiest = d
    monthTotals.set(d.day.slice(0, 7), (monthTotals.get(d.day.slice(0, 7)) ?? 0) + total)
  }
  const topMonth = [...monthTotals.entries()].sort((a, b) => b[1] - a[1])[0]![0]
  const streak = longestRun(
    yearDays.value.map((d) => d.day),
    (day) => addDays(day, 1),
  )
  return {
    streak: t('statistics.myReading.band.dayCount', { count: streak }),
    bestDay: t('statistics.myReading.calendar.bestDayValue', {
      date: formatShortDay(busiest.day),
      time: formatSpan(busiest.readingSeconds + busiest.listeningSeconds),
    }),
    month: monthName(monthOf(`${topMonth}-01`)),
  }
})

function rampColor(): string {
  return isolated.value ? (categoryColors.value.get(isolated.value) ?? colors.value.accent) : colors.value.accent
}
const ramp = computed(() => {
  const base = rampColor()
  return [-1, 0, 1, 2, 3, 4].map((level) => (level < 0 ? colors.value.muted : withAlpha(base, CALENDAR_OPACITIES[level]!)))
})

function chipHours(key: string): string {
  return formatHoursOrLess(breakdown.value?.totals.get(key) ?? 0)
}

function toggleCategory(key: string) {
  isolated.value = isolated.value === key ? null : key
}

// ---- Insight ----
const periodVariant = computed(() => {
  const p = period.value
  if (!p || p.key === READING_STATS_ROLLING_PERIOD) return 'Rolling'
  return p.endDay >= p.today ? 'Current' : 'Past'
})
const ledTop = computed(() => {
  const b = breakdown.value
  if (!b) return []
  return [...b.ledDays.entries()].sort((x, y) => y[1] - x[1]).slice(0, 2)
})
const isolatedSummary = computed(() => {
  const b = breakdown.value
  const key = isolated.value
  if (!b || !key) return null
  return {
    label: categoryLabel(key),
    hours: formatHours(b.totals.get(key) ?? 0),
    days: t('statistics.myReading.band.dayCount', { count: b.activeDays.get(key) ?? 0 }),
  }
})
const daysReadText = computed(() => t('statistics.myReading.band.dayCount', { count: yearDays.value.length }))
</script>

<template>
  <StatisticsCard
    :title="t('statistics.myReading.calendar.title')"
    :icon="CalendarDays"
    :hue="0"
    :loading="loading && !data"
    :error="error && !data"
    :skeleton-height="190"
  >
    <template v-if="hasData" #controls>
      <div class="flex flex-none items-center gap-2 max-md:flex-wrap">
        <span class="text-muted-foreground text-xs whitespace-nowrap">{{ t('statistics.myReading.calendar.colourBy') }}</span>
        <StatisticsSegmented v-model="by" :options="byOptions" :label="t('statistics.myReading.calendar.colourBy')" />
      </div>
    </template>

    <div
      ref="wrap"
      role="group"
      :aria-label="t('statistics.myReading.calendar.gridLabel')"
      @mouseover="handleOver"
      @mousemove="handleMove"
      @mouseleave="handleLeave"
      @click="handleClick"
      @keydown="handleKeydown"
    >
      <svg v-if="!isPhone && grid" :viewBox="`0 0 ${grid.width} ${grid.height}`" class="block h-auto w-full overflow-visible">
        <text v-for="m in grid.months" :key="m.key" :x="m.x" y="11" class="fill-muted-foreground text-[11px]">{{ m.label }}</text>
        <text v-for="w in grid.weekdays" :key="w.row" x="0" :y="w.y" class="fill-muted-foreground text-[11px]">{{ w.label }}</text>
        <rect
          v-for="cell in grid.cells"
          :key="cell.day"
          :data-day="cell.day"
          :x="cell.x"
          :y="cell.y"
          :width="grid.size"
          :height="grid.size"
          rx="3.5"
          :fill="fillFor(cell.day)"
          role="button"
          :tabindex="cell.day === rovingDay ? 0 : -1"
          :aria-label="ariaFor(cell.day)"
          :aria-disabled="!isClickable(cell.day) || undefined"
          :class="[
            'cursor-pointer outline-none hover:[stroke-width:1.5px] hover:[stroke:var(--foreground)] focus-visible:[stroke-width:2px] focus-visible:[stroke:var(--ring)]',
            drawer.selectedDay.value === cell.day && '[stroke-width:2px] [stroke:var(--foreground)]',
          ]"
        />
      </svg>

      <div v-else-if="isPhone" class="grid grid-cols-2 gap-x-4 gap-y-3.5">
        <div v-for="month in phoneMonths" :key="month.key">
          <h4 class="text-foreground mt-0 mb-1.5 text-xs font-semibold">{{ month.label }}</h4>
          <div class="grid grid-cols-7 gap-[3px]">
            <i v-for="n in month.lead" :key="`lead-${n}`" class="block aspect-square" />
            <i
              v-for="day in month.days"
              :key="day"
              :data-day="day"
              role="button"
              :tabindex="day === rovingDay ? 0 : -1"
              :aria-label="ariaFor(day)"
              :aria-disabled="!isClickable(day) || undefined"
              :class="[
                'focus-visible:outline-ring block aspect-square cursor-pointer rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-1',
                drawer.selectedDay.value === day && 'outline-foreground outline-2',
              ]"
              :style="{ background: fillFor(day) }"
            />
          </div>
        </div>
      </div>
    </div>

    <div class="text-muted-foreground mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
      <template v-if="!breakdown">
        <span class="flex flex-wrap items-center gap-x-3.5 gap-y-1" aria-hidden="true">
          <span>{{ t('statistics.myReading.calendar.less') }}</span>
          <i v-for="(swatch, index) in ramp" :key="index" class="size-2.5 flex-none rounded-[3px]" :style="{ background: swatch }" />
          <span>{{ t('statistics.myReading.calendar.more') }}</span>
        </span>
        <span v-if="footStats" class="flex flex-wrap gap-x-[18px] gap-y-1.5 [&_b]:text-foreground [&_b]:font-semibold">
          <i18n-t keypath="statistics.myReading.calendar.longestStreak" tag="span" scope="global">
            <template #value
              ><b>{{ footStats.streak }}</b></template
            >
          </i18n-t>
          <i18n-t keypath="statistics.myReading.calendar.bestDay" tag="span" scope="global">
            <template #value
              ><b>{{ footStats.bestDay }}</b></template
            >
          </i18n-t>
          <i18n-t keypath="statistics.myReading.calendar.biggestMonth" tag="span" scope="global">
            <template #value
              ><b>{{ footStats.month }}</b></template
            >
          </i18n-t>
        </span>
      </template>
      <template v-else>
        <div class="flex flex-wrap gap-1.5" role="group" :aria-label="t(`statistics.myReading.calendar.showOne.${breakdown.dimension}`)">
          <button
            v-for="key in breakdown.categories"
            :key="key"
            type="button"
            :aria-pressed="isolated === key"
            :class="[
              'hover:bg-muted focus-visible:outline-ring inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2',
              isolated === key ? 'border-primary bg-[color-mix(in_oklab,var(--primary)_12%,transparent)]' : 'bg-transparent',
              isolated && isolated !== key ? 'text-muted-foreground' : 'text-foreground',
            ]"
            @click="toggleCategory(key)"
          >
            <i
              class="size-2.5 flex-none rounded-[3px]"
              :class="isolated && isolated !== key && 'opacity-45'"
              :style="{ background: categoryColors.get(key) }"
              aria-hidden="true"
            />
            {{ categoryLabel(key) }}
            <span class="text-muted-foreground tabular-nums">{{ chipHours(key) }}</span>
          </button>
        </div>
        <span v-if="isolated" class="flex flex-wrap items-center gap-x-3.5 gap-y-1" aria-hidden="true">
          <span>{{ t('statistics.myReading.calendar.less') }}</span>
          <i v-for="(swatch, index) in ramp" :key="index" class="size-2.5 flex-none rounded-[3px]" :style="{ background: swatch }" />
          <span>{{ t('statistics.myReading.calendar.more') }}</span>
        </span>
        <span v-else>{{ t(`statistics.myReading.calendar.legend.${breakdown.dimension}`) }}</span>
      </template>
    </div>

    <template #insight>
      <template v-if="!hasData">{{ t('statistics.myReading.calendar.insight.empty') }}</template>
      <i18n-t v-else-if="!breakdown" :keypath="`statistics.myReading.calendar.insight.time${periodVariant}`" tag="span" scope="global">
        <template #days
          ><b>{{ daysReadText }}</b></template
        >
        <template #year>{{ period?.key }}</template>
      </i18n-t>
      <i18n-t v-else-if="isolatedSummary" keypath="statistics.myReading.calendar.insight.isolated" tag="span" scope="global">
        <template #label
          ><b>{{ isolatedSummary.label }}</b></template
        >
        <template #hours>{{ isolatedSummary.hours }}</template>
        <template #days>{{ isolatedSummary.days }}</template>
      </i18n-t>
      <i18n-t v-else-if="breakdown.dimension === 'medium'" keypath="statistics.myReading.calendar.insight.medium" tag="span" scope="global">
        <template #readDays
          ><b>{{ t('statistics.myReading.band.dayCount', { count: breakdown.activeDays.get('reading') ?? 0 }) }}</b></template
        >
        <template #listenDays
          ><b>{{ formatCount(breakdown.activeDays.get('listening') ?? 0) }}</b></template
        >
      </i18n-t>
      <i18n-t
        v-else-if="ledTop.length"
        :keypath="`statistics.myReading.calendar.insight.${breakdown.dimension}${ledTop.length > 1 ? 'Led' : 'LedOne'}`"
        tag="span"
        scope="global"
      >
        <template #first
          ><b>{{ categoryLabel(ledTop[0]![0]) }}</b></template
        >
        <template #firstDays>{{ t('statistics.myReading.band.dayCount', { count: ledTop[0]![1] }) }}</template>
        <template #second>{{ ledTop[1] ? categoryLabel(ledTop[1][0]) : '' }}</template>
        <template #secondDays>{{ ledTop[1] ? formatCount(ledTop[1][1]) : '' }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
