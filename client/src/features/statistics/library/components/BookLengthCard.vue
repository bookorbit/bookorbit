<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Ruler } from '@lucide/vue'
import type { LibraryStatsLengthCurve, StatisticsLens } from '@bookorbit/types'
import ChartDrillDown from '../../components/ChartDrillDown.vue'
import type { ChartDrillDownTarget, PixelChart } from '../../lib/chart-drill-down'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { CHART_FONT, chartStyle, verticalGradient } from '../../shared/lib/chart-style'
import { formatCount } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { formatListening } from '../lib/format'
import { binAtValue, lengthBins } from '../lib/length'
import { lensLink } from '../lib/links'
import StatsLink from './StatsLink.vue'

type Measure = 'pages' | 'hours'

const HUE = 337
const HOUR = 3600

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('length')
const colors = useStatisticsColors()
const chosen = ref<Measure>('pages')

const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasPages = computed(() => (data.value?.pages.count ?? 0) > 0)
const hasHours = computed(() => (data.value?.listening.count ?? 0) > 0)
const hasData = computed(() => hasPages.value || hasHours.value)
const measure = computed<Measure>(() => (!hasPages.value ? 'hours' : !hasHours.value ? 'pages' : chosen.value))
const curve = computed<LibraryStatsLengthCurve | null>(() =>
  data.value ? (measure.value === 'pages' ? data.value.pages : data.value.listening) : null,
)
/** Seconds become hours on the hours curve; pages stay pages. */
const scale = computed(() => (measure.value === 'pages' ? 1 : HOUR))

const measureOptions = computed(() => [
  { value: 'pages' as const, label: t('statistics.library.length.measure.pages') },
  { value: 'hours' as const, label: t('statistics.library.length.measure.hours') },
])

const bins = computed(() => (curve.value ? lengthBins(curve.value, scale.value) : []))
const lastStart = computed(() => bins.value.at(-1)?.low ?? 0)

function rangeText(low: number, high: number | null): string {
  if (measure.value === 'pages') {
    return high === null
      ? t('statistics.library.length.pagesFrom', { low: formatCount(low) })
      : t('statistics.library.length.pagesRange', { low: formatCount(low), high: formatCount(high - 1) })
  }
  return high === null
    ? t('statistics.library.length.hoursFrom', { low: formatCount(low) })
    : t('statistics.library.length.hoursRange', { low: formatCount(low), high: formatCount(high) })
}

function countText(count: number): string {
  return measure.value === 'pages' ? t('statistics.library.books', { count }) : t('statistics.library.audiobooks', { count })
}

function axisText(value: number): string {
  const shown = formatCount(Math.min(value, lastStart.value))
  const text = measure.value === 'pages' ? shown : t('statistics.library.length.hoursAxis', { value: shown })
  return value >= lastStart.value && value > 0 ? t('statistics.library.length.orMore', { value: text }) : text
}

function typicalText(value: number): string {
  return measure.value === 'pages' ? formatCount(value) : formatListening(value * HOUR)
}

const option = computed(() => {
  const c = colors.value
  const { tooltip, axis } = chartStyle(c)
  const color = c.hue(HUE)
  const k = curve.value
  const list = bins.value
  const step = list[0] ? (list[0].high ?? list[0].low) - list[0].low : 1
  const max = (list.at(-1)?.low ?? 0) + step
  const unit = scale.value
  const marks = k && k.median !== null && k.p25 !== null && k.p75 !== null
  return {
    animationDuration: 500,
    grid: { top: 26, left: 34, right: 14, bottom: 22 },
    tooltip: {
      ...tooltip,
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: c.border } },
      formatter: (params: Array<{ dataIndex: number }>) => {
        const bin = list[params[0]?.dataIndex ?? 0]
        return bin ? `<b>${rangeText(bin.low, bin.high)}</b><br>${countText(bin.books)}` : ''
      },
    },
    xAxis: { type: 'value', min: 0, max, ...axis, splitLine: { show: false }, axisLabel: { ...axis.axisLabel, formatter: axisText } },
    yAxis: { type: 'value', ...axis, splitNumber: 3, minInterval: 1 },
    series: [
      {
        type: 'line',
        data: list.map((bin) => [bin.low + step / 2, bin.books]),
        smooth: 0.45,
        smoothMonotone: 'x',
        symbol: 'none',
        lineStyle: { width: 2, color },
        areaStyle: { color: verticalGradient(color, 0.32) },
        markArea: marks
          ? { silent: true, itemStyle: { color: withAlpha(color, 0.13) }, data: [[{ xAxis: k.p25! / unit }, { xAxis: k.p75! / unit }]] }
          : undefined,
        markLine: marks
          ? {
              silent: true,
              symbol: 'none',
              lineStyle: { color: c.foreground, type: 'dashed', width: 1 },
              label: {
                color: c.foreground,
                fontSize: 11,
                fontFamily: CHART_FONT,
                formatter: t('statistics.library.length.typical', { value: typicalText(k.median! / unit) }),
              },
              data: [{ xAxis: k.median! / unit }],
            }
          : undefined,
      },
    ],
  }
})

