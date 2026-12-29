<script setup lang="ts">
import { computed, ref } from 'vue'

/**
 * A native range input styled for the player: keyboard, screen readers and touch get the browser's
 * own slider. `commit` fires once the value settles (release, or each arrow key); `preview` while
 * dragging, so the labels can follow the thumb without seeking on every pixel.
 */
const props = withDefaults(
  defineProps<{
    value: number
    max: number
    min?: number
    step?: number
    label: string
    valueText?: string
    thin?: boolean
    thick?: boolean
    /** Marks along the track, as fractions of it (chapter starts on the book line). */
    ticks?: number[]
    /** Text for the hover bubble at a value; none hides the bubble. */
    hoverText?: (value: number) => string
    accent?: boolean
  }>(),
  { min: 0, step: 1, thin: false, thick: false, accent: false, valueText: undefined, ticks: () => [], hoverText: undefined },
)

const emit = defineEmits<{ commit: [value: number]; preview: [value: number | null] }>()

const dragValue = ref<number | null>(null)
const hover = ref<{ value: number; fraction: number } | null>(null)
const shown = computed(() => dragValue.value ?? props.value)
const fill = computed(() => {
  const span = props.max - props.min
  return span > 0 ? Math.min(100, Math.max(0, ((shown.value - props.min) / span) * 100)) : 0
})

function read(event: Event): number {
  return Number((event.target as HTMLInputElement).value)
}

function handleInput(event: Event) {
  dragValue.value = read(event)
  emit('preview', dragValue.value)
}

function handleChange(event: Event) {
  const next = read(event)
  dragValue.value = null
  emit('preview', null)
  emit('commit', next)
}

function handlePointerMove(event: PointerEvent) {
  if (!props.hoverText || event.pointerType === 'touch') return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (rect.width <= 0) return
  const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  hover.value = { value: props.min + fraction * (props.max - props.min), fraction }
}

function handlePointerLeave() {
  hover.value = null
}
</script>

<template>
  <div class="player-range-wrap relative" @pointermove="handlePointerMove" @pointerleave="handlePointerLeave">
    <input
      type="range"
      class="player-range block w-full"
      :class="{ 'player-range-thin': thin, 'player-range-thick': thick, 'player-range-accent': accent }"
      :style="{ '--fill': `${fill}%` }"
      :min="min"
      :max="max"
      :step="step"
      :value="shown"
      :aria-label="label"
      :aria-valuetext="valueText"
      @input="handleInput"
      @change="handleChange"
    />
    <span
      v-for="(tick, index) in ticks"
      :key="index"
      aria-hidden="true"
      class="pointer-events-none absolute top-1/2 h-1.5 w-px -translate-y-1/2 bg-foreground/30"
      :style="{ insetInlineStart: `${tick * 100}%` }"
    />
    <span
      v-if="hover && hoverText"
      aria-hidden="true"
      class="pointer-events-none absolute bottom-full mb-2 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-xs font-medium text-popover-foreground shadow-md tabular-nums"
      :style="{ left: `${hover.fraction * 100}%` }"
    >
      {{ hoverText(hover.value) }}
    </span>
  </div>
</template>

<style scoped>
.player-range {
  --track: color-mix(in oklch, var(--foreground) 22%, transparent);
  --fill-color: var(--foreground);
  appearance: none;
  -webkit-appearance: none;
  height: 4px;
  border-radius: 9999px;
  margin: 8px 0;
  cursor: pointer;
  background: linear-gradient(to right, var(--fill-color) var(--fill), var(--track) var(--fill));
}
[dir='rtl'] .player-range {
  background: linear-gradient(to left, var(--fill-color) var(--fill), var(--track) var(--fill));
}
.player-range-accent {
  --fill-color: var(--primary);
}
.player-range-thin {
  height: 2px;
}
.player-range-thick {
  height: 8px;
}
.player-range:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 6px;
}
.player-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 9999px;
  background: var(--fill-color);
  box-shadow: 0 1px 4px color-mix(in oklch, black 50%, transparent);
}
.player-range::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: 0;
  border-radius: 9999px;
  background: var(--fill-color);
}
.player-range-thin::-webkit-slider-thumb {
  width: 10px;
  height: 10px;
  box-shadow: none;
}
.player-range-thin::-moz-range-thumb {
  width: 10px;
  height: 10px;
}
.player-range-thick::-webkit-slider-thumb {
  width: 20px;
  height: 20px;
}
</style>
