<script setup lang="ts">
import type { StatusSegment } from '../lib/status-segments'

/** A row of bars, one per volume or issue, coloured by how far each was read. */
withDefaults(
  defineProps<{
    segments: StatusSegment[]
    label: string
    /** Segments stop growing past this, so a two-volume series never reads as a full-width bar. */
    maxSegmentWidth?: number
    /** Centre it under a centred row of books; leave it at the start inside a ledger column. */
    align?: 'start' | 'center'
  }>(),
  { maxSegmentWidth: 26, align: 'start' },
)
</script>

<template>
  <div
    v-if="segments.length > 0"
    class="status-track flex h-full w-full min-w-0 items-stretch"
    :class="align === 'center' ? 'justify-center' : 'justify-start'"
    role="img"
    :aria-label="label"
    :style="{ '--volume-seg-max': `${maxSegmentWidth}px`, '--volume-seg-count': segments.length }"
  >
    <span
      v-for="(segment, i) in segments"
      :key="segment.key ?? i"
      class="volume-seg min-w-0 flex-1 rounded-[2px]"
      :data-status="segment.status"
      :title="segment.title"
    />
  </div>
</template>

<style scoped>
/* Where 2px gaps would leave bars thinner than the gaps, both share the width evenly, so any number
   of bars stays inside its box. */
.status-track {
  gap: min(2px, calc(100% / (2 * var(--volume-seg-count) - 1)));
}

.volume-seg {
  max-width: var(--volume-seg-max);
  background: var(--volume-unread);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--foreground) 8%, transparent);
}

.volume-seg[data-status='read'] {
  background: var(--volume-read);
  box-shadow: none;
}

.volume-seg[data-status='reading'] {
  background: var(--volume-reading);
  box-shadow: none;
}

.volume-seg[data-status='missing'] {
  background: repeating-linear-gradient(
    135deg,
    color-mix(in oklch, var(--volume-missing) 38%, transparent) 0 2px,
    color-mix(in oklch, var(--volume-missing) 7%, transparent) 2px 5px
  );
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--volume-missing) 50%, transparent);
}
</style>
