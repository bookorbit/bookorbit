<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GripVertical } from '@lucide/vue'

/** Says a block can be moved, and moves it for a keyboard. The block around it is what a pointer drags. */
const props = defineProps<{ name: string }>()
const emit = defineEmits<{ step: [by: 1 | -1] }>()

const { t } = useI18n()

function handleKeydown(event: KeyboardEvent) {
  const towardsEnd = getComputedStyle(event.currentTarget as HTMLElement).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
  const towardsStart = towardsEnd === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight'
  if (event.key === 'ArrowDown' || event.key === towardsEnd) emit('step', 1)
  else if (event.key === 'ArrowUp' || event.key === towardsStart) emit('step', -1)
  else return
  event.preventDefault()
}
</script>

<template>
  <button
    type="button"
    data-grip
    :aria-label="t('dashboard.arrange.move', { name: props.name })"
    :title="t('dashboard.arrange.moveHint')"
    class="grid size-8 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-muted-foreground group-hover/block:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    @keydown="handleKeydown"
  >
    <GripVertical :size="16" aria-hidden="true" />
  </button>
</template>
