<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useElementSize, useWindowSize, watchDebounced } from '@vueuse/core'
import { RecycleScroller } from 'vue-virtual-scroller'
import type { BookCard, ConcreteBookMediaKind, CoverAspectRatio, JumpBucketKind } from '@bookorbit/types'
import BookCoverCard from './BookCoverCard.vue'
import BookCoverSkeleton from './BookCoverSkeleton.vue'
import CollapsedSeriesCard from './CollapsedSeriesCard.vue'
import { cardMediaView } from '../lib/card-media'
import { COVER_ASPECT_RATIO_KEY, DEFAULT_COVER_ASPECT_RATIO } from '../lib/cover-aspect-ratio'
import { isBookPlaceholder, type BookSlot } from '../composables/useBookWindow'
import { useDisplaySettings } from '@/composables/useDisplaySettings'

type BookActionType = 'quick-view' | 'add-to-collection' | 'move-to-library' | 'delete'

const props = withDefaults(
  defineProps<{
    books: BookSlot[]
    coverSize: number
    gridGap: number
    selectionMode?: boolean
    isSelected?: (bookId: number) => boolean
    newBookIds?: Set<number>
    virtualized?: boolean
    squareCoverScale?: number
    railGutter?: boolean
    railGutterKind?: JumpBucketKind | null
    allowMoveToLibrary?: boolean
    /** Draws every card as this medium when the book has it, such as in a series' Audiobooks group. */
    mediaKind?: ConcreteBookMediaKind | null
  }>(),
  {
    selectionMode: false,
    isSelected: undefined,
    newBookIds: () => new Set<number>(),
    virtualized: true,
    squareCoverScale: 1,
    railGutter: false,
    railGutterKind: null,
    mediaKind: null,
  },
)

const emit = defineEmits<{
  action: [book: BookCard, action: BookActionType]
  select: [bookId: number, event: MouseEvent]
  'update:book': [updated: BookCard]
  range: [startIndex: number, endIndex: number]
  'first-visible-index': [index: number]
}>()

const containerRef = ref<HTMLElement | null>(null)
const scrollerRef = ref<{ scrollToItem: (index: number, options?: { align?: 'start' | 'center' | 'end' | 'auto' }) => void } | null>(null)
const { width: containerWidth } = useElementSize(containerRef)
const { width: windowWidth } = useWindowSize()

function asPositiveInt(value: unknown, fallback: number) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.round(n)
}

function normalizeScale(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 1) return 1
  return n
}

// During a window drag the measured width changes every frame; relayout only
// after it settles so the virtual pool is not reshuffled continuously. The
// first measurement applies immediately to avoid a blank mount.
const settledWidth = ref(0)
watch(
  containerWidth,
  (width) => {
    const rounded = Math.round(Number(width))
    if (!Number.isFinite(rounded) || rounded <= 0) return
    if (settledWidth.value === 0) settledWidth.value = rounded
  },
  { immediate: true },
)
watchDebounced(
  containerWidth,
  (width) => {
    const rounded = Math.round(Number(width))
    if (!Number.isFinite(rounded) || rounded <= 0) return
    settledWidth.value = rounded
  },
  { debounce: 120 },
)

const coverPx = computed(() => asPositiveInt(props.coverSize, 140))
const gapPx = computed(() => asPositiveInt(props.gridGap, 20))
const squareCoverScale = computed(() => normalizeScale(props.squareCoverScale))

const availableWidth = computed(() => {
  if (settledWidth.value > 0) return settledWidth.value

  const direct = Number(containerRef.value?.getBoundingClientRect().width ?? 0)
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct)

  const parent = Number(containerRef.value?.parentElement?.getBoundingClientRect().width ?? 0)
  if (Number.isFinite(parent) && parent > 0) return Math.round(parent)

  const viewport = Number(windowWidth.value)
  if (Number.isFinite(viewport) && viewport > 0) return Math.round(Math.max(viewport - 48, 0))

  return coverPx.value + gapPx.value
})

