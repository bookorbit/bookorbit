<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ progress: number; gain?: number; onCover?: boolean }>(), { gain: 0, onCover: false })

const done = computed(() => Math.min(100, Math.max(0, props.progress)))
const added = computed(() => Math.min(100 - done.value, Math.max(0, props.gain)))
</script>

<!-- Decorative: the figure beside it, or the book's label, says the same. -->
<template>
  <span
    class="flex overflow-hidden rounded-full"
    :class="onCover ? 'bg-black shadow-[0_0_0_1.5px_rgb(8_11_12/0.8)]' : 'bg-muted-foreground/25'"
    aria-hidden="true"
  >
    <span class="block h-full bg-primary" :style="{ width: `${done}%` }" />
    <span
      v-if="added > 0"
      class="block h-full bg-[repeating-linear-gradient(115deg,color-mix(in_oklab,var(--primary)_78%,var(--card))_0_2px,color-mix(in_oklab,var(--primary)_34%,var(--card))_2px_5px)] shadow-[-1.5px_0_0_var(--card)]"
      :style="{ width: `${added}%` }"
    />
  </span>
</template>
