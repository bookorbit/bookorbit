<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { BookCheck } from '@lucide/vue'
import type { FinishedBooksResponse } from '@bookorbit/types'
import { READING_STATS_ROLLING_PERIOD } from '@bookorbit/types'
import AppChart from '@/components/charts/AppChart.vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { CHART_FONT, chartStyle, verticalGradient } from '../../shared/lib/chart-style'
import { formatCount, monthName } from '../../shared/lib/format'

type Range = 'period' | 'all'

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<FinishedBooksResponse>('finished-books')
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')
const range = ref<Range>('period')

const period = computed(() => data.value?.period ?? null)
const isRolling = computed(() => period.value?.key === READING_STATS_ROLLING_PERIOD)
const hasAny = computed(() => (data.value?.months.length ?? 0) > 0)
const goal = computed(() => data.value?.goalBooks ?? null)

const rangeOptions = computed(() => {
  const p = period.value
  const label = !p
    ? ''
    : isRolling.value
      ? t('statistics.myReading.finished.range.rolling')
      : p.endDay >= p.today
        ? t('statistics.myReading.finished.range.thisYear')
        : p.key
  return [
    { value: 'period' as const, label },
    { value: 'all' as const, label: t('statistics.myReading.finished.range.all') },
  ]
})

/** Month slots of the period: a year's twelve, or each month the rolling window touches. */
const slots = computed(() => {
  const p = period.value
  if (!p) return []
  const result: Array<{ year: number; month: number }> = []
  let year = Number(p.startDay.slice(0, 4))
  let month = Number(p.startDay.slice(5, 7))
  const endYear = Number(p.endDay.slice(0, 4))
  const endMonth = Number(p.endDay.slice(5, 7))
  while (year < endYear || (year === endYear && month <= endMonth)) {
    result.push({ year, month })
    month += 1
    if (month === 13) {
      month = 1
      year += 1
    }
  }
  return result
})

const monthly = computed(() => {
  const d = data.value
  if (!d) return []
  if (isRolling.value) {
    const counts = new Map<string, number>()
    for (const book of d.books) counts.set(book.endedOn.slice(0, 7), (counts.get(book.endedOn.slice(0, 7)) ?? 0) + 1)
    return slots.value.map((s) => counts.get(`${s.year}-${String(s.month).padStart(2, '0')}`) ?? 0)
  }
  const byMonth = new Map(d.months.map((m) => [`${m.year}-${m.month}`, m.count]))
  return slots.value.map((s) => byMonth.get(`${s.year}-${s.month}`) ?? 0)
})

const currentIndex = computed(() => {
  const p = period.value
  if (!p) return 0
  if (p.endDay < p.today) return slots.value.length - 1
  const today = { year: Number(p.today.slice(0, 4)), month: Number(p.today.slice(5, 7)) }
  const index = slots.value.findIndex((s) => s.year === today.year && s.month === today.month)
  return index === -1 ? slots.value.length - 1 : index
})

const finishedCount = computed(() => monthly.value.reduce((sum, n) => sum + n, 0))
const goalTimes = computed(() => (goal.value ? Math.floor(finishedCount.value / goal.value) : 0))

function goalAt(index: number): number {
  return goal.value ? Number(((goal.value * (index + 1)) / Math.max(12, slots.value.length)).toFixed(2)) : 0
}

const highlightYear = computed(() => {
  const p = period.value
  if (!p) return 0
  return Number((isRolling.value ? p.today : p.startDay).slice(0, 4))
})

const years = computed(() => [...new Set((data.value?.months ?? []).map((m) => m.year))].sort((a, b) => a - b))
const todayYear = computed(() => Number(period.value?.today.slice(0, 4) ?? 0))
const todayMonthIndex = computed(() => Number(period.value?.today.slice(5, 7) ?? 12) - 1)

function cumulativeFor(year: number, upto: number): Array<number | null> {
  const byMonth = new Map((data.value?.months ?? []).filter((m) => m.year === year).map((m) => [m.month, m.count]))
  let total = 0
  return Array.from({ length: 12 }, (_, index) => {
    if (index > upto) return null
    total += byMonth.get(index + 1) ?? 0
    return total
  })
}

