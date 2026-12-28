<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useElementSize } from '@vueuse/core'
import type { NamesColumn } from '../lib/table'

const props = defineProps<{ columns: readonly NamesColumn[]; label: string; busy?: boolean }>()
defineSlots<{ default(): unknown; strip?(): unknown; [head: `head-${string}`]: () => unknown }>()

const { width } = useElementSize(useTemplateRef('frame'))
const small = computed(() => width.value > 0 && width.value < 860 && props.columns.some((column) => column.px))

function widthOf(column: NamesColumn): string {
  if (!small.value) return `${column.width}%`
  return column.px ? `${column.px}px` : 'auto'
}

const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const
</script>

<template>
  <div ref="frame" class="@container relative min-h-0 min-w-0 flex-1">
    <div class="h-full overflow-x-hidden overflow-y-auto" data-names-scroll>
      <table class="w-full table-fixed border-separate border-spacing-0 text-sm" :aria-label="label" :aria-busy="busy || undefined">
        <thead>
          <tr>
            <th
              v-for="column in columns"
              :key="column.key"
              scope="col"
              class="sticky top-0 z-10 h-10 border-b border-border bg-secondary px-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase"
              :class="column.end ? 'text-end' : 'text-start'"
              :style="{ width: widthOf(column) }"
              :aria-sort="column.sorted ? ARIA_SORT[column.sorted] : undefined"
            >
              <slot :name="`head-${column.key}`">{{ column.label }}</slot>
            </th>
          </tr>
        </thead>
        <tbody>
          <slot />
        </tbody>
      </table>
    </div>
    <slot name="strip" />
  </div>
</template>
