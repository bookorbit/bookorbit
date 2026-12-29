<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { EyeOff, SearchX } from '@lucide/vue'
import { isMetadataScoreFieldScoring, type MetadataScoreField, type MetadataScoreWeights } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ScoreWeightRow from './ScoreWeightRow.vue'
import { fieldShare, rankedScoreFields, scoreFieldLabelKey } from '../lib/score-weights'

const { t } = useI18n()

const props = defineProps<{
  weights: MetadataScoreWeights
  saved: MetadataScoreWeights
  query: string
  disabled?: boolean
}>()

const emit = defineEmits<{
  adjust: [field: MetadataScoreField, delta: number]
  set: [field: MetadataScoreField, value: number]
  reset: [field: MetadataScoreField]
  clearQuery: []
}>()

/**
 * Order and section follow the saved weights, not the draft, so a row never moves while it is being
 * edited: ranking on the draft slid the next row under the cursor mid-click, and pressing + on a
 * not-scored field sent it to the other section. Rows re-sort once a save lands; values, bars and
 * the not-scored marker still show the draft.
 */
const matching = computed(() => {
  const needle = props.query.trim().toLowerCase()
  const ranked = rankedScoreFields(props.saved)
  if (!needle) return ranked
  return ranked.filter((field) => t(scoreFieldLabelKey(field)).toLowerCase().includes(needle))
})

const scoringFields = computed(() => matching.value.filter((field) => isMetadataScoreFieldScoring(props.saved[field])))
const offFields = computed(() => matching.value.filter((field) => !isMetadataScoreFieldScoring(props.saved[field])))

/**
 * One scale for every bar on the page, so bar length is comparable across both halves. Taken over
 * every listed row, since a not-scored field raised in the draft draws a bar of its own.
 */
const maxShare = computed(() => matching.value.reduce((max, field) => Math.max(max, fieldShare(props.weights, field)), 0))

/**
 * Header, both sections and their rows share one grid, so a column is sized once for the widest header
 * or value anywhere on the page (headers run two or three times longer in some languages) and the two
 * halves of the split keep their rows level. Every item is placed explicitly: `--row` in the single
 * column, `--split-row` and `--split-col` once the ledger is wide enough to split.
 */
const SECTION_PLACEMENT = 'col-span-full [grid-row:var(--row)] @min-[69rem]:[grid-row:var(--split-row)]'
const ROW_PLACEMENT = `${SECTION_PLACEMENT} @min-[69rem]:[grid-column:var(--split-col)]`
const FIRST_HALF = '1 / span 4'
const SECOND_HALF = '5 / span 4'

type PlacedRow = { field: MetadataScoreField; style: Record<string, string>; border: string }

/**
 * Column-major halves: reading down the first half and on into the second preserves the ranking.
 * Row-major would put ranks 1 and 2 side by side and destroy the order the list exists for.
 */
function placeRows(fields: MetadataScoreField[], singleStart: number, splitStart: number): PlacedRow[] {
  const perHalf = Math.ceil(fields.length / 2)
  return fields.map((field, index) => {
    const second = index >= perHalf
    return {
      field,
      style: {
        '--row': String(singleStart + index),
        '--split-row': String(splitStart + (second ? index - perHalf : index)),
        '--split-col': second ? SECOND_HALF : FIRST_HALF,
      },
      // The rule above a half's first row is already drawn by the header or the section heading.
      border: index === 0 ? '' : index === perHalf ? 'border-t border-border/60 @min-[69rem]:border-t-0' : 'border-t border-border/60',
    }
  })
}

/**
 * A second half with no rows would size its columns from the header alone and drift out of line with
 * the first, so a search that leaves it empty keeps the single column.
 */
const splits = computed(() => scoringFields.value.length > 1 || offFields.value.length > 1)
const headerHalves = computed(() => (splits.value ? [1, 2] : [1]))

const scoredHalfRows = computed(() => Math.ceil(scoringFields.value.length / 2))
const offHalfRows = computed(() => Math.ceil(offFields.value.length / 2))

// Grid row 1 is the header; the scored rows follow, then the not-scored heading and its rows.
const scoredRows = computed(() => placeRows(scoringFields.value, 2, 2))
const offHeadingRow = computed(() => ({
  '--row': String(2 + scoringFields.value.length),
  '--split-row': String(2 + scoredHalfRows.value),
}))
const offRows = computed(() => placeRows(offFields.value, 3 + scoringFields.value.length, 3 + scoredHalfRows.value))
const offBand = computed(() => ({
  '--row': `${3 + scoringFields.value.length} / span ${offFields.value.length}`,
  '--split-row': `${3 + scoredHalfRows.value} / span ${offHalfRows.value}`,
}))

