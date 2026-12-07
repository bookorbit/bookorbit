<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Timer } from '@lucide/vue'
import type { ActivitySessionDurationBucket, SessionLengthResponse } from '@bookorbit/types'
import AppChart from '@/components/charts/AppChart.vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { chartStyle } from '../../shared/lib/chart-style'
import { formatCount, formatMinutes, formatShare, formatShortDay, formatSpan, monthName, monthOf } from '../../shared/lib/format'

const BUCKETS: ActivitySessionDurationBucket[] = ['short', 'medium', 'long', 'extended']
const QUARTER_STARTS = new Set(['01', '04', '07', '10'])
/** Axis steps in seconds, so ticks land on whole minutes: 5m, 10m, 15m, 30m, 1h, 2h. */
const AXIS_STEPS = [300, 600, 900, 1800, 3600, 7200]

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<SessionLengthResponse>('session-length')
const colors = useStatisticsColors()

const total = computed(() => (data.value?.buckets ?? []).reduce((sum, b) => sum + b.totalSeconds, 0))
const hasData = computed(() => total.value > 0)

const rows = computed(() =>
  BUCKETS.map((bucket) => {
    const value = data.value?.buckets.find((b) => b.bucket === bucket) ?? { totalSeconds: 0, sessionsCount: 0 }
    return {
      bucket,
      label: t(`statistics.myReading.length.buckets.${bucket}`),
      width: `${total.value ? ((value.totalSeconds / total.value) * 100).toFixed(1) : 0}%`,
      share: formatShare(value.totalSeconds, total.value),
      sessions: formatCount(value.sessionsCount),
      seconds: value.totalSeconds,
    }
  }),
)
const topBucket = computed(() => rows.value.reduce((a, b) => (b.seconds > a.seconds ? b : a), rows.value[0]!))

const option = computed(() => {
  const c = colors.value
  const { tooltip, axis, categoryAxis } = chartStyle(c)
  const weeks = data.value?.weeks ?? []
  const peak = Math.max(0, ...weeks.map((w) => w.typicalSeconds ?? 0))
  const step = AXIS_STEPS.find((s) => peak / s <= 3) ?? AXIS_STEPS[AXIS_STEPS.length - 1]!
  return {
    animationDuration: 500,
    grid: { top: 8, left: 34, right: 8, bottom: 20 },
    tooltip: {
      ...tooltip,
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: c.border } },
      formatter: (params: Array<{ dataIndex: number }>) => {
        const week = weeks[params[0]?.dataIndex ?? 0]
        if (!week) return ''
        return `<b>${t('statistics.myReading.length.weekOf', { date: formatShortDay(week.weekStart) })}</b><br>${t('statistics.myReading.length.typicalTip', { time: formatSpan(week.typicalSeconds) })}<br><span style="color:${c.mutedForeground}">${t('statistics.myReading.length.weekTip', { sessions: t('statistics.myReading.sessionCount', { count: week.sessionsCount }), time: formatSpan(week.totalSeconds) })}</span>`
      },
    },
    xAxis: {
      type: 'category',
      data: weeks.map((w) => w.weekStart),
      boundaryGap: false,
      ...categoryAxis,
      axisLabel: {
        ...axis.axisLabel,
        interval: (_index: number, value: string) => value.slice(8, 10) <= '07' && QUARTER_STARTS.has(value.slice(5, 7)),
        formatter: (value: string) => monthName(monthOf(value), 'short'),
      },
    },
    yAxis: {
      type: 'value',
      ...axis,
      min: 0,
      max: Math.max(step, Math.ceil(peak / step) * step),
      interval: step,
      axisLabel: { ...axis.axisLabel, formatter: (value: number) => (value >= 3600 ? formatSpan(value) : formatMinutes(value)) },
    },
    series: [
      {
        type: 'line',
        data: weeks.map((w) => w.typicalSeconds),
        smooth: 0.3,
        smoothMonotone: 'x',
        symbol: 'none',
        connectNulls: true,
        lineStyle: { width: 2, color: c.accent },
        areaStyle: { color: withAlpha(c.accent, 0.12) },
      },
    ],
  }
})
</script>

<template>
  <StatisticsCard :title="t('statistics.myReading.length.title')" :icon="Timer" :hue="337" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="Timer"
      :title="t('statistics.myReading.length.empty.title')"
      :text="t('statistics.myReading.length.empty.text')"
    />
    <template v-else>
      <div class="grid gap-1.5">
        <div
          v-for="row in rows"
          :key="row.bucket"
          class="text-foreground grid h-6 grid-cols-[86px_minmax(0,1fr)_118px] items-center gap-2.5 text-[12.5px]"
        >
          <span>{{ row.label }}</span>
          <span class="bg-muted relative h-3 rounded-[4px]">
            <i class="bg-primary absolute inset-y-0 start-0 rounded-[4px]" :style="{ width: row.width }" />
          </span>
          <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums">
            <i18n-t keypath="statistics.myReading.length.rowValue" tag="span" scope="global">
              <template #share
                ><b class="text-foreground font-semibold">{{ row.share }}</b></template
              >
              <template #sessions>{{ row.sessions }}</template>
            </i18n-t>
          </span>
        </div>
      </div>
      <div class="text-muted-foreground mt-3.5 text-xs">{{ t('statistics.myReading.length.weekly') }}</div>
      <div class="relative min-h-[96px] flex-1">
        <AppChart :option="option" autoresize class="absolute inset-0" />
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData">{{ t('statistics.myReading.length.insight.empty') }}</template>
      <i18n-t v-else :keypath="`statistics.myReading.length.insight.${topBucket.bucket}`" tag="span" scope="global">
        <template #typical
          ><b>{{ formatSpan(data?.typicalSeconds ?? 0) }}</b></template
        >
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
