<script setup lang="ts">
import { computed } from 'vue'
import { Check, Minus } from '@lucide/vue'

const props = defineProps<{ checked: boolean | 'mixed'; label: string; special?: boolean; disabled?: boolean }>()
const emit = defineEmits<{ toggle: [event: MouseEvent] }>()

const tone = computed(() => {
  if (!props.checked) return 'border-muted-foreground'
  return props.special
    ? 'border-[var(--pill-source-purple)] bg-[var(--pill-source-purple)] text-white'
    : 'border-primary bg-primary text-primary-foreground'
})

function handleClick(event: MouseEvent) {
  emit('toggle', event)
}
</script>

<template>
  <!-- The invisible edge around the box makes it easy to hit. -->
  <button
    type="button"
    role="checkbox"
    :aria-checked="checked === 'mixed' ? 'mixed' : checked"
    :aria-label="label"
    :disabled="disabled"
    class="relative grid size-[17px] shrink-0 place-items-center rounded-[5px] border-[1.5px] outline-none before:absolute before:-inset-3 before:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:opacity-50"
    :class="tone"
    @click="handleClick"
  >
    <Minus v-if="checked === 'mixed'" :size="12" aria-hidden="true" />
    <Check v-else-if="checked" :size="12" aria-hidden="true" />
  </button>
</template>
