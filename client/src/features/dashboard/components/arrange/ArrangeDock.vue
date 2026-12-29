<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Plus, RotateCcw, SlidersHorizontal } from '@lucide/vue'
import type { DashboardShelfType } from '@bookorbit/types'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useDashboardLabels } from '../../composables/useDashboardLabels'
import type { ListShelfType, ShelfList } from '../../lib/list-shelf'
import { SHELF_ICONS } from '../../lib/shelf-icons'
import { WIDGET_ACTION, WIDGET_MAIN_ACTION } from '../../lib/widget-actions'
import { WIDGET_ICONS } from '../../lib/widget-icons'
import type { DashboardWidgetType } from '../../lib/widget-lineup'

/** What can still go on the page. */
export type SpareBlock = { kind: 'card'; type: DashboardWidgetType } | { kind: 'shelf'; type: DashboardShelfType; list?: ShelfList }

/** The lists of one type that have no shelf yet. */
export interface SpareLists {
  type: ListShelfType
  lists: readonly ShelfList[]
}

const props = defineProps<{
  cards: readonly DashboardWidgetType[]
  shelves: readonly DashboardShelfType[]
  lists: readonly SpareLists[]
  /** No more shelves fit. */
  isFull: boolean
  saving: boolean
  failed: boolean
}>()
const emit = defineEmits<{ add: [block: SpareBlock]; grab: [event: PointerEvent, block: SpareBlock]; options: []; reset: []; cancel: []; done: [] }>()

const { t } = useI18n()
const { widgetName, widgetDescription, shelfTypeName, shelfDescription } = useDashboardLabels()

const tiles = computed(() => [
  ...props.cards.map((type) => ({
    key: type as string,
    block: { kind: 'card', type } as SpareBlock,
    icon: WIDGET_ICONS[type],
    name: widgetName(type),
    note: widgetDescription(type),
    disabled: false,
  })),
  ...props.shelves.map((type) => ({
    key: `shelf-${type}`,
    block: { kind: 'shelf', type } as SpareBlock,
    icon: SHELF_ICONS[type],
    name: shelfTypeName(type),
    note: shelfDescription(type),
    disabled: props.isFull && type !== 'discovery',
  })),
])
const isComplete = computed(() => tiles.value.length === 0 && props.lists.length === 0)

function add(block: SpareBlock) {
  emit('add', block)
}

function addList(type: ListShelfType, { id, name }: ShelfList) {
  emit('add', { kind: 'shelf', type, list: { id, name } })
}

function grab(event: PointerEvent, block: SpareBlock) {
  emit('grab', event, block)
}

function handleOptions() {
  emit('options')
}

function handleReset() {
  emit('reset')
}

function handleCancel() {
  emit('cancel')
}

function handleDone() {
  emit('done')
}
</script>

<template>
  <!-- Its own ground, so the page does not show through beside the tray's lower corners. -->
  <section :aria-label="t('dashboard.arrange.title')" class="sticky bottom-0 z-40 rounded-t-2xl bg-background">
    <div class="rounded-2xl border border-primary/60 bg-popover p-3 text-popover-foreground shadow-2xl sm:p-4">
      <header class="flex items-center gap-2 max-sm:[&>:nth-child(3)]:me-auto">
        <div class="min-w-0 max-sm:sr-only sm:me-auto">
          <h2 class="text-[15px] leading-5 font-semibold">{{ t('dashboard.arrange.title') }}</h2>
          <p class="text-[12.5px] text-muted-foreground">{{ t('dashboard.arrange.hint') }}</p>
        </div>
        <button type="button" :class="[WIDGET_ACTION, 'max-sm:px-2.5']" :aria-label="t('dashboard.arrange.options')" @click="handleOptions">
          <SlidersHorizontal :size="14" aria-hidden="true" />
          <span class="max-sm:hidden">{{ t('dashboard.arrange.options') }}</span>
        </button>
        <button type="button" :class="[WIDGET_ACTION, 'max-sm:px-2.5']" :aria-label="t('dashboard.arrange.reset')" @click="handleReset">
          <RotateCcw :size="14" aria-hidden="true" />
          <span class="max-sm:hidden">{{ t('dashboard.arrange.reset') }}</span>
        </button>
        <button type="button" :class="WIDGET_ACTION" :disabled="saving" @click="handleCancel">{{ t('common.cancel') }}</button>
        <button type="button" :class="[WIDGET_MAIN_ACTION, 'disabled:opacity-60']" :disabled="saving" @click="handleDone">
          {{ t('dashboard.arrange.done') }}
        </button>
      </header>
      <p v-if="failed" role="alert" class="mt-2 text-[13px] text-destructive">{{ t('dashboard.settings.saveFailed') }}</p>

      <p v-if="isComplete" class="mt-3 text-[13px] text-muted-foreground">{{ t('dashboard.arrange.complete') }}</p>
      <ul
        v-else
        class="-mx-3 mt-3 flex snap-x gap-2 overflow-x-auto scroll-px-3 px-3 pb-0.5 [scrollbar-width:thin] sm:-mx-4 sm:scroll-px-4 sm:px-4"
        :aria-label="t('dashboard.arrange.add')"
      >
        <li v-for="tile in tiles" :key="tile.key" class="shrink-0 snap-start">
          <button
            type="button"
            class="group/tile flex h-17 w-66 cursor-grab items-center gap-2.5 rounded-xl border border-border bg-card px-3 text-start select-none hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 max-sm:h-13 max-sm:w-auto"
            :aria-label="t('dashboard.arrange.addNamed', { name: tile.name })"
            :title="tile.disabled ? t('dashboard.arrange.full') : undefined"
            :disabled="tile.disabled"
            @click="add(tile.block)"
            @pointerdown="grab($event, tile.block)"
          >
            <component :is="tile.icon" :size="18" class="shrink-0 text-primary" aria-hidden="true" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-[13.5px] leading-tight font-semibold">{{ tile.name }}</span>
              <span class="mt-0.5 line-clamp-2 text-xs leading-[1.25] text-muted-foreground max-sm:hidden">{{ tile.note }}</span>
            </span>
            <Plus :size="16" class="shrink-0 text-muted-foreground group-hover/tile:text-foreground" aria-hidden="true" />
          </button>
        </li>
        <li v-for="{ type, lists: choices } in lists" :key="type" class="shrink-0 snap-start">
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                class="group/tile flex h-17 w-66 items-center gap-2.5 rounded-xl border border-border bg-card px-3 text-start hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 max-sm:h-13 max-sm:w-auto"
                :title="isFull ? t('dashboard.arrange.full') : undefined"
                :disabled="isFull"
              >
                <component :is="SHELF_ICONS[type]" :size="18" class="shrink-0 text-primary" aria-hidden="true" />
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-[13.5px] leading-tight font-semibold">{{ shelfTypeName(type) }}</span>
                  <span class="mt-0.5 line-clamp-2 text-xs leading-[1.25] text-muted-foreground max-sm:hidden">{{ shelfDescription(type) }}</span>
                </span>
                <ChevronDown :size="16" class="shrink-0 text-muted-foreground group-hover/tile:text-foreground" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" class="max-h-72 w-60 overflow-y-auto">
              <DropdownMenuItem v-for="list in choices" :key="list.id" @select="addList(type, list)">
                <span class="truncate">{{ list.name }}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </li>
      </ul>
    </div>
  </section>
</template>
