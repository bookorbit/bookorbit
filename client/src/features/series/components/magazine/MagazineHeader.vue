<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarDays, Pencil } from '@lucide/vue'
import type { BookCard, SeriesDetail, SeriesIssue, UpdateSeriesSortNameResult } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { issueCountText } from '../../lib/magazine-summary'
import { partialPercent } from '../../lib/series-summary'
import SeriesCompletionBar from '../SeriesCompletionBar.vue'
import SeriesCoverFan from '../SeriesCoverFan.vue'
import SeriesSortNameEditor from '../SeriesSortNameEditor.vue'
import MagazineIssueTile from './MagazineIssueTile.vue'

const props = defineProps<{
  info: SeriesDetail
  /** The newest issues, whose covers are fanned out with the first in front. */
  newestBooks: readonly BookCard[]
  issueCount: number
  readCount: number
  /** Issues the dates window still has work on; shown on its button. */
  undatedCount: number
  canEdit: boolean
  openingEditor: boolean
}>()

const emit = defineEmits<{
  'edit-dates': []
  'edit-metadata': []
  'open-issue': [issue: SeriesIssue]
  'sort-name-saved': [result: UpdateSeriesSortNameResult]
}>()

const { t } = useI18n()

const covers = computed(() => props.newestBooks.filter((book) => book.hasCover).map((book) => ({ bookId: book.id, version: book.coverVersion })))
const countLine = computed(() => issueCountText(t, props.issueCount, props.info.firstYear, props.info.lastYear))

/** Scans with neither a date nor a number have no newest one. */
const latestIssue = computed(() => {
  const latest = props.info.latestIssue
  return latest && (latest.issue.date || latest.issue.number) ? latest : null
})

const readLine = computed(() =>
  t('series.completion.readOfTotal', {
    read: formatNumber(props.readCount),
    total: formatNumber(props.issueCount),
    percentage: partialPercent(props.readCount, props.issueCount),
  }),
)

const actionClass =
  'flex h-8 flex-1 basis-0 items-center justify-center gap-1.5 rounded-lg border border-input bg-background px-2.5 text-sm whitespace-nowrap transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-40 sm:px-3 @min-[700px]:flex-none @min-[700px]:basis-auto'

function handleEditDates() {
  emit('edit-dates')
}

function handleEditMetadata() {
  emit('edit-metadata')
}

function handleSortNameSaved(result: UpdateSeriesSortNameResult) {
  emit('sort-name-saved', result)
}

function handleOpenIssue(issue: SeriesIssue) {
  emit('open-issue', issue)
}
</script>

<template>
  <header class="@container mb-4 rounded-lg border border-border/70 bg-card/60 p-4">
    <div class="flex flex-col gap-4 @min-[700px]:flex-row @min-[700px]:items-start">
      <div class="mx-auto w-full max-w-[360px] @min-[700px]:mx-0 @min-[700px]:w-[360px] @min-[700px]:shrink-0">
        <SeriesCoverFan :name="info.name" :covers="covers" />
      </div>

      <div class="min-w-0 flex-1 @min-[700px]:border-s @min-[700px]:border-border/60 @min-[700px]:ps-6">
        <div class="flex flex-col gap-3 @min-[700px]:flex-row @min-[700px]:flex-wrap @min-[700px]:items-start @min-[700px]:justify-between">
          <div class="min-w-0 @min-[700px]:flex-[1_1_200px]">
            <h1 class="text-xl font-bold wrap-anywhere text-foreground">{{ info.name }}</h1>
            <SeriesSortNameEditor :info="info" @saved="handleSortNameSaved" />
            <p class="mt-2 text-sm text-muted-foreground" data-testid="magazine-count">{{ countLine }}</p>
          </div>

          <div v-if="canEdit && issueCount > 0" class="flex w-full flex-wrap gap-2 @min-[700px]:w-auto">
            <button type="button" :class="actionClass" data-testid="magazine-issue-dates" @click="handleEditDates">
              <CalendarDays :size="14" aria-hidden="true" />
              {{ t('magazines.detail.issueDates') }}
              <span v-if="undatedCount > 0" class="undated-pill">
                <span aria-hidden="true">{{ formatNumber(undatedCount) }}</span>
                <span class="sr-only">{{ t('magazines.detail.undatedCount', { count: undatedCount }) }}</span>
              </span>
            </button>
            <button type="button" :class="actionClass" :disabled="openingEditor" data-testid="magazine-edit-metadata" @click="handleEditMetadata">
              <Pencil :size="14" aria-hidden="true" />
              {{ t('series.detail.editMetadata') }}
            </button>
          </div>
        </div>

        <div v-if="issueCount > 0" class="mt-3 grid max-w-md gap-3 sm:grid-cols-2">
          <div>
            <SeriesCompletionBar :read-count="readCount" :total-count="issueCount" compact />
            <p class="mt-1 text-xs text-muted-foreground">{{ readLine }}</p>
          </div>
        </div>

        <div v-if="latestIssue || info.readingIssue" class="mt-4 border-t border-border/60 pt-4">
          <div class="flex flex-col gap-3.5 @min-[700px]:flex-row @min-[700px]:flex-wrap @min-[700px]:gap-x-9 @min-[700px]:gap-y-3">
            <MagazineIssueTile v-if="latestIssue" :kicker="t('magazines.detail.latestIssue')" :issue="latestIssue" @open="handleOpenIssue" />
            <MagazineIssueTile v-if="info.readingIssue" :kicker="t('magazines.detail.reading')" :issue="info.readingIssue" @open="handleOpenIssue" />
          </div>
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
.undated-pill {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  border-radius: 99px;
  background: var(--volume-reading);
  color: oklch(0.2 0.03 70);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
</style>
