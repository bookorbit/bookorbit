<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, shallowRef, watch, type Component, type ComponentPublicInstance } from 'vue'
import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave, useRouter, type RouteLocationNormalized } from 'vue-router'
import { useElementSize } from '@vueuse/core'
import { SCROLLER_TYPE, WIDGET_TYPE } from '@bookorbit/types'

import DiscoveryShelf from '@/features/discover/components/DiscoveryShelf.vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { useCollections } from '@/features/collection/composables/useCollections'
import { useSmartScopes } from '@/features/smart-scope/composables/useSmartScopes'
import { useBlockDrag } from '../composables/useBlockDrag'
import { useDashboardDraft } from '../composables/useDashboardDraft'
import { useDashboardLabels } from '../composables/useDashboardLabels'
import { useDashboardLayout } from '../composables/useDashboardLayout'
import { useDashboardWidgets } from '../composables/useDashboardWidgets'
import { provideWidgetMemory } from '../composables/useWidgetData'
import { endOfRow, layOutBoard, rowsOf, stepOrder, type BoardItem, type DashboardCardType } from '../lib/board-order'
import { shelfListId } from '../lib/list-shelf'
import type { DashboardWidgetType } from '../lib/widget-lineup'
import { SWIPE_PEEK, WIDGET_GAP, widgetGrid } from '../lib/widget-rows'
import ArrangeDock, { type SpareBlock, type SpareLists } from './arrange/ArrangeDock.vue'
import ArrangeList from './arrange/ArrangeList.vue'
import ArrangeOptions from './arrange/ArrangeOptions.vue'
import BlockGrip from './arrange/BlockGrip.vue'
import BlockRemove from './arrange/BlockRemove.vue'
import ShelfStrip from './arrange/ShelfStrip.vue'
import WaitingCard from './arrange/WaitingCard.vue'
import DashboardScroller from './DashboardScroller.vue'
import CurrentlyReadingWidget from './widgets/CurrentlyReadingWidget.vue'
import GetStartedWidget from './widgets/GetStartedWidget.vue'
import HighlightOfTheDayWidget from './widgets/HighlightOfTheDayWidget.vue'
import MonthlyChallengeWidget from './widgets/MonthlyChallengeWidget.vue'
import OnItsWayWidget from './widgets/OnItsWayWidget.vue'
import PickForMeWidget from './widgets/PickForMeWidget.vue'
import ReadingGoalWidget from './widgets/ReadingGoalWidget.vue'
import ReadingStreakWidget from './widgets/ReadingStreakWidget.vue'
import TimeToReadWidget from './widgets/TimeToReadWidget.vue'
import WhereWereWeWidget from './widgets/WhereWereWeWidget.vue'
import YourAuthorsWidget from './widgets/YourAuthorsWidget.vue'
import YourSeriesWidget from './widgets/YourSeriesWidget.vue'
import YourWeekWidget from './widgets/YourWeekWidget.vue'

const WIDGETS: Record<DashboardCardType, Component> = {
  'currently-reading': CurrentlyReadingWidget,
  'reading-goal': ReadingGoalWidget,
  'time-to-read': TimeToReadWidget,
  'pick-for-me': PickForMeWidget,
  'your-week': YourWeekWidget,
  'reading-streak': ReadingStreakWidget,
  'your-series': YourSeriesWidget,
  'highlight-of-the-day': HighlightOfTheDayWidget,
  'monthly-challenge': MonthlyChallengeWidget,
  'your-authors': YourAuthorsWidget,
  'where-were-we': WhereWereWeWidget,
  'on-its-way': OnItsWayWidget,
  'get-started': GetStartedWidget,
}
const SIDEBAR_WIDTH = 284
const SIDEBAR_FROM = 768
/** Blocks fade in as the page opens, and never again: one that is moved would fade each time. */
const ARRIVAL_MS = 1_000

const props = defineProps<{ skipArrival?: boolean; discoveryEnabled?: boolean }>()
const arranging = defineModel<boolean>('arranging', { default: false })
provideWidgetMemory()
const emit = defineEmits<{ restart: [] }>()

const { t } = useI18n()
const router = useRouter()
const { closeGetStarted } = useDashboardWidgets()
const { smartScopes } = useSmartScopes()
const { collections } = useCollections()
const { itemName, shelfTitle, widgetName } = useDashboardLabels()

