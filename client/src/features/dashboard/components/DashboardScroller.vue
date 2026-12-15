<script setup lang="ts">
import { computed, ref, useAttrs } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { breakpointsTailwind, useBreakpoints, useResizeObserver } from '@vueuse/core'
import { ChevronLeft, ChevronRight, RefreshCw } from '@lucide/vue'

import type { BookCard, ConcreteBookMediaKind, CoverAspectRatio, ScrollerType } from '@bookorbit/types'
import BookCoverCard from '@/features/book/components/BookCoverCard.vue'
import BookQuickView from '@/features/book/components/BookQuickView.vue'
import AddToCollectionSheet from '@/features/collection/components/AddToCollectionSheet.vue'
import DeleteBookDialog from '@/features/book/components/DeleteBookDialog.vue'
import { useDashboardScroller } from '../composables/useDashboardScroller'
import DashboardIssueStack from './DashboardIssueStack.vue'
import { useDeleteBook } from '@/features/book/composables/useDeleteBook'
import { coverShapeOf } from '../lib/board-order'
import { SHELF_ICONS } from '../lib/shelf-icons'
import { MIN_SHELF_ROWS, chunkIntoBands, effectiveShelfRows, shelfBookLimit } from '../lib/shelf-rows'

defineOptions({
  inheritAttrs: false,
})

const props = defineProps<{
  type: ScrollerType
  title: string
  limit?: number
  rows?: number
  smartScopeId?: number
}>()

const attrs = useAttrs()
const { t } = useI18n()

const DEFAULT_BOOKS_PER_ROW = 20

const { sm } = useBreakpoints(breakpointsTailwind)
const shelfRows = computed(() => effectiveShelfRows(props.rows ?? MIN_SHELF_ROWS, !sm.value))

// Snapshotted at setup so resizing across the breakpoint re-flows the books
// already fetched instead of firing another batch request.
const { books, stacks, loading, error, refresh } = useDashboardScroller(
  props.type,
  shelfBookLimit(props.limit ?? DEFAULT_BOOKS_PER_ROW, shelfRows.value),
  props.smartScopeId,
)

const bands = computed(() => chunkIntoBands(books.value, shelfRows.value))

const scrollEl = ref<HTMLElement | null>(null)
const bandsEl = ref<HTMLElement | null>(null)
const overflows = ref(false)
const expanded = ref(false)

useResizeObserver([scrollEl, bandsEl], () => {
  const el = scrollEl.value
  if (el && !expanded.value) overflows.value = el.scrollWidth > el.clientWidth + 1
})

function scrollByPage(direction: 1 | -1) {
  const el = scrollEl.value
  if (!el) return
  const towards = getComputedStyle(el).direction === 'rtl' ? -direction : direction
  el.scrollBy({ left: towards * el.clientWidth, behavior: 'smooth' })
}

function handleScrollBack() {
  scrollByPage(-1)
}

function handleScrollOn() {
  scrollByPage(1)
}

function handleToggleExpanded() {
  expanded.value = !expanded.value
}

const SKELETONS_PER_BAND = 8
const skeletonBands = computed(() => Array.from({ length: shelfRows.value }, () => Array.from({ length: SKELETONS_PER_BAND })))
const shelfMediaKind = computed<ConcreteBookMediaKind | null>(() => (props.type === 'continue-listening' ? 'audiobook' : null))

// 'move-to-library' is part of the shared card contract; this view does not
// opt in, so it never fires here.
type BookActionType = 'quick-view' | 'edit-metadata' | 'add-to-collection' | 'move-to-library' | 'delete'

const quickViewBookId = ref<number | null>(null)
const quickViewOpen = ref(false)

const addToCollectionOpen = ref(false)
const addToCollectionBookId = ref<number | null>(null)

const {
  pendingId: deleteBookId,
  deleting: deletingBook,
  editions: deleteEditions,
  promptDelete,
  cancelDelete,
  confirmDelete,
} = useDeleteBook((id) => {
  books.value = books.value.filter((b) => b.id !== id)
})

