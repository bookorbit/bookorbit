<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarClock, Layers, Pencil, Trash2 } from '@lucide/vue'
import type { ReadingTimelineMilestone, ReadingTimelineSession, ReadingTimelineSitting } from '@bookorbit/types'
import { formatChipStyle } from '@/features/book/lib/format-colors'
import { formatKeyCode } from '@/features/book/lib/book-formats'
import TimelineDevices from './TimelineDevices.vue'
import TimelineHighlights from './TimelineHighlights.vue'
import TimelineMediumTime from './TimelineMediumTime.vue'
import { MILESTONE_ICONS } from '../lib/milestones'
import { clockSpan, dayDate, progressText, timeText } from '../lib/timeline-format'
import { useTimelineContext } from '../lib/timeline-context'
import { TIMELINE_LINK } from '../lib/timeline-styles'

const props = defineProps<{ sitting: ReadingTimelineSitting; day: string; openKey: string }>()

const { t } = useI18n()
const { timezone, today, bookOf, showOnlyBook, edit } = useTimelineContext()

const book = computed(() => bookOf(props.sitting.bookId))
const span = computed(() => clockSpan(props.sitting.startedAt, props.sitting.endedAt, timezone.value, t))
const parts = computed(() => (props.sitting.sessions.length > 1 ? props.sitting.sessions : []))
const dayTotal = computed(() => props.sitting.titleDay)
const dayProgress = computed(() => (dayTotal.value ? progressText(dayTotal.value.progressFrom, dayTotal.value.progressTo, t) : ''))
const both = computed(
  () => dayTotal.value !== null && dayTotal.value.listeningSeconds > 0 && dayTotal.value.listeningSeconds < dayTotal.value.seconds,
)
const endings = computed(() => props.sitting.milestones.filter((entry) => entry.kind !== 'started' && entry.startedOn && entry.endedOn))

/** The part's own times on this day: a session past midnight is cut to it. */
function partSpan(session: ReadingTimelineSession): string {
  const start = session.startedAt < props.sitting.startedAt ? props.sitting.startedAt : session.startedAt
  const end = session.endedAt > props.sitting.endedAt ? props.sitting.endedAt : session.endedAt
  return clockSpan(start, end, timezone.value, t)
}

function story(entry: ReadingTimelineMilestone): string {
  if (entry.startedOn === entry.endedOn) return t(`readingTimeline.story.${entry.kind}SameDay`)
  return t(`readingTimeline.story.${entry.kind}`, {
    start: dayDate(entry.startedOn!, 'short'),
    end: dayDate(entry.endedOn!, 'short'),
    count: entry.days ?? 1,
  })
}

function handleOnlyBook() {
  showOnlyBook(props.sitting.bookId)
}

function handleEdit(session: ReadingTimelineSession) {
  edit({ kind: 'edit', sitting: props.sitting, session })
}

function handleMove() {
  edit({ kind: 'move', sitting: props.sitting })
}

function handleDelete() {
  edit({ kind: 'delete', sitting: props.sitting })
}
</script>

<template>
  <div class="ms-[67px] me-1 mb-2.5 text-foreground @xl:ms-[135px] @xl:me-2.5">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 py-1 text-xs whitespace-nowrap tabular-nums @xl:min-h-8 @xl:gap-x-4 @xl:py-0">
      <span>{{ span }}</span>
      <span class="flex min-w-0 items-center gap-2">
        <span
          v-for="format in sitting.formats"
          :key="format"
          class="inline-flex h-4 items-center rounded-sm border px-[5px] text-[10px] font-bold"
          :style="formatChipStyle(format)"
          >{{ formatKeyCode(format) }}</span
        >
        <span class="truncate text-muted-foreground">{{ book?.libraryName }}</span>
      </span>
      <TimelineDevices :devices="sitting.devices" :class="parts.length ? '@xl:hidden!' : '@2xl:hidden!'" />
      <span class="flex flex-wrap gap-x-2.5 @max-xl:basis-full @xl:ms-auto @xl:gap-x-3.5">
        <button v-if="!parts.length" type="button" :class="TIMELINE_LINK" @click="handleEdit(sitting.sessions[0]!)">
          <Pencil class="size-3" aria-hidden="true" />{{ t('common.edit') }}
        </button>
        <button type="button" :class="TIMELINE_LINK" @click="handleMove">
          <CalendarClock class="size-3" aria-hidden="true" />{{ t('readingTimeline.row.move') }}
        </button>
        <button type="button" :class="TIMELINE_LINK" @click="handleDelete">
          <Trash2 class="size-3" aria-hidden="true" />{{ t('common.delete') }}
        </button>
        <button type="button" :class="TIMELINE_LINK" @click="handleOnlyBook">{{ t('readingTimeline.row.onlyBook') }}</button>
      </span>
    </div>

    <ul v-if="parts.length" class="mb-1.5 border-s border-dashed border-border ps-3 @xl:ms-2.5" :aria-label="t('readingTimeline.row.parts')">
      <li
        v-for="part in parts"
        :key="part.id"
        class="grid h-9 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-2 text-[11.5px] whitespace-nowrap tabular-nums @xl:h-[27px] @xl:grid-cols-[124px_54px_96px_minmax(0,1fr)_auto]"
      >
        <span>{{ partSpan(part) }}</span>
        <b class="font-bold">{{ timeText(part.secondsOnDay) }}</b>
        <span>{{ progressText(part.progressFrom, part.progressTo, t) }}</span>
        <TimelineDevices :devices="[part.device]" class="@max-xl:hidden!" />
        <button
          type="button"
          :class="TIMELINE_LINK"
          :aria-label="t('readingTimeline.row.editPart', { span: partSpan(part) })"
          @click="handleEdit(part)"
        >
          <Pencil class="size-[11px]" aria-hidden="true" />{{ t('common.edit') }}
        </button>
      </li>
    </ul>

    <div v-if="dayTotal" class="mt-1.5 mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-[17px]">
      <Layers class="size-3 shrink-0 text-primary" aria-hidden="true" />
      <i18n-t :keypath="day === today ? 'readingTimeline.row.titleToday' : 'readingTimeline.row.titleDay'" tag="span" scope="global">
        <template #time
          ><b class="font-bold">{{ timeText(dayTotal.seconds) }}</b></template
        >
        <template #sittings>{{ t('readingTimeline.row.sittings', { count: dayTotal.sittings }) }}</template>
      </i18n-t>
      <span v-if="dayProgress" class="font-semibold tabular-nums">{{ dayProgress }}</span>
      <TimelineMediumTime
        v-if="both"
        :reading-seconds="dayTotal.seconds - dayTotal.listeningSeconds"
        :listening-seconds="dayTotal.listeningSeconds"
      />
    </div>

    <p v-for="entry in endings" :key="entry.attemptId" class="mt-1.5 mb-0.5 flex items-center gap-1.5 text-xs leading-[17px] text-muted-foreground">
      <component :is="MILESTONE_ICONS[entry.kind]" class="size-3 shrink-0 text-primary" aria-hidden="true" />{{ story(entry) }}
    </p>

    <TimelineHighlights
      v-if="sitting.highlights.length"
      :open-key="`${openKey}/highlights`"
      :book-id="sitting.bookId"
      :day="day"
      :count="sitting.highlightCount"
      :highlights="sitting.highlights"
    />
  </div>
</template>
