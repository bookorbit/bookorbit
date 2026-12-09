<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRouter } from 'vue-router'

import AppChart from '@/components/charts/AppChart.vue'
import { useOpenInNewTab } from '@/composables/useOpenInNewTab'
import {
  categoryIndexAtPixel,
  nextTargetPosition,
  windowShowing,
  type ChartDrillDownHit,
  type ChartDrillDownTarget,
  type PixelChart,
} from '../lib/chart-drill-down'

/**
 * A chart whose entries open pages. A click opens the entry (Ctrl/Cmd+click a new tab). A touch
 * shows the tooltip first and opens on a second tap of the same entry, so a number can be read
 * without leaving. Keyboard and screen readers get one Tab stop holding a hidden link per entry:
 * arrows move between them, the chart's tooltip follows focus, Enter opens.
 */
const props = withDefaults(
  defineProps<{
    option: Record<string, unknown>
    /** In reading order, the order the arrow keys move through. */
    targets: ChartDrillDownTarget[]
    label: string
    hit: ChartDrillDownHit
    /** The series whose entries open pages. */
    seriesIndex?: number
    /** For `hit: 'pixel'`: the entry under a point of the chart, or null. */
    indexAtPixel?: (chart: PixelChart, x: number, y: number) => number | null
  }>(),
  { seriesIndex: 0, indexAtPixel: undefined },
)

interface ChartClickParams {
  componentType?: string
  seriesIndex?: number
  dataIndex?: number
  dataType?: string
  targetType?: string
  event?: { event?: Event }
}

interface ZrPointerEvent {
  offsetX: number
  offsetY: number
  event?: Event
}

interface DataZoomState {
  start?: number
  end?: number
  startValue?: number
  endValue?: number
}

const { t } = useI18n()
const router = useRouter()
const { openInNewTabIfRequested } = useOpenInNewTab()
const root = useTemplateRef<HTMLElement>('root')
const chartRef = useTemplateRef<InstanceType<typeof AppChart>>('chart')
const focusPosition = ref(0)
const rovingPosition = computed(() => Math.min(focusPosition.value, Math.max(props.targets.length - 1, 0)))

// A redrawn option replaces the last one whole, so a chart that switches between kinds keeps nothing of the old.
const UPDATE_OPTIONS = { notMerge: true }

let pointerType = 'mouse'
let armed: ChartDrillDownTarget | null = null
let shown: ChartDrillDownTarget | null = null

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

const chartOption = computed<Record<string, unknown>>(() => {
  const tooltip = props.option.tooltip as Record<string, unknown> | undefined
  const formatter = tooltip?.formatter
  if (typeof formatter !== 'function') return props.option
  return {
    ...props.option,
    tooltip: {
      ...tooltip,
      formatter: (...args: unknown[]) => {
        const html: unknown = formatter(...args)
        if (typeof html !== 'string' || !html || pointerType !== 'touch') return html
        return `${html}<br/><span style="font-size: 11px">${escapeHtml(t('statistics.drillDown.tapAgain'))}</span>`
      },
    },
  }
})

function chartApi() {
  return chartRef.value?.instance ?? null
}

function targetFor(dataIndex: number | null | undefined, dataType?: string): ChartDrillDownTarget | null {
  return props.targets.find((target) => target.dataIndex === dataIndex && (target.dataType ?? null) === (dataType ?? null)) ?? null
}

function targetKey(target: ChartDrillDownTarget): string {
  return `${target.dataType ?? 'item'}-${target.dataIndex}`
}

function entryPayload(target: ChartDrillDownTarget) {
  return { seriesIndex: props.seriesIndex, dataIndex: target.dataIndex, ...(target.dataType ? { dataType: target.dataType } : {}) }
}

function indexAt(x: number, y: number): number | null {
  const api = chartApi()
  if (!api) return null
  if (props.hit === 'category') return categoryIndexAtPixel(api, x, y)
  if (props.hit === 'pixel' && props.indexAtPixel) return props.indexAtPixel(api, x, y)
  return null
}

