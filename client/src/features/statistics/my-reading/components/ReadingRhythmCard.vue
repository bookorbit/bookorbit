<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { Clock3 } from '@lucide/vue'
import type { ReadingRhythmResponse } from '@bookorbit/types'
import AppChart from '@/components/charts/AppChart.vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { chartStyle } from '../../shared/lib/chart-style'
import { formatHour, formatHourShort, formatSpan, weekdayName } from '../../shared/lib/format'

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<ReadingRhythmResponse>('reading-rhythm')
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')

/** Monday first, as the calendar's weeks. */
const ROW_ORDER = [1, 2, 3, 4, 5, 6, 0]

const cells = computed(() => data.value?.cells ?? [])
const hasData = computed(() => cells.value.some((c) => c.readingSeconds + c.listeningSeconds > 0))
const totalOf = (c: { readingSeconds: number; listeningSeconds: number }) => c.readingSeconds + c.listeningSeconds

const byHour = computed(() => {
  const hours = Array<number>(24).fill(0)
  for (const c of cells.value) hours[c.hour]! += totalOf(c)
  return hours
})

const summary = computed(() => {
  const hours = byHour.value
  let bestWindow = 0
  let start = 0
  for (let h = 0; h < 24; h++) {
    const window = hours[h]! + hours[(h + 1) % 24]! + hours[(h + 2) % 24]!
    if (window > bestWindow) {
      bestWindow = window
      start = h
    }
  }
  const byDay = Array<number>(7).fill(0)
  for (const c of cells.value) byDay[c.dayOfWeek]! += totalOf(c)
  return { start, end: (start + 3) % 24, topDay: byDay.indexOf(Math.max(...byDay)) }
})

const option = computed(() => {
  const c = colors.value
  const { tooltip, axis } = chartStyle(c)
  const phone = isPhone.value
  const max = Math.max(1, ...cells.value.map(totalOf))
  const points = cells.value
    .filter((cell) => totalOf(cell) > 0)
    .map((cell) => ({
      value: [cell.hour, ROW_ORDER.indexOf(cell.dayOfWeek), totalOf(cell), cell.sessionsCount, cell.dayOfWeek],
      itemStyle: { color: withAlpha(c.accent, Number((0.3 + 0.7 * Math.sqrt(totalOf(cell) / max)).toFixed(2))) },
    }))
  const hours = byHour.value.map((_, h) => h)
  // Read here, not in the axis formatter ECharts calls later, so a changed clock redraws the axis.
  const hourLabels = hours.map(formatHourShort)
  return {
    animationDuration: 600,
    grid: [
      { top: 6, left: 40, right: 8, height: 34 },
      { top: 50, left: 40, right: 8, bottom: 22 },
    ],
    tooltip: {
      ...tooltip,
      trigger: 'item',
      formatter: (p: { seriesIndex: number; dataIndex: number; value: number | number[] }) => {
        if (p.seriesIndex === 0) {
          return `<b>${t('statistics.myReading.rhythm.hourRange', { start: formatHour(p.dataIndex), end: formatHour((p.dataIndex + 1) % 24) })}</b><br>${t('statistics.myReading.rhythm.acrossWeek', { time: formatSpan(p.value as number) })}`
        }
        const [hour, , seconds, sessions, day] = p.value as number[]
        return `<b>${t('statistics.myReading.rhythm.dayHour', { day: weekdayName(day!), hour: formatHour(hour!) })}</b><br>${formatSpan(seconds)} · ${t('statistics.myReading.sessionCount', { count: sessions })}`
      },
    },
    xAxis: [
      { type: 'category', gridIndex: 0, data: hours, show: false },
      {
        type: 'category',
        gridIndex: 1,
        data: hours,
        ...axis,
        splitLine: { show: false },
        axisLabel: { ...axis.axisLabel, interval: phone ? 5 : 2, formatter: (v: string) => hourLabels[Number(v)] },
      },
    ],
    yAxis: [
      { type: 'value', gridIndex: 0, show: false, max: Math.max(1, ...byHour.value) },
      { type: 'category', gridIndex: 1, inverse: true, data: ROW_ORDER.map((d) => weekdayName(d, 'short')), ...axis, splitLine: { show: false } },
    ],
    series: [
      {
        type: 'bar',
        data: byHour.value,
        barWidth: '62%',
        itemStyle: { color: withAlpha(c.accent, 0.45), borderRadius: [2, 2, 0, 0] },
        emphasis: { itemStyle: { color: c.accent } },
      },
      {
        type: 'scatter',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: points,
        symbolSize: (v: number[]) => 3 + (phone ? 9 : 17) * Math.sqrt(v[2]! / max),
        emphasis: { scale: 1.25 },
      },
    ],
  }
})
</script>

<template>
  <StatisticsCard :title="t('statistics.myReading.rhythm.title')" :icon="Clock3" :hue="90" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="Clock3"
      :title="t('statistics.myReading.rhythm.empty.title')"
      :text="t('statistics.myReading.rhythm.empty.text')"
    />
    <div v-else class="relative min-h-[250px] flex-1">
      <AppChart :option="option" autoresize class="absolute inset-0" />
    </div>

    <template #insight>
      <template v-if="!hasData">{{ t('statistics.myReading.rhythm.insight.empty') }}</template>
      <i18n-t v-else keypath="statistics.myReading.rhythm.insight.peak" tag="span" scope="global">
        <template #window
          ><b>{{ t('statistics.myReading.rhythm.hourRange', { start: formatHour(summary.start), end: formatHour(summary.end) }) }}</b></template
        >
        <template #day>{{ weekdayName(summary.topDay) }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
