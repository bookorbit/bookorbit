<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { ChevronLeft, ChevronRight } from '@lucide/vue'

import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { STATUS_COLORS, STATUS_ICONS } from '@/features/book/composables/useBookStatus'
import { readStatusLabel } from '@/features/book/lib/read-status-label'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import BookCoverSurface from '@/features/book/components/BookCoverSurface.vue'
import { useI18n } from 'vue-i18n'
import { issueTitleText } from '@/features/series/lib/issue-label'
import { ROW_COVER_WIDTH, shelfCover, shelfCoverShape } from '@/features/dashboard/lib/shelf-tiles'
import type { BookIssue, CoverAspectRatio, ReadStatus, UserBookStatus } from '@bookorbit/types'

export interface CarouselBook {
  id: number
  title: string | null
  coverAspectRatio: CoverAspectRatio
  updatedAt?: string | null
  coverVersion?: string
  seriesIndex?: string | null
  /** Set for an issue of a magazine, which is named by its date. */
  issue?: BookIssue
  hasCover: boolean
  authors: string[]
  readStatus?: UserBookStatus | null
  isAudiobook?: boolean
  isComic?: boolean
}

const props = withDefaults(
  defineProps<{
    books: CarouselBook[]
    loading: boolean
    currentBookId?: number | null
    showSeriesIndex?: boolean
    showHeader?: boolean
    /** 'lg' is the book detail shelf, where the cover is the whole point. */
    size?: 'md' | 'lg'
  }>(),
  {
    currentBookId: null,
    showSeriesIndex: false,
    showHeader: true,
    size: 'md',
  },
)

const { t } = useI18n()
const { coverUrl } = useCoverVersions()
const scrollEl = ref<HTMLElement | null>(null)
const coverResetVersion = ref(0)

function scroll(direction: 'left' | 'right') {
  if (!scrollEl.value) return
  scrollEl.value.scrollBy({ left: direction === 'left' ? -240 : 240, behavior: 'smooth' })
}

function bookLocation(bookId: number): RouteLocationRaw {
  return { name: 'book-detail', params: { bookId } }
}

function placeLabel(book: CarouselBook): string {
  if (book.issue) return issueTitleText(t, book.issue, '', { short: true })
  return book.seriesIndex == null ? '' : `#${book.seriesIndex}`
}

function isCurrent(book: CarouselBook): boolean {
  return book.id === props.currentBookId
}

function isAudiobook(book: CarouselBook): boolean {
  return book.isAudiobook ?? false
}

function isComic(book: CarouselBook): boolean {
  return book.isComic ?? false
}

function readStatus(book: CarouselBook): ReadStatus | null {
  const status = book.readStatus?.status
  return status != null && status !== 'unread' ? status : null
}

function cardAspectRatio(book: CarouselBook): string {
  return book.coverAspectRatio
}

watch(
  () => props.books,
  () => {
    coverResetVersion.value += 1
  },
  { immediate: true },
)

/** Moves only the shelf: bringing the card itself into view would scroll a page whose shelf is below the fold. */
function centerCurrent() {
  const shelf = scrollEl.value
  const card = props.currentBookId == null ? null : shelf?.querySelector(`[data-book-id="${props.currentBookId}"]`)
  if (!shelf || !card) return
  const [shelfBox, cardBox] = [shelf.getBoundingClientRect(), card.getBoundingClientRect()]
  shelf.scrollLeft += cardBox.left + cardBox.width / 2 - (shelfBox.left + shelfBox.width / 2)
}

onMounted(centerCurrent)
watch(() => [props.books, props.loading, props.currentBookId], centerCurrent, { flush: 'post' })
defineExpose({ scroll })
</script>

