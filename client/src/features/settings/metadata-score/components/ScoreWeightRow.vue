<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { EyeOff, RotateCcw } from '@lucide/vue'
import type { MetadataScoreField, MetadataScoreWeights } from '@bookorbit/types'
import { formatPercent } from '@/i18n/formatters'
import ScoreWeightStepper from './ScoreWeightStepper.vue'
import { fieldShare, scoreFieldLabelKey, scoreFieldRuleKey } from '../lib/score-weights'

const { t } = useI18n()

const props = defineProps<{
  field: MetadataScoreField
  weights: MetadataScoreWeights
  savedWeight: number
  /** Largest share on the page, so every bar is drawn against the same scale. */
  maxShare: number
  disabled?: boolean
}>()

const emit = defineEmits<{
  adjust: [field: MetadataScoreField, delta: number]
  set: [field: MetadataScoreField, value: number]
  reset: [field: MetadataScoreField]
}>()

const weight = computed(() => props.weights[props.field])
const scoring = computed(() => weight.value > 0)
const share = computed(() => fieldShare(props.weights, props.field))
const changed = computed(() => weight.value !== props.savedWeight)
const delta = computed(() => weight.value - props.savedWeight)
const label = computed(() => t(scoreFieldLabelKey(props.field)))
const rule = computed(() => t(scoreFieldRuleKey(props.field)))
const labelId = computed(() => `score-field-${props.field}`)
const barWidth = computed(() => (props.maxShare <= 0 ? 0 : Math.max(2, (share.value / props.maxShare) * 100)))
// Always one decimal: rounding 12.8% to 13% collapses the gap between Title and Description,
// which is the comparison this column exists to make.
const sharePercent = computed(() => formatPercent(share.value / 100, 1))

function onAdjust(value: number) {
  emit('adjust', props.field, value)
}

function onSet(value: number) {
  emit('set', props.field, value)
}

function onReset() {
  emit('reset', props.field)
}
</script>

<template>
  <!-- Below the ledger's table width a row stacks: the name and its rule get the whole first line, and the
       share bar and stepper share the second, so no rule has to squeeze beside a control on a phone.
       From there the row joins the ledger's grid as a subgrid, so every row and the header share one set
       of column widths. -->
  <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-2.5 @xl:grid-cols-subgrid @xl:px-6 @xl:py-1.5">
    <div class="col-span-2 min-w-0 @xl:col-span-1">
      <p :id="labelId" class="break-words text-[13px] font-semibold" :class="scoring ? 'text-foreground' : 'text-muted-foreground'">
        {{ label }}
      </p>
      <p class="mt-0.5 break-words text-xs text-muted-foreground">{{ rule }}</p>
    </div>

    <div class="col-start-2 row-start-2 flex items-center justify-end @xl:row-start-1">
      <ScoreWeightStepper
        :weight="weight"
        :label="label"
        :labelled-by="labelId"
        :changed="changed"
        :disabled="disabled"
        @adjust="onAdjust"
        @change="onSet"
      />
    </div>

    <!-- Share is the number that means something; the raw weight above only has meaning against the total.
         Bar rows and not-scored rows hold the same minimum, so either sizes the column the same way. -->
    <div class="col-start-1 row-start-2 flex min-w-0 items-center gap-2.5 @xl:col-start-3 @xl:row-start-1 @xl:min-w-26">
      <template v-if="scoring">
        <div class="h-1.5 min-w-12 flex-1 overflow-hidden rounded-full bg-foreground/10">
          <div class="h-full rounded-full bg-primary/70" :style="{ width: `${barWidth}%` }" />
        </div>
        <span class="w-11 shrink-0 text-right text-xs font-semibold tabular-nums text-foreground">{{ sharePercent }}</span>
      </template>
      <span
        v-else
        class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold text-muted-foreground"
      >
        <EyeOff :size="10" aria-hidden="true" />
        {{ t('settings.admin.scoreWeights.notScored') }}
      </span>
      <button
        v-if="changed"
        type="button"
        class="ml-auto inline-flex shrink-0 items-center gap-1 rounded-xs px-1 text-xs font-semibold tabular-nums text-primary transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary @xl:hidden"
        :aria-label="t('settings.admin.scoreWeights.revertField', { field: label })"
        @click="onReset"
      >
        <RotateCcw :size="11" aria-hidden="true" />
        {{ delta > 0 ? `+${delta}` : delta }}
      </button>
    </div>

    <!-- Wide enough for the widest revert (+20), so a column never shifts while weights are edited. -->
    <div class="hidden min-w-12 items-center justify-end @xl:flex">
      <button
        v-if="changed"
        type="button"
        class="inline-flex items-center gap-1 whitespace-nowrap rounded-xs px-1 text-xs font-semibold tabular-nums text-primary transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
        :aria-label="t('settings.admin.scoreWeights.revertField', { field: label })"
        @click="onReset"
      >
        <RotateCcw :size="11" aria-hidden="true" />
        {{ delta > 0 ? `+${delta}` : delta }}
      </button>
      <span v-else class="text-xs text-muted-foreground" aria-hidden="true">-</span>
    </div>
  </div>
</template>