const yearTotals = computed(() => years.value.map((year) => ({ year, total: cumulativeFor(year, 11).at(-1) ?? 0 })))
const bestYear = computed(() => {
  const totals = yearTotals.value
  if (!totals.length) return null
  const best = totals.reduce((a, b) => (b.total > a.total ? b : a))
  const second = totals.filter((y) => y !== best).reduce<{ year: number; total: number } | null>((a, b) => (!a || b.total > a.total ? b : a), null)
  return { best, second }
})

const option = computed(() => {
  const c = colors.value
  const { tooltip, axis, categoryAxis } = chartStyle(c)
  const short = slots.value.map((s) => monthName(s.month - 1, 'short'))
  const months = Array.from({ length: 12 }, (_, i) => monthName(i, 'short'))
  const phone = isPhone.value

  if (range.value === 'period') {
    const cumulative: Array<number | null> = []
    let total = 0
    monthly.value.forEach((n, i) => {
      total += n
      cumulative.push(i > currentIndex.value ? null : total)
    })
    const series: unknown[] = [
      {
        type: 'line',
        name: t('statistics.myReading.finished.series.finished'),
        data: cumulative,
        smooth: 0.25,
        smoothMonotone: 'x',
        symbol: 'circle',
        symbolSize: (_value: unknown, params: { dataIndex: number }) => (params.dataIndex === currentIndex.value ? 9 : 0),
        showSymbol: true,
        lineStyle: { width: 2.5, color: c.accent, cap: 'round' },
        itemStyle: { color: c.accent, borderColor: c.card, borderWidth: 2 },
        areaStyle: { color: verticalGradient(c.accent, 0.28) },
        endLabel: { show: true, formatter: '{c}', color: c.foreground, fontWeight: 600, fontSize: 13, fontFamily: CHART_FONT, distance: 8 },
      },
    ]
    if (goal.value) {
      series.push({
        type: 'line',
        name: t('statistics.myReading.finished.series.goal'),
        data: slots.value.map((_, i) => goalAt(i)),
        symbol: 'none',
        silent: true,
        lineStyle: { width: 1.5, type: [4, 4], color: c.mutedForeground },
        endLabel: {
          show: true,
          formatter: t('statistics.myReading.finished.goalLabel', { goal: goal.value }),
          color: c.mutedForeground,
          fontSize: 11,
          fontFamily: CHART_FONT,
          distance: 8,
        },
      })
    }
    series.push({
      type: 'bar',
      xAxisIndex: 1,
      yAxisIndex: 1,
      data: monthly.value.map((n, i) => (i > currentIndex.value ? null : n)),
      barWidth: phone ? 10 : 16,
      itemStyle: { color: withAlpha(c.accent, 0.5), borderRadius: [3, 3, 0, 0] },
      emphasis: { itemStyle: { color: c.accent } },
      label: {
        show: !phone,
        position: 'top',
        color: c.mutedForeground,
        fontSize: 10,
        fontFamily: CHART_FONT,
        formatter: (p: { value: number }) => (p.value ? String(p.value) : ''),
      },
    })
    return {
      animationDuration: 600,
      grid: [
        { top: 16, left: 36, right: 64, height: 142 },
        { top: 182, left: 36, right: 64, height: 40 },
      ],
      tooltip: {
        ...tooltip,
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: c.border } },
        formatter: (params: Array<{ dataIndex: number }>) => {
          const i = params[0]?.dataIndex ?? 0
          const slot = slots.value[i]!
          const head = `<b>${monthName(slot.month - 1)}${isRolling.value ? ` ${slot.year}` : ''}</b><br>`
          const line = t('statistics.myReading.finished.tip', { count: monthly.value[i] ?? 0, total: cumulative[i] ?? '-' })
          const pace = goal.value
            ? `<br><span style="color:${c.mutedForeground}">${t('statistics.myReading.finished.goalPace', { count: Math.round(goalAt(i)) })}</span>`
            : ''
          return head + line + pace
        },
      },
      xAxis: [
        { type: 'category', data: short, gridIndex: 0, ...categoryAxis, axisLabel: { show: false }, boundaryGap: true },
        { type: 'category', data: short, gridIndex: 1, ...categoryAxis, axisLabel: { ...axis.axisLabel, interval: phone ? 2 : 0 } },
      ],
      yAxis: [
        { type: 'value', gridIndex: 0, ...axis, splitNumber: 3 },
        { type: 'value', gridIndex: 1, show: false },
      ],
      series,
    }
  }

  const series = years.value.map((year) => {
    const isNow = year === highlightYear.value
    return {
      type: 'line',
      name: String(year),
      data: cumulativeFor(year, year === todayYear.value ? todayMonthIndex.value : 11),
      smooth: 0.25,
      smoothMonotone: 'x',
      symbol: 'none',
      z: isNow ? 3 : 2,
      lineStyle: { width: isNow ? 2.5 : 1.5, color: isNow ? c.accent : c.mutedForeground, opacity: isNow ? 1 : 0.75 },
      areaStyle: isNow ? { color: verticalGradient(c.accent, 0.22) } : undefined,
      endLabel: {
        show: true,
        formatter: `${year}: {c}`,
        color: isNow ? c.foreground : c.mutedForeground,
        fontWeight: isNow ? 600 : 400,
        fontSize: 12,
        fontFamily: CHART_FONT,
        distance: 8,
      },
    }
  })
  return {
    animationDuration: 600,
    grid: { top: 16, left: 36, right: 78, bottom: 26 },
    tooltip: { ...tooltip, trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: c.border } } },
    xAxis: { type: 'category', data: months, boundaryGap: false, ...categoryAxis, axisLabel: { ...axis.axisLabel, interval: phone ? 2 : 0 } },
    yAxis: { type: 'value', ...axis, splitNumber: 3 },
    series,
  }
})

