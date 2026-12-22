<script setup lang="ts">
import { computed, nextTick, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ArrowRight, ChevronLeft, ChevronRight, Compass, LoaderCircle, Plus } from '@lucide/vue'
import type { DiscoverSuggestion } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { formatConjunctionList } from '@/i18n/formatters'
import { useScrollOverflow } from '@/composables/useScrollOverflow'
import { providerIconPath } from '@/features/book/lib/provider-icons'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { ROW_COVER_WIDTH, SHELF_COVERS_ACROSS, shelfCover, type RowCoverSize } from '@/features/dashboard/lib/shelf-tiles'
import { MIN_SHELF_ROWS, chunkIntoBands, effectiveShelfRows } from '@/features/dashboard/lib/shelf-rows'
import DiscoveryCard from './DiscoveryCard.vue'
import DiscoveryDetailsSheet from './DiscoveryDetailsSheet.vue'
import { useCanRequestFromDiscovery, useDiscoveryRequests } from '../composables/useDiscoveryRequests'
import { useDiscoveryMessage } from '../composables/useDiscoveryMessage'
import { seedQuery } from '../lib/seeds'
import { useDiscovery, useDiscoverySources } from '../composables/useDiscovery'
import { discoveryCoverShape, sourceLabelKey } from '../lib/sources'

const props = withDefaults(
  defineProps<{
    path: string
    book?: boolean
    rows?: number
    toolbar?: HTMLElement | null
    /** The book page's cover size, shared with its other rows. */
    size?: RowCoverSize
  }>(),
  { size: 'md' },
)
const { t } = useI18n()
const canRequest = useCanRequestFromDiscovery()
const track = useTemplateRef<HTMLElement>('track')
const status = useTemplateRef<HTMLElement>('status')
const selected = shallowRef<DiscoverSuggestion | null>(null)
const { suggestions, dismiss, asking, loading, outcome, partial, cursor, cooling, restored, start, confirm, cancel, more, resume } = useDiscovery(
  props.path,
)
const { requested, requestsFor, markRequested } = useDiscoveryRequests(suggestions, canRequest)
const sources = useDiscoverySources()
const placeholder = computed(() => discoveryCoverShape(sources.value))
const sourceNames = computed(() => formatConjunctionList(sources.value.map((source) => t(sourceLabelKey(source)))))
const hasResults = computed(() => suggestions.value.length > 0)
const initialLoading = computed(() => loading.value && !hasResults.value)
const { sm } = useBreakpoints(breakpointsTailwind)
const shelfRows = computed(() => (props.book ? 1 : effectiveShelfRows(props.rows ?? MIN_SHELF_ROWS, !sm.value)))
const bands = computed(() => chunkIntoBands(suggestions.value, shelfRows.value))
const placeholderBands = computed(() => Array.from({ length: shelfRows.value }, (_, band) => band))
const bandGap = computed(() => (props.book ? 'gap-6' : 'gap-(--gap)'))
// The book page has no shelf columns to share, so its row keeps the cover width of the rows beside it.
const coverWidth = computed(() => (props.book ? ROW_COVER_WIDTH[props.size] : SHELF_COVERS_ACROSS))
const showIntro = computed(() => !props.book && !loading.value && !outcome.value)
const { hasStartOverflow, hasEndOverflow, measure } = useScrollOverflow(track)
watch(suggestions, measure, { flush: 'post' })

const message = useDiscoveryMessage({ loading, cooling, partial, suggestions, outcome }, sourceNames)
/** The full page, starting from the same books as this shelf. */
const seeAll = computed(() => {
  const id = Number(props.path.match(/^books\/(\d+)$/)?.[1])
  return { name: 'discover', query: id ? seedQuery({ kind: 'books', ids: [id] }) : {} }
})

onMounted(() => {
  if (!props.book) resume()
  else if (!restored) start()
})

function scrollBehavior() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
}

/** Cards sit inside row wrappers, so they are found by work rather than by position in the track. */
function cardFor(workKey: string) {
  return track.value?.querySelector<HTMLElement>(`[data-work-key="${CSS.escape(workKey)}"]`) ?? null
}

