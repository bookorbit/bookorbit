<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Star, StarHalf } from '@lucide/vue'
import { formatNumber } from '@/i18n/formatters'
import { getRatingFilledClass, RATING_STARS } from '../lib/rating-stars'

const props = withDefaults(
  defineProps<{
    rating: number | null
    interactive?: boolean
    disabled?: boolean
    size?: number
    history?: boolean
  }>(),
  { size: 14 },
)
const emit = defineEmits<{ rate: [rating: number | null] }>()
const { t } = useI18n()
const group = ref<HTMLElement | null>(null)
const hovered = ref<number | null>(null)
const focused = ref<number | null>(null)
const shown = computed(() => (props.disabled ? props.rating : (hovered.value ?? props.rating)) ?? 0)
const filledClass = computed(() => (props.history ? 'fill-current text-[var(--pill-warning)]' : getRatingFilledClass(shown.value)))

function buttonLabel(value: number) {
  if (props.history) {
    if (value === props.rating) return t('readingHistory.rating.clear')
    if (Number.isInteger(value)) return t('readingHistory.rating.rate', { count: value })
  }
  return value === props.rating ? t('book.table.rating.remove') : t('book.table.rating.rate', { star: formatNumber(value) })
}

function pick(value: number) {
  if (!props.disabled) emit('rate', props.rating === value ? null : value)
}

function hover(value: number) {
  hovered.value = value
}

function leave() {
  hovered.value = null
}

function handleKeydown(event: KeyboardEvent) {
  const button = event.target as HTMLButtonElement
  const value = Number(button.dataset.rating)
  if (!value || !group.value) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    pick(value)
    return
  }
  const direction = getComputedStyle(group.value).direction === 'rtl' ? -1 : 1
  const next =
    event.key === 'ArrowRight'
      ? value + direction * 0.5
      : event.key === 'ArrowLeft'
        ? value - direction * 0.5
        : event.key === 'Home'
          ? 0.5
          : event.key === 'End'
            ? 5
            : null
  if (next === null) return
  event.preventDefault()
  const target = Math.min(5, Math.max(0.5, next))
  focused.value = target
  group.value.querySelector<HTMLButtonElement>(`button[data-rating="${target}"]`)?.focus()
}

function handleFocusOut(event: FocusEvent) {
  if (!group.value?.contains(event.relatedTarget as Node | null)) focused.value = null
}
</script>

<template>
  <span
    ref="group"
    class="inline-flex items-center"
    :role="interactive ? 'group' : 'img'"
    :aria-label="
      interactive
        ? t(history ? 'readingHistory.rating.group' : 'book.table.rating.label')
        : rating === null
          ? t('readingHistory.rating.notRated')
          : t('readingHistory.rating.ofFive', { rating: formatNumber(rating) })
    "
    @keydown="handleKeydown"
    @focusout="handleFocusOut"
    @pointerleave="leave"
  >
    <span v-for="star in RATING_STARS" :key="star" class="relative inline-grid place-items-center" :class="size < 14 ? 'p-px' : 'p-0.5'">
      <Star :size="size" :class="shown >= star ? filledClass : 'text-muted-foreground'" aria-hidden="true" />
      <StarHalf v-if="shown === star - 0.5" :size="size" :class="filledClass" class="absolute inset-0 m-auto rtl:scale-x-[-1]" aria-hidden="true" />
      <span v-if="interactive" class="absolute inset-0 flex">
        <button
          v-for="value in [star - 0.5, star]"
          :key="value"
          type="button"
          class="min-w-0 flex-1 rounded-xs focus-visible:outline-2 focus-visible:outline-ring enabled:cursor-pointer"
          :data-rating="value"
          :tabindex="value === (focused ?? rating ?? 1) ? 0 : -1"
          :aria-label="buttonLabel(value)"
          :title="buttonLabel(value)"
          :aria-pressed="rating === value"
          :disabled="disabled"
          @pointerenter="hover(value)"
          @click="pick(value)"
        />
      </span>
    </span>
  </span>
</template>
