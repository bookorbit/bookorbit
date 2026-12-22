<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Eye, Highlighter, Layers, Plus, Trash2, Trophy } from '@lucide/vue'
import type { ReadingTimelineDay, ReadingTimelineSitting } from '@bookorbit/types'
import { READING_TIMELINE_DAY_ROWS } from '@bookorbit/types'
import { addDays } from '@/features/statistics/shared/lib/format'
import TimelineCover from './TimelineCover.vue'
import TimelineCoverPile from './TimelineCoverPile.vue'
import TimelineHighlights from './TimelineHighlights.vue'
import TimelineJournalLine from './TimelineJournalLine.vue'
import TimelineLine from './TimelineLine.vue'
import TimelineMediumTime from './TimelineMediumTime.vue'
import TimelineMilestoneLines from './TimelineMilestoneLines.vue'
import TimelineSittingRow from './TimelineSittingRow.vue'
import { milestoneVerbKey } from '../lib/milestones'
import { clockSpan, dayDate, dayWithWeekday, timeText } from '../lib/timeline-format'
import { useTimelineContext } from '../lib/timeline-context'
import { TIMELINE_ICON_BUTTON, TIMELINE_LINK } from '../lib/timeline-styles'

const props = defineProps<{
  dayKey: string
  /** Null until the day's page has loaded. */
  day: ReadingTimelineDay | null
  /** The same day with every sitting, once the reader asked for it. */
  fullDay: ReadingTimelineDay | null
  busy: boolean
  failed: boolean
  /** Lines the calendar expects, so the placeholder is about as tall as the day will be. */
  lines: number
  flash: boolean
}>()

const emit = defineEmits<{ retry: [] }>()

const { t } = useI18n()
const { today, timezone, oneBook, bookOf, isOpen, edit } = useTimelineContext()

const PLACEHOLDER_ROWS_MAX = READING_TIMELINE_DAY_ROWS

const heading = computed(() => {
  const named = props.dayKey === today.value ? 'today' : props.dayKey === addDays(today.value, -1) ? 'yesterday' : null
  const label = (style: 'long' | 'short') =>
    named ? t(`readingTimeline.day.${named}`, { date: dayDate(props.dayKey, style) }) : dayWithWeekday(props.dayKey, style)
  return { long: label('long'), short: label('short') }
})
const headingId = computed(() => `timeline-day-${props.dayKey}`)

const moreKey = computed(() => `${props.dayKey}/more`)
const moreOpen = computed(() => isOpen(moreKey.value) && props.fullDay !== null)
const sittings = computed(() => (moreOpen.value ? props.fullDay!.sittings : (props.day?.sittings ?? [])))
const more = computed(() => props.day?.more ?? null)

const briefKey = computed(() => `${props.dayKey}/brief`)
const brief = computed(() => props.day?.brief ?? null)
const briefBooks = computed(() => [...new Set(brief.value?.sittings.map((sitting) => sitting.bookId))])
const awardsKey = computed(() => `${props.dayKey}/awards`)
const awards = computed(() => props.day?.achievements ?? [])
const rowBorder = 'border-t border-border/55 first:border-t-0'

function titleOf(bookId: number): string {
  return bookOf(bookId)?.title ?? t('readingTimeline.row.untitled')
}

function briefMilestone(sitting: ReadingTimelineSitting): string {
  const milestone = sitting.milestones[0]
  return milestone ? t(`readingTimeline.milestone.${milestoneVerbKey(milestone)}`) : ''
}

function handleRetry() {
  emit('retry')
}

function handleAdd() {
  edit({ kind: 'add', day: props.dayKey })
}

function handleDeleteBrief(sitting: ReadingTimelineSitting) {
  edit({ kind: 'delete', sitting })
}
</script>