// Dividers run the full height of each split section, past the empty cell an odd count leaves.
const scoredDivider = computed(() => ({ gridRow: `1 / span ${1 + scoredHalfRows.value}`, gridColumn: SECOND_HALF }))
const offDivider = computed(() => ({ gridRow: `${3 + scoredHalfRows.value} / span ${offHalfRows.value}`, gridColumn: SECOND_HALF }))

const isEmpty = computed(() => matching.value.length === 0)

function onAdjust(field: MetadataScoreField, delta: number) {
  emit('adjust', field, delta)
}

function onSet(field: MetadataScoreField, value: number) {
  emit('set', field, value)
}

function onReset(field: MetadataScoreField) {
  emit('reset', field)
}

function clearQuery() {
  emit('clearQuery')
}
</script>

<template>
  <div class="@container">
    <div v-if="isEmpty" class="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <SearchX :size="22" class="text-muted-foreground" aria-hidden="true" />
      <p class="text-sm text-muted-foreground">{{ t('settings.admin.scoreWeights.noMatches') }}</p>
      <Button variant="outline" size="sm" type="button" @click="clearQuery">
        {{ t('settings.admin.scoreWeights.clearSearch') }}
      </Button>
    </div>

    <!-- Stacked rows below @xl; one table column from there; two ranked halves from 69rem. -->
    <div
      v-else
      class="grid grid-cols-1 @xl:grid-cols-[minmax(0,1fr)_auto_minmax(min-content,0.45fr)_auto]"
      :class="{ '@min-[69rem]:grid-cols-[repeat(2,minmax(0,1fr)_auto_minmax(min-content,0.45fr)_auto)]': splits }"
    >
      <div
        v-for="half in headerHalves"
        :key="half"
        class="col-span-full row-start-1 hidden items-center gap-x-3 border-b border-border bg-muted/25 px-6 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground @xl:grid-cols-subgrid @min-[69rem]:[grid-column:var(--split-col)]"
        :class="half === 1 ? '@xl:grid' : '@min-[69rem]:grid'"
        :style="{ '--split-col': half === 1 ? FIRST_HALF : SECOND_HALF }"
        aria-hidden="true"
      >
        <span>{{ t('settings.admin.scoreWeights.table.field') }}</span>
        <span class="text-center">{{ t('settings.admin.scoreWeights.table.weight') }}</span>
        <span>{{ t('settings.admin.scoreWeights.table.share') }}</span>
        <span class="text-right">{{ t('settings.admin.scoreWeights.table.versusDefault') }}</span>
      </div>

      <ScoreWeightRow
        v-for="row in scoredRows"
        :key="row.field"
        :field="row.field"
        :weights="weights"
        :saved-weight="saved[row.field]"
        :max-share="maxShare"
        :disabled="disabled"
        :class="[ROW_PLACEMENT, row.border]"
        :style="row.style"
        @adjust="onAdjust"
        @set="onSet"
        @reset="onReset"
      />
      <div v-if="splits" class="pointer-events-none hidden border-l border-border/60 @min-[69rem]:block" :style="scoredDivider" aria-hidden="true" />

      <template v-if="offFields.length > 0">
        <h3
          class="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-border bg-muted/25 px-4 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-muted-foreground @xl:px-6"
          :class="[SECTION_PLACEMENT, scoringFields.length > 0 ? 'border-y' : 'border-b']"
          :style="offHeadingRow"
        >
          <EyeOff :size="11" class="shrink-0" aria-hidden="true" />
          {{ t('settings.admin.scoreWeights.notScoredHeading', { count: offFields.length }) }}
          <span class="basis-full text-[10px] font-medium normal-case tracking-normal @xl:ml-auto @xl:basis-auto">
            {{ t('settings.admin.scoreWeights.notScoredHint') }}
          </span>
        </h3>
        <!-- One tint for the whole section, so it also covers the cell an odd count leaves empty. -->
        <div class="bg-muted/20" :class="SECTION_PLACEMENT" :style="offBand" aria-hidden="true" />
        <ScoreWeightRow
          v-for="row in offRows"
          :key="row.field"
          :field="row.field"
          :weights="weights"
          :saved-weight="saved[row.field]"
          :max-share="maxShare"
          :disabled="disabled"
          :class="[ROW_PLACEMENT, row.border]"
          :style="row.style"
          @adjust="onAdjust"
          @set="onSet"
          @reset="onReset"
        />
        <div v-if="splits" class="pointer-events-none hidden border-l border-border/60 @min-[69rem]:block" :style="offDivider" aria-hidden="true" />
      </template>
    </div>
  </div>
</template>
