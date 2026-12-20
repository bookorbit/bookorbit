<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { getBookMediaProfile, type BookCard, type ConcreteBookMediaKind, type CoverAspectRatio } from '@bookorbit/types'
import { Library, Newspaper } from '@lucide/vue'
import BookCoverArtwork from './BookCoverArtwork.vue'
import BookCoverPlaceholder from './BookCoverPlaceholder.vue'
import BookCoverSurface from './BookCoverSurface.vue'
import { COVER_ASPECT_RATIO_KEY, DEFAULT_COVER_ASPECT_RATIO, coverAspectRatioValue, fittedCoverFrameStyle } from '../lib/cover-aspect-ratio'
import { useCoverVersions } from '../composables/useCoverVersions'
import { useDisplaySettings, type GridCardLabelField } from '@/composables/useDisplaySettings'
import { fetchAuthors } from '@/features/author/api/author'
import ActivateLink from '@/components/ActivateLink.vue'
import { useOpenInNewTab } from '@/composables/useOpenInNewTab'
import { issueChipText, latestIssueText } from '@/features/series/lib/magazine-summary'
import { bookSeriesKind, seriesLocation as seriesPageLocation } from '@/features/series/lib/series-location'

const MAX_COLLAPSED_STACK_COVERS = 3
const STACK_COVER_STEP_PCT = 8

