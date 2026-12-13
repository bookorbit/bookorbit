<script setup lang="ts">
import { computed } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ChevronRight } from '@lucide/vue'
import type { SeriesSummary } from '@bookorbit/types'
import { formatNumber, formatPercent, formatRelativeFromNow } from '@/i18n/formatters'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import ActivateLink from '@/components/ActivateLink.vue'
import SeriesVolumeTrack from './SeriesVolumeTrack.vue'
import SeriesLibraryChip from './SeriesLibraryChip.vue'
import { chapterGapTotal, parseAddedAt, seriesAuthorLine, seriesExtraAuthorCount, seriesRowFacts, seriesCoverSlots } from '../lib/series-summary'
import { issueCountLatestText, issueCountText, latestIssueText, magazineLabel } from '../lib/magazine-summary'
import { seriesLocation } from '../lib/series-location'
import { chapterGapTokens, chapterGroupUnit, gapListPreview, seriesPositionWithTitle, volumeNumberToken } from '../lib/series-unit-label'

const props = defineProps<{ series: SeriesSummary }>()

const emit = defineEmits<{
  open: [seriesId: number]
}>()

const { t } = useI18n()
const { coverUrl } = useCoverVersions()

const isMagazine = computed(() => props.series.kind === 'periodical')
const facts = computed(() => seriesRowFacts(props.series))
const authorLine = computed(() => seriesAuthorLine(props.series))
const extraAuthors = computed(() => seriesExtraAuthorCount(props.series))
const covers = computed(() => seriesCoverSlots(props.series).slice(0, 3))

const gapPreview = computed(() =>
  gapListPreview(
    t,
    props.series.gaps.map((gap) => volumeNumberToken(t, gap, props.series.unitCounts)),
    props.series.gapCount,
  ),
)

type CaptionPart = { key: string; text: string; missing: boolean }

/**
 * A series with chapters reads "Missing Vol. 11 · 20 chapters · 12 read · missing Ch. 93": the
 * volume ladder's own gaps first, then the chapters, which the ladder does not show.
 */
const chapterCaption = computed<CaptionPart[] | null>(() => {
  const series = props.series
  if (facts.value.chapters === 0) return null
  const parts: CaptionPart[] = []
  if (facts.value.volumeGapCount > 0)
    parts.push({ key: 'volume-gaps', text: t('series.gaps.missingList', { list: gapPreview.value }), missing: true })
  const summary =
    chapterGroupUnit(series.unitCounts) === 'issue'
      ? t('series.units.issuesRead', { count: facts.value.chapters, read: facts.value.readChapters })
      : t('series.units.chaptersRead', { count: facts.value.chapters, read: facts.value.readChapters })
  parts.push({ key: 'chapters', text: summary, missing: false })
  const chapterGapCount = chapterGapTotal(series)
  if (chapterGapCount > 0) {
    const tokens = chapterGapTokens(t, series.chapterGaps ?? [], series.chapterGapPositions, series.unitCounts)
    parts.push({ key: 'chapter-gaps', text: t('series.units.missingList', { list: gapListPreview(t, tokens, chapterGapCount) }), missing: true })
  }
  return parts
})

const publishedNote = computed(() => {
  const expected = props.series.expectedBookCount
  if (!expected || expected <= props.series.volumes.length) return null
  return t('series.card.publishedOf', { owned: facts.value.ownedVolumes, total: expected })
})

const caption = computed(() => {
  if (props.series.gapCount > 0) return t('series.gaps.missingList', { list: gapPreview.value })
  if (facts.value.isSingleVolume) return covers.value[0]?.title ?? t('series.card.oneVolume')
  const base = publishedNote.value ?? t('series.card.volumeCount', { count: facts.value.ownedVolumes })
  if (facts.value.readingVolumes > 0) return t('series.index.captionReading', { base, count: facts.value.readingVolumes })
  return base
})

/**
 * The years on a wide row, whose own column names the newest issue; where that column is gone the
 * newest issue takes the years' place.
 */
const issueYearsCaption = computed(() => issueCountText(t, facts.value.ownedTotal, props.series.firstYear, props.series.lastYear))
const issueLatestCaption = computed(() => issueCountLatestText(t, facts.value.ownedTotal, props.series.latestIssue?.issue, { short: true }))

