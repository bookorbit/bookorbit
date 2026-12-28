<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import EmphasisText from './EmphasisText.vue'

defineProps<{ text: string }>()
</script>

<template>
  <div role="status" class="flex items-start gap-2.5 rounded-md border border-[var(--pill-warning)]/40 bg-[var(--pill-warning)]/10 px-3 py-2.5">
    <TriangleAlert :size="15" class="mt-0.5 shrink-0 text-[var(--pill-warning)]" aria-hidden="true" />
    <p class="min-w-0 flex-1 text-[13px] leading-[1.5] text-foreground"><EmphasisText :text="text" /></p>
  </div>
</template>