const stageEl = ref<HTMLElement | null>(null)
const dock = ref<ComponentPublicInstance | null>(null)
const { width: measuredWidth } = useElementSize(stageEl)
/** The first render happens before there is anything to measure, so it goes by the window. */
const width = computed(() => measuredWidth.value || window.innerWidth - (window.innerWidth >= SIDEBAR_FROM ? SIDEBAR_WIDTH : 0))
const grid = computed(() => widgetGrid(width.value))

const discoveryEnabled = computed(() => props.discoveryEnabled === true)
const layout = useDashboardLayout(grid, arranging, discoveryEnabled)
const { hidden, incoming, stepsAhead, isKnown } = layout
const draft = useDashboardDraft(discoveryEnabled)

watch(discoveryEnabled, () => {
  if (arranging.value) draft.updateDiscovery(layout.arrangement())
})

const isList = computed(() => arranging.value && grid.value.swipes)
/** In a list the page stays behind it, and its blocks must not be taken for the list's. */
const canGrabBlocks = computed(() => arranging.value && !isList.value)
const shownItems = computed<BoardItem[]>(() => {
  if (arranging.value && !isList.value) return draft.items.value
  return isKnown.value ? layout.items.value : []
})
const blocks = computed(() =>
  layOutBoard(shownItems.value, {
    grid: grid.value,
    shelvesPerRow: arranging.value ? layout.perRow(draft.options.value.shelfLayout) : layout.shelvesPerRow.value,
    discoveryShape: layout.discoveryShape.value,
  }),
)
const rows = computed(() => (isList.value ? [] : rowsOf(blocks.value)))

const hasArrived = ref(props.skipArrival ?? false)
let arrival: ReturnType<typeof setTimeout> | undefined
watch(isKnown, (known) => known && (arrival = setTimeout(() => (hasArrived.value = true), ARRIVAL_MS)), { immediate: true })
onScopeDispose(() => clearTimeout(arrival))

function arrivalClass(): string {
  return hasArrived.value || arranging.value ? '' : 'animate-fade-up'
}

function arrivalDelay(index: number): string {
  return `${Math.min(index, 8) * 40}ms`
}

function widgetProps(type: DashboardCardType) {
  if (type === WIDGET_TYPE.ON_ITS_WAY) return { data: incoming.value }
  if (type === WIDGET_TYPE.GET_STARTED) return { steps: stepsAhead.value, onClose: closeGetStarted }
  return {}
}

// ── Arranging ────────────────────────────────────────────────
const isOptionsOpen = ref(false)
const isSaving = ref(false)
const hasFailed = ref(false)
const announcement = ref('')
const leavingFor = shallowRef<RouteLocationNormalized | null>(null)
let beforeDrag: BoardItem[] = []

const spareLists = computed<SpareLists[]>(() =>
  [
    { type: SCROLLER_TYPE.SMART_SCOPE, lists: smartScopes.value },
    { type: SCROLLER_TYPE.COLLECTION, lists: collections.value },
  ]
    .map(({ type, lists }) => ({ type, lists: lists.filter((list) => !draft.showsList(type, list.id)) }))
    .filter(({ lists }) => lists.length > 0),
)

const { dragging, press, slide } = useBlockDrag({
  root: stageEl,
  gap: WIDGET_GAP,
  kindOf: (key) => (isList.value ? 'row' : (draft.items.value.find((item) => item.key === key)?.kind ?? 'card')),
  reorder: draft.reorder,
  cancel: () => draft.restore(beforeDrag),
})

watch(
  arranging,
  async (isArranging) => {
    if (!isArranging) return
    draft.begin(layout.arrangement())
    hasFailed.value = false
    announcement.value = ''
    await nextTick()
    ;(dock.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true })
  },
  { flush: 'sync' },
)

function blockElement(key: string): HTMLElement | null {
  return stageEl.value?.querySelector<HTMLElement>(`[data-block-key="${CSS.escape(key)}"]`) ?? null
}

function focusGrip(key: string) {
  blockElement(key)?.querySelector<HTMLElement>('[data-grip]')?.focus({ preventScroll: true })
}

function isAbove(key: string, limit: number): boolean {
  const rect = blockElement(key)?.getBoundingClientRect()
  return rect !== undefined && (rect.top + rect.bottom) / 2 < limit
}