const targetCellSize = computed(() => coverPx.value + gapPx.value)
const gridItems = computed(() => {
  const cols = Math.floor((availableWidth.value + gapPx.value) / targetCellSize.value)
  return Number.isFinite(cols) && cols > 0 ? cols : 1
})
const itemSecondarySize = computed(() => {
  return Math.max(1, Math.floor((availableWidth.value + gapPx.value) / gridItems.value))
})
const coverAspectRatio = inject(COVER_ASPECT_RATIO_KEY, ref(DEFAULT_COVER_ASPECT_RATIO))
const aspectMultiplier = computed(() => (coverAspectRatio.value === '1/1' ? 1 : 3 / 2))

const cardWidth = computed(() => Math.max(1, itemSecondarySize.value - gapPx.value))
const cardHeight = computed(() => Math.max(1, Math.round(cardWidth.value * aspectMultiplier.value)))

const { gridCardSecondaryLabel, cardInfoMode } = useDisplaySettings()
const labelAreaHeight = computed(() => {
  if (cardInfoMode.value !== 'below-cover') return 0
  const hasSecondary = gridCardSecondaryLabel.value !== 'hidden'
  return hasSecondary ? 40 : 24
})
const showLabel = computed(() => cardInfoMode.value === 'below-cover')

const itemSize = computed(() => cardHeight.value + labelAreaHeight.value + gapPx.value)
const buffer = computed(() => Math.max(itemSize.value * 2, 240))

const scrollerStyle = computed(() => ({
  '--book-grid-gap': `${gapPx.value}px`,
  '--book-grid-height': `${cardHeight.value}px`,
  '--book-grid-label-height': `${labelAreaHeight.value}px`,
}))