async function showMore() {
  const known = new Set(suggestions.value.map((item) => item.workKey))
  await more()
  await nextTick()
  const added = suggestions.value.find((item) => !known.has(item.workKey))
  const row = track.value
  if (!row || !added || row.scrollWidth <= row.clientWidth) return
  cardFor(added.workKey)?.scrollIntoView({ inline: 'start', block: 'nearest', behavior: scrollBehavior() })
}

function scrollPage(step: number) {
  const el = track.value
  if (!el) return
  const direction = getComputedStyle(el).direction === 'rtl' ? -1 : 1
  el.scrollBy({
    left: direction * step * el.clientWidth,
    behavior: scrollBehavior(),
  })
}
function previous() {
  scrollPage(-1)
}
function next() {
  scrollPage(1)
}

function retry() {
  if (cursor.value) void showMore()
  else start()
}

async function hideSuggestion(item: DiscoverSuggestion) {
  const moveFocus = track.value?.contains(document.activeElement) && document.activeElement?.matches(':focus-visible')
  const order = suggestions.value
  const index = order.findIndex((entry) => entry.workKey === item.workKey)
  const neighbor = order[index + 1] ?? order[index - 1]
  void dismiss(item)
  if (!moveFocus) return
  await nextTick()
  const target = (neighbor && cardFor(neighbor.workKey)?.querySelector('button')) ?? status.value
  target?.focus()
}

function showDetails(item: DiscoverSuggestion) {
  selected.value = item
}
function closeDetails() {
  selected.value = null
}
</script>

