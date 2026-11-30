<script setup lang="ts">
import { computed, nextTick, onMounted, ref, toRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import { usePreferredReducedMotion, useResizeObserver } from '@vueuse/core'
import { BookOpen, Check, ChevronDown, ChevronRight, LayoutGrid, List, Search } from '@lucide/vue'
import { useComicChapterView } from '@/features/book/composables/useComicChapterView'

export type ComicChapterRow = {
  fileId: number
  format: string
  /** The parsed chapter number, or null for a special such as an extra. */
  number: string | null
  /** The chapter's own name; a special's is its file name. */
  title: string | null
  /** Tells this copy apart when the volume holds the chapter more than once, such as a group's name. */
  release: string | null
  /** The chapter this file is a copy of; copies share it and count as one chapter. */
  slot: string
  filename: string
  percentage: number
}

/** Past this many chapters a volume gets a field to find one by number or title. */
const FIND_THRESHOLD = 24
const SWITCH_MS = 260
const SWITCH_EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

const { t } = useI18n()
const router = useRouter()

const props = defineProps<{
  bookId: number
  /** Where the chosen view is remembered: the series, or the book when it has none. */
  viewKey: string
  chapters: ComicChapterRow[]
  /** The chapter Read opens: offered in the header and kept in view inside the collapsed list. */
  resumeFileId: number | null
}>()

const { view, setView } = useComicChapterView(toRef(props, 'viewKey'))
const listed = computed(() => view.value === 'list')
const expanded = ref(false)
const query = ref('')
const grid = ref<HTMLElement | null>(null)
const overflowing = ref(false)
const reducedMotion = usePreferredReducedMotion()

useResizeObserver(grid, () => {
  const element = grid.value
  if (element && !expanded.value) overflowing.value = element.scrollHeight > element.clientHeight + 1
})

/** Chapters, not files: two groups' copies of a chapter are one chapter, read once either is. */
const chapterTotal = computed(() => new Set(props.chapters.map((chapter) => chapter.slot)).size)
const readCount = computed(() => new Set(props.chapters.filter((chapter) => chapter.percentage >= 100).map((chapter) => chapter.slot)).size)
const resumeChapter = computed(() => props.chapters.find((chapter) => chapter.fileId === props.resumeFileId) ?? null)
const showResume = computed(() => resumeChapter.value !== null && readCount.value > 0 && readCount.value < chapterTotal.value)
const showFind = computed(() => props.chapters.length > FIND_THRESHOLD)

/** A number matches from its start (`6` finds 6, 60 and 600); anything else matches inside a title. */
const visibleChapters = computed(() => {
  const needle = query.value.trim().toLowerCase()
  if (!needle) return props.chapters
  return props.chapters.filter((chapter) => {
    if (chapter.number?.toLowerCase().startsWith(needle)) return true
    if (/^\d/.test(needle)) return false
    return `${chapter.title ?? ''} ${chapter.release ?? ''}`.toLowerCase().includes(needle)
  })
})
const filtering = computed(() => query.value.trim().length > 0)

function label(chapter: ComicChapterRow): string {
  const name =
    chapter.number === null
      ? (chapter.title ?? chapter.filename)
      : chapter.title
        ? t('book.detail.details.chapters.numberTitled', { number: chapter.number, title: chapter.title })
        : t('book.detail.details.chapters.number', { number: chapter.number })
  return chapter.release ? t('book.detail.details.chapters.withRelease', { title: name, release: chapter.release }) : name
}

function readerLocation(chapter: ComicChapterRow): RouteLocationRaw {
  return { name: 'reader', params: { bookId: props.bookId, fileId: chapter.fileId }, query: { format: chapter.format } }
}

function isResume(chapter: ComicChapterRow): boolean {
  return chapter.fileId === props.resumeFileId && chapter.percentage < 100
}

function stateClass(chapter: ComicChapterRow): string {
  if (isResume(chapter)) return 'border-primary text-primary font-semibold'
  if (chapter.percentage >= 100) return 'border-transparent bg-muted/60 text-muted-foreground'
  return 'border-border text-foreground'
}

// Tiles share one column width; a long number or a special's label takes the room of two.
function tileSpan(chapter: ComicChapterRow): string {
  return chapter.number === null || chapter.number.length > 4 ? 'col-span-2' : ''
}

/**
 * Brings the chapter to continue into the middle of the collapsed list, so a reader at chapter 600
 * of a long run sees where they are without expanding or scrolling to it.
 */
function revealResume(smooth = false) {
  const list = grid.value
  if (!list || expanded.value || filtering.value || props.resumeFileId === null) return
  const item = list.querySelector<HTMLElement>(`[data-file-id="${props.resumeFileId}"]`)
  if (!item) return
  const top = item.offsetTop - (list.clientHeight - item.offsetHeight) / 2
  if (typeof list.scrollTo === 'function') list.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' })
  else list.scrollTop = Math.max(0, top)
}

onMounted(() => revealResume())
watch(
  () => props.resumeFileId,
  () => nextTick(() => revealResume(true)),
)

/**
 * Moves every chapter from where it sat in the old layout to its place in the new one (FLIP), and
 * eases the list between the two heights, so a tile visibly becomes its row instead of snapping.
 */
async function switchView(next: 'grid' | 'list') {
  if (view.value === next) return
  const list = grid.value
  if (!list || reducedMotion.value === 'reduce' || typeof list.animate !== 'function') {
    void setView(next)
    await nextTick()
    revealResume()
    return
  }

  const items = Array.from(list.querySelectorAll<HTMLElement>(':scope > li'))
  const before = new Map(items.map((item) => [item, item.getBoundingClientRect()]))
  const heightBefore = list.getBoundingClientRect().height

  void setView(next)
  await nextTick()
  revealResume()

  const heightAfter = list.getBoundingClientRect().height
  if (heightBefore !== heightAfter) {
    list.animate([{ height: `${heightBefore}px` }, { height: `${heightAfter}px` }], { duration: SWITCH_MS, easing: SWITCH_EASING })
  }
  const viewport = list.getBoundingClientRect()
  for (const item of items) {
    const from = before.get(item)
    if (!from) continue
    const to = item.getBoundingClientRect()
    // Only what is on screen moves; the rest of a long volume would animate unseen.
    if (to.bottom < viewport.top || to.top > viewport.bottom) continue
    const dx = from.left - to.left
    const dy = from.top - to.top
    if (dx === 0 && dy === 0) continue
    item.animate(
      [
        { transform: `translate(${dx}px, ${dy}px)`, opacity: 0.6 },
        { transform: 'none', opacity: 1 },
      ],
      {
        duration: SWITCH_MS,
        easing: SWITCH_EASING,
      },
    )
  }
}

function showGrid() {
  void switchView('grid')
}

function showList() {
  void switchView('list')
}

async function toggleExpanded() {
  expanded.value = !expanded.value
  if (expanded.value) return
  await nextTick()
  revealResume()
}

function openFirstMatch() {
  const first = visibleChapters.value[0]
  if (first) void router.push(readerLocation(first))
}

async function clearFindOnEscape() {
  if (!query.value) return
  query.value = ''
  await nextTick()
  revealResume()
}
</script>

<template>
  <section class="flex flex-col rounded-xl border border-border bg-card px-3.5 py-3" :aria-label="t('book.detail.details.chapters.title')">
    <div class="flex items-baseline gap-2">
      <h3 class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('book.detail.details.chapters.title') }}
      </h3>
      <span class="text-[11px] font-semibold tabular-nums text-foreground" data-test="chapter-count">{{ chapterTotal }}</span>
      <span class="truncate whitespace-nowrap text-[11px] text-muted-foreground">
        {{ t('book.detail.details.chapters.read', { read: readCount, total: chapterTotal }) }}
      </span>
      <div
        class="ms-auto flex shrink-0 self-center rounded-md border border-border p-px"
        role="group"
        :aria-label="t('book.detail.details.chapters.view')"
      >
        <button
          type="button"
          class="rounded-[5px] p-1 transition-colors"
          :class="listed ? 'text-muted-foreground hover:text-foreground' : 'bg-muted text-foreground'"
          :aria-pressed="!listed"
          :aria-label="t('book.detail.details.chapters.grid')"
          :title="t('book.detail.details.chapters.grid')"
          data-test="chapter-view-grid"
          @click="showGrid"
        >
          <LayoutGrid class="size-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="rounded-[5px] p-1 transition-colors"
          :class="listed ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'"
          :aria-pressed="listed"
          :aria-label="t('book.detail.details.chapters.list')"
          :title="t('book.detail.details.chapters.list')"
          data-test="chapter-view-list"
          @click="showList"
        >
          <List class="size-3" aria-hidden="true" />
        </button>
      </div>
    </div>

    <RouterLink
      v-if="showResume && resumeChapter"
      :to="readerLocation(resumeChapter)"
      class="mt-2.5 flex min-w-0 items-center gap-2 rounded-md bg-primary/10 px-2.5 py-1.5 text-[12px] font-semibold text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
      data-test="chapter-resume"
    >
      <BookOpen class="size-3.5 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate">{{ t('book.detail.details.chapters.continueAt', { title: label(resumeChapter) }) }}</span>
      <ChevronRight class="size-3.5 shrink-0" aria-hidden="true" />
    </RouterLink>

    <label v-if="showFind" class="relative mt-2 block">
      <span class="sr-only">{{ t('book.detail.details.chapters.find') }}</span>
      <Search class="pointer-events-none absolute start-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        v-model="query"
        type="search"
        inputmode="search"
        class="h-7 w-full rounded-md border border-input bg-transparent ps-7 pe-2 text-[12px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
        :placeholder="t('book.detail.details.chapters.findPlaceholder')"
        data-test="chapter-find"
        @keydown.enter.prevent="openFirstMatch"
        @keydown.esc="clearFindOnEscape"
      />
    </label>

    <ol
      ref="grid"
      class="relative mt-2.5 grid content-start overscroll-contain [scrollbar-width:thin]"
      :class="[
        listed ? 'grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-x-2 gap-y-1' : 'grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-1.5',
        expanded || filtering ? 'max-h-[28rem] overflow-y-auto' : listed ? 'max-h-[8.75rem] overflow-y-auto' : 'max-h-[7.5rem] overflow-y-auto',
        overflowing || expanded || filtering
          ? 'py-1 [mask-image:linear-gradient(to_bottom,transparent,black_10px,black_calc(100%-10px),transparent)]'
          : '',
      ]"
      :data-layout="listed ? 'list' : 'tiles'"
      data-test="chapter-list"
    >
      <li v-for="chapter in visibleChapters" :key="chapter.fileId" :data-file-id="chapter.fileId" :class="listed ? '' : tileSpan(chapter)">
        <RouterLink
          v-if="listed"
          :to="readerLocation(chapter)"
          class="relative flex h-8 items-center gap-2 overflow-hidden rounded-md border px-2 text-[12px] transition-colors hover:border-primary/60 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/55"
          :class="stateClass(chapter)"
          :title="`${label(chapter)} - ${chapter.filename}`"
          :aria-label="t('book.detail.details.chapters.open', { title: label(chapter) })"
        >
          <span class="shrink-0 tabular-nums" :class="chapter.number === null ? 'text-muted-foreground' : 'font-semibold'">
            {{ chapter.number ?? t('book.detail.details.chapters.special') }}
          </span>
          <span
            class="min-w-0 flex-1 truncate motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300"
            :class="isResume(chapter) ? '' : 'text-muted-foreground'"
          >
            {{ chapter.title ?? '' }}
          </span>
          <span
            v-if="chapter.release"
            class="max-w-[45%] shrink-0 truncate rounded-sm bg-muted px-1.5 py-px text-[10.5px] text-muted-foreground"
            data-test="chapter-release"
          >
            {{ chapter.release }}
          </span>
          <Check v-if="chapter.percentage >= 100" class="size-3 shrink-0" aria-hidden="true" />
          <span
            v-else-if="chapter.percentage > 0"
            class="absolute bottom-0 left-0 h-0.5 bg-primary"
            :style="{ width: `${Math.round(chapter.percentage)}%` }"
            aria-hidden="true"
          />
        </RouterLink>
        <RouterLink
          v-else
          :to="readerLocation(chapter)"
          class="relative flex h-9 items-center justify-center gap-1 overflow-hidden rounded-md border px-1.5 text-[12px] tabular-nums transition-colors hover:border-primary/60 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/55"
          :class="stateClass(chapter)"
          :title="`${label(chapter)} - ${chapter.filename}`"
          :aria-label="t('book.detail.details.chapters.open', { title: label(chapter) })"
        >
          <span class="truncate">{{ chapter.number ?? t('book.detail.details.chapters.special') }}</span>
          <Check v-if="chapter.percentage >= 100" class="size-3 shrink-0" aria-hidden="true" />
          <span
            v-else-if="chapter.percentage > 0"
            class="absolute bottom-0 left-0 h-0.5 bg-primary"
            :style="{ width: `${Math.round(chapter.percentage)}%` }"
            aria-hidden="true"
          />
        </RouterLink>
      </li>
    </ol>

    <p v-if="filtering && visibleChapters.length === 0" class="mt-1 text-[12px] text-muted-foreground" data-test="chapter-find-empty">
      {{ t('book.detail.details.chapters.findEmpty') }}
    </p>

    <button
      v-if="!filtering && (overflowing || expanded)"
      type="button"
      class="mt-2 inline-flex items-center gap-1 self-start text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      :aria-expanded="expanded"
      data-test="chapter-toggle"
      @click="toggleExpanded"
    >
      <ChevronDown class="size-3 transition-transform" :class="expanded ? 'rotate-180' : ''" aria-hidden="true" />
      {{ expanded ? t('book.detail.details.chapters.showLess') : t('book.detail.details.chapters.showAll', { count: chapters.length }) }}
    </button>
  </section>
</template>