const finishedText = computed(() => t('statistics.myReading.finished.countFinished', { count: finishedCount.value }))
</script>

<template>
  <StatisticsCard :title="t('statistics.myReading.finished.title')" :icon="BookCheck" :hue="45" :loading="loading && !data" :error="error && !data">
    <template v-if="hasAny" #controls>
      <StatisticsSegmented v-model="range" :options="rangeOptions" :label="t('statistics.myReading.finished.range.label')" />
    </template>

    <StatisticsEmpty
      v-if="!hasAny"
      :icon="BookCheck"
      :title="t('statistics.myReading.finished.empty.title')"
      :text="t('statistics.myReading.finished.empty.text')"
    />
    <div v-else class="relative min-h-[250px] flex-1">
      <AppChart :option="option" :update-options="{ notMerge: true }" autoresize class="absolute inset-0" />
    </div>

    <template #insight>
      <template v-if="!hasAny">{{ t('statistics.myReading.finished.insight.empty') }}</template>
      <template v-else-if="range === 'all' && bestYear">
        <i18n-t
          v-if="bestYear.best.year === highlightYear"
          :keypath="bestYear.second ? 'statistics.myReading.finished.insight.bestYear' : 'statistics.myReading.finished.insight.bestYearOnly'"
          tag="span"
          scope="global"
        >
          <template #best
            ><b>{{ t('statistics.myReading.finished.insight.isBestYear', { year: bestYear.best.year }) }}</b></template
          >
          <template #ahead>{{ formatCount(bestYear.best.total - (bestYear.second?.total ?? 0)) }}</template>
          <template #other>{{ bestYear.second?.year }}</template>
        </i18n-t>
        <i18n-t v-else keypath="statistics.myReading.finished.insight.stillBest" tag="span" scope="global">
          <template #year
            ><b>{{ bestYear.best.year }}</b></template
          >
          <template #count>{{ formatCount(bestYear.best.total) }}</template>
        </i18n-t>
      </template>
      <i18n-t
        v-else
        :keypath="
          !goal
            ? 'statistics.myReading.finished.insight.noGoal'
            : finishedCount >= goal
              ? 'statistics.myReading.finished.insight.overGoal'
              : 'statistics.myReading.finished.insight.underGoal'
        "
        tag="span"
        scope="global"
      >
        <template #finished
          ><b>{{ finishedText }}</b></template
        >
        <template #times>{{ t('statistics.myReading.band.times', { count: goalTimes }) }}</template>
        <template #goal>{{ goal }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
