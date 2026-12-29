<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { BookOpen, ChevronRight, Pencil } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SOURCE_BUCKET_COLOR_TOKENS } from '@/features/statistics/lib/source-bucket-colors'
import { formatDate, formatNumber, formatPercent, formatRelativeFromNow } from '@/i18n/formatters'
import type { BookReadingSessionStats, ReadStatus } from '@bookorbit/types'

export type ReadingDates = { startedAt: string; finishedAt: string }

const props = withDefaults(
  defineProps<{
    bookId: number
    stats: BookReadingSessionStats | null
    loading?: boolean
    status?: ReadStatus | null
    /** Reading dates as YYYY-MM-DD keys in the reader's time zone; empty when not set. */
    dates?: ReadingDates
    /** The latest day a reading date may take, as a YYYY-MM-DD key. */
    maxDate?: string
    /** Saves both dates; resolves to an error message, or null once saved. */
    saveDates?: (dates: ReadingDates) => Promise<string | null>
  }>(),
  { loading: false, status: null, dates: () => ({ startedAt: '', finishedAt: '' }), maxDate: undefined, saveDates: undefined },
)

const { t } = useI18n()
const datesFormId = useId()

const DAY_MS = 86_400_000

function keyToDate(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!match) return null
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

function shortDate(key: string): string {
  const date = keyToDate(key)
  if (!date) return ''
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return formatDate(date, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return t('book.detail.details.durationM', { minutes: 0 })
  if (seconds < 60) return t('book.detail.details.durationS', { seconds: Math.round(seconds) })
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.round((seconds % 3600) / 60)
  return hours > 0 ? t('book.detail.details.durationHm', { hours, minutes }) : t('book.detail.details.durationM', { minutes })
}

/** A rough figure for time still to go: whole hours from an hour up, minutes below. */
function formatTimeLeft(seconds: number): string {
  const hours = seconds / 3600
  if (hours >= 1) return t('book.detail.details.reading.hoursLeft', { hours: Math.round(hours) })
  return t('book.detail.details.reading.minutesLeft', { minutes: Math.max(1, Math.round(seconds / 60)) })
}

const hasActivity = computed(() => (props.stats?.totalSessions ?? 0) > 0)
const lastReadAt = computed(() => props.stats?.lastReadAt ?? props.stats?.lastSessionAt ?? null)
const lastReadLabel = computed(() => {
  if (!hasActivity.value || !lastReadAt.value) return null
  const parsed = Date.parse(lastReadAt.value)
  return Number.isNaN(parsed) ? null : t('book.detail.details.reading.lastRead', { when: formatRelativeFromNow(parsed) })
})
const latestProgress = computed(() => Math.min(100, Math.max(0, props.stats?.latestEndProgress ?? 0)))
const finished = computed(() => props.status === 'read' || props.status === 'skimmed')
const state = computed<'done' | 'reading' | 'none'>(() => (finished.value ? 'done' : hasActivity.value ? 'reading' : 'none'))
const percentRead = computed(() => Math.round(latestProgress.value))

const startedLabel = computed(() => shortDate(props.dates.startedAt))
const finishedLabel = computed(() => shortDate(props.dates.finishedAt))

const headline = computed(() => {
  if (state.value === 'done') {
    const skimmed = props.status === 'skimmed'
    if (finishedLabel.value) {
      return skimmed
        ? t('book.detail.details.reading.skimmedOn', { date: finishedLabel.value })
        : t('book.detail.details.reading.finishedOn', { date: finishedLabel.value })
    }
    return skimmed ? t('book.detail.details.reading.skimmed') : t('book.detail.details.reading.finished')
  }
  if (state.value === 'reading') {
    if (props.status === 'rereading') return t('book.readStatus.rereading')
    if (props.status === 'on_hold') return t('book.readStatus.onHold')
    if (props.status === 'abandoned') return t('book.readStatus.abandoned')
    return t('book.readStatus.reading')
  }
  return t('book.detail.details.readingNotStarted')
})

const MIN_PACE_SAMPLE_SECONDS = 600

/**
 * Seconds per percent. The server's pace counts only sessions that moved the book forward, which
 * overstates progress once a session jumped back and forth, so a book with backtracks falls back
 * to all the time read over the progress reached. A reread has no fair figure and shows none.
 */
const secondsPerPercent = computed(() => {
  const stats = props.stats
  if (!stats || props.status === 'rereading') return null
  if (stats.backtrackCount === 0 && stats.paceProgressDelta > 0 && stats.paceDurationSeconds >= MIN_PACE_SAMPLE_SECONDS) {
    return stats.paceDurationSeconds / stats.paceProgressDelta
  }
  if (latestProgress.value < 1 || stats.totalSeconds < MIN_PACE_SAMPLE_SECONDS) return null
  return stats.totalSeconds / latestProgress.value
})

const summary = computed(() => {
  const started = startedLabel.value
  if (state.value === 'done') {
    const start = keyToDate(props.dates.startedAt)
    const end = keyToDate(props.dates.finishedAt)
    if (start && end) {
      const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS))
      return t('book.detail.details.reading.readBetween', { start: started, end: finishedLabel.value, count: days })
    }
    return started ? t('book.detail.details.reading.startedOn', { date: started }) : t('book.detail.details.reading.startNotSet')
  }
  if (state.value === 'reading') {
    return started ? t('book.detail.details.reading.startedOn', { date: started }) : t('book.detail.details.reading.startNotSet')
  }
  return started ? t('book.detail.details.reading.startedOn', { date: started }) : t('book.detail.details.reading.notStartedHint')
})

