<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { TrendingUp } from '@lucide/vue'
import type { StatisticsLens } from '@bookorbit/types'
import { formatDate } from '@/i18n/formatters'
import ChartDrillDown from '../../components/ChartDrillDown.vue'
import { columnIndexAtPixel, type ChartDrillDownTarget, type PixelChart } from '../../lib/chart-drill-down'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import StatisticsSegmented from '../../shared/components/StatisticsSegmented.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { CHART_FONT, chartStyle, escapeHtml, swatchHtml, verticalGradient } from '../../shared/lib/chart-style'
import { formatCount } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { formatFileFormat } from '../lib/format'
import { growthView, peakMonth, runningTotals, type GrowthRange, type GrowthSplit } from '../lib/growth'
import { lensLink } from '../lib/links'

/** Months with no more than this many bars get a value label over each and a dot on the line. */
const LABELLED_BARS = 14

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('growth')
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')
const range = ref<GrowthRange>('1y')
const chosenSplit = ref<GrowthSplit>('total')

const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasData = computed(() => (data.value?.months.length ?? 0) > 0)
const canSplit = computed(() => (data.value?.formats.length ?? 0) > 0)
const split = computed<GrowthSplit>(() => (canSplit.value ? chosenSplit.value : 'total'))

const rangeOptions = computed(() => [
  { value: '1y' as const, label: t('statistics.library.growth.range.oneYear') },
  { value: '5y' as const, label: t('statistics.library.growth.range.fiveYears') },
  { value: 'all' as const, label: t('statistics.library.growth.range.all') },
])
const splitOptions = computed(() => [
  { value: 'total' as const, label: t('statistics.library.growth.split.total') },
  { value: 'format' as const, label: t('statistics.library.growth.split.format') },
])

const view = computed(() => (data.value ? growthView(data.value, range.value, split.value) : null))

function monthDate(month: string): Date {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 15, 12))
}

function bucketLabel(key: string, index: number): string {
  if (key.length === 4) return key
  const date = monthDate(key)
  // The year rides on January and on the first bar, so a run of months says which year it is in.
  return index === 0 || key.endsWith('-01')
    ? formatDate(date, { timeZone: 'UTC', month: 'short', year: '2-digit' })
    : formatDate(date, { timeZone: 'UTC', month: 'short' })
}

function bucketTitle(key: string): string {
  return key.length === 4 ? key : formatDate(monthDate(key), { timeZone: 'UTC', month: 'long', year: 'numeric' })
}

const groupNames = computed(() =>
  split.value === 'total'
    ? [t('statistics.library.growth.added')]
    : [...(data.value?.formats ?? []).map(formatFileFormat), t('statistics.library.growth.other')],
)

const groupColors = computed(() => {
  const c = colors.value
  return split.value === 'total' ? [withAlpha(c.accent, 0.6)] : [c.accent, c.second, c.hue(-110), withAlpha(c.mutedForeground, 0.7)]
})

function groupColor(index: number): string {
  const list = groupColors.value
  return index === groupNames.value.length - 1 && split.value === 'format' ? list.at(-1)! : (list[index] ?? list.at(-1)!)
}

const legend = computed(() => {
  const v = view.value
  if (!v || split.value === 'total') return []
  return groupNames.value.map((name, i) => ({
    name,
    color: groupColor(i),
    count: v.buckets.reduce((sum, bucket) => sum + (bucket.counts[i] ?? 0), 0),
  }))
})

/** Index of the first bar series: the bars come after the line (and, by format, after the stacked totals). */
const barSeriesIndex = computed(() => (split.value === 'total' ? 1 : groupNames.value.length + 1))