<template>
  <div v-if="loading || books.length > 0">
    <div v-if="showHeader" class="flex items-center justify-between mb-4">
      <slot name="header" />
      <div class="flex items-center gap-1">
        <button
          class="h-6 w-6 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          @click="scroll('left')"
        >
          <ChevronLeft :size="14" />
        </button>
        <button
          class="h-6 w-6 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          @click="scroll('right')"
        >
          <ChevronRight :size="14" />
        </button>
      </div>
    </div>

    <div v-if="loading" class="flex gap-6 overflow-x-auto pb-2" :class="ROW_COVER_WIDTH[size]">
      <div v-for="i in 10" :key="i" class="shrink-0" :class="shelfCover('portrait').tile">
        <div class="w-full rounded-sm bg-muted animate-shimmer" style="aspect-ratio: 2/3" />
      </div>
    </div>

    <!-- Room for the ring around the open book, which the scroller would cut off. -->
    <div
      v-else
      ref="scrollEl"
      class="flex items-end gap-6 overflow-x-auto pb-2"
      :class="[ROW_COVER_WIDTH[size], currentBookId ? '-mx-1 -mt-1 px-1 pt-1' : '']"
    >
      <RouterLink
        v-for="(book, index) in books"
        :key="book.id"
        :to="bookLocation(book.id)"
        :data-book-id="book.id"
        :aria-current="isCurrent(book) ? 'page' : undefined"
        class="shrink-0 text-left group animate-fade-up"
        :class="shelfCover(shelfCoverShape(book.coverAspectRatio)).tile"
        :style="{ animationDelay: `${index * 40}ms` }"
      >
        <BookCoverSurface
          class="book-cover-surface--spine-fitted relative w-full rounded-sm overflow-hidden transition-transform duration-150 group-hover:[transform:var(--cover-hover-transform)] motion-reduce:group-hover:[transform:none]"
          :class="
            isCurrent(book) && [
              'outline-2 outline-offset-2 outline-primary has-[.book-cover-artwork-frame--natural]:outline-none',
              '[&_.book-cover-artwork-frame--natural]:outline-2 [&_.book-cover-artwork-frame--natural]:outline-offset-2 [&_.book-cover-artwork-frame--natural]:outline-primary',
            ]
          "
          :interactive="true"
          :disable-spine="isAudiobook(book)"
          :is-comic="isComic(book)"
          :display-mode="isAudiobook(book) ? 'fill-crop' : undefined"
          :style="{ aspectRatio: cardAspectRatio(book) }"
        >
          <BookCoverArtwork
            :src="coverUrl(book.id, 'thumbnail', book.coverVersion ?? book.updatedAt)"
            :has-cover="book.hasCover"
            :title="book.title"
            :author-line="book.authors.length > 0 ? book.authors.join(', ') : null"
            :is-audio="isAudiobook(book)"
            :seed="book.title ?? String(book.id)"
            :alt="book.title ?? ''"
            :frame-aspect-ratio="cardAspectRatio(book)"
            :mode="isAudiobook(book) ? 'fill-crop' : undefined"
            :reset-key="`${coverResetVersion}:${book.id}`"
            :spine="!isAudiobook(book)"
            :is-comic="isComic(book)"
          />
          <span
            v-if="readStatus(book)"
            class="absolute top-1.5 left-1.5 z-10 flex items-center justify-center rounded-full bg-black/60 p-1 pointer-events-none"
          >
            <component :is="STATUS_ICONS[readStatus(book)!]" :size="12" :class="STATUS_COLORS[readStatus(book)!]" />
            <span class="sr-only">{{ readStatusLabel(readStatus(book)!) }}</span>
          </span>
          <span
            v-if="showSeriesIndex && placeLabel(book)"
            class="absolute bottom-1.5 left-1.5 z-10 max-w-[calc(100%-0.75rem)] truncate bg-black/60 text-white text-[9px] font-semibold leading-none px-1.5 py-1 rounded-full pointer-events-none"
          >
            {{ placeLabel(book) }}
          </span>
        </BookCoverSurface>
      </RouterLink>
    </div>
  </div>
</template>