function scrollIntoView(dataIndex: number) {
  const api = chartApi()
  if (!api) return
  const zoom = (api.getOption() as { dataZoom?: DataZoomState[] }).dataZoom?.[0]
  if (!zoom) return
  // A pan stores the window as percentages and drops the values, so convert back to positions.
  const last = Math.max(props.targets.length - 1, 0)
  const start = zoom.startValue ?? (zoom.start === undefined ? null : Math.round((zoom.start / 100) * last))
  const end = zoom.endValue ?? (zoom.end === undefined ? null : Math.round((zoom.end / 100) * last))
  if (start === null || end === null) return
  const next = windowShowing({ start, end }, dataIndex)
  if (next) api.dispatchAction({ type: 'dataZoom', dataZoomIndex: 0, startValue: next.start, endValue: next.end })
}

function showEntry(target: ChartDrillDownTarget) {
  const api = chartApi()
  if (!api) return
  scrollIntoView(target.dataIndex)
  if (shown && targetKey(shown) !== targetKey(target)) api.dispatchAction({ type: 'downplay', ...entryPayload(shown) })
  api.dispatchAction({ type: 'highlight', ...entryPayload(target) })
  // ECharts places a tooltip from the series' node data only, so an edge is shown by its highlight.
  if (target.dataType === 'edge') api.dispatchAction({ type: 'hideTip' })
  else api.dispatchAction({ type: 'showTip', seriesIndex: props.seriesIndex, dataIndex: target.dataIndex })
  shown = target
}

function hideEntry() {
  const api = chartApi()
  if (!api) return
  if (shown) api.dispatchAction({ type: 'downplay', ...entryPayload(shown) })
  api.dispatchAction({ type: 'hideTip' })
  shown = null
}

function open(target: ChartDrillDownTarget | null, event: Event | undefined) {
  if (!target) return
  if (pointerType === 'touch' && (!armed || targetKey(armed) !== targetKey(target))) {
    armed = target
    showEntry(target)
    return
  }
  armed = null
  if (event instanceof MouseEvent && openInNewTabIfRequested(event, target.to)) return
  void router.push(target.to)
}

function handlePointerDown(event: PointerEvent) {
  pointerType = event.pointerType
}

function handleChartClick(params: ChartClickParams) {
  if (props.hit === 'item') {
    if (params.componentType === 'series' && params.seriesIndex === props.seriesIndex)
      open(targetFor(params.dataIndex, params.dataType), params.event?.event)
  } else if (props.hit === 'category' && params.componentType === 'yAxis' && params.targetType === 'axisLabel') {
    open(targetFor(params.dataIndex), params.event?.event)
  }
}

function handleZrClick(event: ZrPointerEvent) {
  if (props.hit === 'item') return
  const index = indexAt(event.offsetX, event.offsetY)
  if (index !== null) open(targetFor(index), event.event)
}

function handleZrMove(event: ZrPointerEvent) {
  if (props.hit === 'item') return
  const index = indexAt(event.offsetX, event.offsetY)
  if (index !== null && targetFor(index)) chartApi()?.getZr().setCursorStyle('pointer')
}

function handleLinkFocus(position: number) {
  focusPosition.value = position
  const target = props.targets[position]
  if (target) showEntry(target)
}

function handleLinkBlur() {
  hideEntry()
}

function handleLinkKeydown(event: KeyboardEvent) {
  const next = nextTargetPosition(rovingPosition.value, event.key, props.targets.length)
  if (next === null) return
  event.preventDefault()
  focusPosition.value = next
  root.value?.querySelectorAll<HTMLElement>('[data-drill-link]')[next]?.focus()
}
</script>

<template>
  <div ref="root" class="focus-within:ring-ring/50 relative h-full rounded-md focus-within:ring-[3px]" @pointerdown.capture="handlePointerDown">
    <AppChart
      ref="chart"
      :option="chartOption"
      :update-options="UPDATE_OPTIONS"
      autoresize
      style="height: 100%"
      @click="handleChartClick"
      @zr:click="handleZrClick"
      @zr:mousemove="handleZrMove"
    />
    <ul class="sr-only" :aria-label="label">
      <li v-for="(target, position) in targets" :key="targetKey(target)">
        <RouterLink
          data-drill-link
          :to="target.to"
          :tabindex="position === rovingPosition ? 0 : -1"
          @focus="handleLinkFocus(position)"
          @blur="handleLinkBlur"
          @keydown="handleLinkKeydown"
        >
          {{ target.text }}
        </RouterLink>
      </li>
    </ul>
  </div>
</template>
