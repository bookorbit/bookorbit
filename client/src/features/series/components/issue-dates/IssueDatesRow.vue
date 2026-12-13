<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check } from '@lucide/vue'
import { ISSUE_LABEL_MAX_LENGTH, type IssueDateRow } from '@bookorbit/types'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { type IssueDateTone, useIssueDateRow } from '../../composables/useIssueDateRow'
import IssueDatesCheck from './IssueDatesCheck.vue'
import IssueDatesCover from './IssueDatesCover.vue'
import IssueDatesField from './IssueDatesField.vue'
import IssueFileName from './IssueFileName.vue'

export type IssueDatesColumn = 'date' | 'number' | 'label'

const props = defineProps<{ row: IssueDateRow; index: number; model: IssueDatesModel }>()
const emit = defineEmits<{ focusRow: [index: number]; move: [index: number, column: IssueDatesColumn] }>()
const { t } = useI18n()
const issue = useIssueDateRow(props.model, () => props.row)
const { fields, tone, dateText, dateError, numberText, numberError, numberIsNew, labelText, labelIsNew, offeredText, askText } = issue

const FIELD_TONES = { stored: 'plain', new: 'new', ask: 'ask', offer: 'ask', none: 'none', error: 'error' } as const satisfies Record<
  IssueDateTone,
  string
>

const selected = computed(() => props.model.isSelected(props.row.bookId))
const dateLock = computed(() => (props.row.dateLocked ? t('magazines.dates.locked.date') : null))
const numberLock = computed(() => (props.row.numberLocked ? t('magazines.dates.locked.number') : null))
const volume = computed(() =>
  props.row.issue.volume !== null && numberText.value ? t('magazines.dates.table.volume', { volume: props.row.issue.volume }) : null,
)

function handleSelect(event: MouseEvent) {
  void props.model.toggle(props.index, props.row, event.shiftKey)
}

function enter(column: IssueDatesColumn) {
  issue.focus(column)
  emit('focusRow', props.index)
}

function move(step: number, column: IssueDatesColumn) {
  emit('move', props.index + step, column)
}

const handleDateFocus = () => enter('date')
const handleDateCancel = () => issue.cancel('date')
const handleDateMove = (step: number) => move(step, 'date')
const handleNumberFocus = () => enter('number')
const handleNumberCancel = () => issue.cancel('number')
const handleNumberMove = (step: number) => move(step, 'number')
const handleLabelFocus = () => enter('label')
const handleLabelCancel = () => issue.cancel('label')
const handleLabelMove = (step: number) => move(step, 'label')
</script>

<template>
  <div :class="{ 'bg-primary/11': selected, 'bg-[color-mix(in_srgb,var(--pill-source-red)_7%,transparent)]': !selected && tone === 'none' }">
    <div role="cell">
      <IssueDatesCheck :checked="selected" :label="t('magazines.dates.table.select', { file: row.fileName })" @toggle="handleSelect" />
    </div>
    <div role="cell" class="flex min-w-0 items-center gap-[11px] font-semibold">
      <IssueDatesCover :row="row" class="h-[34px] w-6 rounded-[2px]" />
      <IssueFileName :name="row.fileName" />
    </div>
    <div role="cell" data-column="date">
      <IssueDatesField
        :book-id="row.bookId"
        :text="dateText"
        :tone="FIELD_TONES[tone]"
        :label="t('magazines.dates.table.dateOf', { file: row.fileName })"
        :placeholder="offeredText ?? askText ?? (dateLock ? t('magazines.issue.noDate') : t('magazines.dates.table.addDate'))"
        :error="dateError"
        :locked="dateLock"
        @focus="handleDateFocus"
        @blur="issue.blur"
        @type="issue.typeDate"
        @cancel="handleDateCancel"
        @move="handleDateMove"
      >
        <button
          v-if="offeredText"
          type="button"
          class="-me-1 ms-1 grid size-6 shrink-0 place-items-center rounded-md border border-input bg-background hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          :aria-label="t('magazines.dates.offer.useOf', { date: offeredText, file: row.fileName })"
          :title="t('magazines.dates.offer.useDate', { date: offeredText })"
          @click="issue.acceptOffer"
        >
          <Check :size="13" aria-hidden="true" />
        </button>
      </IssueDatesField>
    </div>
    <div role="cell" data-column="number">
      <IssueDatesField
        :book-id="row.bookId"
        :text="numberText"
        :tone="numberError ? 'error' : numberIsNew ? 'new' : 'plain'"
        :label="t('magazines.dates.table.numberOf', { file: row.fileName })"
        :prefix="volume"
        :error="numberError"
        :locked="numberLock"
        @focus="handleNumberFocus"
        @blur="issue.blur"
        @type="issue.typeNumber"
        @cancel="handleNumberCancel"
        @move="handleNumberMove"
      />
    </div>
    <div role="cell" data-column="label">
      <IssueDatesField
        :book-id="row.bookId"
        :text="labelText"
        :tone="labelIsNew ? 'new' : 'plain'"
        :label="t('magazines.dates.table.labelOf', { file: row.fileName })"
        :maxlength="ISSUE_LABEL_MAX_LENGTH"
        :locked="dateLock"
        @focus="handleLabelFocus"
        @blur="issue.blur"
        @type="issue.typeLabel"
        @cancel="handleLabelCancel"
        @move="handleLabelMove"
      />
    </div>
    <div role="cell">
      <IssueDatesCheck
        special
        :checked="fields.special"
        :disabled="row.dateLocked"
        :label="t('magazines.dates.table.isSpecial', { file: row.fileName })"
        @toggle="issue.toggleSpecial"
      />
    </div>
  </div>
</template>
