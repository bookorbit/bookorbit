<script setup lang="ts">
import { computed, ref, useId, watch, type HTMLAttributes } from 'vue'
import { useI18n } from 'vue-i18n'
import type { IssueDate, Locale } from '@bookorbit/types'
import { readTypedIssueDate, sameIssueDate } from '@/features/series/lib/issue-date-input'
import { issueDateText } from '@/features/series/lib/issue-label'

/** The date of a magazine issue as a person writes it: "December 1930" or "Mar 12, 1927", as exact as it is known. */
const props = defineProps<{ modelValue: IssueDate | null; disabled?: boolean; inputClass?: HTMLAttributes['class'] }>()
const emit = defineEmits<{ 'update:modelValue': [value: IssueDate | null]; 'update:invalid': [value: boolean] }>()

const { t, locale } = useI18n()
const errorId = useId()
const textOf = (date: IssueDate | null) => (date ? (issueDateText(date) ?? '') : '')

const text = ref(textOf(props.modelValue))
const typed = computed(() => (text.value.trim() === '' ? { date: null } : readTypedIssueDate(text.value, locale.value as Locale)))
const invalid = computed(() => text.value.trim() !== '' && typed.value.date === null)

watch(invalid, (value) => emit('update:invalid', value))
watch(
  () => props.modelValue,
  (date) => {
    if (!sameIssueDate(date, typed.value.date)) text.value = textOf(date)
  },
)

function handleInput(event: Event) {
  text.value = (event.target as HTMLInputElement).value
  if (!invalid.value && !sameIssueDate(typed.value.date, props.modelValue)) emit('update:modelValue', typed.value.date)
}

function handleBlur() {
  if (!invalid.value) text.value = textOf(typed.value.date)
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <input
      :value="text"
      type="text"
      autocomplete="off"
      :class="inputClass"
      :disabled="disabled"
      :placeholder="t('magazines.issue.datePlaceholder')"
      :aria-label="t('magazines.issue.date')"
      :aria-invalid="invalid || undefined"
      :aria-describedby="invalid ? errorId : undefined"
      @input="handleInput"
      @blur="handleBlur"
    />
    <p v-if="invalid" :id="errorId" role="alert" class="text-xs text-destructive">{{ t('magazines.issue.dateUnreadable') }}</p>
  </div>
</template>
