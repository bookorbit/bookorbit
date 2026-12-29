<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ name: string }>()

/** What stays in view of a name that does not fit: its last words, where an issue's date and number stand. */
const END_LENGTH = 20

const parts = computed(() => {
  const letters = [...props.name]
  if (letters.length <= END_LENGTH) return { start: props.name, end: '' }
  const tail = letters.slice(-END_LENGTH).join('')
  const word = tail.search(/\s\S/) + 1
  const end = word > 0 ? tail.slice(word) : tail
  return { start: props.name.slice(0, -end.length), end }
})
</script>

<template>
  <span class="flex min-w-0" :title="name">
    <span class="sr-only">{{ name }}</span>
    <span class="inline-flex max-w-full min-w-0" dir="auto" aria-hidden="true">
      <span class="min-w-0 truncate whitespace-pre">{{ parts.start }}</span>
      <span v-if="parts.end" class="shrink-0 whitespace-pre">{{ parts.end }}</span>
    </span>
  </span>
</template>