/** New blocks go where the reader is looking: after the last one that is in view above the tray. */
function placeInView(kind: BoardItem['kind']): number {
  const limit = (dock.value?.$el as HTMLElement | undefined)?.getBoundingClientRect().top ?? window.innerHeight
  const items = draft.items.value
  let last = items.length - 1
  while (last >= 0 && !isAbove(items[last]!.key, limit)) last -= 1
  if (last === -1) return items.length
  return kind === 'shelf' ? endOfRow(items, last, rows.value) : last + 1
}

function putOnPage(block: SpareBlock): string | null {
  return block.kind === 'card' ? draft.addCard(block.type, placeInView('card')) : draft.addShelf(block.type, placeInView('shelf'), block.list)
}

function describePlace(key: string): string {
  const items = draft.items.value
  const at = items.findIndex((item) => item.key === key)
  return at === -1 ? '' : t('dashboard.arrange.moved', { name: itemName(items[at]!), position: at + 1, total: items.length })
}

async function handleAdd(block: SpareBlock) {
  let key: string | null = null
  await slide(() => (key = putOnPage(block)))
  if (key === null) return
  blockElement(key)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  focusGrip(key)
  announcement.value = describePlace(key)
}

function handleGrabSpare(event: PointerEvent, block: SpareBlock) {
  press(event, () => {
    beforeDrag = draft.items.value
    return putOnPage(block)
  })
}

function grab(event: PointerEvent, key: string) {
  if ((event.target as Element).closest('[data-no-drag]')) return
  press(event, () => {
    beforeDrag = draft.items.value
    return key
  })
}

function handleGrabBlock(event: PointerEvent) {
  const key = (event.currentTarget as HTMLElement).dataset.blockKey
  if (key) grab(event, key)
}

async function step(key: string, by: 1 | -1) {
  await slide(() => draft.reorder(stepOrder(draft.items.value, key, by, rows.value)))
  blockElement(key)?.scrollIntoView({ block: 'nearest' })
  focusGrip(key)
  announcement.value = describePlace(key)
}

async function remove(key: string) {
  const at = draft.items.value.findIndex((item) => item.key === key)
  const gone = draft.items.value[at]
  if (!gone) return
  await slide(() => draft.remove(key))
  announcement.value = t('dashboard.arrange.removed', { name: itemName(gone) })
  const next = draft.items.value[Math.min(at, draft.items.value.length - 1)]
  if (next) focusGrip(next.key)
  else (dock.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true })
}

function setRows(key: string, count: number) {
  draft.setShelfRows(key, count)
}

function handleOptions() {
  isOptionsOpen.value = true
}

async function handleReset() {
  await slide(() => draft.reset(layout.perRow))
  announcement.value = t('dashboard.arrange.wasReset')
}

function handleCancel() {
  arranging.value = false
}

async function handleDone() {
  if (isSaving.value) return
  isSaving.value = true
  hasFailed.value = false
  const needsRestart = draft.librariesChanged.value
  try {
    await draft.save()
    arranging.value = false
    if (needsRestart) emit('restart')
  } catch {
    hasFailed.value = true
  } finally {
    isSaving.value = false
  }
}

onBeforeRouteLeave((to) => {
  if (!arranging.value || !draft.isDirty.value) return true
  leavingFor.value = to
  return false
})

function handleStay() {
  leavingFor.value = null
}

function handleLeave() {
  const to = leavingFor.value
  leavingFor.value = null
  arranging.value = false
  if (to) void router.push(to)
}
</script>

