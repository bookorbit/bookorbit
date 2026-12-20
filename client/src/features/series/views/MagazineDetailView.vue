<script setup lang="ts">
import { computed, defineAsyncComponent, onActivated, onDeactivated, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { ChevronLeft } from '@lucide/vue'
import { toast } from 'vue-sonner'
import type { BookCard, SeriesIssue, UpdateSeriesSortNameResult, UserBookStatus } from '@bookorbit/types'
import EntityNotFound from '@/components/EntityNotFound.vue'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import { useLibraryQueryParam } from '@/composables/useLibraryQueryParam'
import { usePageTitle } from '@/composables/usePageTitle'
import { useRefreshOnBookChanges } from '@/features/book/composables/useRefreshOnBookChanges'
import { useScrollRestoreOnActivate } from '@/features/book/composables/useScrollRestoreOnActivate'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { useLibraryPermissions } from '@/features/library/composables/useLibraryPermissions'
import SeriesBookDialogs from '../components/SeriesBookDialogs.vue'
import MagazineHeader from '../components/magazine/MagazineHeader.vue'
import MagazineIssueList from '../components/magazine/MagazineIssueList.vue'
import MagazineToolbar from '../components/magazine/MagazineToolbar.vue'
import { useMagazineBookContext } from '../composables/useMagazineBookContext'
import { useMagazineDetail } from '../composables/useMagazineDetail'
import { useMagazineViewPreference, type MagazineSort } from '../composables/useMagazineViewPreference'
import { provideScrollWindows } from '../composables/useScrollWindows'
import { seriesLocation } from '../lib/series-location'
import type { SortDirection } from '../types/series'

defineOptions({ name: 'MagazineDetailView' })

const IssueDatesDialog = defineAsyncComponent(() => import('../components/issue-dates/IssueDatesDialog.vue'))

type BookActionType = 'quick-view' | 'add-to-collection' | 'move-to-library' | 'delete'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

function parseSeriesId(raw: unknown): number | null {
  const value = typeof raw === 'string' ? Number(raw) : NaN
  return Number.isInteger(value) && value > 0 ? value : null
}

// The shell keeps this page alive per path, so the id is fixed for the instance.
const seriesId = parseSeriesId(route.params.seriesId)

const mainRef = useTemplateRef<HTMLElement>('main')
const contentRef = useTemplateRef<HTMLElement>('content')
useScrollRestoreOnActivate(mainRef)
const { measureSoon } = provideScrollWindows(mainRef, contentRef)

const libraryId = useLibraryQueryParam()
const { sort, order, byYear } = useMagazineViewPreference(seriesId)
const {
  info,
  fanBooks,
  rows,
  showsRows,
  flat,
  failed,
  switchFailed,
  notFound,
  issueCount,
  readCount,
  yearCount,
  undatedCount,
  allUndated,
  allOpen,
  listOf,
  toggleRow,
  toggleAll,
  load,
  findIssueIn,
  replaceBook,
} = useMagazineDetail({ seriesId, sort, order, byYear, libraryId })
const { firstLoaded, loadPosition } = useMagazineBookContext({ rows, flat, info, issueCount, listOf })

const { libraries, fetchLibraries } = useLibraries()
const { hasLibraryPermission, hasPermissionInAnyLibrary } = useLibraryPermissions()
const canEdit = computed(() => hasPermissionInAnyLibrary('library_edit_metadata', 'editor'))
const canEditIn = (library: number | undefined) => hasLibraryPermission('library_edit_metadata', library, 'editor')

/** Null until an answer says this is a magazine, so the page of a book series never shows through. */
const magazine = computed(() => (info.value?.kind === 'periodical' ? info.value : null))
function handleSortNameSaved(result: UpdateSeriesSortNameResult) {
  if (info.value) info.value = { ...info.value, ...result }
}

const isEmpty = computed(() => magazine.value !== null && issueCount.value === 0)
const groupsByYear = computed(() => byYear.value && sort.value === 'seriesIndex')
const coverAspectRatio = computed(() => fanBooks.value[0]?.coverAspectRatio ?? '2/3')
const pillCount = computed(() => (allUndated.value ? 0 : undatedCount.value))
const total = computed(() =>
  showsRows.value && yearCount.value > 0
    ? t('magazines.detail.total', { issues: issueCount.value, years: yearCount.value })
    : t('magazines.issueCount', { count: issueCount.value }),
)

usePageTitle(() => (info.value ? t('magazines.detail.pageTitleNamed', { name: info.value.name }) : t('magazines.detail.pageTitle')))

let active = true

// Each answer decides, never what an earlier visit loaded, so two kept-alive pages cannot send the
// reader back and forth on old news.
watch(info, (next) => {
  if (active && next && next.kind !== 'periodical') void router.replace(seriesLocation(next.id, next.kind, route.query))
})

// Turning the years around moves every row without changing the height of the list.
watch([rows, flat], measureSoon, { flush: 'post' })

onMounted(() => {
  void fetchLibraries()
  void load()
})

onActivated(() => {
  active = true
  if (info.value) void load()
})

onDeactivated(() => {
  active = false
})

// A page that is kept but not shown is read again when the reader comes back to it.
useRefreshOnBookChanges(async () => {
  if (active) await load()
}, false)

function goBack() {
  if (window.history.length > 1 && typeof route.query.from === 'string') {
    void router.push(route.query.from)
    return
  }
  void router.push({ name: 'magazines' })
}

function handleSort(nextSort: MagazineSort, nextOrder: SortDirection) {
  sort.value = nextSort
  order.value = nextOrder
}

/** Years only make sense in date order, so grouping by them brings that order back. */
function handleByYear(value: boolean) {
  byYear.value = value
  if (value && sort.value !== 'seriesIndex') handleSort('seriesIndex', 'desc')
}

function handleLibrary(value: number | null) {
  libraryId.value = value
}

const dialogs = useTemplateRef<InstanceType<typeof SeriesBookDialogs>>('dialogs')

function handleBookAction(book: BookCard, action: BookActionType) {
  dialogs.value?.run(book, action)
}

function handleBookUpdate(updated: BookCard) {
  replaceBook(updated)
  void load()
}

function handleStatusChange(book: BookCard, status: UserBookStatus) {
  replaceBook({ ...book, readStatus: status })
  void load()
}

function handleOpenIssue(issue: SeriesIssue) {
  void router.push({ name: 'book-detail', params: { bookId: issue.bookId } })
}

const openingEditor = ref(false)

/** The editor walks through the issues in the order shown here, starting with the first one this reader can change. */
async function handleEditMetadata() {
  if (openingEditor.value) return
  const canEditBook = (book: BookCard) => canEditIn(book.libraryId)
  openingEditor.value = true
  try {
    if (!firstLoaded(canEditBook)) await loadPosition(flat.value ? 0 : undatedCount.value)
    const book = firstLoaded(canEditBook) ?? (await findIssueIn(libraries.value.map(({ id }) => id).filter(canEditIn)))
    if (!book) {
      toast.error(t('magazines.detail.nothingToEdit'))
      return
    }
    await router.push({ name: 'book-detail', params: { bookId: book.id }, query: { tab: 'edit' } })
  } finally {
    openingEditor.value = false
  }
}

const datesOpen = ref(false)
const datesRequested = ref(false)

function handleEditDates() {
  datesRequested.value = true
  datesOpen.value = true
}

function handleDatesOpenChange(open: boolean) {
  datesOpen.value = open
}

function handleReload() {
  void load()
}
</script>

<template>
  <div class="flex h-full flex-col">
    <main ref="main" class="min-h-0 flex-1 overflow-y-auto py-2">
      <div ref="content">
        <div class="mb-3 flex min-h-11 items-center px-1">
          <button
            type="button"
            class="inline-flex h-8 items-center gap-1 rounded-md border border-input px-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            @click="goBack"
          >
            <ChevronLeft :size="14" class="rtl:rotate-180" aria-hidden="true" />
            {{ t('common.back') }}
          </button>
        </div>

        <EntityNotFound v-if="notFound" :entity="t('magazines.detail.entityName')" />

        <div
          v-else-if="!magazine"
          class="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border/70 bg-card/60 p-4 text-sm"
          :role="failed ? 'alert' : 'status'"
        >
          <template v-if="failed">
            <span class="text-foreground">{{ t('magazines.detail.loadFailed') }}</span>
            <button
              type="button"
              class="inline-flex h-8 items-center rounded-lg border border-input bg-background px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted"
              @click="handleReload"
            >
              {{ t('common.retry') }}
            </button>
          </template>
          <span v-else class="text-muted-foreground">{{ t('magazines.detail.loading') }}</span>
        </div>

        <template v-else>
          <MagazineHeader
            v-if="!switchFailed"
            :info="magazine"
            @sort-name-saved="handleSortNameSaved"
            :newest-books="fanBooks"
            :issue-count="issueCount"
            :read-count="readCount"
            :undated-count="pillCount"
            :can-edit="canEdit"
            :opening-editor="openingEditor"
            @edit-dates="handleEditDates"
            @edit-metadata="handleEditMetadata"
            @open-issue="handleOpenIssue"
          />

          <section class="rounded-lg border border-border/70 bg-card/60 p-3" :aria-label="t('magazines.detail.issues')">
            <h2 class="sr-only">{{ t('magazines.detail.issues') }}</h2>
            <div
              class="sticky top-0 z-20 -mx-3 mb-3 border-b border-border/60 bg-card/92 px-3 pt-1 pb-3 backdrop-blur supports-backdrop-filter:bg-card/78"
            >
              <MagazineToolbar
                :sort="sort"
                :order="order"
                :by-year="groupsByYear"
                :all-undated="allUndated"
                :shows-rows="showsRows && !isEmpty && !switchFailed"
                :all-open="allOpen"
                :library-id="libraryId"
                :libraries="libraries"
                @sort="handleSort"
                @update:by-year="handleByYear"
                @update:library-id="handleLibrary"
                @toggle-all="toggleAll"
              />
            </div>

            <LoadErrorPanel v-if="switchFailed" class="min-h-64" :message="t('magazines.detail.loadFailed')" @retry="handleReload" />
            <div v-else-if="isEmpty" class="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <p class="text-sm font-medium text-foreground">{{ t('magazines.detail.empty') }}</p>
              <p class="text-xs text-muted-foreground">{{ t('series.detail.trySelectingLibrary') }}</p>
            </div>
            <MagazineIssueList
              v-else-if="showsRows || flat"
              :rows="rows"
              :flat-pages="flat?.list ?? null"
              :all-undated="allUndated"
              :cover-aspect-ratio="coverAspectRatio"
              :can-edit-dates="canEdit"
              @toggle="toggleRow"
              @edit-dates="handleEditDates"
              @action="handleBookAction"
              @update:book="handleBookUpdate"
              @status-change="handleStatusChange"
            />

            <p v-if="!switchFailed" class="mt-4 flex h-8 items-center justify-center text-xs text-muted-foreground" role="status">
              <template v-if="!isEmpty">{{ showsRows || flat ? total : t('common.loading') }}</template>
            </p>
          </section>
        </template>
      </div>
    </main>

    <SeriesBookDialogs ref="dialogs" @deleted="handleReload" />
    <IssueDatesDialog
      v-if="magazine && datesRequested"
      :open="datesOpen"
      :series-id="magazine.id"
      :series-name="magazine.name"
      :library-id="libraryId"
      @update:open="handleDatesOpenChange"
      @saved="handleReload"
    />
  </div>
</template>
