<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Ban, Loader2, Search } from '@lucide/vue'
import type { AnnotationImportCandidate } from '@bookorbit/types'
import AnnotationBookThumb from '../AnnotationBookThumb.vue'
import { formatNumber } from '@/i18n/formatters'
import type { AnnotationImportReview } from '../../composables/useAnnotationImportReview'
import { foundCount, foundEnough, freshCount, IMPORT_STATUS_COLORS, type ImportReviewRow } from '../../lib/import-review'

const props = defineProps<{ row: ImportReviewRow; review: AnnotationImportReview }>()
const emit = defineEmits<{ choose: [book: AnnotationImportCandidate]; skip: [] }>()
const { t } = useI18n()

const SEARCH_DELAY_MS = 250

const input = ref<HTMLInputElement | null>(null)
const query = ref(props.row.file.title)
const options = shallowRef<AnnotationImportCandidate[]>([])
const mode = ref<'several' | 'closest' | 'results'>(props.row.file.match === 'several' ? 'several' : 'closest')
const loading = ref(false)
const failed = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null
let controller = new AbortController()

const heading = computed(() =>
  mode.value === 'several' ? t('annotations.import.picker.several', { count: options.value.length }) : t(`annotations.import.picker.${mode.value}`),
)

function optionFound(book: AnnotationImportCandidate): { label: string; color: string } | null {
  const check = props.review.checkOf(props.row.key, book.bookId)
  if (!check) return null
  const restore = props.review.restore.value
  const total = freshCount(check, restore)
  if (total === 0) return { label: t('annotations.import.status.none'), color: IMPORT_STATUS_COLORS.none }
  if (!check.searchable) return { label: t('annotations.import.status.noPlaces'), color: IMPORT_STATUS_COLORS.check }
  const found = foundCount(check, restore)
  return {
    label: t('annotations.import.picker.found', { found: formatNumber(found), total: formatNumber(total) }),
    color: found === 0 ? IMPORT_STATUS_COLORS.skip : IMPORT_STATUS_COLORS[foundEnough(check, restore) ? 'ready' : 'check'],
  }
}

function byline(book: AnnotationImportCandidate): string {
  if (book.author && book.year) return t('annotations.import.picker.byline', { author: book.author, year: String(book.year) })
  return book.author ?? (book.year ? String(book.year) : '')
}

/** Counts what each listed book holds, one at a time, until the list changes or the picker closes. */
async function checkOptions(signal: AbortSignal) {
  for (const book of options.value) {
    if (signal.aborted) return
    await props.review.checkBook(props.row.key, book.bookId).catch(() => null)
  }
}

async function load(term: string, author: string | null) {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  loading.value = true
  failed.value = false
  try {
    const found = await props.review.searchBooks(term, author, signal)
    if (signal.aborted) return
    const current = props.row.book
    const chosenFirst = mode.value === 'closest' && current !== null ? [current, ...found.filter((book) => book.bookId !== current.bookId)] : found
    options.value = chosenFirst
    loading.value = false
    void checkOptions(signal)
  } catch {
    if (signal.aborted) return
    options.value = []
    loading.value = false
    failed.value = true
  }
}

function handleInput() {
  if (timer) clearTimeout(timer)
  const term = query.value.trim()
  if (!term) return
  timer = setTimeout(() => {
    mode.value = 'results'
    void load(term, null)
  }, SEARCH_DELAY_MS)
}

function handleSkip() {
  emit('skip')
}

onMounted(() => {
  if (mode.value === 'several') {
    options.value = props.row.file.candidates
    void checkOptions(controller.signal)
  } else {
    void load(props.row.file.title, props.row.file.author)
  }
  void nextTick(() => input.value?.select())
})

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
  controller.abort()
})
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <label class="flex h-[42px] shrink-0 items-center gap-2 rounded-lg border border-input bg-background px-2.5 focus-within:border-ring sm:h-[34px]">
      <Search :size="15" class="shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        ref="input"
        v-model="query"
        type="search"
        :aria-label="t('annotations.import.picker.search')"
        class="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none sm:text-[13px]"
        @input="handleInput"
      />
      <Loader2 v-if="loading" :size="14" class="shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
    </label>

    <p v-if="options.length > 0" class="px-2 pt-2.5 pb-1 text-xs font-semibold text-muted-foreground">{{ heading }}</p>
    <ul class="min-h-0 flex-1 overflow-y-auto" :aria-busy="loading">
      <li v-for="book in options" :key="book.bookId">
        <button
          type="button"
          class="flex h-[54px] w-full items-center gap-2.5 rounded-lg px-2 text-start hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:h-12"
          :class="{ 'bg-muted': row.book?.bookId === book.bookId }"
          :aria-current="row.book?.bookId === book.bookId || undefined"
          @click="emit('choose', book)"
        >
          <AnnotationBookThumb :book-id="book.bookId" class="h-8 w-[22px]" />
          <span class="grid min-w-0 flex-1">
            <span class="truncate text-[13px] font-semibold text-foreground" :title="book.title ?? undefined">{{
              book.title ?? t('annotations.unknownBook')
            }}</span>
            <span class="truncate text-xs text-muted-foreground">{{ byline(book) }}</span>
          </span>
          <span v-if="optionFound(book)" class="shrink-0 text-xs font-semibold" :style="{ color: optionFound(book)!.color }">{{
            optionFound(book)!.label
          }}</span>
          <Loader2 v-else :size="13" class="shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <p v-if="!loading && options.length === 0" role="status" class="px-2 py-3 text-[13px] text-muted-foreground">
      {{ failed ? t('annotations.import.picker.failed') : t('annotations.import.picker.empty') }}
    </p>

    <div class="mt-1.5 shrink-0 border-t border-border pt-1.5">
      <button
        type="button"
        class="flex h-11 w-full items-center gap-2.5 rounded-lg px-2 text-start text-[13px] font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:h-[34px]"
        @click="handleSkip"
      >
        <Ban :size="15" class="shrink-0" aria-hidden="true" />
        {{ t('annotations.import.picker.skip', { count: row.file.rows.length }) }}
      </button>
    </div>
  </div>
</template>
