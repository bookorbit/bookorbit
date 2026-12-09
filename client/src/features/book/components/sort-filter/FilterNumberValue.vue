<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  CAWPILE_SCORE_MAX,
  CAWPILE_SCORE_MIN,
  COMMUNITY_RATING_PROVIDER_KEYS,
  cawpileSlotOfField,
  isBuiltInMetadataProviderKey,
  type CommunityRatingProvider,
  type Rule,
  type StaticRuleField,
} from '@bookorbit/types'
import { useMetadataProviderLabels } from '@/features/book/composables/useMetadataProviderLabels'
import { fieldLabel } from '@/features/book/lib/filter-labels'
import {
  BYTES_PER_MIB,
  NUMBER_PRESETS,
  cawpileValueCheck,
  isCommunityRatingField,
  matchesPreset,
  type NumberPreset,
} from '@/features/book/lib/filter-fields'
import { formatNumber } from '@/i18n/formatters'
import { providerShortLabel } from '@/lib/provider-colors'
import { handleRadioGroupKeydown } from '@/lib/roving-index'
import { choiceChip, fieldInput, unitText } from './filter-styles'

/**
 * A number filter: quick picks where a field has them (page counts, metadata score), the rating
 * provider as chips for community ratings, then the value itself, with a second box for "between".
 * File sizes are typed in megabytes and stored in bytes. A CAWPILE score or slot only takes a value
 * the server accepts; anything else leaves the rule without one and marks the box invalid.
 */
const props = defineProps<{
  rule: Rule
}>()

const emit = defineEmits<{
  'update:rule': [rule: Rule]
}>()

const { t } = useI18n()
const { labels: providerLabels } = useMetadataProviderLabels()

const label = computed(() => fieldLabel(props.rule.field))
const presets = computed<readonly NumberPreset[]>(() => NUMBER_PRESETS[props.rule.field as StaticRuleField] ?? [])
const isFileSize = computed(() => props.rule.field === 'fileSize')
const between = computed(() => props.rule.operator === 'between')
const provider = computed<CommunityRatingProvider | null>(() =>
  props.rule.field === 'communityRating' || props.rule.field === 'communityRatingCount' ? (props.rule.provider ?? 'any') : null,
)

// External providers' ratings can be filtered on too; they join the built-in list once known.
const providerOptions = computed<{ value: CommunityRatingProvider; label: string }[]>(() => {
  const external = Object.keys(providerLabels.value).filter((key) => !isBuiltInMetadataProviderKey(key))
  return [
    { value: 'any', label: t('book.filter.anyProvider') },
    ...[...COMMUNITY_RATING_PROVIDER_KEYS, ...external].map((key) => ({ value: key, label: providerShortLabel(key, providerLabels.value[key]) })),
  ]
})

const isCawpileSlot = computed(() => cawpileSlotOfField(props.rule.field) !== null)
const isCawpileScore = computed(() => props.rule.field === 'cawpileScore')
const valueCheck = computed(() => cawpileValueCheck(props.rule.field))

const limits = computed(() => {
  if (isCawpileSlot.value) return { min: String(CAWPILE_SCORE_MIN), step: '1', max: String(CAWPILE_SCORE_MAX) }
  switch (props.rule.field) {
    case 'cawpileScore':
      return { min: String(CAWPILE_SCORE_MIN), step: '0.1', max: String(CAWPILE_SCORE_MAX) }
    case 'fileSize':
      return { min: '0', step: '0.1', max: undefined }
    case 'communityRating':
      return { min: '0', step: '0.1', max: '5' }
    case 'communityRatingCount':
      return { min: '0', step: '1', max: undefined }
    case 'metadataScore':
      return { min: '0', step: '1', max: '100' }
    default:
      return { min: undefined, step: 'any', max: undefined }
  }
})

const rangeHintId = `filter-number-range-${useId()}`
const rangeHint = computed(() => {
  if (isCawpileSlot.value) return t('book.filter.cawpileRange.slot', { min: formatNumber(CAWPILE_SCORE_MIN), max: formatNumber(CAWPILE_SCORE_MAX) })
  if (!isCawpileScore.value) return null
  const oneDecimal = { minimumFractionDigits: 1, maximumFractionDigits: 1 }
  return t('book.filter.cawpileRange.score', { min: formatNumber(CAWPILE_SCORE_MIN, oneDecimal), max: formatNumber(CAWPILE_SCORE_MAX, oneDecimal) })
})

function shown(value: Rule['value'] | Rule['valueTo']): string {
  if (value === undefined || value === null || value === '') return ''
  if (isFileSize.value && typeof value === 'number') return String(Math.round((value / BYTES_PER_MIB) * 100) / 100)
  if (isCawpileScore.value && typeof value === 'number') return value.toFixed(1)
  return String(value)
}

