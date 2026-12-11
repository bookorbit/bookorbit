<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { LoaderCircle, Pencil, Search, Trash2 } from '@lucide/vue'
import type { PdfPageBookmark } from '../composables/usePdfBookmarks'

const props = defineProps<{
  bookmarks: PdfPageBookmark[]
  /** Zero-based indexes of the pages on screen; their bookmarks are marked as the current ones. */
  visiblePages: readonly number[]
  loading?: boolean
  loadError?: boolean
}>()

const emit = defineEmits<{
  navigate: [bookmark: PdfPageBookmark]
  edit: [bookmark: PdfPageBookmark]
  delete: [id: number]
  retry: []
}>()

const { t } = useI18n()

const query = ref('')
const listEl = ref<HTMLElement | null>(null)

const filtered = computed(() => {
  const search = query.value.trim().toLowerCase()
  if (!search) return props.bookmarks
  return props.bookmarks.filter((bookmark) => `${bookmark.title} ${bookmark.note ?? ''} ${bookmark.pageIndex + 1}`.toLowerCase().includes(search))
})
const activeIds = computed(
  () => new Set(props.bookmarks.filter((bookmark) => props.visiblePages.includes(bookmark.pageIndex)).map((bookmark) => bookmark.id)),
)
const firstActiveId = computed(() => filtered.value.find((bookmark) => activeIds.value.has(bookmark.id))?.id ?? null)

function handleNavigate(bookmark: PdfPageBookmark) {
  emit('navigate', bookmark)
}

function handleEdit(bookmark: PdfPageBookmark) {
  emit('edit', bookmark)
}

function handleDelete(bookmark: PdfPageBookmark) {
  emit('delete', bookmark.id)
}

function handleRetry() {
  emit('retry')
}

async function scrollActiveIntoView() {
  await nextTick()
  const active = listEl.value?.querySelector<HTMLElement>('[data-pdf-active-page-bookmark]')
  if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

watch(firstActiveId, () => void scrollActiveIntoView(), { immediate: true, flush: 'post' })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div v-if="props.bookmarks.length > 0" class="shrink-0 border-b border-border p-3">
      <div class="relative">
        <Search :size="15" class="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          :placeholder="t('reader.sidebar.searchBookmarks')"
          :aria-label="t('reader.sidebar.searchBookmarks')"
          class="h-9 w-full rounded-md border border-border bg-background ps-9 pe-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-primary focus:ring-1 focus:ring-primary"
        />
      </div>
    </div>

    <div v-if="props.loadError" class="px-4 py-8 text-center" role="alert" aria-live="assertive">
      <p class="text-xs text-destructive">{{ t('reader.pdf.bookmarksLoadError') }}</p>
      <button
        type="button"
        class="mt-3 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
        @click="handleRetry"
      >
        {{ t('reader.retry') }}
      </button>
    </div>
    <div v-else-if="props.loading" class="flex flex-1 items-center justify-center text-muted-foreground" role="status" aria-live="polite">
      <LoaderCircle :size="22" class="animate-spin" />
      <span class="sr-only">{{ t('reader.pdf.loadingBookmarks') }}</span>
    </div>
    <p v-else-if="filtered.length === 0" class="px-4 py-8 text-center text-xs text-muted-foreground">
      {{ props.bookmarks.length === 0 ? t('reader.sidebar.noBookmarks') : t('reader.sidebar.noBookmarksMatch') }}
    </p>
    <ul v-else ref="listEl" class="min-h-0 min-w-0 flex-1 space-y-1.5 overflow-y-auto overflow-x-hidden p-2" data-testid="pdf-bookmarks-list">
      <li
        v-for="bookmark in filtered"
        :key="bookmark.id"
        class="group relative overflow-hidden rounded-lg border transition-colors"
        :class="activeIds.has(bookmark.id) ? 'border-primary/45 bg-primary/10' : 'border-border bg-background hover:border-muted-foreground/50'"
        :data-pdf-active-page-bookmark="bookmark.id === firstActiveId ? '' : undefined"
      >
        <button
          type="button"
          class="block w-full min-w-0 px-3 py-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          :aria-current="activeIds.has(bookmark.id) ? 'location' : undefined"
          @click="handleNavigate(bookmark)"
        >
          <span class="line-clamp-2 break-words text-xs font-medium leading-snug text-foreground">
            {{ bookmark.title || t('reader.sidebar.bookmarkFallback') }}
          </span>
          <span v-if="bookmark.note" class="mt-1 line-clamp-2 block whitespace-pre-line break-words text-[11px] text-muted-foreground">
            {{ bookmark.note }}
          </span>
        </button>
        <div class="flex items-center gap-1 px-3 pb-2">
          <span class="rounded-full border border-border px-2 py-px text-[10px] font-semibold tabular-nums text-muted-foreground">
            {{ t('reader.pdf.sidebar.page', { page: bookmark.pageIndex + 1 }) }}
          </span>
          <span class="flex-1" />
          <button
            type="button"
            class="flex size-6 items-center justify-center rounded-xs text-muted-foreground opacity-100 transition-opacity hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [@media(pointer:fine)]:opacity-0 [@media(pointer:fine)]:focus-visible:opacity-100 [@media(pointer:fine)]:group-hover:opacity-100"
            :aria-label="t('reader.sidebar.editBookmark')"
            @click="handleEdit(bookmark)"
          >
            <Pencil :size="14" />
          </button>
          <button
            type="button"
            class="flex size-6 items-center justify-center rounded-xs text-muted-foreground opacity-100 transition-opacity hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [@media(pointer:fine)]:opacity-0 [@media(pointer:fine)]:focus-visible:opacity-100 [@media(pointer:fine)]:group-hover:opacity-100"
            :aria-label="t('reader.sidebar.deleteBookmark')"
            @click="handleDelete(bookmark)"
          >
            <Trash2 :size="14" />
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>
