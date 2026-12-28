<script setup lang="ts">
import { onScopeDispose, ref, watch } from 'vue'
import { Search } from '@lucide/vue'

const props = defineProps<{ modelValue: string; label: string; phone?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const PAUSE_MS = 250
const typed = ref(props.modelValue)
const field = ref<HTMLInputElement | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined

watch(
  () => props.modelValue,
  (value) => {
    if (value !== typed.value.trim()) typed.value = value
  },
)
onScopeDispose(() => clearTimeout(timer))

function send() {
  clearTimeout(timer)
  const value = typed.value.trim()
  if (value !== props.modelValue) emit('update:modelValue', value)
}

function handleInput() {
  clearTimeout(timer)
  timer = setTimeout(send, PAUSE_MS)
}

defineExpose({ focus: () => field.value?.focus() })
</script>

<template>
  <div class="relative shrink-0">
    <Search
      :size="phone ? 18 : 15"
      class="pointer-events-none absolute top-1/2 shrink-0 -translate-y-1/2 text-muted-foreground"
      :class="phone ? 'start-3' : 'start-2.5'"
      aria-hidden="true"
    />
    <input
      ref="field"
      v-model="typed"
      type="search"
      maxlength="200"
      autocomplete="off"
      :placeholder="label"
      :aria-label="label"
      class="w-full rounded-md border border-border bg-background pe-2.5 text-foreground placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:outline-none"
      :class="phone ? 'h-11 ps-10 text-base' : 'h-8 ps-8 text-sm'"
      @input="handleInput"
      @keydown.enter="send"
    />
  </div>
</template>
