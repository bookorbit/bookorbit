<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, ChevronDown, Headphones, Highlighter } from '@lucide/vue'
import type { ReadingTimelineSitting } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { hueColor, SECOND_HUE } from '@/features/statistics/shared/composables/useStatisticsColors'
import TimelineCover from './TimelineCover.vue'
import TimelineDevices from './TimelineDevices.vue'
import TimelineMilestoneTag from './TimelineMilestoneTag.vue'
import TimelineSittingDetails from './TimelineSittingDetails.vue'
import { clockParts, progressText, timeText } from '../lib/timeline-format'
import { useTimelineContext } from '../lib/timeline-context'

const props = defineProps<{ sitting: ReadingTimelineSitting; day: string; first: boolean }>()

const { t } = useI18n()
const { timezone, bookOf, isOpen, toggle } = useTimelineContext()

const openKey = computed(() => `${props.day}/${props.sitting.key}`)
const open = computed(() => isOpen(openKey.value))
const detailsId = computed(() => `timeline-${props.day}-${props.sitting.key}`)
const book = computed(() => bookOf(props.sitting.bookId))
const clock = computed(() => clockParts(props.sitting.startedAt, timezone.value))
const progress = computed(() => progressText(props.sitting.progressFrom, props.sitting.progressTo, t))
const listening = computed(() => props.sitting.medium === 'listening')
const mediumColor = computed(() => ({ color: listening.value ? hueColor(SECOND_HUE) : 'var(--primary)' }))
/** An ending says more than a start, and there is room for one. */
const milestone = computed(() => props.sitting.milestones.find((entry) => entry.kind !== 'started') ?? props.sitting.milestones[0] ?? null)
/** A narrow row has no room for the count beside a long label. */
const countOnNarrow = computed(() => !milestone.value || (milestone.value.rating === null && milestone.value.earlierReads === 0))

function handleToggle() {
  toggle(openKey.value)
}
</script>

<template>
  <li>
    <button
      type="button"
      class="grid h-[62px] w-full grid-cols-[38px_13px_30px_minmax(0,1fr)_auto] items-center gap-x-1.5 rounded-lg px-1 text-start hover:bg-muted/45 focus-visible:outline-2 focus-visible:outline-ring @xl:h-[50px] @xl:grid-cols-[62px_13px_26px_minmax(0,1fr)_96px_74px_16px] @xl:gap-x-[11px] @xl:px-2.5 @2xl:grid-cols-[62px_13px_26px_minmax(0,1fr)_96px_118px_74px_16px]"
      :aria-expanded="open"
      :aria-controls="open ? detailsId : undefined"
      @click="handleToggle"
    >
      <span class="grid justify-items-end text-[11px] leading-3.5 whitespace-nowrap text-muted-foreground tabular-nums @xl:block @xl:text-end">
        <span v-if="clock.period && clock.periodFirst">{{ clock.period }}{{ ' ' }}</span
        ><b class="text-[13px] font-[650] text-foreground">{{ clock.time }}</b
        ><span v-if="clock.period && !clock.periodFirst">{{ ' ' }}{{ clock.period }}</span>
      </span>
      <span
        class="relative h-full before:absolute before:start-1.5 before:bottom-0 before:w-px before:bg-border"
        :class="first ? 'before:top-1/2' : 'before:top-0'"
        aria-hidden="true"
      >
        <span
          class="absolute start-[1.5px] top-1/2 -mt-[5px] size-2.5 rounded-full border-2 border-card"
          :style="{ backgroundColor: mediumColor.color }"
        />
      </span>
      <TimelineCover :book-id="sitting.bookId" class="h-[45px] w-[30px] text-xs @xl:h-[39px] @xl:w-[26px]" />
      <span class="grid min-w-0 content-center gap-0.5">
        <span class="line-clamp-2 text-[13.5px] leading-4 font-semibold text-foreground @xl:line-clamp-1" :title="book?.title ?? undefined">
          {{ book?.title ?? t('readingTimeline.row.untitled') }}
        </span>
        <span class="flex h-[17px] min-w-0 items-center gap-1.5 text-xs text-muted-foreground @xl:gap-2">
          <span class="hidden truncate @xl:inline">{{ book?.authors.join(', ') }}</span>
          <span class="whitespace-nowrap tabular-nums @xl:hidden">{{ progress || t('readingTimeline.progress.none') }}</span>
          <TimelineMilestoneTag v-if="milestone" :milestone="milestone" />
          <span
            v-if="sitting.highlightCount"
            class="shrink-0 items-center gap-[3px] font-semibold text-foreground tabular-nums @xl:inline-flex"
            :class="countOnNarrow ? 'inline-flex' : 'hidden'"
          >
            <Highlighter class="size-3 text-warning" aria-hidden="true" /><span aria-hidden="true">{{ formatNumber(sitting.highlightCount) }}</span>
            <span class="sr-only">{{ t('readingTimeline.highlights.count', { count: sitting.highlightCount }) }}</span>
          </span>
        </span>
      </span>
      <span
        class="hidden text-[12.5px] leading-[15px] font-semibold tabular-nums @xl:block"
        :class="progress ? 'text-foreground' : 'font-medium text-muted-foreground'"
        >{{ progress || t('readingTimeline.progress.none') }}</span
      >
      <TimelineDevices :devices="sitting.devices" class="hidden! @2xl:inline-flex!" />
      <span class="flex items-center justify-end gap-1.5 whitespace-nowrap tabular-nums">
        <component :is="listening ? Headphones : BookOpen" class="size-3" :style="mediumColor" aria-hidden="true" />
        <span class="sr-only">{{ t(`readingTimeline.medium.${sitting.medium}`) }}</span>
        <b class="text-[13.5px] leading-[17px] font-bold text-foreground">{{ timeText(sitting.seconds) }}</b>
      </span>
      <ChevronDown
        class="hidden size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none @xl:block"
        :class="open && 'rotate-180'"
        aria-hidden="true"
      />
    </button>
    <TimelineSittingDetails v-if="open" :id="detailsId" :sitting="sitting" :day="day" :open-key="openKey" />
  </li>
</template>
