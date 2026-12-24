<script setup lang="ts">
import TimelineCover from './TimelineCover.vue'

defineProps<{ bookIds: (number | null)[] }>()
</script>

<template>
  <span class="ms-2.5 inline-flex align-middle" aria-hidden="true">
    <TimelineCover
      v-for="(id, index) in bookIds.slice(0, 7)"
      :key="id ?? `gone-${index}`"
      :book-id="id"
      class="h-6 w-4 rounded-xs text-[8px] not-first:-ms-1"
      :class="index > 2 && '@max-xl:hidden'"
    />
  </span>
</template>
