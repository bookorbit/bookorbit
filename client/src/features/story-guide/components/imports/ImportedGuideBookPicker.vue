<script setup lang="ts">
import { computed, useId, watch } from 'vue'
import { Loader2, Search } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { BookCard, StoryGuideImport } from '@bookorbit/types'

import { Input } from '@/components/ui/input'
import BookCoverImage from '@/features/book/components/BookCoverImage.vue'
import { useMergeBookPicker } from '@/features/book/composables/useMergeBookPicker'
import { bookFormatCodes } from '@/features/book/lib/book-formats'
import { formatList } from '@/i18n/formatters'
import { storyGuideImportRow } from '../../lib/story-guide-imports-view'
import StoryGuideDialog from '../sharing/StoryGuideDialog.vue'

/** Finds the book for a guide that could not find it, starting with what its file calls it. */
const props = defineProps<{ item: StoryGuideImport | null; returnFocus?: () => HTMLElement | null }>()
const emit = defineEmits<{ choose: [book: BookCard]; close: [] }>()

const { t } = useI18n()
const inputId = useId()
const picker = useMergeBookPicker()
const { query, results, searching, failed } = picker

const title = computed(() => (props.item ? storyGuideImportRow(props.item).title : ''))
const nothing = computed(() => query.value.trim().length > 0 && !searching.value && !failed.value && results.value.length === 0)

watch(
  () => props.item,
  (item) => {
    picker.reset()
    if (item?.source?.title) picker.search(null, item.source.title)
  },
)

function handleInput(value: string | number) {
  picker.search(null, String(value))
}

function handleClose() {
  emit('close')
}

function handleChoose(book: BookCard) {
  emit('choose', book)
}

function formats(book: BookCard): string {
  return formatList(bookFormatCodes(book.files))
}
</script>

<template>
  <StoryGuideDialog
    :open="item !== null"
    :title="t('storyGuideImports.pick.title')"
    :description="t('storyGuideImports.pick.description', { title })"
    width="small"
    :return-focus="returnFocus"
    @close="handleClose"
  >
    <div class="flex h-[60svh] min-h-0 flex-col gap-2.5 px-4 pb-4 sm:h-[min(400px,60svh)] sm:px-[18px]">
      <div class="relative shrink-0">
        <label :for="inputId" class="sr-only">{{ t('storyGuideImports.pick.search') }}</label>
        <Search class="pointer-events-none absolute start-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          :id="inputId"
          :model-value="query"
          type="search"
          autocomplete="off"
          class="ps-9"
          data-autofocus
          :placeholder="t('storyGuideImports.pick.search')"
          data-testid="imported-guide-search"
          @update:model-value="handleInput"
        />
      </div>
      <p class="shrink-0 text-[12.5px] text-muted-foreground">{{ t('storyGuideImports.pick.hint') }}</p>
      <ul v-if="results.length > 0" class="-mx-2 min-h-0 flex-1 overflow-y-auto" :aria-busy="searching">
        <li v-for="book in results" :key="book.id">
          <button
            type="button"
            class="flex min-h-[52px] w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            data-testid="imported-guide-book"
            @click="handleChoose(book)"
          >
            <span class="h-9 w-6 shrink-0 overflow-hidden rounded-[3px] bg-muted">
              <BookCoverImage v-if="book.hasCover" :book-id="book.id" :version="book.coverVersion" class="size-full object-cover" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate font-semibold">{{ book.title || t('book.untitled') }}</span>
              <span class="block truncate text-xs text-muted-foreground">{{ formatList(book.authors) }}</span>
            </span>
            <span class="shrink-0 text-xs text-muted-foreground">{{ formats(book) }}</span>
          </button>
        </li>
      </ul>
      <p v-else-if="searching" class="flex min-h-24 items-center justify-center gap-2 text-muted-foreground" role="status">
        <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('common.loading') }}
      </p>
      <p v-else-if="failed" class="min-h-24 text-destructive" role="alert">{{ t('storyGuideImports.pick.failed') }}</p>
      <p v-else-if="nothing" class="min-h-24 text-muted-foreground" role="status">{{ t('storyGuideImports.pick.empty') }}</p>
    </div>
  </StoryGuideDialog>
</template>