const props = defineProps<{
  book: BookCard
  /** A grid's own tile shape, which wins over the book's. */
  coverAspectRatio?: CoverAspectRatio
  showLabel?: boolean
  selectionMode?: boolean
  mediaKind?: ConcreteBookMediaKind | null
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { openInNewTabIfRequested } = useOpenInNewTab()
const injectedCoverAspectRatio = inject(COVER_ASPECT_RATIO_KEY, ref(DEFAULT_COVER_ASPECT_RATIO))
const effectiveCoverAspectRatio = computed(() => props.coverAspectRatio ?? props.book.coverAspectRatio ?? injectedCoverAspectRatio.value)
const { coverUrl } = useCoverVersions()
const { seriesCardCoverMode, bookCoverDisplayMode, gridCardPrimaryLabel, gridCardSecondaryLabel, cardInfoMode, cardOverlays } = useDisplaySettings()

const collapsed = computed(() => props.book.collapsedSeries!)
const seriesKind = computed(() => bookSeriesKind(props.book))
const isMagazine = computed(() => seriesKind.value === 'periodical')
const seriesIcon = computed(() => (isMagazine.value ? Newspaper : Library))
const seriesName = computed(() => props.book.seriesName ?? '')
const authorLine = computed(() => props.book.authors.join(', ') || null)
const authorQuery = computed(() => props.book.authors[0] ?? null)
const hoverTitleClampClass = computed(() => (effectiveCoverAspectRatio.value === '1/1' ? 'line-clamp-1' : 'line-clamp-2'))
const showHoverText = computed(() => cardInfoMode.value === 'hover-overlay')
const overlayBackground = computed(() => (cardInfoMode.value === 'hover-overlay' ? 'bg-black/70' : 'bg-black/20'))
const showProgressBar = computed(() => cardOverlays.value.includes('progress-bar'))
const progressPercent = computed(() => {
  const { bookCount, readCount } = collapsed.value
  if (bookCount <= 0) return 0
  return Math.min(100, Math.max(0, (readCount / bookCount) * 100))
})

const isMosaic = computed(() => seriesCardCoverMode.value === 'mosaic')
const isStack = computed(() => seriesCardCoverMode.value === 'stack')

const allCoverIds = computed(() => collapsed.value.coverBookIds.filter((bookId) => bookId > 0))
const mosaicCoverIds = computed(() => allCoverIds.value.slice(0, 4))
const tileCount = computed(() => Math.max(mosaicCoverIds.value.length, 1))
const failedCovers = ref(new Set<number>())
const loadedCovers = ref(new Set<number>())
const activeStackCoverIds = computed(() => allCoverIds.value.filter((bookId) => !failedCovers.value.has(bookId)))
/** The date on the front cover is the newest issue's, so that issue stays in front even without a cover of its own. */
const stackCoverIds = computed(() => {
  const ids = activeStackCoverIds.value
  const ordered = isMagazine.value ? [props.book.id, ...ids.filter((id) => id !== props.book.id)] : ids
  return ordered.slice(0, MAX_COLLAPSED_STACK_COVERS)
})

const resolvedCoverId = computed<number | null>(() => {
  const c = collapsed.value
  const fallback = mosaicCoverIds.value[0] ?? null
  switch (seriesCardCoverMode.value) {
    case 'first-volume':
      return c.firstVolumeBookId ?? fallback
    case 'latest-volume':
      return c.latestVolumeBookId ?? fallback
    case 'first-unread':
      return c.firstUnreadBookId ?? c.firstVolumeBookId ?? fallback
    default:
      return null
  }
})

const showSingleCover = computed(() => !isStack.value && !isMosaic.value && resolvedCoverId.value != null)
const singleCoverRatio = ref<number | null>(null)
const coverSlotRatio = computed(() => coverAspectRatioValue(String(effectiveCoverAspectRatio.value)))
// In natural-bottom the single cover shrinks to its own shape, so the badges and hover overlay follow it.
const coverOverlayFrameStyle = computed(() => {
  if (bookCoverDisplayMode.value !== 'natural-bottom' || !showSingleCover.value || singleCoverRatio.value === null) return { inset: '0' }
  return fittedCoverFrameStyle(singleCoverRatio.value, coverSlotRatio.value, 'bottom')
})

watch(resolvedCoverId, () => {
  singleCoverRatio.value = null
})
watch(
  () => props.mediaKind ?? null,
  () => {
    failedCovers.value = new Set()
    loadedCovers.value = new Set()
    singleCoverRatio.value = null
  },
)
watch(
  allCoverIds,
  (ids) => {
    const activeIds = new Set(ids)
    failedCovers.value = new Set([...failedCovers.value].filter((id) => activeIds.has(id)))
    loadedCovers.value = new Set([...loadedCovers.value].filter((id) => activeIds.has(id)))
  },
  { immediate: true },
)
const mediaProfile = computed(() => getBookMediaProfile(props.book.files))
const isAudiobook = computed(() => mediaProfile.value.primaryMediaKind === 'audiobook')
const isComic = computed(() => mediaProfile.value.primaryMediaKind === 'comic')

function handleCoverLoad(bookId: number) {
  loadedCovers.value = new Set([...loadedCovers.value, bookId])
}

function handleCoverError(bookId: number) {
  loadedCovers.value = new Set([...loadedCovers.value].filter((id) => id !== bookId))
  failedCovers.value = new Set([...failedCovers.value, bookId])
}

function handleSingleCoverLoad(ratio: number | null) {
  singleCoverRatio.value = ratio
}

function handleSingleCoverError() {
  singleCoverRatio.value = null
}

function seriesCoverUrl(bookId: number): string {
  const version = bookId === props.book.id ? props.book.coverVersion : collapsed.value.coverUpdatedAtByBookId?.[bookId]
  const preference = props.mediaKind ? { preferredMediaKind: props.mediaKind } : undefined
  return coverUrl(bookId, 'thumbnail', version, preference)
}

const seriesLocation = computed<RouteLocationRaw | null>(() =>
  props.selectionMode || props.book.seriesId == null ? null : seriesPageLocation(props.book.seriesId, seriesKind.value, { from: route.fullPath }),
)

function handleClick(event: MouseEvent) {
  if (openInNewTabIfRequested(event, seriesLocation.value)) return
  openSeriesDetails()
}

function handleAuxClick(event: MouseEvent) {
  openInNewTabIfRequested(event, seriesLocation.value)
}

function openSeriesDetails() {
  if (seriesLocation.value == null) return
  void router.push(seriesLocation.value)
}

async function openAuthorDetails() {
  if (props.selectionMode) return
  const authorName = authorQuery.value?.trim()
  if (!authorName) return

  try {
    const page = await fetchAuthors({ q: authorName, page: 0, size: 5, sort: 'name', order: 'asc' })
    const author = page.items.find((item) => item.name.trim().toLocaleLowerCase() === authorName.toLocaleLowerCase())
    if (author) {
      void router.push({ name: 'author-detail', params: { id: author.id }, query: { from: route.fullPath } })
      return
    }
  } catch {
    // Fall back to the filtered author list below.
  }

  void router.push({ name: 'authors', query: { q: authorName } })
}

function handleLabelClick(field: GridCardLabelField) {
  if (props.selectionMode) return
  if (field === 'author') {
    void openAuthorDetails()
    return
  }
  openSeriesDetails()
}

function handlePrimaryLabelClick() {
  handleLabelClick(gridCardPrimaryLabel.value)
}

function handleSecondaryLabelClick() {
  handleLabelClick(gridCardSecondaryLabel.value)
}

function tileClass(index: number): string {
  if (tileCount.value <= 1) return 'col-span-2 row-span-2'
  if (tileCount.value === 2) return 'row-span-2'
  if (tileCount.value === 3 && index === 0) return 'row-span-2'
  return ''
}

const stackCoverStyles = computed(() =>
  stackCoverIds.value.map((_, index) => {
    const coverWidth = 100 - STACK_COVER_STEP_PCT * Math.max(0, stackCoverIds.value.length - 1)

    return {
      right: `${STACK_COVER_STEP_PCT * index}%`,
      bottom: `${STACK_COVER_STEP_PCT * index}%`,
      width: `${coverWidth}%`,
      aspectRatio: effectiveCoverAspectRatio.value,
      zIndex: 100 - index,
      boxShadow:
        index === 0
          ? '0 18px 34px -20px rgba(15, 23, 42, 0.72), 0 8px 14px -12px rgba(15, 23, 42, 0.28)'
          : '0 14px 26px -20px rgba(15, 23, 42, 0.58), 0 6px 12px -12px rgba(15, 23, 42, 0.22)',
      transformOrigin: 'center',
      transform: 'translateY(0) scale(1)',
      transition: 'transform 190ms cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 220ms ease',
      willChange: 'transform',
    }
  }),
)

function resolveSeriesLabel(field: GridCardLabelField): string | null {
  if (field === 'hidden') return null
  if (field === 'author') return authorLine.value?.trim() || null
  return seriesName.value?.trim() || null
}

const primaryLabelText = computed(() => resolveSeriesLabel(gridCardPrimaryLabel.value))
const secondaryLabelText = computed(() => resolveSeriesLabel(gridCardSecondaryLabel.value))

const showLabels = computed(() => props.showLabel && cardInfoMode.value === 'below-cover')
/** A magazine's two lines are its name and its newest issue, whatever fields the books show; a hidden field gives up its line. */
const showMagazineLabels = computed(
  () => isMagazine.value && showLabels.value && (gridCardPrimaryLabel.value !== 'hidden' || gridCardSecondaryLabel.value !== 'hidden'),
)
const hasSecondLine = computed(() => gridCardSecondaryLabel.value !== 'hidden')
const latestIssueName = computed(() => (isMagazine.value ? latestIssueText(t, props.book.issue) : null))
const latestIssueLine = computed(() => (showMagazineLabels.value && hasSecondLine.value ? latestIssueName.value : null))
/** Names the newest issue on its own cover, unless a line below already does or the cover is of another issue. */
const latestIssueChip = computed(() => {
  if (!isMagazine.value || !props.book.issue || latestIssueLine.value) return null
  if (showSingleCover.value && resolvedCoverId.value !== props.book.id) return null
  return issueChipText(t, props.book.issue)
})

const primaryLabelLocation = computed(() => (gridCardPrimaryLabel.value === 'author' ? null : seriesLocation.value))
const secondaryLabelLocation = computed(() => (gridCardSecondaryLabel.value === 'author' ? null : seriesLocation.value))
</script>

<template>
  <div
    class="flex flex-col @container"
    :class="selectionMode ? 'cursor-default' : 'cursor-pointer'"
    :inert="selectionMode || undefined"
    @click="handleClick"
    @auxclick="handleAuxClick"
  >
    <!-- Cover -->
    <div class="group">
      <BookCoverSurface
        class="relative w-full rounded-sm overflow-hidden transition-[box-shadow,transform] duration-150 will-change-transform group-hover:[transform:var(--cover-hover-transform)] motion-reduce:group-hover:[transform:none]"
        :class="isStack || showSingleCover ? 'book-cover-surface--spine-fitted' : ''"
        interactive
        :disable-spine="isAudiobook"
        :is-comic="isComic"
        :style="{ aspectRatio: effectiveCoverAspectRatio, ...(isStack ? { backgroundColor: 'transparent', boxShadow: 'none' } : {}) }"
      >
        <div v-if="isStack" class="absolute inset-0 isolate overflow-hidden" data-testid="series-cover-stack">
          <div class="absolute inset-x-[12%] bottom-[5%] h-5 rounded-full bg-black/12 blur-2xl opacity-45" />
          <div
            v-for="(bookId, i) in stackCoverIds"
            :key="bookId"
            class="absolute overflow-hidden rounded-md"
            :style="stackCoverStyles[i] ?? {}"
            data-testid="series-stack-cover"
          >
            <BookCoverArtwork
              :src="seriesCoverUrl(bookId)"
              :has-cover="!isMagazine || bookId !== book.id || (book.hasCover && !failedCovers.has(bookId))"
              :title="seriesName"
              :author-line="authorLine"
              :seed="`series-${bookId}`"
              :frame-aspect-ratio="effectiveCoverAspectRatio"
              alt=""
              loading="lazy"
              decoding="async"
              :spine="!isAudiobook"
              :is-comic="isComic"
              @error="() => handleCoverError(bookId)"
            />

            <template v-if="i === 0">
              <div
                class="absolute right-1.5 top-1.5 z-20 rounded-sm bg-black/70 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-white group-hover:opacity-0 transition-opacity duration-150"
                data-testid="series-count-badge"
              >
                {{ collapsed.bookCount }}
              </div>
              <span v-if="latestIssueChip" class="latest-issue-chip" data-testid="latest-issue-chip">{{ latestIssueChip }}</span>
            </template>
          </div>
          <div
            v-if="stackCoverIds.length === 0"
            class="absolute inset-x-[24%] bottom-[6%] top-[6%] overflow-hidden rounded-md shadow-[0_12px_28px_-18px_rgba(15,23,42,0.7)]"
            data-testid="series-cover-stack-fallback"
          >
            <BookCoverPlaceholder title="" author-line="" :is-audio="false" seed="series-empty" />
          </div>
        </div>

        <!-- Single cover mode -->
        <div v-else-if="!isMosaic && resolvedCoverId != null" class="absolute inset-0" data-testid="series-single-cover">
          <BookCoverArtwork
            :src="seriesCoverUrl(resolvedCoverId)"
            :has-cover="true"
            :title="seriesName"
            :author-line="authorLine"
            :seed="`series-${resolvedCoverId}`"
            :frame-aspect-ratio="effectiveCoverAspectRatio"
            alt=""
            loading="lazy"
            decoding="async"
            :spine="!isAudiobook"
            :is-comic="isComic"
            @load="handleSingleCoverLoad"
            @error="handleSingleCoverError"
          />
        </div>

        <!-- Adaptive cover mosaic -->
        <div v-else class="absolute inset-0 grid grid-cols-2 grid-rows-2">
          <template v-for="(bookId, i) in mosaicCoverIds" :key="bookId">
            <div class="relative overflow-hidden" :class="tileClass(i)" data-testid="series-cover-tile">
              <div
                class="absolute inset-0 transition-opacity duration-200 ease-out"
                :class="loadedCovers.has(bookId) && !failedCovers.has(bookId) ? 'opacity-0 pointer-events-none' : 'opacity-100'"
                aria-hidden="true"
              >
                <BookCoverPlaceholder title="" author-line="" :is-audio="false" :seed="`series-${bookId}`" />
              </div>
              <img
                v-if="!failedCovers.has(bookId)"
                :src="seriesCoverUrl(bookId)"
                class="absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ease-out"
                :class="loadedCovers.has(bookId) ? 'opacity-100' : 'opacity-0'"
                loading="lazy"
                alt=""
                @load="() => handleCoverLoad(bookId)"
                @error="() => handleCoverError(bookId)"
              />
              <span v-if="!loadedCovers.has(bookId) && !failedCovers.has(bookId)" class="absolute inset-0 z-[1] animate-pulse bg-foreground/5" />
            </div>
          </template>
          <div v-if="mosaicCoverIds.length === 0" class="relative overflow-hidden" :class="tileClass(0)" data-testid="series-cover-fallback">
            <BookCoverPlaceholder title="" author-line="" :is-audio="false" seed="series-empty" />
          </div>
        </div>

        <div
          v-if="!isStack"
          data-testid="series-overlay-frame"
          class="absolute z-10 overflow-hidden rounded-[inherit]"
          :style="coverOverlayFrameStyle"
        >
          <!-- Count badge -->
          <div
            class="absolute right-1.5 top-1.5 z-10 rounded-sm bg-black/70 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-white group-hover:opacity-0 transition-opacity duration-150"
            data-testid="series-count-badge"
          >
            {{ collapsed.bookCount }}
          </div>

          <!-- A magazine's newest issue, in the corner of the series type badge -->
          <span
            v-if="latestIssueChip"
            class="latest-issue-chip transition-opacity duration-150 group-hover:opacity-0"
            data-testid="latest-issue-chip"
            >{{ latestIssueChip }}</span
          >

          <!-- Series type badge -->
          <div
            v-else
            class="absolute bottom-1.5 left-1.5 z-10 rounded-sm bg-black/70 p-1 text-white group-hover:opacity-0 transition-opacity duration-150"
            data-testid="series-type-badge"
          >
            <component :is="seriesIcon" :size="10" />
          </div>

          <!-- Hover overlay -->
          <div
            class="absolute inset-0 flex flex-col p-2 opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-150 pointer-events-none group-hover:pointer-events-auto group-active:pointer-events-auto"
            :class="overlayBackground"
          >
            <div class="flex-1 flex items-center justify-center">
              <button
                class="size-[30cqi] flex items-center justify-center rounded-full bg-primary text-white shadow-2xl transition-all duration-300 scale-75 group-hover:scale-100"
                data-testid="series-hover-action"
                @click.stop="handleClick"
              >
                <component :is="seriesIcon" class="size-[16cqi]" />
              </button>
            </div>
            <div v-if="showHoverText" class="shrink-0 flex flex-col">
              <p class="text-xs font-semibold text-white leading-tight" :class="hoverTitleClampClass">
                {{ seriesName }}
              </p>
              <p v-if="authorLine" class="text-[10px] text-white/70 truncate mt-0.5">
                {{ authorLine }}
              </p>
              <p v-if="latestIssueName" class="mt-0.5 truncate text-[10px] text-white">{{ latestIssueName }}</p>
            </div>
          </div>

          <!-- Read progress bar -->
          <div v-if="showProgressBar" class="absolute bottom-0 left-0 right-0 h-[3px] z-20 bg-white/20" data-testid="series-progress-bar">
            <div class="h-full bg-primary" :style="{ width: `${progressPercent}%` }" data-testid="series-progress-fill" />
          </div>
        </div>
      </BookCoverSurface>
    </div>

    <div v-if="showMagazineLabels" class="magazine-label" :class="hasSecondLine ? 'h-10' : 'h-6'" data-testid="magazine-label">
      <ActivateLink
        v-if="seriesLocation"
        :to="seriesLocation"
        class="magazine-label__name"
        data-testid="grid-card-label-primary"
        @activate="openSeriesDetails"
      >
        {{ seriesName }}
      </ActivateLink>
      <span v-else class="magazine-label__name" data-testid="grid-card-label-primary">{{ seriesName }}</span>
      <span v-if="latestIssueLine" class="magazine-label__issue" :title="latestIssueLine" data-testid="grid-card-label-secondary">{{
        latestIssueLine
      }}</span>
    </div>
    <div v-else-if="showLabels && (primaryLabelText || secondaryLabelText)" class="grid-card-label">
      <ActivateLink
        v-if="primaryLabelText && primaryLabelLocation"
        :to="primaryLabelLocation"
        class="grid-card-label__primary"
        data-testid="grid-card-label-primary"
        @activate="handlePrimaryLabelClick"
      >
        {{ primaryLabelText }}
      </ActivateLink>
      <button
        v-else-if="primaryLabelText"
        type="button"
        class="grid-card-label__primary"
        data-testid="grid-card-label-primary"
        @click.stop="handlePrimaryLabelClick"
      >
        {{ primaryLabelText }}
      </button>
      <ActivateLink
        v-if="secondaryLabelText && secondaryLabelLocation"
        :to="secondaryLabelLocation"
        class="grid-card-label__secondary"
        data-testid="grid-card-label-secondary"
        @activate="handleSecondaryLabelClick"
      >
        {{ secondaryLabelText }}
      </ActivateLink>
      <button
        v-else-if="secondaryLabelText"
        type="button"
        class="grid-card-label__secondary"
        data-testid="grid-card-label-secondary"
        @click.stop="handleSecondaryLabelClick"
      >
        {{ secondaryLabelText }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* Shrinks with the smallest covers, then wraps: a date is never cut off. */
.latest-issue-chip {
  position: absolute;
  inset-inline-start: 6px;
  bottom: 6px;
  z-index: 20;
  max-width: calc(100% - 12px);
  padding: 2px clamp(4px, 10cqi - 6px, 6px);
  border-radius: 4px;
  background: oklch(0 0 0 / 0.74);
  color: white;
  font-size: clamp(9.5px, 9.4cqi, 11px);
  line-height: 15px;
  font-weight: 600;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

/* Fills the height the grid keeps for its labels, so every cover of a row starts at the same line. */
.magazine-label {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding-top: 5px;
}

.magazine-label__name,
.magazine-label__issue {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.magazine-label__name {
  color: var(--foreground);
  font-size: 12px;
  line-height: 16px;
  font-weight: 600;
}

a.magazine-label__name:hover {
  text-decoration: underline;
}

.magazine-label__issue {
  color: var(--muted-foreground);
  font-size: 11px;
  line-height: 14px;
}

.grid-card-label {
  padding-top: 4px;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.grid-card-label__primary {
  font-size: 0.75rem;
  line-height: 1.25rem;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--foreground);
  text-align: left;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  min-width: 0;
  width: 100%;
}

.grid-card-label__primary:hover {
  text-decoration: underline;
}

.grid-card-label__secondary {
  font-size: 0.675rem;
  line-height: 0.875rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted-foreground);
  margin-top: 2px;
  text-align: left;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  min-width: 0;
  width: 100%;
}

.grid-card-label__secondary:hover {
  text-decoration: underline;
}
</style>