function parsed(raw: string | number): number | undefined {
  const text = String(raw)
  if (text.trim() === '') return undefined
  const n = Number(text)
  if (!Number.isFinite(n)) return undefined
  if (valueCheck.value && !valueCheck.value(n)) return undefined
  return isFileSize.value ? Math.round(n * BYTES_PER_MIB) : n
}

// The boxes keep what was typed, so "1." survives until the next digit; the rule only follows.
const valueText = ref<string | number>(shown(props.rule.value))
const valueToText = ref<string | number>(shown(props.rule.valueTo))

function isInvalid(text: string | number): boolean {
  return valueCheck.value !== null && String(text).trim() !== '' && parsed(text) === undefined
}

const valueInvalid = computed(() => isInvalid(valueText.value))
const valueToInvalid = computed(() => isInvalid(valueToText.value))

watch(
  () => props.rule.value,
  (value) => {
    if (parsed(valueText.value) !== value) valueText.value = shown(value)
  },
)
watch(
  () => props.rule.valueTo,
  (value) => {
    if (parsed(valueToText.value) !== value) valueToText.value = shown(value)
  },
)

function handleValue() {
  emit('update:rule', { ...props.rule, value: parsed(valueText.value) } as Rule)
}

function handleValueTo() {
  emit('update:rule', { ...props.rule, valueTo: parsed(valueToText.value) } as Rule)
}

function pickPreset(preset: NumberPreset) {
  const next = { ...props.rule, operator: preset.operator, value: preset.value } as Rule
  if (preset.valueTo === undefined) delete next.valueTo
  else next.valueTo = preset.valueTo
  emit('update:rule', next)
}

function pickProvider(value: CommunityRatingProvider) {
  if (!isCommunityRatingField(props.rule.field)) return
  emit('update:rule', { ...props.rule, provider: value } as Rule)
}

function presetLabel(preset: NumberPreset) {
  return props.rule.field === 'metadataScore' ? t(`book.filter.scorePreset.${preset.key}`) : t(`book.filter.pagePreset.${preset.key}`)
}
</script>

<template>
  <div class="grid gap-2">
    <div v-if="provider" class="flex flex-wrap gap-1.5" role="radiogroup" :aria-label="t('book.filter.provider')" @keydown="handleRadioGroupKeydown">
      <button
        v-for="option in providerOptions"
        :key="option.value"
        type="button"
        role="radio"
        :aria-checked="provider === option.value"
        :aria-pressed="provider === option.value"
        :class="choiceChip"
        @click="pickProvider(option.value)"
      >
        {{ option.label }}
      </button>
    </div>
    <div v-if="presets.length > 0" class="flex flex-wrap gap-1.5" role="group" :aria-label="t('book.filter.quickPicks')">
      <button
        v-for="preset in presets"
        :key="preset.key"
        type="button"
        :aria-pressed="matchesPreset(rule, preset)"
        :class="choiceChip"
        @click="pickPreset(preset)"
      >
        {{ presetLabel(preset) }}
      </button>
    </div>
    <div class="flex items-center gap-2">
      <input
        v-model="valueText"
        type="number"
        :inputmode="isCawpileSlot ? 'numeric' : 'decimal'"
        :min="limits.min"
        :max="limits.max"
        :step="limits.step"
        :placeholder="between ? t('book.filter.min') : t('book.filter.typeValue')"
        :aria-label="between ? t('book.filter.minimumLabel', { field: label }) : t('book.filter.valueLabel', { field: label })"
        :aria-invalid="valueInvalid || undefined"
        :aria-describedby="rangeHint ? rangeHintId : undefined"
        :class="fieldInput"
        class="w-full aria-invalid:border-destructive"
        @input="handleValue"
      />
      <template v-if="between">
        <span :class="unitText">{{ t('book.filter.to') }}</span>
        <input
          v-model="valueToText"
          type="number"
          :inputmode="isCawpileSlot ? 'numeric' : 'decimal'"
          :min="limits.min"
          :max="limits.max"
          :step="limits.step"
          :placeholder="t('book.filter.max')"
          :aria-label="t('book.filter.maximumLabel', { field: label })"
          :aria-invalid="valueToInvalid || undefined"
          :aria-describedby="rangeHint ? rangeHintId : undefined"
          :class="fieldInput"
          class="w-full aria-invalid:border-destructive"
          @input="handleValueTo"
        />
      </template>
      <span v-if="isFileSize" :class="unitText">{{ t('book.filter.unit.megabytes') }}</span>
    </div>
    <p
      v-if="rangeHint"
      :id="rangeHintId"
      class="px-0.5 text-xs"
      :class="valueInvalid || valueToInvalid ? 'text-destructive' : 'text-muted-foreground'"
    >
      {{ rangeHint }}
    </p>
  </div>
</template>
