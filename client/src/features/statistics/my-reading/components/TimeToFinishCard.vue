<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints, useElementSize } from '@vueuse/core'
import { Hourglass } from '@lucide/vue'
import type { FinishedBook, FinishedBooksResponse } from '@bookorbit/types'
import AppChart from '@/components/charts/AppChart.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { CHART_FONT, chartStyle, escapeHtml } from '../../shared/lib/chart-style'
import { diffDays, formatShortDay } from '../../shared/lib/format'

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<FinishedBooksResponse>('finished-books')
const colors = useStatisticsColors()
const { coverUrl } = useCoverVersions()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')
const box = useTemplateRef<HTMLElement>('box')
const { width, height } = useElementSize(box)

const items = computed(() =>
  (data.value?.books ?? [])
    .filter((book): book is FinishedBook & { startedOn: string } => !!book.startedOn)
    .map((book) => ({ book, days: Math.max(1, diffDays(book.startedOn, book.endedOn) + 1) }))
    .sort((a, b) => a.days - b.days),
)
const median = computed(() => (items.value.length ? items.value[Math.floor(items.value.length / 2)]!.days : 0))
const finishedCount = computed(() => data.value?.books.length ?? 0)

const TICKS: Array<[number, string]> = [
  [1, 'statistics.myReading.timeToFinish.ticks.day'],
  [7, 'statistics.myReading.timeToFinish.ticks.week'],
  [30, 'statistics.myReading.timeToFinish.ticks.month'],
  [90, 'statistics.myReading.timeToFinish.ticks.quarter'],
  [365, 'statistics.myReading.timeToFinish.ticks.year'],
]

const option = computed(() => {
  const c = colors.value
  const { tooltip, axis } = chartStyle(c)
  const left = 14
  const right = 14
  const plotWidth = (width.value || 500) - left - right
  const plotHeight = (height.value || 230) - 46
  const maxDays = Math.max(400, (items.value.at(-1)?.days ?? 1) * 1.15)
  const position = (days: number) => Math.log(days) / Math.log(maxDays)
  const radius = isPhone.value ? 4.2 : 5
  const placed: Array<[number, number]> = []
  const points = items.value.map((item) => {
    const x = left + position(item.days) * plotWidth
    let y = 0
    for (let k = 0; k < 60; k++) {
      const candidate = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (radius * 1.05)
      if (placed.every(([px, py]) => Math.hypot(px - x, py - candidate) >= radius * 2.1)) {
        y = candidate
        break
      }
    }
    placed.push([x, y])
    return { value: [position(item.days), y], item, itemStyle: { color: item.book.listened ? c.second : c.accent } }
  })
  const ticks = TICKS.filter(([days]) => days <= maxDays)
  const tickValues = ticks.map(([days]) => position(days))
  return {
    animationDuration: 500,
    grid: { top: 24, left, right, bottom: 22 },
    tooltip: {
      ...tooltip,
      trigger: 'item',
      formatter: (p: { data: { item: { book: FinishedBook & { startedOn: string }; days: number } } }) => {
        const { book, days } = p.data.item
        const image =
          book.bookId && book.hasCover
            ? `<img src="${escapeHtml(coverUrl(book.bookId, 'thumbnail', book.coverVersion ?? undefined))}" alt="" style="width:30px;height:45px;border-radius:3px;object-fit:cover">`
            : ''
        return `<div style="display:flex;gap:10px;align-items:center">${image}<div><b>${escapeHtml(book.title || t('statistics.myReading.untitled'))}</b><br>${escapeHtml(t('statistics.myReading.timeToFinish.days', { count: days }))}<br><span style="color:${c.mutedForeground}">${escapeHtml(t('statistics.myReading.timeToFinish.range', { start: formatShortDay(book.startedOn), end: formatShortDay(book.endedOn) }))}</span></div></div>`
      },
    },
    xAxis: {
      type: 'value',
      min: 0,
      max: 1,
      ...axis,
      splitLine: { show: true, lineStyle: { color: withAlpha(c.border, 0.6) } },
      axisLabel: {
        ...axis.axisLabel,
        customValues: tickValues,
        formatter: (value: number) => {
          const tick = ticks.find(([days]) => Math.abs(position(days) - value) < 1e-6)
          return tick ? t(tick[1]) : ''
        },
      },
      axisTick: { show: false, customValues: tickValues },
    },
    yAxis: { type: 'value', min: -plotHeight / 2, max: plotHeight / 2, show: false },
    series: [
      {
        type: 'scatter',
        data: points,
        symbolSize: radius * 2,
        emphasis: { scale: 1.4 },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: c.foreground, type: [3, 3], width: 1 },
          label: {
            formatter: t('statistics.myReading.timeToFinish.median', { count: median.value }),
            color: c.foreground,
            fontSize: 11,
            fontFamily: CHART_FONT,
            position: 'end',
            rotate: 0,
            distance: 4,
          },
          data: [{ xAxis: position(median.value) }],
        },
      },
    ],
  }
})
</script>

<template>
  <StatisticsCard
    :title="t('statistics.myReading.timeToFinish.title')"
    :icon="Hourglass"
    :hue="270"
    :loading="loading && !data"
    :error="error && !data"
  >
    <StatisticsEmpty
      v-if="!items.length"
      :icon="Hourglass"
      :title="t('statistics.myReading.timeToFinish.empty.title')"
      :text="t('statistics.myReading.timeToFinish.empty.text')"
    />
    <template v-else>
      <div ref="box" class="relative min-h-[230px] flex-1">
        <AppChart :option="option" :update-options="{ notMerge: true }" autoresize class="absolute inset-0" />
      </div>
      <div class="text-muted-foreground mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <span class="flex flex-wrap gap-x-3.5 gap-y-1">
          <span class="inline-flex items-center gap-1.5"
            ><i class="size-2.5 rounded-full" :style="{ background: colors.accent }" aria-hidden="true" />{{
              t('statistics.myReading.timeToFinish.read')
            }}</span
          >
          <span class="inline-flex items-center gap-1.5"
            ><i class="size-2.5 rounded-full" :style="{ background: colors.second }" aria-hidden="true" />{{
              t('statistics.myReading.timeToFinish.listened')
            }}</span
          >
        </span>
        <span>{{ t('statistics.myReading.timeToFinish.withStart', { count: items.length, total: finishedCount }) }}</span>
      </div>
    </template>

    <template #insight>
      <template v-if="!items.length">{{ t('statistics.myReading.timeToFinish.insight.empty') }}</template>
      <i18n-t v-else keypath="statistics.myReading.timeToFinish.insight.median" tag="span" scope="global">
        <template #days
          ><b>{{ t('statistics.myReading.timeToFinish.orLess', { count: median }) }}</b></template
        >
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
