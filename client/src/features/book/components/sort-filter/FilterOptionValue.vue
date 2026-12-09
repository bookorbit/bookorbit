<script setup lang="ts">
import { computed } from 'vue'
import type { Rule, StaticRuleField } from '@bookorbit/types'
import { fieldLabel, filterValueLabel } from '@/features/book/lib/filter-labels'
import { OPTION_VALUES } from '@/features/book/lib/filter-fields'
import { handleRadioGroupKeydown } from '@/lib/roving-index'
import { choiceRow, radioMark } from './filter-styles'

/**
 * A filter on one value from a short fixed set, such as a CAWPILE kind, as a list of radio rows.
 * The header's operator menu decides whether books match the value or every other one.
 */
const props = defineProps<{
  rule: Rule
}>()

const emit = defineEmits<{
  'update:rule': [rule: Rule]
}>()

const label = computed(() => fieldLabel(props.rule.field))
const options = computed(() =>
  (OPTION_VALUES[props.rule.field as StaticRuleField] ?? []).map((value) => ({ value, label: filterValueLabel(props.rule.field, value) })),
)

function pick(value: string) {
  emit('update:rule', { ...props.rule, value } as Rule)
}
</script>

<template>
  <div role="radiogroup" :aria-label="label" @keydown="handleRadioGroupKeydown">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="rule.value === option.value"
      :class="choiceRow"
      @click="pick(option.value)"
    >
      <span :class="radioMark" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
    </button>
  </div>
</template>
