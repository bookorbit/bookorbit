<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { Headphones } from '@lucide/vue'
import type { ReadingCalendarResponse, ReadingStatsDevice } from '@bookorbit/types'
import AppChart from '@/components/charts/AppChart.vue'
import { formatNumber } from '@/i18n/formatters'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { useHoverTip } from '../../shared/composables/useHoverTip'
import { chartStyle, escapeHtml, swatchHtml } from '../../shared/lib/chart-style'
import { DEVICE_HUES, DEVICE_LABEL_KEYS, isKnownDevice } from '../lib/devices'
import { formatHours, formatShare, formatShareFloor, formatSpan, monthName } from '../../shared/lib/format'

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<ReadingCalendarResponse>('reading-calendar')
const colors = useStatisticsColors()
const tip = useHoverTip()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')

interface DeviceRow {
  device: ReadingStatsDevice
  name: string
  color: string
  reading: number
  listening: number
  total: number
}

const devices = computed<DeviceRow[]>(() => {
  const c = colors.value
  const byDevice = new Map<ReadingStatsDevice, { reading: number; listening: number }>()
  for (const part of data.value?.parts ?? []) {
    const device = isKnownDevice(part.device) ? part.device : 'unknown'
    const row = byDevice.get(device) ?? { reading: 0, listening: 0 }
    row[part.medium] += part.seconds
    byDevice.set(device, row)
  }
  return [...byDevice.entries()]
    .map(([device, v]) => {
      const hue = DEVICE_HUES[device]
      return {
        device,
        name: t(DEVICE_LABEL_KEYS[device]),
        color: hue === null ? withAlpha(c.mutedForeground, 0.8) : c.hue(hue),
        reading: v.reading,
        listening: v.listening,
        total: v.reading + v.listening,
      }
    })
    .filter((row) => row.total > 0)
    .sort((a, b) => b.total - a.total)
})

const total = computed(() => devices.value.reduce((sum, d) => sum + d.total, 0))
const reading = computed(() => devices.value.reduce((sum, d) => sum + d.reading, 0))
const listening = computed(() => devices.value.reduce((sum, d) => sum + d.listening, 0))
const hasData = computed(() => total.value > 0)

/** Month slots up to today: a year's months so far, or each month the rolling window touches. */
const months = computed(() => {
  const p = data.value?.period
  if (!p) return []
  const last = p.endDay < p.today ? p.endDay : p.today
  const result: string[] = []
  let cursor = p.startDay.slice(0, 7)
  while (cursor <= last.slice(0, 7)) {
    result.push(cursor)
    const [y, m] = cursor.split('-').map(Number) as [number, number]
    cursor = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  }
  return result
})

const perMonth = computed(() => {
  const index = new Map(months.value.map((m, i) => [m, i]))
  const byDevice = new Map<ReadingStatsDevice, number[]>(devices.value.map((d) => [d.device, months.value.map(() => 0)]))
  const listen = months.value.map(() => 0)
  for (const part of data.value?.parts ?? []) {
    const i = index.get(part.day.slice(0, 7))
    if (i === undefined) continue
    const device = isKnownDevice(part.device) ? part.device : 'unknown'
    const row = byDevice.get(device)
    if (row) row[i]! += part.seconds / 3600
    if (part.medium === 'listening') listen[i]! += part.seconds
  }
  return { byDevice, listen }
})

const peakListeningMonth = computed(() => {
  const listen = perMonth.value.listen
  const max = Math.max(0, ...listen)
  if (!max) return null
  const key = months.value[listen.indexOf(max)]!
  return monthName(Number(key.slice(5, 7)) - 1)
})

function shareOf(row: DeviceRow): string {
  return formatShareFloor(row.total, total.value)
}

function tipLines(row: DeviceRow) {
  const parts = [t('statistics.myReading.how.tipReading', { time: formatSpan(row.reading) })]
  if (row.listening) parts.push(t('statistics.myReading.how.tipListening', { time: formatSpan(row.listening) }))
  return { title: `${row.name} · ${shareOf(row)}`, lines: [{ text: parts.join(' · ') }] }
}

function rowFromEvent(event: Event): DeviceRow | null {
  const el = (event.target as Element | null)?.closest?.('[data-device]')
  const device = el?.getAttribute('data-device')
  return devices.value.find((d) => d.device === device) ?? null
}

function handleOver(event: MouseEvent) {
  const row = rowFromEvent(event)
  if (row) tip.show(event, tipLines(row))
  else tip.hide()
}

function handleMove(event: MouseEvent) {
  tip.move(event)
}

function handleLeave() {
  tip.hide()
}

function ariaFor(row: DeviceRow): string {
  const lines = tipLines(row)
  return `${lines.title}. ${lines.lines[0]!.text}`
}

