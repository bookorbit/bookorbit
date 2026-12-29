<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, DialogTrigger } from 'reka-ui'
import { RefreshCw } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { fetchHighlightOfTheDay } from '../../api/dashboard-widget.api'
import { useFitText } from '../../composables/useFitText'
import { useWidgetData } from '../../composables/useWidgetData'
import { WIDGET_ICON_ACTION } from '../../lib/widget-actions'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'

const TEXT_SIZES = { min: 13, max: 34 }

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchHighlightOfTheDay)

const shown = ref(0)
const highlights = computed(() => (data.value ? [data.value, ...(data.value.others ?? [])] : []))
const highlight = computed(() => highlights.value[shown.value % Math.max(1, highlights.value.length)] ?? null)
const book = computed(() =>
  highlight.value
    ? {
        bookId: highlight.value.bookId,
        title: highlight.value.bookTitle,
        authors: [],
        hasCover: highlight.value.hasCover,
        coverVersion: highlight.value.coverVersion,
        fileFormat: null,
      }
    : null,
)
const bookTitle = computed(() => highlight.value?.bookTitle ?? t('dashboard.common.untitled'))
const highlightRoute = computed(() => ({
  name: 'book-detail',
  params: { bookId: highlight.value?.bookId ?? 0 },
  query: { tab: 'highlights', annotationId: highlight.value?.annotationId },
}))

const frameEl = ref<HTMLElement | null>(null)
const quoteEl = ref<HTMLElement | null>(null)
const { fits } = useFitText(quoteEl, frameEl, () => highlight.value?.text ?? '', TEXT_SIZES)

function handleAnother() {
  shown.value += 1
}
</script>

<template>
  <WidgetCard
    type="highlight-of-the-day"
    :title="t('dashboard.widgets.highlightOfTheDay.title')"
    :loading="loading && !data"
    :error="error && !data"
    :empty="highlight ? null : t('dashboard.widgets.highlightOfTheDay.empty')"
    :glow="book"
    @retry="refresh"
  >
    <template #side>
      <button
        v-if="highlights.length > 1"
        type="button"
        :title="t('dashboard.widgets.highlightOfTheDay.another')"
        :aria-label="t('dashboard.widgets.highlightOfTheDay.another')"
        :class="[WIDGET_ICON_ACTION, '-me-1.5']"
        @click="handleAnother"
      >
        <RefreshCw :size="15" aria-hidden="true" />
      </button>
    </template>

    <div v-if="highlight && book" class="flex min-h-0 flex-1 flex-col gap-2.5">
      <div ref="frameEl" class="relative flex min-h-0 flex-1 items-center">
        <blockquote
          ref="quoteEl"
          dir="auto"
          class="w-full [font-family:'New_York',ui-serif,'Iowan_Old_Style',Georgia,serif] leading-[1.28] tracking-[-0.008em] text-pretty wrap-anywhere text-foreground"
          :class="fits ? '' : 'line-clamp-6'"
          aria-live="polite"
        >
          {{ highlight.text }}
        </blockquote>
        <DialogRoot v-if="!fits">
          <DialogTrigger as-child>
            <button
              type="button"
              :aria-label="t('dashboard.widgets.highlightOfTheDay.readFull')"
              :title="t('dashboard.widgets.highlightOfTheDay.readFull')"
              class="absolute inset-0 cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            />
          </DialogTrigger>
          <DialogPortal>
            <DialogOverlay class="fixed inset-0 z-50 bg-scrim" />
            <DialogContent
              class="fixed start-1/2 top-1/2 z-50 flex max-h-[min(85dvh,36rem)] w-[calc(100%-2rem)] max-w-lg -translate-y-1/2 flex-col gap-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl outline-none ltr:-translate-x-1/2 rtl:translate-x-1/2"
            >
              <DialogTitle dir="auto" class="text-base font-semibold wrap-anywhere">{{ bookTitle }}</DialogTitle>
              <DialogDescription class="sr-only">{{ t('dashboard.widgets.highlightOfTheDay.title') }}</DialogDescription>
              <blockquote
                dir="auto"
                tabindex="0"
                class="min-h-0 overflow-y-auto rounded-sm text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {{ highlight.text }}
              </blockquote>
              <DialogClose as-child>
                <Button type="button" size="sm" variant="outline" class="shrink-0 self-end">{{ t('common.close') }}</Button>
              </DialogClose>
            </DialogContent>
          </DialogPortal>
        </DialogRoot>
      </div>

      <RouterLink
        :to="highlightRoute"
        class="group/source flex h-10.5 shrink-0 items-center gap-2.75 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <WidgetCover :key="book.bookId" :book="book" mini class="h-10.5 w-7 rounded-[2.5px]" />
        <span class="grid min-w-0 flex-1">
          <span class="truncate text-[13.5px] font-semibold text-foreground group-hover/source:underline">{{ bookTitle }}</span>
          <span v-if="highlight.chapterTitle" class="truncate text-xs text-muted-foreground">{{ highlight.chapterTitle }}</span>
        </span>
      </RouterLink>
    </div>
  </WidgetCard>
</template>