/** Four digits on both sides do not fit the column, and the caption beside it names the total anyway. */
const totalTooWide = computed(() => isMagazine.value && facts.value.ownedTotal >= 1000)

const latestName = computed(() => latestIssueText(t, props.series.latestIssue?.issue) ?? t('magazines.issue.noDate'))
const latestStatus = computed(() => {
  const latest = props.series.latestIssue
  if (!latest) return null
  if (latest.status === 'read') return t('magazines.status.read')
  if (latest.status === 'unread') return t('magazines.status.unread')
  return latest.progress ? t('magazines.status.progress', { percent: formatPercent(latest.progress / 100) }) : t('series.index.reading')
})

const nextKicker = computed(() => {
  if (isMagazine.value) return latestStatus.value
  if (facts.value.isComplete) return t('series.index.finished')
  if (facts.value.readingVolumes > 0) return t('series.index.reading')
  return facts.value.readTotal > 0 ? t('series.index.next') : t('series.index.start')
})

const nextValue = computed(() => {
  if (isMagazine.value) return latestName.value
  if (facts.value.isComplete || !props.series.nextTitle) return null
  return seriesPositionWithTitle(t, props.series.nextIndex, props.series.nextUnit, props.series.nextTitle, props.series.nextVolumeIndex)
})

const addedLabel = computed(() => {
  const date = parseAddedAt(props.series.lastAddedAt)
  return date ? formatRelativeFromNow(date) : '-'
})

function slotCoverSrc(bookId: number | null): string | null {
  return bookId === null ? null : coverUrl(bookId, 'thumbnail', props.series.coverVersionByBookId?.[bookId])
}

const location = computed<RouteLocationRaw>(() => seriesLocation(props.series.id, props.series.kind))

const rowLabel = computed(() => {
  const { name } = props.series
  if (isMagazine.value) return magazineLabel(t, props.series)
  return facts.value.chapters > 0
    ? t('series.units.cardLabel', { name, read: facts.value.readTotal, total: facts.value.ownedTotal })
    : t('series.card.label', { name, read: facts.value.readVolumes, total: facts.value.ownedVolumes })
})

function handleOpen() {
  emit('open', props.series.id)
}
</script>

<template>
  <ActivateLink
    :to="location"
    class="series-index-row cursor-pointer border-b border-border transition-colors last:border-b-0 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    role="row"
    :aria-label="rowLabel"
    @activate="handleOpen"
    @keydown.space.prevent="handleOpen"
  >
    <div class="cell-covers flex h-full min-w-0 items-center">
      <div
        v-for="(slot, i) in covers"
        :key="slot.bookId ?? `c${i}`"
        class="relative shrink-0 overflow-hidden rounded-[2px] bg-surface-3 shadow-sm"
        :class="i > 0 ? '-ml-[var(--index-cover-overlap)]' : ''"
        :style="{ zIndex: 3 - i, height: 'var(--index-cover-height)', width: 'var(--index-cover-width)' }"
      >
        <BookCoverArtwork
          :src="slotCoverSrc(slot.bookId)"
          :has-cover="slot.bookId !== null"
          :title="slot.title ?? series.name"
          :seed="`${series.name}-${slot.bookId ?? i}`"
          alt=""
          mode="fill-crop"
          loading="lazy"
          decoding="async"
        />
      </div>
    </div>

    <div class="cell-name min-w-0">
      <div class="truncate text-[14px] font-semibold tracking-[-0.01em] text-foreground">{{ series.name }}</div>
      <div class="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
        <SeriesLibraryChip :library-names="series.libraryNames" dot-only />
        <span v-if="authorLine" class="min-w-0 truncate">
          {{ extraAuthors > 0 ? t('series.authorsPlus', { authors: authorLine, count: extraAuthors }) : authorLine }}
        </span>
      </div>
    </div>

    <div class="cell-track flex min-w-0 flex-col gap-1.5">
      <div class="h-[9px] shrink-0">
        <SeriesVolumeTrack :series="series" />
      </div>
      <div v-if="isMagazine" data-testid="series-row-caption" class="truncate text-[11px] text-muted-foreground">
        <span class="caption-years">{{ issueYearsCaption }}</span>
        <span class="caption-latest">{{ issueLatestCaption }}</span>
      </div>
      <div v-else-if="chapterCaption" data-testid="series-row-caption" class="truncate text-[11px] text-muted-foreground">
        <template v-for="(part, i) in chapterCaption" :key="part.key">
          <span v-if="i > 0"> · </span>
          <span :class="part.missing ? 'text-destructive' : undefined">{{ part.text }}</span>
        </template>
      </div>
      <div
        v-else
        data-testid="series-row-caption"
        class="truncate text-[11px]"
        :class="series.gapCount > 0 ? 'text-destructive' : 'text-muted-foreground'"
      >
        {{ caption }}
      </div>
    </div>

    <div class="cell-progress min-w-0 text-right tabular-nums">
      <div class="whitespace-nowrap text-[14px] font-semibold" :class="facts.isComplete ? 'text-success' : 'text-foreground'">
        {{ formatNumber(facts.readTotal)
        }}<span class="font-normal text-muted-foreground" :class="totalTooWide ? 'progress-total--in-caption' : undefined"
          >/{{ formatNumber(facts.ownedTotal) }}</span
        >
      </div>
      <div class="mt-px text-[11px] text-muted-foreground">{{ t('series.index.percent', { value: facts.percentRead }) }}</div>
    </div>

    <div class="cell-next flex min-w-0 items-center gap-2">
      <div class="min-w-0 flex-1">
        <div v-if="nextKicker" class="text-[10px] uppercase tracking-[0.06em] text-muted-foreground">{{ nextKicker }}</div>
        <div v-if="nextValue" class="mt-px truncate text-[12.5px] text-foreground" :title="isMagazine ? nextValue : undefined">{{ nextValue }}</div>
      </div>
      <span
        class="row-go grid size-[26px] shrink-0 place-items-center rounded-md bg-surface-3 text-muted-foreground opacity-0 transition-opacity"
        aria-hidden="true"
      >
        <ChevronRight :size="13" />
      </span>
    </div>

    <div
      class="cell-added text-right text-[11.5px] tabular-nums text-muted-foreground"
      :class="isMagazine ? 'flex justify-end whitespace-nowrap' : 'truncate'"
    >
      {{ addedLabel }}
    </div>
  </ActivateLink>
