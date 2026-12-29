<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { CalendarRange } from '@lucide/vue'
import ChartDrillDown from '../../components/ChartDrillDown.vue'
import { columnIndexAtPixel, type ChartDrillDownTarget, type PixelChart } from '../../lib/chart-drill-down'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { chartStyle, verticalGradient } from '../../shared/lib/chart-style'
import { formatShare } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { lensLink } from '../lib/links'
import { yearLabelStep, yearRange } from '../lib/years'
import StatsLink from './StatsLink.vue'

const HUE = 90
/** "Recent" in the takeaway: published within this many years. */
const RECENT_YEARS = 10

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('published')
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')

const currentYear = new Date().getFullYear()
const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasData = computed(() => (data.value?.years.length ?? 0) > 0)
const range = computed(() => yearRange(data.value?.years ?? [], currentYear))
const labelStep = computed(() => yearLabelStep(range.value.years.length, isPhone.value ? 4 : 8))

const insight = computed(() => {
  const years = data.value?.years ?? []
  if (!years.length) return null
  const known = years.reduce((sum, year) => sum + year.books, 0)
  const since = currentYear - RECENT_YEARS
  const recent = years.filter((year) => year.year >= since).reduce((sum, year) => sum + year.books, 0)
  return { share: formatShare(recent, known), since: String(since), oldest: String(years[0]!.year) }
})

const option = computed(() => {
  const c = colors.value
  const { tooltip, axis, categoryAxis } = chartStyle(c)
  const { years, counts } = range.value
  const color = c.hue(HUE)
  const peak = Math.max(1, ...counts)
  const step = labelStep.value
  return {
    animationDuration: 500,
    grid: [
      { top: 10, left: 34, right: 8, bottom: 78 },
      { left: 34, right: 8, bottom: 22, height: 40 },
    ],
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: {
      ...tooltip,
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: c.border } },
      formatter: (params: Array<{ dataIndex: number }>) => {
        const i = params[0]?.dataIndex ?? 0
        return `<b>${years[i]}</b><br>${t('statistics.library.books', { count: counts[i] ?? 0 })}`
      },
    },
    xAxis: [
      { type: 'category', gridIndex: 0, data: years, show: false },
      {
        type: 'category',
        gridIndex: 1,
        data: years,
        ...categoryAxis,
        axisLabel: { ...axis.axisLabel, interval: (_index: number, value: string) => Number(value) % step === 0 },
      },
    ],
    yAxis: [
      { type: 'value', gridIndex: 0, ...axis, splitNumber: 3, minInterval: 1 },
      { type: 'category', gridIndex: 1, data: [''], show: false },
    ],
    // Shaded by the square root, so a few crowded years do not wash out the rest.
    visualMap: {
      show: false,
      seriesIndex: 1,
      min: 0,
      max: Math.sqrt(peak),
      inRange: { color: [withAlpha(c.mutedForeground, 0.14), withAlpha(color, 0.5), color] },
    },
    series: [
      {
        type: 'line',
        data: counts,
        smooth: 0.3,
        smoothMonotone: 'x',
        symbol: 'none',
        silent: true,
        lineStyle: { width: 2, color },
        areaStyle: { color: verticalGradient(color, 0.28) },
      },
      {
        type: 'heatmap',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: counts.map((count, i) => [i, 0, Math.sqrt(count)]),
        cursor: 'pointer',
        itemStyle: { borderColor: c.card, borderWidth: years.length > 160 ? 0 : 1, borderRadius: 2 },
        emphasis: { itemStyle: { borderColor: c.foreground, borderWidth: 1.5 } },
      },
    ],
  }
})

const targets = computed<ChartDrillDownTarget[]>(() =>
  range.value.years.flatMap((year, i) => {
    const count = range.value.counts[i] ?? 0
    return count > 0
      ? [
          {
            dataIndex: i,
            text: t('statistics.drillDown.entryBooks', { name: String(year), count }),
            to: lensLink({ kind: 'year', year }, libraryIds.value),
          },
        ]
      : []
  }),
)

function stripeAt(chart: PixelChart, x: number, y: number): number | null {
  return columnIndexAtPixel(chart, x, y, 1)
}

const unknownLink = computed(() => lensLink({ kind: 'year', year: null }, libraryIds.value))
</script>

<template>
  <StatisticsCard
    :title="t('statistics.library.published.title')"
    :icon="CalendarRange"
    :hue="HUE"
    :loading="loading && !data"
    :error="error && !data"
  >
    <StatisticsEmpty
      v-if="!hasData"
      :icon="CalendarRange"
      :title="t('statistics.library.published.empty.title')"
      :text="t('statistics.library.published.empty.text')"
    />
    <template v-else-if="data">
      <div class="relative min-h-[250px] flex-1 max-md:min-h-[230px]">
        <div class="absolute inset-0">
          <ChartDrillDown
            :option="option"
            :targets="targets"
            :label="t('statistics.library.published.linksLabel')"
            hit="pixel"
            :series-index="1"
            :index-at-pixel="stripeAt"
          />
        </div>
      </div>
      <div class="text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <StatsLink v-if="data.unknownCount > 0" :to="unknownLink">{{
          t('statistics.library.published.unknown', { count: data.unknownCount })
        }}</StatsLink>
        <span>{{ t('statistics.library.published.hint') }}</span>
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData || !insight">{{ t('statistics.library.published.insight.empty') }}</template>
      <i18n-t v-else keypath="statistics.library.published.insight.lead" tag="span" scope="global">
        <template #share
          ><b>{{ insight.share }}</b></template
        >
        <template #year>{{ insight.since }}</template>
        <template #oldest>{{ insight.oldest }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
