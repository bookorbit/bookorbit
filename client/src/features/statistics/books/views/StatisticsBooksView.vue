<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { AlertTriangle, ArrowLeft, BarChart3, FileSpreadsheet, LibraryBig, SearchX } from '@lucide/vue'

import BrowseHeader from '@/components/browse-header/BrowseHeader.vue'
import BrowseHeaderFacts from '@/components/browse-header/BrowseHeaderFacts.vue'
import BrowseInlineGroup from '@/components/browse-header/BrowseInlineGroup.vue'
import BrowsePageMenu from '@/components/browse-header/BrowsePageMenu.vue'
import { barDivider, outlineButton, type BrowseHeaderFact } from '@/components/browse-header/browse-header'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { usePageTitle } from '@/composables/usePageTitle'
import BookListContent from '@/features/book/components/list-page/BookListContent.vue'
import BookListDialogs from '@/features/book/components/list-page/BookListDialogs.vue'
import BookListToolbar from '@/features/book/components/list-page/BookListToolbar.vue'
import { useBookListPage } from '@/features/book/composables/useBookListPage'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { useLibraryVisibility } from '@/features/settings/composables/useLibraryVisibility'
import { formatNumber } from '@/i18n/formatters'
import { cn } from '@/lib/utils'
import { SHARED_VIEW_SCOPE } from '@/lib/view-scope'
import { useLensSummary } from '../composables/useLensSummary'
import { lensBooksEndpoint, lensJumpBucketsEndpoint, lensListing, parseLensAddress } from '../lib/lens-address'
import { lensFilterParts, lensIcon, lensTitle } from '../lib/lens-text'
import { lensLibrariesLabel } from '../lib/libraries-label'

/**
 * `/statistics/books?lens=<lens>&libraryIds=1,2`: the books behind a number on Library Stats, on the
 * shared book-list shell. The lens is fixed; search, sort, filters and view options narrow on top.
 */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()

// Read once. Every address keeps its own page alive, keyed by the full address, and while one waits
// in the cache the route has moved on to some other page's query.
const address = parseLensAddress(route.query)

const LIBRARY_STATS_ROUTE = { name: 'statistics', query: { tab: 'library' } } as const

const summary = useLensSummary(address)

const page = useBookListPage({
  viewType: 'statistics',
  scopeId: shallowRef<typeof SHARED_VIEW_SCOPE>(SHARED_VIEW_SCOPE),
  listEndpoint: () => (address ? lensBooksEndpoint(address) : ''),
  bucketsEndpoint: () => (address ? lensJumpBucketsEndpoint(address) : ''),
  listing: () => (address ? lensListing(address) : null),
  collapseScope: () => ({ statisticsPages: true }),
  enabled: ref(address !== null),
  backupFilePrefix: 'statistics',
  refreshTotals: summary.load,
})

const names = computed(() => ({ narrator: summary.narrator.value }))
const title = computed(() => (address ? lensTitle(address.lens, names.value) : t('statistics.tabs.library')))
usePageTitle(title)

const icon = computed(() => (address ? lensIcon(address.lens) : null))
const filterParts = computed(() => (address ? lensFilterParts(address.lens, names.value) : null))

/** The chip's words, styled as a Smart Scope rule chip; spoken and copied with spaces between them. */
const chipWords = computed(() => {
  const parts = filterParts.value
  if (!parts) return []
  const words = [{ text: parts.field, class: 'font-semibold text-foreground' }]
  if (parts.operator) words.push({ text: parts.operator, class: parts.value === null ? 'font-semibold text-primary' : 'text-muted-foreground' })
  if (parts.value !== null) words.push({ text: parts.value, class: 'font-semibold text-primary' })
  return words
})

const countFacts = computed<BrowseHeaderFact[]>(() => {
  const total = summary.total.value
  return total === null ? [] : page.countFacts({ bookCount: total, workCount: total })
})
const foldedCount = computed(() => (summary.total.value === null ? undefined : formatNumber(summary.total.value)))

const { libraries, fetchLibraries } = useLibraries()
const { hidden } = useLibraryVisibility()
const librariesLabel = computed(() => (address ? lensLibrariesLabel(address.libraryIds, libraries.value, hidden.value.stats) : null))

/** Back to Library Stats: through history when that is where the reader came from, so it opens where they left it. */
function handleBack(event: MouseEvent) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
  event.preventDefault()
  const back: unknown = window.history.state?.back
  if (typeof back === 'string') {
    const [path, query = ''] = back.split('?')
    if (path === '/statistics' && new URLSearchParams(query).get('tab') !== 'user') {
      router.back()
      return
    }
  }
  void router.push(LIBRARY_STATS_ROUTE)
}

function retry() {
  page.resetBooks()
  void summary.load()
}

onMounted(() => {
  if (!address) return
  void fetchLibraries()
  void summary.load()
})

// Kept alive, the page can be left to fix a book and come back. When the group has changed in the
// meantime the list follows; while the reader is here it stays put, as on a smart scope.
let away = false

onDeactivated(() => {
  away = true
})

onActivated(async () => {
  if (!away || !address) return
  away = false
  const before = summary.total.value
  await summary.load()
  if (summary.total.value !== before) page.reload()
})

defineOptions({ name: 'StatisticsBooksView' })
</script>

