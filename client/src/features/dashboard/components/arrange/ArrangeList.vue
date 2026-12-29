<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ChevronDown, ChevronUp } from '@lucide/vue'

import { useDashboardLabels } from '../../composables/useDashboardLabels'
import type { BoardItem } from '../../lib/board-order'
import { SHELF_ICONS } from '../../lib/shelf-icons'
import { WIDGET_ICONS } from '../../lib/widget-icons'
import type { DashboardWidgetType } from '../../lib/widget-lineup'
import BlockGrip from './BlockGrip.vue'
import BlockRemove from './BlockRemove.vue'
import ShelfRowsPicker from './ShelfRowsPicker.vue'

/** The page as a list, for a screen too narrow to arrange the cards themselves. */
const props = defineProps<{ items: BoardItem[]; hidden: ReadonlySet<string>; dragging: string | null }>()
const emit = defineEmits<{
  grab: [event: PointerEvent, key: string]
  step: [key: string, by: 1 | -1]
  remove: [key: string]
  rows: [key: string, rows: number]
}>()

const { t } = useI18n()
const { itemName, widgetWait } = useDashboardLabels()

function waitOf(item: BoardItem): string | null {
  return item.kind === 'card' && props.hidden.has(item.type) ? widgetWait(item.type as DashboardWidgetType) : null
}

function grab(event: PointerEvent, key: string) {
  emit('grab', event, key)
}

function step(key: string, by: 1 | -1) {
  emit('step', key, by)
}

function remove(key: string) {
  emit('remove', key)
}

function setRows(key: string, rows: number) {
  emit('rows', key, rows)
}
</script>

<template>
  <li
    v-for="(item, index) in items"
    :key="item.key"
    :data-block-key="item.key"
    class="group/block flex min-h-14 scroll-mt-4 scroll-mb-40 items-center gap-2 rounded-xl border border-primary/40 bg-card/30 py-1.5 ps-1 pe-1.5 select-none"
    :class="{ 'opacity-30': dragging === item.key }"
    @pointerdown="grab($event, item.key)"
  >
    <BlockGrip :name="itemName(item)" @step="step(item.key, $event)" />
    <component
      :is="item.kind === 'card' ? WIDGET_ICONS[item.type] : SHELF_ICONS[item.shelf.type]"
      :size="16"
      class="shrink-0 text-primary"
      aria-hidden="true"
    />
    <span class="min-w-0 flex-1">
      <span class="block text-sm leading-tight font-semibold text-foreground">{{ itemName(item) }}</span>
      <span v-if="waitOf(item)" class="mt-0.5 block text-xs leading-snug text-muted-foreground">{{ waitOf(item) }}</span>
    </span>
    <button
      type="button"
      data-no-drag
      class="sr-only focus-visible:not-sr-only"
      :aria-label="t('dashboard.arrange.moveUp', { name: itemName(item) })"
      :disabled="index === 0"
      @click="step(item.key, -1)"
    >
      <ChevronUp :size="16" aria-hidden="true" />
    </button>
    <button
      type="button"
      data-no-drag
      class="sr-only focus-visible:not-sr-only"
      :aria-label="t('dashboard.arrange.moveDown', { name: itemName(item) })"
      :disabled="index === items.length - 1"
      @click="step(item.key, 1)"
    >
      <ChevronDown :size="16" aria-hidden="true" />
    </button>
    <ShelfRowsPicker v-if="item.kind === 'shelf'" data-no-drag :rows="item.shelf.rows" @change="setRows(item.key, $event)" />
    <BlockRemove :name="itemName(item)" @remove="remove(item.key)" />
  </li>
</template>