<template>
  <section class="pb-2.5 @xl:pb-3.5" :aria-labelledby="headingId" :data-day="dayKey" :aria-busy="!day && !failed">
    <header
      class="flex h-[38px] items-center gap-2 rounded-lg px-2.5 transition-colors duration-500 motion-reduce:transition-none @xl:h-[34px]"
      :class="flash ? 'bg-[color-mix(in_oklab,var(--primary)_24%,var(--card))] duration-0' : 'bg-muted/60'"
    >
      <h3 :id="headingId" class="min-w-0 flex-1 text-[13px] font-[650] text-foreground">
        <span class="hidden @xl:inline">{{ heading.long }}</span><span class="@xl:hidden">{{ heading.short }}</span>
      </h3>
      <span v-if="day" class="inline-flex items-center gap-2.5 text-[13px] whitespace-nowrap tabular-nums @xl:gap-3">
        <TimelineMediumTime
          v-if="day.readingSeconds >= 1 && day.listeningSeconds >= 1"
          :reading-seconds="day.readingSeconds"
          :listening-seconds="day.listeningSeconds"
        />
        <b v-if="day.seconds >= 1" class="font-bold text-foreground">{{ timeText(day.seconds) }}</b>
        <span v-else class="font-medium text-muted-foreground">{{ t('readingTimeline.day.noTime') }}</span>
      </span>
      <button
        v-if="day && dayKey <= today"
        type="button"
        :class="TIMELINE_ICON_BUTTON"
        :aria-label="t('readingTimeline.day.add', { date: dayDate(dayKey, 'long') })"
        :title="t('readingSession.form.addTitle')"
        @click="handleAdd"
      >
        <Plus class="size-3.5" aria-hidden="true" />
      </button>
    </header>

    <div v-if="!day && failed" class="flex min-h-[50px] items-center gap-3 px-2.5 text-[12.5px] text-muted-foreground" role="alert">
      {{ t('readingTimeline.day.failed') }}
      <button type="button" :class="TIMELINE_LINK" @click="handleRetry">{{ t('readingTimeline.retry') }}</button>
    </div>
    <div v-else-if="!day" aria-hidden="true">
      <div v-for="row in Math.min(PLACEHOLDER_ROWS_MAX, Math.max(1, lines))" :key="row" class="flex h-[62px] items-center gap-3 px-2.5 @xl:h-[50px]">
        <span class="h-3 w-12 rounded-sm bg-muted @xl:ms-3" />
        <span class="h-[39px] w-[26px] rounded-[3px] bg-muted" />
        <span class="grid flex-1 gap-2"><span class="h-3 w-2/5 rounded-sm bg-muted" /><span class="h-2.5 w-1/4 rounded-sm bg-muted" /></span>
        <span class="h-3 w-9 rounded-sm bg-muted" />
      </div>
    </div>

    <ul v-else>
      <TimelineSittingRow v-for="(sitting, index) in sittings" :key="sitting.key" :sitting="sitting" :day="dayKey" :first="index === 0" />

      <li v-if="more" :class="rowBorder">
        <TimelineLine :icon="Layers" :open-key="moreKey" :busy="busy">
          <template v-if="moreOpen">{{ t('readingTimeline.more.fewer') }}</template>
          <template v-else>
            <i18n-t :keypath="more.ended ? 'readingTimeline.more.showFinished' : 'readingTimeline.more.show'" tag="span" scope="global">
              <template #sittings
                ><b>{{ t('readingTimeline.more.sittings', { count: more.sittings }) }}</b></template
              >
              <template #count>{{ more.ended }}</template>
            </i18n-t>
            <TimelineCoverPile :book-ids="more.bookIds" />
          </template>
          <template v-if="!moreOpen" #end>{{ timeText(more.seconds) }}</template>
        </TimelineLine>
      </li>

      <li v-if="day.removedSeconds" :class="rowBorder">
        <div
          class="grid h-[62px] grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-2.5 ps-[67px] pe-1 text-[13px] text-muted-foreground @xl:h-[50px] @xl:grid-cols-[26px_minmax(0,1fr)_auto] @xl:gap-[11px] @xl:ps-[107px] @xl:pe-10"
        >
          <TimelineCover :book-id="null" class="h-[45px] w-[30px] @xl:h-[39px] @xl:w-[26px]" />
          <span>{{ t('readingTimeline.row.removedBook') }}</span>
          <b class="text-[13.5px] font-bold text-foreground tabular-nums">{{ timeText(day.removedSeconds) }}</b>
        </div>
      </li>

      <li v-for="entry in day.journal" :key="`journal-${entry.id}`" :class="rowBorder">
        <TimelineJournalLine :entry="entry" />
      </li>

      <template v-for="entry in day.highlights" :key="`highlights-${entry.bookId}`">
        <li :class="rowBorder">
          <TimelineLine :icon="Highlighter" :open-key="`${dayKey}/highlights/${entry.bookId}`">
            <i18n-t keypath="readingTimeline.highlights.inBook" tag="span" scope="global">
              <template #highlights>{{ t('readingTimeline.highlights.count', { count: entry.highlightCount }) }}</template>
              <template #title
                ><b>{{ titleOf(entry.bookId) }}</b></template
              >
            </i18n-t>
          </TimelineLine>
        </li>
        <li v-if="isOpen(`${dayKey}/highlights/${entry.bookId}`)" class="ps-12 pe-1 pb-2.5 @xl:ps-[82px] @xl:pe-2.5">
          <TimelineHighlights
            :open-key="`${dayKey}/highlights/${entry.bookId}/all`"
            :book-id="entry.bookId"
            :day="dayKey"
            :count="entry.highlightCount"
            :highlights="entry.highlights"
          />
        </li>
      </template>

      <TimelineMilestoneLines :milestones="day.milestones" :day="dayKey" />

      <li v-if="awards.length" :class="rowBorder">
        <TimelineLine :icon="Trophy" tone="warning" :open-key="awards.length > 1 ? awardsKey : undefined">
          <i18n-t keypath="readingTimeline.achievements.earned" tag="span" scope="global">
            <template #name
              ><b>{{ awards.length === 1 ? awards[0]!.name : t('readingTimeline.achievements.count', { count: awards.length }) }}</b></template
            >
          </i18n-t>
          <span v-if="awards.length === 1" class="ms-1.5 hidden @xl:inline">{{ awards[0]!.description }}</span>
        </TimelineLine>
      </li>
      <li v-if="awards.length > 1 && isOpen(awardsKey)" class="ps-12 pe-1 pb-2.5 @xl:ps-[82px] @xl:pe-2.5">
        <ul>
          <li
            v-for="award in awards"
            :key="award.key"
            class="flex min-h-9 flex-wrap items-center gap-x-2.5 py-1 text-[12.5px] @xl:min-h-[30px] @xl:flex-nowrap @xl:py-0"
          >
            <Trophy class="size-3 shrink-0 text-warning" aria-hidden="true" />
            <span class="shrink-0 text-foreground">{{ award.name }}</span>
            <span class="text-[11.5px] text-muted-foreground @max-xl:basis-full @max-xl:ps-[22px]">{{ award.description }}</span>
          </li>
        </ul>
      </li>

      <li v-if="brief" :class="rowBorder">
        <TimelineLine :icon="Eye" :open-key="briefKey">
          <template v-if="oneBook && brief.sittings.length === 1">{{ t('readingTimeline.brief.once') }}</template>
          <i18n-t v-else-if="oneBook" keypath="readingTimeline.brief.again" tag="span" scope="global">
            <template #times
              ><b>{{ t('readingTimeline.brief.times', { count: brief.sittings.length }) }}</b></template
            >
          </i18n-t>
          <i18n-t
            v-else
            :keypath="sittings.length || day.removedSeconds ? 'readingTimeline.brief.also' : 'readingTimeline.brief.only'"
            tag="span"
            scope="global"
          >
            <template #books
              ><b>{{ t('readingTimeline.row.books', { count: brief.books }) }}</b></template
            >
          </i18n-t>
          <TimelineCoverPile :book-ids="briefBooks" />
          <template #end>{{ timeText(brief.seconds) }}</template>
        </TimelineLine>
      </li>
      <li v-if="brief && isOpen(briefKey)" class="ps-12 pe-1 pb-2.5 @xl:ps-[82px] @xl:pe-2.5">
        <ul>
          <li v-for="sitting in brief.sittings" :key="sitting.key" class="flex min-h-[38px] items-center gap-2.5 text-[12.5px] @xl:min-h-[30px]">
            <TimelineCover :book-id="sitting.bookId" class="h-6 w-4 text-[8px]" />
            <span class="min-w-0 flex-1 text-foreground">{{ titleOf(sitting.bookId) }}</span>
            <span class="flex items-center gap-2 text-[11.5px] whitespace-nowrap text-muted-foreground tabular-nums">
              <span v-if="briefMilestone(sitting)" class="text-foreground">{{ briefMilestone(sitting) }}</span>
              <span>{{ clockSpan(sitting.startedAt, sitting.startedAt, timezone, t) }}</span>
              <span>{{ timeText(sitting.seconds) }}</span>
            </span>
            <button
              type="button"
              :class="TIMELINE_ICON_BUTTON"
              :aria-label="t('readingTimeline.brief.delete', { title: titleOf(sitting.bookId) })"
              :title="t('common.delete')"
              @click="handleDeleteBrief(sitting)"
            >
              <Trash2 class="size-[13px]" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </li>
    </ul>
  </section>
</template>