const staticGridStyle = computed(() => ({
  gap: `${gapPx.value}px`,
  gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${coverPx.value}px), 1fr))`,
}))

const staticVariableWrapStyle = computed(() => ({
  gap: `${gapPx.value}px`,
}))

const useVariableStaticWidths = computed(() => !props.virtualized && squareCoverScale.value > 1)

const staticBooks = computed(() => props.books.filter((slot): slot is BookCard => !isBookPlaceholder(slot)))

function asBook(slot: BookSlot): BookCard {
  return slot as BookCard
}

function staticItemStyle(book: BookCard): { width: string; maxWidth: string } {
  const scale = staticCoverAspectRatio(book) === '1/1' ? squareCoverScale.value : 1
  const width = Math.max(1, Math.round(coverPx.value * scale))
  return { width: `${width}px`, maxWidth: '100%' }
}

function staticCoverAspectRatio(book: BookCard): CoverAspectRatio {
  return cardMediaView(book, props.mediaKind)?.coverAspectRatio ?? book.coverAspectRatio ?? coverAspectRatio.value
}

function handleScrollerUpdate(startIndex: number, endIndex: number) {
  emit('range', startIndex, endIndex)
}

// First visible index from scroll geometry: O(1), no per-cell DOM reads, and
// independent of RecycleScroller's buffer-inflated visibleStartIndex.
const firstVisibleIndex = ref(0)
let scrollParent: HTMLElement | null = null
let scrollRafId = 0
// Cards slide under a resting pointer while the grid scrolls; without this each one would lift and
// reveal its dock for a frame or two as it passes, which reads as flicker.
const scrolling = ref(false)
let scrollingTimer: ReturnType<typeof setTimeout> | null = null
const SCROLL_SETTLE_MS = 150

let jumpAnchorIndex: number | null = null
let jumpAnchorRowStart: number | null = null

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return null
}

function computeFirstVisibleIndex() {
  const gridEl = containerRef.value
  if (!scrollParent || !gridEl || props.books.length === 0 || itemSize.value <= 0) return
  const parentRect = scrollParent.getBoundingClientRect()
  const gridRect = gridEl.getBoundingClientRect()
  const scrolledIntoGrid = parentRect.top - gridRect.top
  const row = Math.max(0, Math.floor(scrolledIntoGrid / itemSize.value))
  const cols = gridItems.value
  const rowStart = Math.min(props.books.length - 1, row * cols)
  firstVisibleIndex.value = rowStart
  if (jumpAnchorIndex !== null) {
    const lastVisibleRow = Math.max(row, Math.floor(Math.max(0, parentRect.bottom - gridRect.top - 1) / itemSize.value))
    const anchorRow = Math.floor(jumpAnchorIndex / cols)
    if (jumpAnchorRowStart === null) {
      if (anchorRow >= row && anchorRow <= lastVisibleRow) {
        jumpAnchorRowStart = rowStart
        emit('first-visible-index', jumpAnchorIndex)
      }
      return
    }
    if (rowStart === jumpAnchorRowStart) {
      emit('first-visible-index', jumpAnchorIndex)
      return
    }
    jumpAnchorIndex = null
    jumpAnchorRowStart = null
  }
  // At the top boundary the first rail target must stay active. Below it, the
  // midpoint represents the section occupying most of the first visible row.
  const activeIndex = row === 0 ? 0 : Math.min(props.books.length - 1, rowStart + Math.floor((cols - 1) / 2))
  emit('first-visible-index', activeIndex)
}

function markScrolling() {
  scrolling.value = true
  if (scrollingTimer) clearTimeout(scrollingTimer)
  scrollingTimer = setTimeout(() => {
    scrollingTimer = null
    scrolling.value = false
  }, SCROLL_SETTLE_MS)
}

function handleScrollParentScroll() {
  markScrolling()
  if (scrollRafId) return
  scrollRafId = requestAnimationFrame(() => {
    scrollRafId = 0
    computeFirstVisibleIndex()
  })
}

onMounted(() => {
  if (!props.virtualized) return
  void nextTick(() => {
    scrollParent = findScrollParent(containerRef.value)
    scrollParent?.addEventListener('scroll', handleScrollParentScroll, { passive: true })
  })
})

onBeforeUnmount(() => {
  scrollParent?.removeEventListener('scroll', handleScrollParentScroll)
  scrollParent = null
  if (scrollRafId) cancelAnimationFrame(scrollRafId)
  if (scrollingTimer) clearTimeout(scrollingTimer)
})

// Re-anchor on column-count changes so a relayout keeps the same books in
// view. firstVisibleIndex still holds the pre-relayout value here because it
// only updates from scroll events.
watch(gridItems, (next, prev) => {
  if (!props.virtualized || !prev || next === prev) return
  const anchor = firstVisibleIndex.value
  if (anchor <= 0) return
  void nextTick(() => {
    scrollerRef.value?.scrollToItem(anchor)
  })
})

function scrollToIndex(index: number) {
  jumpAnchorIndex = index
  jumpAnchorRowStart = null
  scrollerRef.value?.scrollToItem(index, { align: 'start' })
}

defineExpose({ scrollToIndex })
</script>

<template>
  <div
    ref="containerRef"
    class="w-full"
    :class="railGutter ? (railGutterKind === 'category' ? 'pr-22' : railGutterKind === 'temporal' ? 'pr-14' : 'pr-10') : ''"
  >
    <div
      v-if="!virtualized && useVariableStaticWidths"
      class="flex w-full flex-wrap content-start items-end"
      :style="staticVariableWrapStyle"
      data-testid="book-grid-static"
    >
      <div
        v-for="book in staticBooks"
        :key="book.id"
        class="min-w-0 shrink-0"
        :class="{ 'book-grid-cell--new': props.newBookIds.has(book.id) }"
        :style="staticItemStyle(book)"
      >
        <CollapsedSeriesCard
          v-if="book.collapsedSeries"
          :book="book"
          :show-label="showLabel"
          :selection-mode="selectionMode"
          :media-kind="mediaKind"
        />
        <BookCoverCard
          v-else
          :book="book"
          :show-label="showLabel"
          :cover-aspect-ratio="staticCoverAspectRatio(book)"
          :selection-mode="selectionMode"
          :selected="isSelected?.(book.id) ?? false"
          :allow-move-to-library="allowMoveToLibrary"
          :media-kind="mediaKind"
          @action="emit('action', book, $event)"
          @select="emit('select', book.id, $event)"
          @update:book="emit('update:book', $event)"
        />
      </div>
    </div>

    <div v-else-if="!virtualized" class="grid w-full max-w-full items-end" :style="staticGridStyle" data-testid="book-grid-static">
      <div v-for="book in staticBooks" :key="book.id" class="min-w-0" :class="{ 'book-grid-cell--new': props.newBookIds.has(book.id) }">
        <CollapsedSeriesCard
          v-if="book.collapsedSeries"
          :book="book"
          :show-label="showLabel"
          :selection-mode="selectionMode"
          :media-kind="mediaKind"
        />
        <BookCoverCard
          v-else
          :book="book"
          :show-label="showLabel"
          :selection-mode="selectionMode"
          :selected="isSelected?.(book.id) ?? false"
          :allow-move-to-library="allowMoveToLibrary"
          :media-kind="mediaKind"
          @action="emit('action', book, $event)"
          @select="emit('select', book.id, $event)"
          @update:book="emit('update:book', $event)"
        />
      </div>
    </div>

    <RecycleScroller
      v-else
      ref="scrollerRef"
      :items="books"
      key-field="id"
      page-mode
      emit-update
      :item-size="itemSize"
      :grid-items="gridItems"
      :item-secondary-size="itemSecondarySize"
      :buffer="buffer"
      :style="scrollerStyle"
      class="book-grid-scroller"
      :class="{ 'book-grid-scroller--scrolling': scrolling }"
      @update="handleScrollerUpdate"
    >
      <template #default="{ item }">
        <div class="book-grid-cell" :class="{ 'book-grid-cell--new': props.newBookIds.has(item.id) }">
          <BookCoverSkeleton v-if="isBookPlaceholder(item)" :cover-aspect-ratio="coverAspectRatio" />
          <!-- Every tile takes the grid's shape; art of the other shape follows the cover display setting. -->
          <CollapsedSeriesCard
            v-else-if="asBook(item).collapsedSeries"
            :book="asBook(item)"
            :cover-aspect-ratio="coverAspectRatio"
            :show-label="showLabel"
            :selection-mode="selectionMode"
            :media-kind="mediaKind"
          />
          <BookCoverCard
            v-else
            :book="asBook(item)"
            :cover-aspect-ratio="coverAspectRatio"
            :show-label="showLabel"
            :selection-mode="selectionMode"
            :selected="isSelected?.(item.id) ?? false"
            :allow-move-to-library="allowMoveToLibrary"
            :media-kind="mediaKind"
            @action="emit('action', asBook(item), $event)"
            @select="emit('select', item.id, $event)"
            @update:book="emit('update:book', $event)"
          />
        </div>
      </template>
    </RecycleScroller>
  </div>
</template>

<style>
@import 'vue-virtual-scroller/dist/vue-virtual-scroller.css';
</style>

<style scoped>
.book-grid-scroller {
  width: 100%;
  max-width: 100%;
  /* clip, not hidden: hidden still creates a scrollable box, so focusing a
     rail button could scroll the row sideways and crop the first column. */
  overflow-x: clip;
  overscroll-behavior-x: none;
}

@media (pointer: coarse) {
  .book-grid-scroller {
    touch-action: pan-y pinch-zoom;
  }
}

.book-grid-scroller--scrolling {
  pointer-events: none;
}

.book-grid-cell {
  display: grid;
  align-items: end;
  height: calc(var(--book-grid-height) + var(--book-grid-label-height, 0px) + var(--book-grid-gap));
  box-sizing: border-box;
  padding-left: 0;
  padding-right: var(--book-grid-gap);
  padding-bottom: var(--book-grid-gap);
}

.book-grid-cell--new {
  animation: book-enter 0.25s ease-out both;
}

@keyframes book-enter {
  from {
    transform: translateY(4px) scale(0.98);
  }
  to {
    transform: translateY(0) scale(1);
  }
}
</style>