<template>
  <div>
    <div ref="stageEl" class="relative">
      <ul v-if="isList" class="space-y-2">
        <ArrangeList :items="draft.items.value" :hidden="hidden" :dragging="dragging" @grab="grab" @step="step" @remove="remove" @rows="setRows" />
      </ul>

      <div v-show="!isList" class="flex flex-wrap gap-x-4 gap-y-3.5 sm:gap-y-4.5">
        <template v-for="(block, index) in blocks" :key="block.key">
          <div
            v-if="block.kind === 'card'"
            :data-block-key="canGrabBlocks ? block.key : undefined"
            class="group/block relative grid min-w-0 grow scroll-mt-4 scroll-mb-56 grid-cols-[minmax(0,1fr)] rounded-2xl"
            :class="[
              arrivalClass(),
              { 'cursor-grab select-none [&_[data-card-side]]:invisible': arranging, 'opacity-30 ring-2 ring-primary': dragging === block.key },
            ]"
            :style="{ flexBasis: block.basis, animationDelay: arrivalDelay(index) }"
            @pointerdown="handleGrabBlock"
          >
            <div class="grid min-w-0 grid-cols-[minmax(0,1fr)]" :inert="arranging">
              <WaitingCard v-if="arranging && hidden.has(block.type)" :type="block.type as DashboardWidgetType" />
              <component :is="WIDGETS[block.type]" v-else v-bind="widgetProps(block.type)" />
            </div>
            <div v-if="arranging" class="absolute end-2 top-2 flex items-center">
              <BlockGrip :name="widgetName(block.type as DashboardWidgetType)" @step="step(block.key, $event)" />
              <BlockRemove :name="widgetName(block.type as DashboardWidgetType)" @remove="remove(block.key)" />
            </div>
          </div>

          <div
            v-else-if="block.kind === 'swipe'"
            class="-me-3 flex min-w-0 basis-full snap-x snap-mandatory gap-3.5 overflow-x-auto pe-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            :class="arrivalClass()"
          >
            <div
              v-for="place in block.types"
              :key="place"
              class="grid shrink-0 snap-start grid-cols-[minmax(0,1fr)]"
              :style="{ width: block.types.length > 1 ? `calc(100% - ${SWIPE_PEEK}px)` : '100%' }"
            >
              <component :is="WIDGETS[place]" v-bind="widgetProps(place)" />
            </div>
          </div>

          <div
            v-else
            :data-block-key="canGrabBlocks ? block.key : undefined"
            class="group/block min-w-0 grow scroll-mt-4 scroll-mb-56 rounded-2xl"
            :class="[arrivalClass(), { 'cursor-grab select-none': arranging, 'opacity-30 ring-2 ring-primary': dragging === block.key }]"
            :style="{ flexBasis: block.shared ? 'calc(50% - 9px)' : '100%', animationDelay: arrivalDelay(index) }"
            @pointerdown="handleGrabBlock"
          >
            <ShelfStrip
              v-if="arranging"
              :shelf="block.item.shelf"
              :name="shelfTitle(block.item.shelf)"
              @step="step(block.key, $event)"
              @remove="remove(block.key)"
              @rows="setRows(block.key, $event)"
            />
            <!-- Kept while arranging, so the shelf is still there afterwards; it asks for its books once, for the rows it has. -->
            <div v-show="!arranging" class="grid h-full min-w-0 grid-cols-[minmax(0,1fr)]">
              <DiscoveryShelf v-if="block.item.shelf.type === 'discovery'" path="library" :rows="block.item.shelf.rows" />
              <DashboardScroller
                v-else
                :key="block.item.shelf.rows"
                :type="block.item.shelf.type"
                :title="shelfTitle(block.item.shelf)"
                :limit="block.item.shelf.limit"
                :rows="block.item.shelf.rows"
                :list-id="shelfListId(block.item.shelf)"
              />
            </div>
          </div>
        </template>

        <p v-if="blocks.length === 0 && isKnown" class="basis-full px-2 py-16 text-center text-sm text-muted-foreground">
          {{ arranging ? t('dashboard.arrange.emptyPage') : t('dashboard.arrange.nothingShown') }}
        </p>
      </div>
    </div>

    <template v-if="arranging">
      <ArrangeDock
        ref="dock"
        tabindex="-1"
        class="mt-4.5 outline-none"
        :cards="draft.spareCards.value"
        :shelves="draft.spareShelfTypes.value"
        :lists="spareLists"
        :is-full="draft.isFull.value"
        :saving="isSaving"
        :failed="hasFailed"
        @add="handleAdd"
        @grab="handleGrabSpare"
        @options="handleOptions"
        @reset="handleReset"
        @cancel="handleCancel"
        @done="handleDone"
      />
      <ArrangeOptions v-model:open="isOptionsOpen" v-model:options="draft.options.value" />
      <p role="status" class="sr-only">{{ announcement }}</p>
    </template>

    <ConfirmDialog
      :open="leavingFor !== null"
      :title="t('dashboard.arrange.leave.title')"
      :description="t('dashboard.arrange.leave.description')"
      :confirm-label="t('dashboard.arrange.leave.confirm')"
      :cancel-label="t('dashboard.arrange.leave.stay')"
      @confirm="handleLeave"
      @cancel="handleStay"
    />
  </div>
</template>