<template>
  <section
    class="min-w-0 max-w-full"
    :class="
      book ? 'space-y-3' : '@container w-full rounded-2xl border border-primary/40 bg-card/30 p-3.5 shadow-sm backdrop-blur-[1px] sm:px-4.5 sm:pb-4.5'
    "
    :aria-label="t('discover.title')"
  >
    <Teleport v-if="!book || hasResults || initialLoading" :to="toolbar ?? 'body'" :disabled="!toolbar">
      <header class="flex min-w-0 items-center gap-2" :class="{ 'min-h-8': !book, 'flex-wrap gap-y-1': showIntro }">
        <h2 v-if="!book" class="flex min-w-0 items-center gap-2 text-[15px] font-semibold leading-5 text-foreground">
          <Compass class="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span class="truncate" :title="t('discover.title')">{{ t('discover.title') }}</span>
        </h2>
        <span
          class="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
          :class="{ 'border-s border-border ps-2.5': !book }"
          :title="t('discover.source', { sources: sourceNames })"
        >
          <img v-for="source in sources" :key="source" :src="providerIconPath(source)" class="size-4" alt="" />
          <span class="sr-only">{{ t('discover.source', { sources: sourceNames }) }}</span>
          <span aria-hidden="true" :class="book ? 'hidden sm:inline' : 'hidden @lg:inline'">{{ sourceNames }}</span>
        </span>
        <p v-if="showIntro" class="w-full text-[13px] text-muted-foreground @lg:order-last">{{ t('discover.intro') }}</p>
        <div class="flex shrink-0 items-center gap-1" :class="showIntro ? 'mt-2 @lg:ms-auto @lg:mt-0' : 'ms-auto'">
          <div
            v-if="hasResults && (hasStartOverflow || hasEndOverflow)"
            class="flex items-center"
            :class="book ? 'max-sm:pointer-coarse:hidden' : '@max-xs:pointer-coarse:hidden'"
          >
            <Button
              variant="ghost"
              size="icon-sm"
              class="max-sm:size-7"
              :disabled="!hasStartOverflow"
              :aria-label="t('common.previous')"
              @click="previous"
            >
              <ChevronLeft class="size-4 rtl:rotate-180" aria-hidden="true" />
            </Button>
            <Button variant="ghost" size="icon-sm" class="max-sm:size-7" :disabled="!hasEndOverflow" :aria-label="t('common.next')" @click="next">
              <ChevronRight class="size-4 rtl:rotate-180" aria-hidden="true" />
            </Button>
          </div>
          <Button
            v-if="!book && cursor && !partial"
            variant="ghost"
            size="sm"
            class="-me-2 gap-1.5 text-[13px] text-foreground hover:text-primary"
            :aria-label="t('discover.more')"
            :title="t('discover.more')"
            :disabled="loading || cooling"
            @click="showMore"
          >
            <LoaderCircle v-if="loading" class="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
            <Plus v-else class="size-3.5" aria-hidden="true" />
            <span aria-hidden="true" class="hidden @lg:inline">{{ t('discover.more') }}</span>
            <span aria-hidden="true" class="hidden @xs:inline @lg:hidden">{{ t('discover.moreShort') }}</span>
          </Button>
          <Button v-if="!showIntro" variant="ghost" size="sm" class="-me-2 gap-1 text-[13px] text-foreground hover:text-primary" as-child>
            <RouterLink :to="seeAll" data-testid="discover-see-all"
              >{{ t('discover.seeAll') }}<ArrowRight class="size-3.5 rtl:rotate-180" aria-hidden="true"
            /></RouterLink>
          </Button>
          <Button v-if="showIntro" variant="outline" size="sm" @click="start">{{ t('discover.show') }}</Button>
        </div>
      </header>
    </Teleport>
    <p v-if="message" ref="status" tabindex="-1" role="status" :class="loading ? 'sr-only' : 'mt-2 text-sm text-muted-foreground'">{{ message }}</p>
    <div
      v-if="initialLoading"
      aria-hidden="true"
      class="overflow-hidden px-1 pb-1 pt-2 motion-safe:animate-pulse"
      :class="book ? coverWidth : ['-mx-1 -mb-1 mt-0.5', coverWidth]"
    >
      <div class="flex w-max flex-col" :class="bandGap">
        <div v-for="band in placeholderBands" :key="band" class="flex" :class="bandGap">
          <div
            v-for="i in 10"
            :key="i"
            class="shrink-0 rounded-md bg-muted"
            :class="[shelfCover(placeholder).tile, shelfCover(placeholder).aspect]"
          />
        </div>
      </div>
    </div>
    <div
      v-if="suggestions.length"
      ref="track"
      class="relative min-w-0 snap-x scroll-px-1 overflow-x-auto overscroll-x-contain px-1 pb-1 pt-2"
      :class="book ? coverWidth : ['-mx-1 -mb-1 mt-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', coverWidth]"
    >
      <div class="flex w-max flex-col" :class="bandGap">
        <TransitionGroup
          v-for="(band, index) in bands"
          :key="index"
          tag="div"
          class="flex items-end"
          :class="bandGap"
          leave-active-class="hidden"
          move-class="motion-safe:transition-transform motion-safe:duration-200"
        >
          <DiscoveryCard
            v-for="item in band"
            :key="item.workKey"
            :data-work-key="item.workKey"
            :item="item"
            :requested="requested.has(item.workKey)"
            :show-sources="sources.length > 1"
            :class="shelfCover(item.coverShape).tile"
            @select="showDetails"
            @dismiss="hideSuggestion"
          />
        </TransitionGroup>
      </div>
    </div>
    <div v-if="partial || (book && !outcome && !loading) || outcome === 'unavailable'" class="mt-2 flex flex-wrap gap-2">
      <Button v-if="partial || outcome === 'unavailable'" variant="outline" size="sm" :disabled="loading || cooling" @click="retry">{{
        t('common.retry')
      }}</Button>
      <Button v-if="book && !outcome && !loading" variant="outline" size="sm" @click="start">{{ t('discover.show') }}</Button>
    </div>
    <ConfirmDialog
      :open="asking"
      :busy="loading"
      :destructive="false"
      :title="t('discover.title')"
      :description="t('discover.privacy', { sources: sourceNames })"
      :confirm-label="t('discover.show')"
      @confirm="confirm"
      @cancel="cancel"
    />
    <DiscoveryDetailsSheet
      :item="selected"
      :can-request="canRequest"
      :requests="requestsFor(selected)"
      @close="closeDetails"
      @requested="markRequested"
    />
  </section>
</template>
