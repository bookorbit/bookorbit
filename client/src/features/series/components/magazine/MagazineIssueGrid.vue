<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDebounceFn } from '@vueuse/core'
import type { BookCard, CoverAspectRatio, UserBookStatus } from '@bookorbit/types'
import BookCoverSkeleton from '@/features/book/components/BookCoverSkeleton.vue'
import { ISSUE_PAGE_SIZE, type IssuePages } from '../../composables/useIssuePages'
import { useScrolling, useScrollWindow, type ScrollViewport } from '../../composables/useScrollWindows'
import MagazineIssueCard from './MagazineIssueCard.vue'

type BookActionType = 'quick-view' | 'add-to-collection' | 'move-to-library' | 'delete'

/**
 * The covers of one list of issues. Its full height is there from the start, so nothing below it
 * moves while issues arrive, but only the covers around the visible part of the page exist.
 */
const props = defineProps<{
  pages: IssuePages
  label: string
  columns: number
  tileWidth: number
  coverHeight: number
  captionHeight: number
  gap: number
  coverAspectRatio: CoverAspectRatio
  inYear?: boolean
  byNumber?: boolean
}>()

const emit = defineEmits<{
  action: [book: BookCard, action: BookActionType]
  'update:book': [updated: BookCard]
  'status-change': [book: BookCard, status: UserBookStatus]
}>()

/** Drawn beyond the screen's edges, so a normal scroll meets covers and not empty tiles. */
const OVERSCAN_PX = 400

const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root')

const tileHeight = computed(() => props.coverHeight + props.captionHeight)
const rowPitch = computed(() => tileHeight.value + props.gap)
const rowCount = computed(() => Math.ceil(props.pages.total.value / props.columns))
const gridHeight = computed(() => Math.max(0, rowCount.value * rowPitch.value - props.gap))

const firstRow = ref(0)
const endRow = ref(0)
/** The most rows drawn at once so far. A row that leaves the window hands its cards to the one that enters it. */
const pooledRows = ref(1)

function measure(viewport: ScrollViewport) {
  const element = root.value
  if (!element) return
  const { top } = element.getBoundingClientRect()
  const toRow = (y: number) => Math.min(rowCount.value, Math.max(0, y / rowPitch.value))
  firstRow.value = Math.floor(toRow(viewport.top - OVERSCAN_PX - top))
  endRow.value = Math.ceil(toRow(viewport.bottom + OVERSCAN_PX - top))
  pooledRows.value = Math.max(pooledRows.value, endRow.value - firstRow.value)
}

const firstPosition = computed(() => firstRow.value * props.columns)
const endPosition = computed(() => Math.min(props.pages.total.value, endRow.value * props.columns))

const cells = computed(() =>
  Array.from({ length: Math.max(0, endPosition.value - firstPosition.value) }, (_, index) => {
    const position = firstPosition.value + index
    return { key: position % (pooledRows.value * props.columns), position, book: props.pages.at(position) }
  }),
)

const failedPosition = computed(() => cells.value.find((cell) => !cell.book && props.pages.hasFailed(cell.position))?.position ?? null)
const failedStyle = computed(() => ({
  top: `${Math.floor((failedPosition.value ?? 0) / props.columns) * rowPitch.value}px`,
  height: `${props.coverHeight}px`,
}))

const windowStyle = computed(() => ({
  top: `${firstRow.value * rowPitch.value}px`,
  gap: `${props.gap}px`,
  gridTemplateColumns: `repeat(${props.columns}, ${props.tileWidth}px)`,
  gridAutoRows: `${tileHeight.value}px`,
}))

function ensureVisible(ahead = 0) {
  if (endPosition.value > firstPosition.value) void props.pages.ensure(firstPosition.value, endPosition.value - 1 + ahead)
}

// Dragging the scrollbar through decades passes many pages; only where it rests or lingers is read,
// with a page to spare, so that reading on meets covers and not empty tiles.
const ensureSoon = useDebounceFn(() => ensureVisible(ISSUE_PAGE_SIZE), 60, { maxWait: 180 })

useScrollWindow(measure)
const scrolling = useScrolling()

watch([firstPosition, endPosition], ([, end], [, previousEnd]) => {
  if (previousEnd === 0 && end > 0) ensureVisible()
  else void ensureSoon()
})
watch([() => props.pages, () => props.pages.version.value], () => ensureVisible())

function handleAction(book: BookCard, action: BookActionType) {
  emit('action', book, action)
}

function handleUpdate(updated: BookCard) {
  emit('update:book', updated)
}

function handleStatusChange(book: BookCard, status: UserBookStatus) {
  emit('status-change', book, status)
}

function handleRetry() {
  props.pages.retry()
}
</script>

<template>
  <div
    ref="root"
    class="relative"
    :class="{ 'pointer-events-none': scrolling }"
    :style="{ height: `${gridHeight}px` }"
    :aria-busy="pages.loading.value"
    data-testid="issue-grid"
  >
    <ul class="absolute inset-x-0 grid" :style="windowStyle" :aria-label="label">
      <li v-for="cell in cells" :key="cell.key" class="min-w-0" :aria-setsize="pages.total.value" :aria-posinset="cell.position + 1">
        <MagazineIssueCard
          v-if="cell.book"
          :book="cell.book"
          :cover-aspect-ratio="coverAspectRatio"
          :in-year="inYear"
          :by-number="byNumber"
          @action="handleAction"
          @update:book="handleUpdate"
          @status-change="handleStatusChange"
        />
        <BookCoverSkeleton v-else-if="!pages.hasFailed(cell.position)" :cover-aspect-ratio="coverAspectRatio" />
      </li>
    </ul>

    <div
      v-if="failedPosition !== null"
      role="alert"
      class="absolute inset-x-0 flex flex-col items-center justify-center gap-3 text-center"
      :style="failedStyle"
    >
      <p class="text-sm text-foreground">{{ t('magazines.detail.issuesFailed') }}</p>
      <button
        type="button"
        class="inline-flex h-8 items-center rounded-lg border border-input bg-background px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        @click="handleRetry"
      >
        {{ t('common.retry') }}
      </button>
    </div>
  </div>
</template>
