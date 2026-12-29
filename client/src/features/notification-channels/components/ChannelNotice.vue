<script setup lang="ts">
import { CircleCheck, CircleX, TriangleAlert } from '@lucide/vue'

defineProps<{ tone: 'ok' | 'warn' | 'err' }>()

const LOOKS = {
  ok: { box: 'border-success/30 bg-success/10', icon: 'text-success', glyph: CircleCheck },
  warn: { box: 'border-[var(--pill-warning)]/40 bg-[var(--pill-warning)]/10', icon: 'text-[var(--pill-warning)]', glyph: TriangleAlert },
  err: { box: 'border-destructive/35 bg-destructive/10', icon: 'text-destructive', glyph: CircleX },
} as const
</script>

<template>
  <div class="flex items-start gap-2.5 rounded-md border px-3 py-2.5" :class="LOOKS[tone].box">
    <component :is="LOOKS[tone].glyph" :size="15" class="mt-0.5 shrink-0" :class="LOOKS[tone].icon" aria-hidden="true" />
    <div class="min-w-0 flex-1 text-[13px] leading-[1.5] [overflow-wrap:anywhere] text-foreground"><slot /></div>
  </div>
</template>
