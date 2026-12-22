<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import type { ReadingTimelineMonth } from '@bookorbit/types'
import { monthName } from '@/features/statistics/shared/lib/format'
import TimelineCalendarMonth from './TimelineCalendarMonth.vue'
import TimelineMonthSummary from './TimelineMonthSummary.vue'
import TimelineShadeLegend from './TimelineShadeLegend.vue'
import { useCalendarKeys } from '../composables/useCalendarKeys'

/** Beside the list: a year of days shaded by time, and the month the list is at. */
const props = defineProps<{
  seconds: Map<string, number>
  months: Map<string, ReadingTimelineMonth>
  today: string
  firstDay: string
  /** The day at the top of the list. */
  current: string
}>()

const emit = defineEmits<{ jump: [target: string] }>()

const { t } = useI18n()

const root = ref<HTMLElement | null>(null)
const year = ref(Number(props.current.slice(0, 4)))
const focused = ref<string | null>(null)
const firstYear = computed(() => Number(props.firstDay.slice(0, 4)))
const lastYear = computed(() => Number(props.today.slice(0, 4)))
const yearMonths = computed(() =>
  Array.from({ length: 12 }, (_, index) => ({ key: `${year.value}-${String(index + 1).padStart(2, '0')}`, name: monthName(index, 'short') })),
)
const summary = computed(() => props.months.get(props.current.slice(0, 7)) ?? null)
const tabStop = computed(() => {
  const candidate = focused.value ?? props.current
  if (Number(candidate.slice(0, 4)) === year.value) return candidate
  return year.value === lastYear.value ? props.today : `${year.value}-01-01`
})

// The calendar follows the list; paging through years by hand lasts until the list moves on.
watch(
  () => props.current,
  (day) => {
    year.value = Number(day.slice(0, 4))
    focused.value = null
  },
)

const handleKeydown = useCalendarKeys({
  root,
  first: () => `${firstYear.value}-01-01`,
  last: () => props.today,
  show: (day) => {
    year.value = Number(day.slice(0, 4))
    focused.value = day
  },
})

function handleOlder() {
  year.value--
}

function handleNewer() {
  year.value++
}

function handleJump(day: string) {
  emit('jump', day)
}

function handleMonth(event: MouseEvent) {
  const month = (event.currentTarget as HTMLElement).dataset.month
  if (month) emit('jump', month)
}
</script>

<template>
  <aside class="rounded-xl border border-border bg-card" :aria-label="t('readingTimeline.calendar.label')">
    <header class="flex h-[43px] items-center justify-between border-b border-border ps-[13px] pe-2">
      <h2 class="text-[13px] font-bold text-foreground tabular-nums" aria-live="polite">{{ year }}</h2>
      <span class="flex">
        <button
          type="button"
          class="grid size-[26px] place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:text-muted-foreground disabled:hover:bg-transparent"
          :disabled="year <= firstYear"
          :aria-label="t('readingTimeline.calendar.olderYear')"
          @click="handleOlder"
        >
          <ChevronLeft class="size-[15px] rtl:rotate-180" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="grid size-[26px] place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:text-muted-foreground disabled:hover:bg-transparent"
          :disabled="year >= lastYear"
          :aria-label="t('readingTimeline.calendar.newerYear')"
          @click="handleNewer"
        >
          <ChevronRight class="size-[15px] rtl:rotate-180" aria-hidden="true" />
        </button>
      </span>
    </header>
    <div ref="root" class="grid grid-cols-[repeat(3,max-content)] justify-between gap-y-1.5 px-[9px] pt-2.5 pb-1" @keydown="handleKeydown">
      <div
        v-for="month in yearMonths"
        :key="month.key"
        class="rounded-lg px-[5px] pt-[3px] pb-[5px]"
        :class="current.startsWith(month.key) && 'bg-muted/70'"
      >
        <button
          type="button"
          class="block rounded-sm text-[11px] leading-[17px] font-semibold focus-visible:outline-2 focus-visible:outline-ring"
          :class="current.startsWith(month.key) ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'"
          :data-month="month.key"
          @click="handleMonth"
        >
          {{ month.name }}
        </button>
        <TimelineCalendarMonth
          :month="month.key"
          :seconds="seconds"
          :today="today"
          :at="current.startsWith(month.key) ? current : null"
          :tab-stop="tabStop.startsWith(month.key) ? tabStop : null"
          @jump="handleJump"
        />
      </div>
    </div>
    <TimelineShadeLegend class="px-[13px] pt-0.5 pb-2.5" />
    <TimelineMonthSummary v-if="summary" :month="summary" />
  </aside>
</template>