/** A finished book opened again after the finish date shows where the new read has got to. */
const readingAgain = computed(() => {
  if (props.status !== 'read' || !hasActivity.value || !props.dates.finishedAt || !props.stats?.lastSessionAt) return null
  const finishedEnd = keyToDate(props.dates.finishedAt)
  const last = Date.parse(props.stats.lastSessionAt)
  if (!finishedEnd || Number.isNaN(last) || last < finishedEnd.getTime() + 2 * DAY_MS) return null
  return latestProgress.value > 0 && latestProgress.value < 99 ? percentRead.value : null
})

const timeLeft = computed(() => {
  const pace = secondsPerPercent.value
  return state.value === 'reading' && pace !== null && latestProgress.value < 100 ? formatTimeLeft((100 - latestProgress.value) * pace) : null
})

/** A finished book shows a full bar; one opened again shows where the new read has got to. */
const complete = computed(() => state.value === 'done' && readingAgain.value === null)
const barValue = computed(() => (complete.value ? 100 : (readingAgain.value ?? percentRead.value)))
const big = computed(() => {
  if (complete.value) {
    return {
      value: formatPercent(1),
      caption: props.status === 'skimmed' ? t('book.detail.details.reading.bigSkimmed') : t('book.detail.details.reading.bigFinished'),
    }
  }
  const value = formatPercent(barValue.value / 100)
  if (readingAgain.value !== null) return { value, caption: t('book.detail.details.reading.bigAgain') }
  return {
    value,
    caption: timeLeft.value ? t('book.detail.details.reading.bigLeft', { time: timeLeft.value }) : t('book.detail.details.reading.bigRead'),
  }
})

const SOURCE_KEYS = {
  bookorbit: 'book.detail.details.reading.source.bookorbit',
  ios: 'book.detail.details.reading.source.ios',
  watchos: 'book.detail.details.reading.source.watchos',
  android: 'book.detail.details.reading.source.android',
  koreader: 'book.detail.details.reading.source.koreader',
  kobo: 'book.detail.details.reading.source.kobo',
} as const

type Figure = { key: string; value: string; label: string; dot?: string }

const figures = computed<Figure[]>(() => {
  const stats = props.stats
  if (!stats || !hasActivity.value) return []
  const result: Figure[] = [
    { key: 'time', value: formatDuration(stats.totalSeconds), label: t('book.detail.details.reading.timeRead') },
    { key: 'sessions', value: formatNumber(stats.totalSessions), label: t('book.detail.details.reading.sessions', { count: stats.totalSessions }) },
  ]
  const days = stats.dailySummary
  const firstDay = days[0]
  const lastDay = days[days.length - 1]
  if (firstDay && lastDay) {
    const count = days.filter((entry) => entry.totalMinutes > 0).length
    result.push({
      key: 'days',
      value: t('book.detail.details.reading.daysCount', { count }),
      label: t('book.detail.details.reading.dateRange', { start: shortDate(firstDay.day), end: shortDate(lastDay.day) }),
    })
  }
  const total = stats.bySource.reduce((sum, slice) => sum + slice.totalSeconds, 0)
  const top = [...stats.bySource].sort((a, b) => b.totalSeconds - a.totalSeconds)[0]
  if (top && total > 0) {
    result.push({
      key: 'source',
      value: t(SOURCE_KEYS[top.bucket]),
      label: t('book.detail.details.reading.mostlyOn', { percent: formatPercent(top.totalSeconds / total) }),
      dot: SOURCE_BUCKET_COLOR_TOKENS[top.bucket],
    })
  }
  return result
})