</template>

<style scoped>
.series-index-row {
  display: grid;
  align-items: center;
  gap: 0 14px;
  padding: 0 14px;
  min-width: 0;
  height: var(--index-row-height);
  grid-template-columns:
    [cv] 88px [nm] minmax(150px, 1.45fr) [tk] minmax(150px, 2fr)
    [pg] 62px [nx] minmax(110px, 1.05fr) [ad] 82px;
}

.series-index-row:hover .row-go,
.series-index-row:focus-visible .row-go {
  opacity: 1;
}

.caption-latest {
  display: none;
}

@media (min-width: 850px) {
  .progress-total--in-caption {
    display: none;
  }
}

/* Progressive column shedding: the row sheds what it cannot hold rather than scrolling sideways. */
@media (max-width: 1439px) {
  .series-index-row {
    grid-template-columns: [cv] 88px [nm] minmax(150px, 1.45fr) [tk] minmax(150px, 2fr) [pg] 62px [nx] minmax(108px, 1fr);
  }
  .cell-added {
    display: none;
  }
}

@media (max-width: 1199px) {
  .series-index-row {
    grid-template-columns: [cv] 76px [nm] minmax(140px, 1.5fr) [tk] minmax(140px, 2fr) [pg] 60px;
  }
  .cell-next {
    display: none;
  }
  .caption-years {
    display: none;
  }
  .caption-latest {
    display: inline;
  }
}

@media (max-width: 849px) {
  .series-index-row {
    grid-template-columns: [cv] auto [nm] minmax(0, 1fr) [pg] auto;
    grid-template-areas:
      'cv nm pg'
      'cv tk tk';
    height: auto;
    min-height: var(--index-row-height);
    padding: 10px 12px;
    gap: 7px 12px;
    align-content: center;
  }
  .cell-covers {
    grid-area: cv;
    align-self: center;
  }
  .cell-name {
    grid-area: nm;
    align-self: end;
  }
  .cell-progress {
    grid-area: pg;
    align-self: end;
  }
  .cell-track {
    grid-area: tk;
    align-self: start;
  }
}

@media (max-width: 519px) {
  .series-index-row {
    padding: 10px 12px;
    gap: 6px 11px;
  }
  .cell-covers > :nth-child(3) {
    display: none;
  }
}
</style>
