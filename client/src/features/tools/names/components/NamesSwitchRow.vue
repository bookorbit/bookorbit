<script setup lang="ts">
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'

defineProps<{ modelValue: boolean; label: string; hint?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

function handleUpdate(value: boolean) {
  emit('update:modelValue', value)
}
</script>

<template>
  <div class="flex items-center justify-between gap-4 py-2.5">
    <div class="min-w-0">
      <p class="text-sm font-medium text-foreground">{{ label }}</p>
      <p v-if="hint" class="mt-0.5 text-xs text-muted-foreground">{{ hint }}</p>
    </div>
    <ToggleSwitch :model-value="modelValue" :aria-label="label" @update:model-value="handleUpdate" />
  </div>
</template>
