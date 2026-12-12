<script setup lang="ts">
import { computed } from 'vue'
import { Highlighter, ExternalLink } from '@lucide/vue'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, DialogTrigger } from 'reka-ui'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

import { Button } from '@/components/ui/button'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import BookCoverSurface from '@/features/book/components/BookCoverSurface.vue'
import { useHighlightOfTheDayWidget } from '../../composables/useHighlightOfTheDayWidget'

const { data, loading, error } = useHighlightOfTheDayWidget()
const { t } = useI18n()
const { coverUrl } = useCoverVersions()

const PREVIEW_LENGTH = 200
const preview = computed(() => {
  const text = data.value?.text ?? ''
  const characters = Array.from(text)
  const truncated = characters.length > PREVIEW_LENGTH
  return { text: truncated ? characters.slice(0, PREVIEW_LENGTH).join('') + '…' : text, truncated }
})
</script>

<template>
  <div class="flex h-full flex-col p-3">
    <div class="mb-2 flex items-center gap-2 self-start">
      <Highlighter :size="16" class="text-primary" />
      <span class="text-[15px] font-semibold text-foreground">{{ t('dashboard.widgets.highlightOfTheDay.title') }}</span>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="flex flex-1 flex-col gap-2">
      <div class="h-16 w-full animate-pulse rounded-xs bg-muted" />
      <div class="h-3 w-2/3 animate-pulse rounded-xs bg-muted" />
    </div>

    <!-- Error -->
    <div v-else-if="error" class="flex flex-1 items-center justify-center text-sm text-muted-foreground">
      {{ t('dashboard.common.failedToLoad') }}
    </div>

    <!-- Empty -->
    <div v-else-if="!data" class="flex flex-1 flex-col items-center justify-center gap-2">
      <div class="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
        <Highlighter :size="16" class="text-muted-foreground" />
      </div>
      <p class="text-center text-xs text-muted-foreground">{{ t('dashboard.widgets.highlightOfTheDay.empty') }}</p>
    </div>

    <!-- Quote -->
    <div v-else class="flex flex-1 flex-col justify-between gap-2 overflow-hidden">
      <blockquote
        dir="auto"
        class="overflow-y-auto wrap-anywhere border-s-2 border-primary/40 py-1 ps-3 text-xs leading-relaxed text-foreground italic [scrollbar-width:thin]"
      >
        "{{ preview.text }}"
      </blockquote>
      <DialogRoot v-if="preview.truncated">
        <DialogTrigger as-child>
          <button
            type="button"
            class="min-h-8 shrink-0 self-start rounded-sm text-start text-xs font-medium text-foreground underline decoration-primary/60 underline-offset-2 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {{ t('dashboard.widgets.highlightOfTheDay.readFull') }}
          </button>
        </DialogTrigger>
        <DialogPortal>
          <DialogOverlay class="fixed inset-0 z-50 bg-scrim" />
          <DialogContent
            class="fixed start-1/2 top-1/2 z-50 flex max-h-[min(85dvh,36rem)] w-[calc(100%-2rem)] max-w-lg -translate-y-1/2 flex-col gap-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl outline-none ltr:-translate-x-1/2 rtl:translate-x-1/2"
          >
            <DialogTitle dir="auto" class="wrap-anywhere text-base font-semibold">
              {{ data.bookTitle ?? t('dashboard.common.untitled') }}
            </DialogTitle>
            <DialogDescription class="sr-only">{{ t('dashboard.widgets.highlightOfTheDay.title') }}</DialogDescription>
            <blockquote
              dir="auto"
              tabindex="0"
              class="min-h-0 overflow-y-auto whitespace-pre-wrap wrap-anywhere rounded-sm text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ data.text }}
            </blockquote>
            <DialogClose as-child>
              <Button type="button" size="sm" variant="outline" class="shrink-0 self-end">{{ t('common.close') }}</Button>
            </DialogClose>
          </DialogContent>
        </DialogPortal>
      </DialogRoot>
      <RouterLink
        :to="{ name: 'book-detail', params: { bookId: data.bookId }, query: { tab: 'highlights', annotationId: data.annotationId } }"
        class="flex shrink-0 cursor-pointer items-center gap-2 rounded-lg pb-1 ps-1 text-start transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <BookCoverSurface size="mini" class="book-cover-surface--spine-fitted h-9 w-6 shrink-0 overflow-hidden rounded-xs">
          <BookCoverArtwork
            :src="coverUrl(data.bookId, 'thumbnail', data.coverVersion)"
            :has-cover="data.hasCover"
            :title="data.bookTitle"
            :author-line="null"
            :is-audio="false"
            :seed="data.bookTitle ?? String(data.bookId)"
            alt=""
            frame-aspect-ratio="2/3"
          />
        </BookCoverSurface>
        <div class="min-w-0 flex-1">
          <p class="truncate text-[12px] font-medium leading-tight">{{ data.bookTitle ?? t('dashboard.common.untitled') }}</p>
          <p v-if="data.chapterTitle" class="truncate text-[11px] text-muted-foreground">{{ data.chapterTitle }}</p>
        </div>
        <ExternalLink :size="14" class="me-1 shrink-0 text-foreground" aria-hidden="true" />
      </RouterLink>
    </div>
  </div>
</template>