const option = computed(() => {
  const c = colors.value
  const { tooltip, axis, categoryAxis } = chartStyle(c)
  const order = [...devices.value].reverse()
  const labels = months.value.map((m) => monthName(Number(m.slice(5, 7)) - 1, 'short'))
  return {
    animationDuration: 500,
    grid: { top: 8, left: 34, right: 4, bottom: 20 },
    xAxis: { type: 'category', data: labels, ...categoryAxis, axisLabel: { ...axis.axisLabel, interval: isPhone.value ? 2 : 0 } },
    yAxis: {
      type: 'value',
      ...axis,
      splitNumber: 3,
      axisLabel: { ...axis.axisLabel, formatter: (value: number) => formatNumber(value, { style: 'unit', unit: 'hour', unitDisplay: 'narrow' }) },
    },
    tooltip: {
      ...tooltip,
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: withAlpha(c.mutedForeground, 0.08) } },
      formatter: (params: Array<{ dataIndex: number; value: number; color: string; seriesName: string }>) => {
        const key = months.value[params[0]?.dataIndex ?? 0] ?? ''
        const head = `<b>${monthName(Number(key.slice(5, 7)) - 1)}</b>`
        return (
          head +
          [...params]
            .reverse()
            .filter((p) => p.value > 0.01)
            .map(
              (p) =>
                `<br>${swatchHtml(p.color)}${escapeHtml(p.seriesName)} <span style="color:${c.mutedForeground}">${formatSpan(p.value * 3600)}</span>`,
            )
            .join('')
        )
      },
    },
    series: order.map((row, i) => ({
      type: 'bar',
      stack: 'devices',
      name: row.name,
      data: (perMonth.value.byDevice.get(row.device) ?? []).map((v) => Number(v.toFixed(2))),
      barWidth: isPhone.value ? 12 : 20,
      itemStyle: { color: row.color, borderRadius: i === order.length - 1 ? [3, 3, 0, 0] : 0, borderColor: c.card, borderWidth: 0.5 },
    })),
  }
})
</script>

<template>
  <StatisticsCard :title="t('statistics.myReading.how.title')" :icon="Headphones" :hue="202" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="Headphones"
      :title="t('statistics.myReading.how.empty.title')"
      :text="t('statistics.myReading.how.empty.text')"
    />
    <template v-else>
      <div @mouseover="handleOver" @mousemove="handleMove" @mouseleave="handleLeave">
        <div class="flex h-[18px] gap-0.5 overflow-hidden rounded-md" role="img" :aria-label="t('statistics.myReading.how.ribbonLabel')">
          <i
            v-for="row in devices"
            :key="row.device"
            :data-device="row.device"
            class="block min-w-[3px]"
            :style="{ flex: `${row.total} 1 0`, background: row.color }"
          />
        </div>
        <ul class="m-0 mt-2.5 flex list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0">
          <li
            v-for="row in devices"
            :key="row.device"
            :data-device="row.device"
            :aria-label="ariaFor(row)"
            class="text-foreground inline-flex items-center gap-1.5 text-[12.5px] whitespace-nowrap"
          >
            <i class="size-2.5 flex-none rounded-[3px]" :style="{ background: row.color }" aria-hidden="true" />{{ row.name
            }}<span class="text-muted-foreground tabular-nums">{{ shareOf(row) }}</span>
          </li>
        </ul>
      </div>
      <div class="text-muted-foreground mt-3.5 text-xs">{{ t('statistics.myReading.how.monthly') }}</div>
      <div class="relative mt-1 min-h-[210px] flex-1 max-md:min-h-[180px]">
        <AppChart :option="option" :update-options="{ notMerge: true }" autoresize class="absolute inset-0" />
      </div>
      <div class="text-muted-foreground mt-3.5 text-xs">{{ t('statistics.myReading.how.split') }}</div>
      <div class="flex h-2 gap-0.5 overflow-hidden rounded-[5px]" aria-hidden="true">
        <i class="block h-full" :style="{ width: `${(reading / total) * 100}%`, background: colors.accent }" />
        <i class="block h-full" :style="{ width: `${(listening / total) * 100}%`, background: colors.second }" />
      </div>
      <div class="text-foreground mt-2 flex justify-between text-[12.5px]">
        <span class="inline-flex items-center gap-1.5">
          <i class="size-2.5 flex-none rounded-[3px]" :style="{ background: colors.accent }" aria-hidden="true" />{{
            t('statistics.myReading.medium.reading')
          }}
          <em class="text-muted-foreground not-italic">{{ formatHours(reading) }} · {{ formatShare(reading, total) }}</em>
        </span>
        <span class="inline-flex items-center gap-1.5">
          <i class="size-2.5 flex-none rounded-[3px]" :style="{ background: colors.second }" aria-hidden="true" />{{
            t('statistics.myReading.medium.listening')
          }}
          <em class="text-muted-foreground not-italic">{{ formatHours(listening) }} · {{ formatShare(listening, total) }}</em>
        </span>
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData">{{ t('statistics.myReading.how.insight.empty') }}</template>
      <i18n-t
        v-else
        :keypath="peakListeningMonth ? 'statistics.myReading.how.insight.carriesPeak' : 'statistics.myReading.how.insight.carries'"
        tag="span"
        scope="global"
      >
        <template #device
          ><b>{{ devices[0]!.name }}</b></template
        >
        <template #share>{{ formatShare(devices[0]!.total, total) }}</template>
        <template #listening>{{ formatShare(listening, total) }}</template>
        <template #month>{{ peakListeningMonth }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