<template>
  <div v-if="address" class="flex h-full flex-col">
    <BookListDialogs :page="page" />

    <section class="flex min-h-0 flex-1 flex-col">
      <BrowseHeader
        :eyebrow="t('statistics.tabs.library')"
        :title="title"
        :icon="icon"
        fallback-icon="ListChecks"
        :folded-count="foldedCount"
        :scroll-container="page.mainEl"
      >
        <template #facts>
          <BrowseHeaderFacts :facts="countFacts" />
          <span
            v-if="librariesLabel"
            class="inline-flex h-6 min-w-0 shrink items-center gap-1.5 rounded-full bg-primary/12 px-2.5 text-xs font-medium text-primary"
            :title="librariesLabel.title ?? undefined"
            data-testid="lens-libraries"
          >
            <LibraryBig :size="13" class="shrink-0" aria-hidden="true" />
            <span class="truncate">{{ librariesLabel.text }}</span>
          </span>
        </template>

        <template #actions>
          <RouterLink v-slot="{ href }" :to="LIBRARY_STATS_ROUTE" custom>
            <a
              :href="href"
              :class="cn(outlineButton, 'max-md:w-8 max-md:justify-center max-md:px-0')"
              :aria-label="t('statistics.lens.back')"
              @click="handleBack"
            >
              <ArrowLeft :size="14" class="text-muted-foreground" aria-hidden="true" />
              <span class="max-md:hidden">{{ t('statistics.tabs.library') }}</span>
            </a>
          </RouterLink>
          <BrowsePageMenu v-if="page.canExport" :name="title">
            <DropdownMenuItem @click="page.openMetadataExport">
              <FileSpreadsheet :size="14" class="me-2" aria-hidden="true" />
              {{ t('views.bookView.exportMetadata') }}
            </DropdownMenuItem>
          </BrowsePageMenu>
        </template>

        <template #bar>
          <BookListToolbar :page="page">
            <template v-if="filterParts" #extras>
              <span :class="barDivider" aria-hidden="true" />
              <BrowseInlineGroup :label="t('statistics.lens.fromStatistics')" :value="filterParts.value ?? filterParts.field" hide-on-phone>
                <span
                  class="inline-flex h-7 max-w-[20rem] shrink-0 items-center rounded-full border border-border bg-muted/40 px-2.5 text-[12.5px] whitespace-nowrap"
                  data-testid="lens-chip"
                >
                  <span class="truncate"
                    ><template v-for="(word, index) in chipWords" :key="index"
                      >{{ index > 0 ? ' ' : '' }}<span :class="word.class">{{ word.text }}</span></template
                    ></span
                  >
                </span>
              </BrowseInlineGroup>
            </template>
          </BookListToolbar>
        </template>
      </BrowseHeader>

      <main
        :ref="page.bindMain"
        :class="page.effectiveViewMode === 'table' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'min-h-0 flex-1 overflow-y-auto'"
      >
        <div v-if="page.booksError" class="flex flex-col items-center justify-center gap-3 py-24 text-center" role="alert">
          <div class="flex size-16 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle :size="28" aria-hidden="true" />
          </div>
          <p class="text-sm font-medium text-foreground">{{ t('statistics.lens.loadError') }}</p>
          <button
            type="button"
            class="rounded-md border border-input px-3 py-2 text-sm text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
            @click="retry"
          >
            {{ t('views.common.retry') }}
          </button>
        </div>

        <template v-else>
          <div
            v-if="page.booksInitialized && !page.loading && page.books.length === 0"
            class="flex flex-col items-center justify-center gap-3 py-24 text-center"
            role="status"
          >
            <div class="flex size-16 items-center justify-center rounded-full bg-muted">
              <SearchX :size="28" class="text-muted-foreground" aria-hidden="true" />
            </div>
            <p class="text-sm font-medium text-foreground">
              {{ page.isNarrowed ? t('views.collection.empty.noSearchMatch') : t('statistics.lens.empty.title') }}
            </p>
            <p class="max-w-sm text-xs text-muted-foreground">
              {{ page.isNarrowed ? t('views.collection.empty.noSearchMatchHint') : t('statistics.lens.empty.text') }}
            </p>
          </div>

          <BookListContent :page="page" />
        </template>
      </main>
    </section>
  </div>

  <div v-else class="flex flex-col gap-5 pt-2">
    <PageTitleRow :eyebrow="t('components.appHeader.statistics')" :title="t('statistics.tabs.library')" :icon="BarChart3" />
    <div class="flex min-h-[50vh] flex-col items-center justify-center gap-4 px-4 text-center">
      <div class="flex size-16 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <SearchX :size="28" aria-hidden="true" />
      </div>
      <div class="max-w-md space-y-1">
        <h2 class="text-lg font-semibold text-foreground">{{ t('statistics.lens.notFound.title') }}</h2>
        <p class="text-sm text-muted-foreground">{{ t('statistics.lens.notFound.text') }}</p>
      </div>
      <RouterLink
        :to="LIBRARY_STATS_ROUTE"
        class="mt-1 inline-flex items-center gap-2 rounded-md border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
      >
        <ArrowLeft :size="14" aria-hidden="true" />
        {{ t('statistics.lens.notFound.action') }}
      </RouterLink>
    </div>
  </div>
</template>