const option = computed(() => {
  const c = colors.value
  const v = view.value
  if (!v) return {}
  const { tooltip, axis, categoryAxis } = chartStyle(c)
  const keys = v.buckets.map((bucket) => bucket.key)
  const labels = keys.map(bucketLabel)
  const totals = runningTotals(v)
  const river = split.value === 'format'
  const few = keys.length <= LABELLED_BARS
  const names = groupNames.value
  return {
    animationDuration: 500,
    grid: [
      { top: 10, left: 44, right: 16, height: '48%' },
      { left: 44, right: 16, bottom: 22, height: '26%' },
    ],
    tooltip: {
      ...tooltip,
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: withAlpha(c.mutedForeground, 0.08) } },
      formatter: (params: Array<{ dataIndex: number }>) => {
        const i = params[0]?.dataIndex ?? 0
        const bucket = v.buckets[i]
        if (!bucket) return ''
        const lines = bucket.counts
          .map((count, g) =>
            count
              ? `<br>${swatchHtml(groupColor(g))}${escapeHtml(names[g] ?? '')} <span style="color:${c.mutedForeground}">${formatCount(count)}</span>`
              : '',
          )
          .join('')
        const empty = `<br><span style="color:${c.mutedForeground}">${escapeHtml(t('statistics.library.growth.nothingAdded'))}</span>`
        const all = `<br><span style="color:${c.mutedForeground}">${escapeHtml(t('statistics.library.growth.inAll', { count: totals[i] ?? 0 }))}</span>`
        return `<b>${escapeHtml(bucketTitle(bucket.key))}</b>${lines || empty}${all}`
      },
    },
    xAxis: [
      { type: 'category', gridIndex: 0, data: labels, show: false },
      {
        type: 'category',
        gridIndex: 1,
        data: labels,
        ...categoryAxis,
        axisLabel: { ...axis.axisLabel, interval: isPhone.value && labels.length > 7 ? 2 : 'auto' },
      },
    ],
    yAxis: [
      { type: 'value', gridIndex: 0, ...axis, splitNumber: 3, minInterval: 1 },
      { type: 'value', gridIndex: 1, show: false },
    ],
    series: [
      ...(river
        ? names.map((_, g) => {
            const color = groupColor(g)
            return {
              type: 'line',
              stack: 'held',
              data: runningTotals(v, g),
              symbol: 'none',
              silent: true,
              lineStyle: { width: 1.5, color },
              itemStyle: { color },
              areaStyle: { color: withAlpha(color, 0.5) },
            }
          })
        : []),
      {
        type: 'line',
        data: river ? [] : totals,
        symbol: 'circle',
        symbolSize: 5,
        showSymbol: few,
        silent: true,
        lineStyle: { width: 2, color: c.accent },
        itemStyle: { color: c.accent },
        areaStyle: { color: verticalGradient(c.accent, 0.22) },
        endLabel: {
          show: !river,
          formatter: () => formatCount(totals.at(-1) ?? 0),
          color: c.foreground,
          fontWeight: 600,
          fontSize: 12,
          fontFamily: CHART_FONT,
          offset: [-34, -12],
        },
      },
      ...names.map((_, g) => ({
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        stack: 'added',
        data: v.buckets.map((bucket) => bucket.counts[g] ?? 0),
        barMaxWidth: 30,
        cursor: 'pointer',
        itemStyle: { color: groupColor(g), borderRadius: g === names.length - 1 ? [3, 3, 0, 0] : 0 },
        label:
          !river && few
            ? {
                show: true,
                position: 'top',
                color: c.mutedForeground,
                fontSize: 11,
                fontFamily: CHART_FONT,
                formatter: (p: { value: number }) => (p.value ? formatCount(p.value) : ''),
              }
            : { show: false },
      })),
    ],
  }
})

/** The books behind a bar: a month, or a whole year; a year bar holding part of its year opens nothing. */
function bucketLens(bucket: { month: string | null; year: number | null }): StatisticsLens | null {
  if (bucket.month) return { kind: 'added', month: bucket.month }
  return bucket.year === null ? null : { kind: 'added', year: bucket.year }
}

const targets = computed<ChartDrillDownTarget[]>(() => {
  const v = view.value
  if (!v) return []
  return v.buckets.flatMap((bucket, index) => {
    const lens = bucketLens(bucket)
    return lens && bucket.added > 0
      ? [
          {
            dataIndex: index,
            text: t('statistics.drillDown.entryBooks', { name: bucketTitle(bucket.key), count: bucket.added }),
            to: lensLink(lens, libraryIds.value),
          },
        ]
      : []
  })
})

function columnAt(chart: PixelChart, x: number, y: number): number | null {
  return columnIndexAtPixel(chart, x, y, 1) ?? columnIndexAtPixel(chart, x, y, 0)
}

const insight = computed(() => {
  const d = data.value
  if (!d) return null
  const peak = peakMonth(d)
  if (!peak) return null
  const total = d.before.added + d.months.reduce((sum, month) => sum + month.added, 0)
  return { count: peak.added, total, month: bucketTitle(peak.month) }
})
</script>

<template>
  <StatisticsCard :title="t('statistics.library.growth.title')" :icon="TrendingUp" :hue="150" :loading="loading && !data" :error="error && !data">
    <template v-if="hasData" #controls>
      <div class="flex flex-wrap items-center gap-2">
        <StatisticsSegmented v-model="range" :options="rangeOptions" :label="t('statistics.library.growth.range.label')" />
        <StatisticsSegmented v-if="canSplit" v-model="chosenSplit" :options="splitOptions" :label="t('statistics.library.growth.split.label')" />
      </div>
    </template>

    <StatisticsEmpty
      v-if="!hasData"
      :icon="TrendingUp"
      :title="t('statistics.library.growth.empty.title')"
      :text="t('statistics.library.growth.empty.text')"
    />
    <template v-else>
      <div class="relative min-h-[250px] flex-1 max-md:min-h-[230px]">
        <div class="absolute inset-0">
          <ChartDrillDown
            :key="`${range}-${split}`"
            :option="option"
            :targets="targets"
            :label="view?.byYear ? t('statistics.library.growth.linksLabelYears') : t('statistics.library.growth.linksLabel')"
            hit="pixel"
            :series-index="barSeriesIndex"
            :index-at-pixel="columnAt"
          />
        </div>
      </div>
      <div class="text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <div class="flex flex-wrap gap-x-3.5 gap-y-1">
          <span v-for="item in legend" :key="item.name" class="text-foreground inline-flex items-center gap-1.5"
            ><i class="size-2.5 rounded-[3px]" :style="{ background: item.color }" aria-hidden="true" />{{ item.name
            }}<em class="text-muted-foreground not-italic tabular-nums">{{ formatCount(item.count) }}</em></span
          >
        </div>
        <span v-if="targets.length > 0">{{ t('statistics.library.growth.hint') }}</span>
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData || !insight">{{ t('statistics.library.growth.insight.empty') }}</template>
      <i18n-t v-else keypath="statistics.library.growth.insight.peak" tag="span" scope="global">
        <template #books
          ><b>{{ t('statistics.library.growth.peakBooks', { count: insight.count, total: insight.total }) }}</b></template
        >
        <template #month>{{ insight.month }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
