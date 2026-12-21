<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import type { DiscoverSuggestion } from '@bookorbit/types'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { SHELF_COVERS_ACROSS, shelfCover } from '@/features/dashboard/lib/shelf-tiles'
import type { DiscoveryCardInfo } from '../lib/card-info'
import DiscoveryCard from './DiscoveryCard.vue'

/**
 * Suggestions in wrapping rows, at the dashboard's cover sizes. Rows line up on the bottom edge, so
 * square and portrait covers sit side by side. `labelFor` adds a short fact to a card, such as a date.
 * Cards follow the Appearance settings library grids use, and keep their rating on the cover.
 */
const props = defineProps<{
  items: DiscoverSuggestion[]
  requested?: ReadonlySet<string>
  showSources?: boolean
  labelFor?: (item: DiscoverSuggestion) => string | undefined
}>()
const emit = defineEmits<{ select: [item: DiscoverSuggestion]; dismiss: [item: DiscoverSuggestion]; empty: [] }>()
const list = useTemplateRef<HTMLElement>('list')
const { cardInfoMode, gridCardPrimaryLabel, gridCardSecondaryLabel } = useDisplaySettings()
const info = computed<DiscoveryCardInfo>(() => ({
  mode: cardInfoMode.value,
  primary: gridCardPrimaryLabel.value,
  secondary: gridCardSecondaryLabel.value,
}))

function select(item: DiscoverSuggestion) {
  emit('select', item)
}

/** Keyboard focus moves to the next card, so a reader working through the list never lands on the page top. */
async function dismiss(item: DiscoverSuggestion) {
  const moveFocus = list.value?.contains(document.activeElement) && document.activeElement?.matches(':focus-visible')
  const index = props.items.findIndex((entry) => entry.workKey === item.workKey)
  const neighbor = props.items[index + 1] ?? props.items[index - 1]
  emit('dismiss', item)
  if (!moveFocus) return
  await nextTick()
  const card = neighbor && list.value?.querySelector<HTMLElement>(`[data-work-key="${CSS.escape(neighbor.workKey)}"] button`)
  if (card) card.focus()
  else emit('empty')
}
</script>

<template>
  <div ref="list" class="@container">
    <TransitionGroup
      tag="ul"
      class="flex flex-wrap items-end gap-(--gap) px-1 pt-2"
      :class="SHELF_COVERS_ACROSS"
      leave-active-class="hidden"
      move-class="motion-safe:transition-transform motion-safe:duration-200"
    >
      <li v-for="item in items" :key="item.workKey" :data-work-key="item.workKey" :class="shelfCover(item.coverShape).tile">
        <DiscoveryCard
          class="w-full"
          :item="item"
          :requested="requested?.has(item.workKey)"
          :show-sources="showSources"
          :label="labelFor?.(item)"
          :info="info"
          rating-at-rest
          @select="select"
          @dismiss="dismiss"
        />
      </li>
    </TransitionGroup>
  </div>
</template>
