<script setup lang="ts">
import { computed } from 'vue'
import type { CustomMetadataFieldType, CustomMetadataPrimitiveValue } from '@bookorbit/types'
import ChipInput from '@/components/ui/ChipInput.vue'
import { api } from '@/lib/api'

/**
 * One custom field cell as Edit Metadata draws it. Settings › Custom Fields previews fields with this
 * same component, so the preview cannot drift from the form.
 */
const props = defineProps<{
  label: string
  type: CustomMetadataFieldType
  modelValue: CustomMetadataPrimitiveValue
  /** Required for list autocomplete; omitted in Settings previews. */
  fieldId?: number
}>()

const emit = defineEmits<{ 'update:modelValue': [value: CustomMetadataPrimitiveValue] }>()

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm transition-shadow outline-none focus:ring-1 focus:ring-ring sm:h-8'

const listValue = computed(() => (Array.isArray(props.modelValue) ? props.modelValue : []))

async function searchListValues(q: string): Promise<string[]> {
  if (props.fieldId == null || !q.trim()) return []
  const res = await api(`/api/v1/custom-metadata/fields/${props.fieldId}/values?q=${encodeURIComponent(q)}`)
  if (!res.ok) return []
  return (await res.json()) as string[]
}

const listSearchFn = computed(() => (props.type === 'list' && props.fieldId != null ? searchListValues : undefined))

function handleText(e: Event) {
  emit('update:modelValue', (e.target as HTMLInputElement).value)
}

function handleNumber(e: Event) {
  const raw = (e.target as HTMLInputElement).value
  if (raw === '') {
    emit('update:modelValue', null)
    return
  }
  const n = Number(raw)
  emit('update:modelValue', Number.isFinite(n) ? n : null)
}

function handleDate(e: Event) {
  emit('update:modelValue', (e.target as HTMLInputElement).value || null)
}

function handleBoolean(e: Event) {
  emit('update:modelValue', (e.target as HTMLInputElement).checked)
}

function handleList(value: string[]) {
  emit('update:modelValue', value)
}

function textValue(): string {
  return typeof props.modelValue === 'string' ? props.modelValue : ''
}

function numberValue(): number | string {
  return typeof props.modelValue === 'number' ? props.modelValue : ''
}
</script>

<template>
  <label class="space-y-1">
    <span class="text-[10px] font-bold tracking-[0.1em] text-muted-foreground uppercase">{{ label }}</span>
    <input
      v-if="type === 'text' || type === 'url'"
      :value="textValue()"
      :type="type === 'url' ? 'url' : 'text'"
      :class="INPUT_CLASS"
      @input="handleText"
    />
    <input v-else-if="type === 'number'" :value="numberValue()" type="number" :class="INPUT_CLASS" @input="handleNumber" />
    <input v-else-if="type === 'date'" :value="textValue()" type="date" :class="INPUT_CLASS" @input="handleDate" />
    <ChipInput v-else-if="type === 'list'" :model-value="listValue" :search-fn="listSearchFn" @update:model-value="handleList" />
    <span v-else class="flex h-10 items-center rounded-lg border border-input bg-background px-3 sm:h-8">
      <input
        type="checkbox"
        class="size-4 rounded-xs border-input accent-primary"
        :checked="modelValue === true"
        :aria-label="label"
        @change="handleBoolean"
      />
    </span>
  </label>
</template>
