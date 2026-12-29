<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import type { ReadingTimelineDay } from '@bookorbit/types'
import { useShellVirtualizer } from '@/features/reading-history/composables/useShellVirtualizer'
import TimelineDaySection from './TimelineDaySection.vue'
import TimelineGap from './TimelineGap.vue'
import TimelineMonthHeader from './TimelineMonthHeader.vue'
import { rowForDay, type TimelineRow } from '../lib/timeline-rows'

const HEADER_HEIGHT = 38
const GAP_HEIGHT = 48
/** The `@xl` container width the rows change their layout at. */
const NARROW_BELOW = 576
const FLASH_MS = 1400

const props = defineProps<{
  rows: TimelineRow[]
  days: ReadonlyMap<string, ReadingTimelineDay>
  fullDays: ReadonlyMap<string, ReadingTimelineDay>
  busyDays: Set<string>
  dayFailed: (index: number) => boolean
}>()

const emit = defineEmits<{
  /** Days in or near view, as positions in the list of days. */
  range: [start: number, end: number]
  /** The day at the top of the screen. */
  current: [day: string]
  retry: []
}>()

const listEl = ref<HTMLElement | null>(null)
const { width } = useElementSize(listEl)
const narrow = computed(() => width.value > 0 && width.value < NARROW_BELOW)
const count = computed(() => props.rows.length)
const flashDay = ref<string | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | null = null

function estimateSize(index: number): number {
  const row = props.rows[index]
  if (row?.kind === 'month') return HEADER_HEIGHT
  if (row?.kind === 'gap') return GAP_HEIGHT
  const lines = Math.max(1, row?.lines ?? 1)
  return narrow.value ? 48 + lines * 62 : 48 + lines * 50
}

const { virtualizer, items, totalSize, scrollMargin, listScrollTop, measureElement, scrollToIndex } = useShellVirtualizer({
  listEl,
  count,
  estimateSize,
  getItemKey: (index) => props.rows[index]?.key ?? String(index),
  overscan: 4,
  scrollPaddingStart: HEADER_HEIGHT,
})

/** Days the reader has clicked in, whose height then changes under the reader's own hand. */
const touched = new Set<string>()

/**
 * Whether the page scrolls along when a row changes height. A day that loads above the reading line
 * must not push what is being read, while opening a line should unfold downwards from where it was
 * clicked. The default compares with the top of the screen, which the pinned month covers.
 */
virtualizer.value.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
  const line = (instance.scrollOffset ?? 0) + HEADER_HEIGHT
  return touched.has(String(item.key)) ? item.end <= line : item.start < line
}

const entries = computed(() =>
  items.value.flatMap((item) => {
    const row = props.rows[item.index]
    return row ? [{ row, index: item.index, start: item.start - scrollMargin.value }] : []
  }),
)

/** The month at the top of the screen, pinned over its days and pushed up by the next month's heading. */
const pinned = computed(() => {
  const top = listScrollTop.value
  if (top <= 0) return null
  const at = items.value.findIndex((item) => item.end - scrollMargin.value > top + 1)
  if (at === -1) return null
  for (let index = items.value[at]!.index; index >= 0; index--) {
    const row = props.rows[index]
    if (row?.kind !== 'month') continue
    if (index === items.value[at]!.index) return null
    const next = items.value.slice(at + 1).find((item) => props.rows[item.index]?.kind === 'month')
    const room = next ? next.start - scrollMargin.value - top : HEADER_HEIGHT
    return { month: row.month, offset: Math.min(0, room - HEADER_HEIGHT) }
  }
  return null
})

const currentDay = computed(() => {
  const line = Math.max(0, listScrollTop.value) + HEADER_HEIGHT * 2
  const at = items.value.find((item) => props.rows[item.index]?.kind === 'day' && item.end - scrollMargin.value > line)
  const row = at ? props.rows[at.index] : undefined
  return row?.kind === 'day' ? row.day : null
})

watch(
  currentDay,
  (day) => {
    if (day) emit('current', day)
  },
  { immediate: true },
)

watch(
  entries,
  (visible) => {
    const indexes = visible.flatMap(({ row }) => (row.kind === 'day' ? [row.index] : []))
    if (indexes.length) emit('range', Math.min(...indexes), Math.max(...indexes))
  },
  { immediate: true },
)

/** Jumps to a day (`YYYY-MM-DD`), the quiet run it falls in, or a month (`YYYY-MM`). */
function scrollToDay(target: string) {
  const index = rowForDay(props.rows, target)
  const row = props.rows[index]
  if (!row) return
  // A month's heading, a row above, lands exactly where the pinned one sits.
  scrollToIndex(row.kind === 'month' ? Math.min(index + 1, props.rows.length - 1) : index)
  if (row.kind !== 'day') return
  flashDay.value = row.day
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    flashDay.value = null
  }, FLASH_MS)
}

onBeforeUnmount(() => {
  if (flashTimer) clearTimeout(flashTimer)
})

function handleListClick(event: MouseEvent) {
  const day = (event.target as HTMLElement).closest<HTMLElement>('[data-day]')?.dataset.day
  if (day) touched.add(day)
}

function handleRetry() {
  emit('retry')
}

defineExpose({ scrollToDay })
</script>

<template>
  <!-- The virtualizer holds the page still as days load; the browser's own scroll anchoring would move it a second time. -->
  <div ref="listEl" class="@container relative [overflow-anchor:none]" data-timeline-list @click.capture="handleListClick">
    <div v-if="pinned" class="sticky -top-(--shell-gap) z-[3] -mx-1 -mb-[38px] h-[38px] overflow-hidden @xl:-mx-2" aria-hidden="true">
      <TimelineMonthHeader :month="pinned.month" :style="{ transform: `translateY(${pinned.offset}px)` }" />
    </div>
    <div class="relative" :style="{ height: `${totalSize}px` }">
      <div
        v-for="{ row, index, start } in entries"
        :key="row.key"
        :ref="measureElement"
        :data-index="index"
        class="absolute inset-x-0 top-0"
        :style="{ transform: `translateY(${start}px)` }"
      >
        <TimelineMonthHeader v-if="row.kind === 'month'" :month="row.month" class="-mx-1 @xl:-mx-2" />
        <TimelineGap v-else-if="row.kind === 'gap'" :from="row.from" :to="row.to" :days="row.days" />
        <TimelineDaySection
          v-else
          :day-key="row.day"
          :day="days.get(row.day) ?? null"
          :full-day="fullDays.get(row.day) ?? null"
          :busy="busyDays.has(row.day)"
          :failed="dayFailed(row.index)"
          :lines="row.lines"
          :flash="flashDay === row.day"
          @retry="handleRetry"
        />
      </div>
    </div>
  </div>
</template>
