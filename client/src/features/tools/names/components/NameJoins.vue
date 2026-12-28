<script setup lang="ts">
import { computed } from 'vue'
import { formatConjunctionList, formatListParts } from '@/i18n/formatters'

const props = defineProps<{ names: string[] }>()

const text = computed(() => formatConjunctionList(props.names))
/** A joining word gets a little air, so it does not read as part of a name. */
const parts = computed(() => formatListParts(props.names).map(({ type, value }) => ({ value, word: type === 'literal' && /^\s\p{L}/u.test(value) })))
</script>

<template>
  <span class="block truncate text-muted-foreground" :title="text">
    <template v-for="(part, index) in parts" :key="index">
      <span v-if="part.word" class="px-1.5">{{ part.value.trim() }}</span>
      <template v-else>{{ part.value }}</template>
    </template>
  </span>
</template>
