<script setup lang="ts">
import type { CoverAspectRatio } from '@bookorbit/types'
import BookCoverSurface from './BookCoverSurface.vue'

defineProps<{
  coverAspectRatio: CoverAspectRatio | string
}>()
</script>

<!-- Drawn exactly like a card whose cover is still loading, so the swap to the real card changes nothing but the art. -->
<template>
  <div class="flex flex-col" data-testid="book-cover-skeleton" aria-hidden="true">
    <BookCoverSurface class="book-cover-surface--spine-fitted relative w-full overflow-hidden rounded-sm" :style="{ aspectRatio: coverAspectRatio }">
      <span class="absolute inset-0 z-0 animate-pulse bg-foreground/5 [animation-delay:700ms] motion-reduce:animate-none" />
    </BookCoverSurface>
    <div class="h-(--book-grid-label-height)" />
  </div>
</template>
