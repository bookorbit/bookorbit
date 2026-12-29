<script setup lang="ts">
/** Two words that take turns on one button. Both keep their place, so the button never changes its width. */
defineProps<{ first: string; second: string; showSecond: boolean }>()
</script>

<template>
  <span class="inline-grid justify-items-center">
    <span class="col-start-1 row-start-1" :class="showSecond ? 'invisible' : ''" :aria-hidden="showSecond">{{ first }}</span>
    <span class="col-start-1 row-start-1" :class="showSecond ? '' : 'invisible'" :aria-hidden="!showSecond">{{ second }}</span>
  </span>
</template>