/** Two by two on a narrow card, one row of equal columns from 26rem: a divider starts every column but a row's first. */
function figureDividerClass(index: number): string {
  if (index === 0) return ''
  if (index % 2 === 1) return 'border-s border-border ps-3.5'
  return '@min-[26rem]/reading:border-s @min-[26rem]/reading:border-border @min-[26rem]/reading:ps-3.5'
}

const datesOpen = ref(false)
const draft = ref<ReadingDates>({ startedAt: '', finishedAt: '' })
const datesError = ref<string | null>(null)
const savingDates = ref(false)
const startedInput = ref<HTMLInputElement | null>(null)

function handleDatesOpenChange(open: boolean) {
  if (savingDates.value) return
  datesOpen.value = open
  if (open) {
    draft.value = { ...props.dates }
    datesError.value = null
    void nextTick(() => startedInput.value?.focus())
  }
}

function closeDates() {
  handleDatesOpenChange(false)
}

async function submitDates() {
  if (!props.saveDates || savingDates.value) return
  savingDates.value = true
  try {
    datesError.value = await props.saveDates({ ...draft.value })
    if (datesError.value === null) datesOpen.value = false
  } finally {
    savingDates.value = false
  }
}
</script>

<template>
  <section
    class="@container/reading flex flex-col rounded-xl border border-border bg-card px-3.5 pt-3 pb-3"
    :aria-label="t('book.detail.details.yourReading')"
  >
    <div class="flex items-baseline gap-2.5">
      <h3 class="text-[10px] font-semibold whitespace-nowrap uppercase tracking-wider text-muted-foreground">
        {{ t('book.detail.details.yourReading') }}
      </h3>
      <p v-if="lastReadLabel" class="ms-auto hidden whitespace-nowrap text-[11px] text-muted-foreground @min-[23rem]/reading:block">
        {{ lastReadLabel }}
      </p>
      <RouterLink
        :to="{ name: 'book-detail', params: { bookId }, query: { tab: 'reading-log' } }"
        class="inline-flex shrink-0 items-center gap-0.5 rounded-sm text-[11px] font-semibold whitespace-nowrap text-primary underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :class="lastReadLabel ? 'ms-auto @min-[23rem]/reading:ms-0' : 'ms-auto'"
        data-test="reading-log-link"
      >
        {{ t('book.detail.tabs.readingLog') }}
        <ChevronRight class="size-3" aria-hidden="true" />
      </RouterLink>
    </div>

    <p v-if="loading && !stats" class="mt-3 text-[13px] text-muted-foreground">{{ t('common.loading') }}</p>

    <!-- Every part spans the card or shares it in equal columns, so no width leaves a gap. -->
    <div v-else :data-test="state === 'none' ? 'reading-not-started' : 'reading-summary'">
      <div class="flex min-w-0 gap-3" :class="state === 'none' ? 'mt-2.5 items-center' : 'mt-2 items-end'">
        <div v-if="state === 'none'" class="relative size-[42px] shrink-0" aria-hidden="true" data-test="reading-ring">
          <svg class="size-[42px]" viewBox="0 0 42 42">
            <circle cx="21" cy="21" r="18.5" fill="none" stroke-width="4" class="stroke-muted" />
          </svg>
          <BookOpen class="absolute inset-0 m-auto size-[17px] text-muted-foreground" />
        </div>
        <div class="min-w-0 flex-1">
          <p class="text-[15.5px] leading-tight font-semibold tracking-tight text-foreground" data-test="reading-headline">{{ headline }}</p>
          <p class="mt-[3px] flex items-start gap-1 text-xs leading-snug text-muted-foreground">
            <span data-test="reading-summary-line">{{ summary }}</span>
            <Popover v-if="saveDates" :open="datesOpen" @update:open="handleDatesOpenChange">
              <PopoverTrigger as-child>
                <button
                  type="button"
                  class="-my-px inline-flex size-[18px] shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:-my-2 pointer-coarse:size-8"
                  :aria-label="t('book.detail.details.reading.editDates')"
                  :title="t('book.detail.details.reading.editDates')"
                  data-test="reading-dates-edit"
                >
                  <Pencil class="size-3" aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent class="w-72 max-w-[calc(100vw-2rem)] p-3.5" align="start">
                <form v-if="datesOpen" :id="datesFormId" class="grid gap-3" @submit.prevent="submitDates">
                  <p class="text-sm font-semibold text-foreground">{{ t('book.detail.details.reading.datesTitle') }}</p>
                  <label class="grid gap-1 text-xs font-medium text-muted-foreground">
                    {{ t('book.detail.details.reading.startedLabel') }}
                    <input
                      ref="startedInput"
                      v-model="draft.startedAt"
                      type="date"
                      :max="maxDate"
                      class="h-9 w-full rounded-md border border-input bg-background px-2.5 text-base text-foreground sm:text-sm"
                      data-test="reading-dates-started"
                    />
                  </label>
                  <label class="grid gap-1 text-xs font-medium text-muted-foreground">
                    {{ t('book.detail.details.reading.finishedLabel') }}
                    <input
                      v-model="draft.finishedAt"
                      type="date"
                      :max="maxDate"
                      :min="draft.startedAt || undefined"
                      class="h-9 w-full rounded-md border border-input bg-background px-2.5 text-base text-foreground sm:text-sm"
                      data-test="reading-dates-finished"
                    />
                  </label>
                  <p v-if="datesError" class="text-xs text-destructive" role="alert">{{ datesError }}</p>
                  <div class="flex justify-end gap-2">
                    <button
                      type="button"
                      class="h-8 rounded-md border border-input px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                      :disabled="savingDates"
                      @click="closeDates"
                    >
                      {{ t('common.cancel') }}
                    </button>
                    <button
                      type="submit"
                      class="h-8 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                      :disabled="savingDates"
                      data-test="reading-dates-save"
                    >
                      {{ savingDates ? t('book.detail.details.saving') : t('common.save') }}
                    </button>
                  </div>
                </form>
              </PopoverContent>
            </Popover>
          </p>
        </div>
        <p v-if="state !== 'none'" class="shrink-0 text-end" data-test="reading-big">
          <span
            class="block text-[22px] leading-none font-bold tracking-tight tabular-nums"
            :class="complete ? 'text-[var(--pill-success)]' : 'text-foreground'"
            data-test="reading-big-value"
            >{{ big.value }}</span
          >
          <span class="mt-[3px] block text-[11px] whitespace-nowrap text-muted-foreground" data-test="reading-big-caption">{{ big.caption }}</span>
        </p>
      </div>

      <template v-if="state !== 'none'">
        <div class="mt-2 h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true" data-test="reading-bar">
          <div class="h-full rounded-full" :class="complete ? 'bg-[var(--pill-success)]' : 'bg-primary'" :style="{ width: `${barValue}%` }" />
        </div>

        <dl
          v-if="figures.length"
          class="mt-2.5 grid grid-cols-2 gap-y-2.5 @min-[26rem]/reading:grid-flow-col @min-[26rem]/reading:grid-cols-none @min-[26rem]/reading:auto-cols-[minmax(max-content,1fr)]"
          data-test="reading-figures"
        >
          <div v-for="(figure, index) in figures" :key="figure.key" class="flex min-w-0 flex-col-reverse pe-2" :class="figureDividerClass(index)">
            <dt class="mt-0.5 text-[10.5px] whitespace-nowrap text-muted-foreground">{{ figure.label }}</dt>
            <dd class="flex items-center gap-1.5 text-[15px] leading-tight font-semibold whitespace-nowrap tabular-nums text-foreground">
              <span v-if="figure.dot" class="size-2 shrink-0 rounded-full" :style="{ backgroundColor: `var(${figure.dot})` }" aria-hidden="true" />
              <span data-test="reading-figure-value">{{ figure.value }}</span>
            </dd>
          </div>
        </dl>
      </template>
    </div>
  </section>
</template>