function lensFor(low: number, high: number | null): StatisticsLens {
  return measure.value === 'pages' ? { kind: 'pages', range: { low, high } } : { kind: 'hours', range: { low, high } }
}

const targets = computed<ChartDrillDownTarget[]>(() =>
  bins.value.flatMap((bin, index) =>
    bin.books > 0
      ? [
          {
            dataIndex: index,
            text: t('statistics.drillDown.entryBooks', { name: rangeText(bin.low, bin.high), count: bin.books }),
            to: lensLink(lensFor(bin.low, bin.high), libraryIds.value),
          },
        ]
      : [],
  ),
)

function binAt(chart: PixelChart, x: number, y: number): number | null {
  if (!chart.containPixel({ gridIndex: 0 }, [x, y])) return null
  const raw = chart.convertFromPixel({ gridIndex: 0 }, [x, y])
  return Array.isArray(raw) ? binAtValue(bins.value, Number(raw[0])) : null
}

const unknownLink = computed(() => lensLink({ kind: 'pages', range: null }, libraryIds.value))

const insight = computed(() => {
  const k = curve.value
  if (!k || k.median === null || k.p25 === null || k.p75 === null) return null
  if (measure.value === 'pages') return { median: k.median, low: formatCount(k.p25), high: formatCount(k.p75) }
  return { median: k.median, time: formatListening(k.median), low: formatListening(k.p25), high: formatListening(k.p75) }
})
</script>

<template>
  <StatisticsCard :title="t('statistics.library.length.title')" :icon="Ruler" :hue="HUE" :loading="loading && !data" :error="error && !data">
    <template v-if="hasPages && hasHours" #controls>
      <StatisticsSegmented v-model="chosen" :options="measureOptions" :label="t('statistics.library.length.measure.label')" />
    </template>

    <StatisticsEmpty
      v-if="!hasData"
      :icon="Ruler"
      :title="t('statistics.library.length.empty.title')"
      :text="t('statistics.library.length.empty.text')"
    />
    <template v-else-if="data">
      <div class="relative min-h-[250px] flex-1 max-md:min-h-[220px]">
        <div class="absolute inset-0">
          <ChartDrillDown
            :key="measure"
            :option="option"
            :targets="targets"
            :label="measure === 'pages' ? t('statistics.library.length.linksPages') : t('statistics.library.length.linksHours')"
            hit="pixel"
            :index-at-pixel="binAt"
          />
        </div>
      </div>
      <div class="text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <template v-if="measure === 'pages'">
          <StatsLink v-if="data.pagesUnknown > 0" :to="unknownLink">{{
            t('statistics.library.length.pagesUnknown', { count: data.pagesUnknown })
          }}</StatsLink>
        </template>
        <span v-else>{{ t('statistics.library.length.audiobooksKnown', { count: data.listening.count }) }}</span>
        <span>{{ t('statistics.library.length.hint') }}</span>
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData || !insight">{{ t('statistics.library.length.insight.empty') }}</template>
      <i18n-t v-else-if="measure === 'pages'" keypath="statistics.library.length.insight.pages" tag="span" scope="global">
        <template #pages
          ><b>{{ t('statistics.library.length.pageCount', { count: insight.median }) }}</b></template
        >
        <template #low>{{ insight.low }}</template>
        <template #high>{{ insight.high }}</template>
      </i18n-t>
      <i18n-t v-else keypath="statistics.library.length.insight.hours" tag="span" scope="global">
        <template #time
          ><b>{{ insight.time }}</b></template
        >
        <template #low>{{ insight.low }}</template>
        <template #high>{{ insight.high }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
