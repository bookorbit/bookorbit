<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import NamesCheckbox from './NamesCheckbox.vue'
import NamesIconButton from './NamesIconButton.vue'

/** Takes the place of the column names while rows are ticked, so nothing on the page moves. */
const props = defineProps<{
  count: number
  total: number
  /** The whole page is ticked, and more rows are waiting on the other pages. */
  canPickAll: boolean
  allMatching: boolean
  pageFull: boolean
  searching: boolean
}>()
const emit = defineEmits<{ pickAll: []; clear: []; togglePage: [] }>()

const { t } = useI18n()

const text = computed(() => {
  if (props.allMatching) return t('tools.names.selection.all', { count: props.count })
  if (props.canPickAll) return t('tools.names.selection.page', { count: props.count })
  return t('tools.names.selection.some', { count: props.count })
})
const pickAllText = computed(() => t(props.searching ? 'tools.names.selection.pickMatches' : 'tools.names.selection.pickAll', { count: props.total }))

function handlePickAll() {
  emit('pickAll')
}

function handleClear() {
  emit('clear')
}

function handleTogglePage() {
  emit('togglePage')
}
</script>

<template>
  <div
    class="absolute inset-x-0 top-0 z-20 flex h-10 items-center gap-3 border-b border-border bg-[color-mix(in_srgb,var(--primary)_14%,var(--card))] px-3"
  >
    <NamesCheckbox :checked="pageFull" :mixed="!pageFull" :label="t('tools.names.selection.togglePage')" @toggle="handleTogglePage" />
    <span role="status" class="min-w-0 truncate text-xs font-semibold tabular-nums text-foreground">{{ text }}</span>
    <button
      v-if="canPickAll"
      type="button"
      class="shrink-0 rounded-xs text-xs font-semibold text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      @click="handlePickAll"
    >
      {{ pickAllText }}
    </button>
    <div class="ms-auto flex shrink-0 items-center gap-2">
      <slot />
      <NamesIconButton :icon="X" :label="t('tools.names.selection.clear')" @click="handleClear" />
    </div>
  </div>
</template>
