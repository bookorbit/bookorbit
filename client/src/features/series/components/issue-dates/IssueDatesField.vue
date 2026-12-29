<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { LockKeyhole } from '@lucide/vue'

const props = defineProps<{
  /** The issue the text is of. On a phone the next issue takes the same field over, with the keyboard still up. */
  bookId: number
  text: string
  label: string
  placeholder?: string
  tone?: 'plain' | 'ask' | 'none' | 'new' | 'error'
  /** Why the text cannot be used. */
  error?: string | null
  /** Why the field cannot be changed. */
  locked?: string | null
  /** Stands before the text and is not edited with it, such as the volume of a number. */
  prefix?: string | null
  maxlength?: number
  /** The larger field of the sheet, which is always outlined. */
  boxed?: boolean
}>()
const emit = defineEmits<{ focus: []; blur: []; type: [text: string]; cancel: []; move: [step: 1 | -1] }>()

const noteId = useId()
/** Typed text stays as typed until the field is left, whatever the date it stands for is written like. */
const typing = ref<string | null>(null)
watch(
  () => props.bookId,
  () => {
    typing.value = null
  },
)
const note = computed(() => props.error ?? props.locked ?? null)

const look = computed(() => {
  if (props.locked) return 'border-transparent bg-transparent text-muted-foreground'
  switch (props.tone) {
    case 'ask':
      return 'border-volume-reading/60 bg-card'
    case 'none':
      return 'border-[color-mix(in_srgb,var(--pill-source-red)_55%,transparent)] bg-card'
    case 'new':
      return 'border-success/50 bg-[color-mix(in_srgb,var(--success)_9%,var(--card))]'
    case 'error':
      return 'border-[var(--pill-source-red)] bg-[color-mix(in_srgb,var(--pill-source-red)_12%,var(--card))]'
    default:
      return props.boxed ? 'border-input bg-background' : 'border-transparent bg-transparent hover:border-input hover:bg-surface-2'
  }
})

function handleFocus() {
  emit('focus')
}

function handleBlur() {
  typing.value = null
  emit('blur')
}

function handleInput(event: Event) {
  typing.value = (event.target as HTMLInputElement).value
  emit('type', typing.value)
}

function handleEnter(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  emit('move', event.shiftKey ? -1 : 1)
}

/** The first Escape takes the typing back; the next one closes the window. */
function handleEscape(event: KeyboardEvent) {
  if (typing.value === null || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  typing.value = null
  emit('cancel')
}
</script>

<template>
  <span
    class="relative flex w-full min-w-0 items-center rounded-[8px] border font-medium text-foreground focus-within:outline-2 focus-within:outline-ring"
    :class="[look, boxed ? 'h-11 px-3 text-base' : 'h-[34px] px-2.5 text-[13px]']"
    :title="note ?? (text || undefined)"
  >
    <span v-if="prefix" class="shrink-0 pt-px whitespace-pre" aria-hidden="true">{{ prefix }}</span>
    <input
      :value="typing ?? text"
      type="text"
      autocomplete="off"
      spellcheck="false"
      enterkeyhint="next"
      :readonly="Boolean(locked)"
      :maxlength="maxlength"
      :placeholder="placeholder"
      :aria-label="label"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="note ? noteId : undefined"
      class="h-full w-full min-w-0 flex-1 bg-transparent text-ellipsis outline-none placeholder:text-muted-foreground placeholder:opacity-100"
      @focus="handleFocus"
      @blur="handleBlur"
      @input="handleInput"
      @keydown.enter="handleEnter"
      @keydown.esc="handleEscape"
    />
    <LockKeyhole v-if="locked" :size="13" class="ms-1.5 shrink-0" aria-hidden="true" />
    <slot />
    <span v-if="note" :id="noteId" class="sr-only">{{ note }}</span>
  </span>
</template>