function handleBookAction(book: BookCard, action: BookActionType) {
  if (action === 'quick-view') {
    quickViewBookId.value = book.id
    quickViewOpen.value = true
    return
  }
  if (action === 'add-to-collection') {
    addToCollectionBookId.value = book.id
    addToCollectionOpen.value = true
    return
  }
  if (action === 'delete') {
    promptDelete(book.id, book)
  }
}

/** Every cover of a shelf takes the same frame, so the row keeps one height; audiobooks keep theirs square. */
const coverAspectRatio = computed<CoverAspectRatio>(() => (coverShapeOf(props.type) === 'square' ? '1/1' : '2/3'))
/** The widest shelf shows sixteen covers across, the narrowest three. */
const COVERS_ACROSS =
  '[--across:3] [--gap:14px] @[520px]:[--across:4] @[620px]:[--across:5] @[620px]:[--gap:18px] @[760px]:[--across:6] @[900px]:[--across:7] @[1040px]:[--across:8] @[1190px]:[--across:9] @[1340px]:[--across:10] @[1490px]:[--across:11] @[1640px]:[--across:12] @[1940px]:[--across:14] @[2240px]:[--across:16]'
const TILE = 'w-[calc((100cqi-(var(--across)-1)*var(--gap))/var(--across))]'
</script>

