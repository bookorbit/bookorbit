<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from '@lucide/vue'
import type { ReadingTimelineMonth } from '@bookorbit/types'
import { addDays, weekdayName } from '@/features/statistics/shared/lib/format'
import TimelineCalendarMonth from './TimelineCalendarMonth.vue'
import TimelineMonthSummary from './TimelineMonthSummary.vue'
import TimelineShadeLegend from './TimelineShadeLegend.vue'
import { useCalendarKeys } from '../composables/useCalendarKeys'
import { monthTitle, timeText } from '../lib/timeline-format'

/** The calendar on a narrow screen: one line above the list that unfolds into a month with large days. */
const props = defineProps<{
  seconds: Map<string, number>
  months: Map<string, ReadingTimelineMonth>
  today: string
  firstDay: string
  current: string
}>()

const emit = defineEmits<{ jump: [target: string] }>()

const { t } = useI18n()

const root = ref<HTMLElement | null>(null)
const open = ref(false)
const month = ref(props.current.slice(0, 7))
const focused = ref<string | null>(null)
const summary = computed(() => props.months.get(month.value) ?? null)
const facts = computed(() =>
  summary.value
    ? `${timeText(summary.value.seconds)} · ${t('readingTimeline.month.daysRead', { count: summary.value.daysRead })}`
    : t('readingTimeline.calendar.emptyMonth'),
)
const weekdays = Array.from({ length: 7 }, (_, day) => ({ day, name: weekdayName(day, 'short') }))
const tabStop = computed(() => {
  const candidate = focused.value ?? props.current
  return candidate.startsWith(month.value) ? candidate : `${month.value}-01`
})

watch(
  () => props.current,
  (day) => {
    month.value = day.slice(0, 7)
    focused.value = null
  },
)

const handleKeydown = useCalendarKeys({
  root,
  first: () => `${props.firstDay.slice(0, 7)}-01`,
  last: () => props.today,
  show: (day) => {
    month.value = day.slice(0, 7)
    focused.value = day
  },
})

function handleToggle() {
  open.value = !open.value
}

function handleOlder() {
  month.value = addDays(`${month.value}-01`, -1).slice(0, 7)
}

function handleNewer() {
  month.value = addDays(`${month.value}-28`, 5).slice(0, 7)
}

function handleJump(day: string) {
  emit('jump', day)
}
</script>

<template>
  <section class="rounded-xl border border-border bg-card" :aria-label="t('readingTimeline.calendar.label')">
    <button
      type="button"
      class="flex h-[46px] w-full items-center gap-[9px] rounded-xl px-3.5 text-[13.5px] focus-visible:outline-2 focus-visible:outline-ring"
      :aria-expanded="open"
      @click="handleToggle"
    >
      <CalendarDays class="size-4 text-primary" aria-hidden="true" />
      <b class="font-bold text-foreground">{{ monthTitle(month) }}</b>
      <span class="flex-1 text-end text-xs font-medium text-muted-foreground tabular-nums">{{ facts }}</span>
      <ChevronDown
        class="size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none"
        :class="open && 'rotate-180'"
        aria-hidden="true"
      />
    </button>
    <div v-if="open" class="md:grid md:grid-cols-2 md:items-start">
      <div class="px-3.5 pb-2.5">
        <div class="flex h-10 items-center justify-between text-[13.5px]">
          <button
            type="button"
            class="grid size-10 place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:text-muted-foreground"
            :disabled="month <= firstDay.slice(0, 7)"
            :aria-label="t('readingTimeline.calendar.olderMonth')"
            @click="handleOlder"
          >
            <ChevronLeft class="size-4 rtl:rotate-180" aria-hidden="true" />
          </button>
          <b class="font-bold text-foreground" aria-live="polite">{{ monthTitle(month) }}</b>
          <button
            type="button"
            class="grid size-10 place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:text-muted-foreground"
            :disabled="month >= today.slice(0, 7)"
            :aria-label="t('readingTimeline.calendar.newerMonth')"
            @click="handleNewer"
          >
            <ChevronRight class="size-4 rtl:rotate-180" aria-hidden="true" />
          </button>
        </div>
        <div class="mb-1 grid grid-cols-7 gap-1 text-center text-[11px] leading-[18px] text-muted-foreground" aria-hidden="true">
          <span v-for="weekday in weekdays" :key="weekday.day">{{ weekday.name }}</span>
        </div>
        <div ref="root" @keydown="handleKeydown">
          <TimelineCalendarMonth
            :month="month"
            :seconds="seconds"
            :today="today"
            :at="current.startsWith(month) ? current : null"
            :tab-stop="tabStop"
            large
            @jump="handleJump"
          />
        </div>
        <TimelineShadeLegend class="pt-2" />
      </div>
      <TimelineMonthSummary v-if="summary" :month="summary" class="md:border-t-0" />
    </div>
  </section>
</template>
