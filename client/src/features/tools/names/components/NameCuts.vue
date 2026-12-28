<script setup lang="ts">
/** The names inside one name, with the signs that will be cut at marked. */
defineProps<{ pieces: readonly string[]; separators: readonly string[] }>()
</script>

<template>
  <span class="flex items-center">
    <template v-for="(piece, index) in pieces" :key="index">
      <span
        v-if="index > 0"
        class="mx-1.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[5px] bg-[var(--pill-source-green)]/14 px-1 text-xs font-bold text-[var(--pill-source-green)]"
        >{{ separators[index - 1] }}</span
      >
      <span class="shrink-0 last:min-w-0 last:shrink last:truncate">{{ piece }}</span>
    </template>
  </span>
</template>