<template>
  <section
    v-bind="attrs"
    class="group/scroller flex flex-col rounded-2xl border border-primary/40 bg-card/30 p-3.5 shadow-sm backdrop-blur-[1px] sm:px-4.5 sm:pb-4.5"
  >
    <header class="mb-3.25 flex min-h-5 items-center gap-2">
      <component :is="SHELF_ICONS[type]" :size="16" class="shrink-0 text-primary" aria-hidden="true" />
      <h2 class="min-w-0 truncate text-[15px] leading-5 font-semibold text-foreground">{{ title }}</h2>
      <div class="ms-auto flex shrink-0 items-center gap-1 text-[13px] font-medium">
        <template v-if="overflows && !expanded">
          <button
            type="button"
            :aria-label="t('common.previous')"
            class="-my-1 hidden size-7 place-items-center rounded-md text-foreground opacity-0 transition-opacity group-hover/scroller:opacity-100 hover:bg-muted focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:grid"
            @click="handleScrollBack"
          >
            <ChevronLeft :size="16" class="rtl:rotate-180" aria-hidden="true" />
          </button>
          <button
            type="button"
            :aria-label="t('common.next')"
            class="-my-1 me-1 hidden size-7 place-items-center rounded-md text-foreground opacity-0 transition-opacity group-hover/scroller:opacity-100 hover:bg-muted focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:grid"
            @click="handleScrollOn"
          >
            <ChevronRight :size="16" class="rtl:rotate-180" aria-hidden="true" />
          </button>
        </template>
        <RouterLink
          v-if="smartScopeId && type === 'smart-scope'"
          :to="{ name: 'smartScope', params: { id: smartScopeId } }"
          class="rounded-sm text-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >{{ t('dashboard.scroller.seeAll') }}</RouterLink
        >
        <button
          v-else-if="overflows || expanded"
          type="button"
          :aria-expanded="expanded"
          class="rounded-sm text-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          @click="handleToggleExpanded"
        >
          {{ expanded ? t('dashboard.scroller.showLess') : t('dashboard.scroller.seeAll') }}
        </button>
      </div>
    </header>

    <!-- Skeleton -->
    <div v-if="loading" class="@container overflow-hidden">
      <span role="status" class="sr-only">{{ t('common.loading') }}</span>
      <div class="flex w-max flex-col gap-(--gap)" :class="COVERS_ACROSS" aria-hidden="true">
        <div v-for="(skeletonBand, bandIndex) in skeletonBands" :key="bandIndex" class="flex gap-(--gap)">
          <div
            v-for="(_, n) in skeletonBand"
            :key="n"
            class="shrink-0 animate-pulse rounded-md bg-muted"
            :class="TILE"
            :style="{ aspectRatio: coverAspectRatio }"
          />
        </div>
      </div>
    </div>

    <!-- Error -->
    <div v-else-if="error" role="alert" class="flex items-center gap-2.5 text-sm text-muted-foreground">
      <span>{{ t('dashboard.scroller.failedToLoad') }}</span>
      <button
        type="button"
        class="flex items-center gap-1.5 rounded-sm text-[13px] font-medium text-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        @click="refresh"
      >
        <RefreshCw :size="12" aria-hidden="true" />
        {{ t('dashboard.common.retry') }}
      </button>
    </div>

    <!-- Empty -->
    <div v-else-if="books.length === 0" class="flex flex-col items-center justify-center gap-3 py-6 text-center">
      <div class="flex h-11 w-11 items-center justify-center rounded-full bg-muted" aria-hidden="true">
        <component :is="SHELF_ICONS[type]" :size="18" class="text-muted-foreground" />
      </div>
      <p class="text-sm text-muted-foreground">
        <template v-if="type === 'continue-reading'">{{ t('dashboard.scroller.empty.continueReading') }}</template>
        <template v-else-if="type === 'continue-listening'">{{ t('dashboard.scroller.empty.continueListening') }}</template>
        <template v-else-if="type === 'want-to-read'">{{ t('dashboard.scroller.empty.wantToRead') }}</template>
        <template v-else-if="type === 'up-next-in-series'">{{ t('dashboard.scroller.empty.upNextInSeries') }}</template>
        <template v-else-if="type === 'recently-added'">{{ t('dashboard.scroller.empty.recentlyAdded') }}</template>
        <template v-else-if="type === 'smart-scope'">{{ t('dashboard.scroller.empty.smartScope') }}</template>
        <template v-else>{{ t('dashboard.scroller.empty.default') }}</template>
      </p>
    </div>

    <!-- Books -->
    <div v-else class="@container">
      <!-- The padding leaves room for a cover to lift and for the sheets behind a stack, and the margin takes it back. -->
      <div
        ref="scrollEl"
        class="-mx-1 -mt-2.25 -mb-1.5 px-1 pt-2.25 pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        :class="expanded ? '' : 'snap-x scroll-px-1 overflow-x-auto overscroll-x-contain'"
      >
        <div ref="bandsEl" class="flex flex-col gap-(--gap)" :class="[COVERS_ACROSS, expanded ? '' : 'w-max']">
          <div
            v-for="(band, bandIndex) in expanded ? [books] : bands"
            :key="bandIndex"
            data-testid="shelf-band"
            class="flex items-end gap-(--gap)"
            :class="{ 'flex-wrap': expanded }"
          >
            <div v-for="book in band" :key="book.id" class="shrink-0 snap-start" :class="TILE">
              <DashboardIssueStack v-if="stacks.has(book.id)" :book="book" :stack="stacks.get(book.id)!" />
              <BookCoverCard
                v-else
                quiet
                :book="book"
                :cover-aspect-ratio="coverAspectRatio"
                :media-kind="shelfMediaKind"
                @action="handleBookAction(book, $event)"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <BookQuickView :book-id="quickViewBookId" :open="quickViewOpen" @update:open="quickViewOpen = $event" />

  <AddToCollectionSheet
    :open="addToCollectionOpen"
    :selection-payload="{ bookIds: addToCollectionBookId ? [addToCollectionBookId] : [] }"
    :selected-count="addToCollectionBookId ? 1 : 0"
    @update:open="addToCollectionOpen = $event"
  />

  <DeleteBookDialog
    :open="deleteBookId !== null"
    :deleting="deletingBook"
    :editions="deleteEditions"
    @confirm="confirmDelete"
    @cancel="cancelDelete"
  />
</template>
