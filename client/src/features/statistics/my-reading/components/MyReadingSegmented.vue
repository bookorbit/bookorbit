<script setup lang="ts" generic="T extends string">
defineProps<{
  options: ReadonlyArray<{ value: T; label: string }>
  label: string
}>()

const model = defineModel<T>({ required: true })

function choose(value: T) {
  model.value = value
}
</script>

<template>
  <div class="bg-muted inline-flex flex-none gap-0.5 rounded-[calc(var(--radius)-2px)] p-0.5" role="group" :aria-label="label">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      :aria-pressed="model === option.value"
      :class="[
        'focus-visible:outline-ring cursor-pointer rounded-[calc(var(--radius)-4px)] border-0 px-[9px] py-1 text-xs leading-4 font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2',
        model === option.value ? 'bg-background text-primary shadow-[var(--elevation-sm)]' : 'text-foreground bg-transparent',
      ]"
      @click="choose(option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>
