<script setup lang="ts">
import { computed } from 'vue'
import { isAudioFormat, isComicFormat, type WidgetBook } from '@bookorbit/types'

import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import BookCoverSurface from '@/features/book/components/BookCoverSurface.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'

const props = defineProps<{
  book: Pick<WidgetBook, 'bookId' | 'title' | 'authors' | 'hasCover' | 'coverVersion' | 'fileFormat'>
  /** A thumbnail: it fills its frame, where a larger cover is shown whole. */
  mini?: boolean
}>()

const { coverUrl } = useCoverVersions()

const isComic = computed(() => props.book.fileFormat !== null && isComicFormat(props.book.fileFormat))
const isAudio = computed(() => props.book.fileFormat !== null && isAudioFormat(props.book.fileFormat))
const mode = computed(() => (props.mini ? 'fill-crop' : 'blurred-fit'))
</script>

<!-- Decorative: whatever holds the cover names the book. -->
<template>
  <BookCoverSurface
    tag="span"
    :size="mini ? 'mini' : 'default'"
    :is-comic="isComic"
    :disable-spine="isAudio"
    :display-mode="mode"
    class="book-cover-surface--spine-fitted relative block shrink-0 overflow-hidden"
    aria-hidden="true"
  >
    <BookCoverArtwork
      :src="coverUrl(book.bookId, 'thumbnail', book.coverVersion)"
      :has-cover="book.hasCover"
      :title="book.title"
      :author-line="book.authors.join(', ') || null"
      :is-audio="isAudio"
      :is-comic="isComic"
      :spine="!isAudio"
      :seed="book.title ?? String(book.bookId)"
      :mode="mode"
      frame-aspect-ratio="2/3"
    />
  </BookCoverSurface>
</template>
