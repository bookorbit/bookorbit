<script setup lang="ts">
import type { ScrollerConfig } from '@bookorbit/types'

import { SHELF_ICONS } from '../../lib/shelf-icons'
import BlockGrip from './BlockGrip.vue'
import BlockRemove from './BlockRemove.vue'
import ShelfRowsPicker from './ShelfRowsPicker.vue'

/** A shelf drawn small, so the page around it stays in view while it is arranged. */
defineProps<{ shelf: ScrollerConfig; name: string }>()
const emit = defineEmits<{ step: [by: 1 | -1]; remove: []; rows: [rows: number] }>()

function handleStep(by: 1 | -1) {
  emit('step', by)
}

function handleRemove() {
  emit('remove')
}

function handleRows(rows: number) {
  emit('rows', rows)
}
</script>

<template>
  <section class="flex h-15 items-center gap-2 rounded-2xl border border-primary/40 bg-card/30 px-2.5 shadow-sm">
    <BlockGrip :name="name" @step="handleStep" />
    <component :is="SHELF_ICONS[shelf.type]" :size="16" class="shrink-0 text-primary" aria-hidden="true" />
    <h2 class="min-w-0 flex-1 truncate text-[15px] font-semibold text-foreground">{{ name }}</h2>
    <ShelfRowsPicker data-no-drag :rows="shelf.rows" @change="handleRows" />
    <BlockRemove :name="name" @remove="handleRemove" />
  </section>
</template>
