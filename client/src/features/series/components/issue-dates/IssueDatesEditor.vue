<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { ISSUE_LABEL_MAX_LENGTH, type IssueDateRow } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { useIssueDateRow } from '../../composables/useIssueDateRow'
import IssueDatesCheck from './IssueDatesCheck.vue'
import IssueDatesCover from './IssueDatesCover.vue'
import IssueDatesField from './IssueDatesField.vue'
import { DIALOG_BUTTON, DIALOG_MAIN_BUTTON } from './styles'

/** One issue on a phone, where the table's columns do not fit. The keyboard covers the list, never these fields. */
const props = defineProps<{ row: IssueDateRow; index: number; model: IssueDatesModel }>()
const emit = defineEmits<{ go: [index: number]; done: [] }>()
const { t } = useI18n()
const issue = useIssueDateRow(props.model, () => props.row)
const { fields, tone, dateText, dateError, numberText, numberError, labelText, offeredText, askText } = issue
const { total } = props.model

const root = ref<HTMLElement | null>(null)
const dateLock = computed(() => (props.row.dateLocked ? t('magazines.dates.locked.date') : null))
const numberLock = computed(() => (props.row.numberLocked ? t('magazines.dates.locked.number') : null))
const volume = computed(() =>
  props.row.issue.volume !== null && numberText.value ? t('magazines.dates.table.volume', { volume: props.row.issue.volume }) : null,
)
const dateHint = computed(
  () => dateError.value ?? dateLock.value ?? (offeredText.value ? t('magazines.dates.offer.inName', { date: offeredText.value }) : askText.value),
)

watch(
  () => props.index,
  async () => {
    await nextTick()
    const input = root.value?.querySelector<HTMLInputElement>('[data-column="date"] input')
    input?.focus({ preventScroll: true })
    input?.select()
  },
  { immediate: true },
)

const handleDateFocus = () => issue.focus('date')
const handleDateCancel = () => issue.cancel('date')
const handleNumberFocus = () => issue.focus('number')
const handleNumberCancel = () => issue.cancel('number')
const handleLabelFocus = () => issue.focus('label')
const handleLabelCancel = () => issue.cancel('label')
const handlePrevious = () => emit('go', props.index - 1)
const handleNext = () => emit('go', props.index + 1)

function handleMove(step: number) {
  const next = props.index + step
  if (next >= 0 && next < total.value) emit('go', next)
  else emit('done')
}

function handleDone() {
  emit('done')
}
</script>

<template>
  <div ref="root" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain border-t border-border p-4">
    <div class="flex items-center gap-3">
      <IssueDatesCover :row="row" class="h-[86px] w-[60px] rounded-[4px]" />
      <bdi class="min-w-0 text-[13px] leading-[18px] font-semibold [overflow-wrap:anywhere]">{{ row.fileName }}</bdi>
    </div>
    <div data-column="date">
      <span class="mb-1 block text-xs font-medium" aria-hidden="true">{{ t('magazines.dates.table.date') }}</span>
      <IssueDatesField
        :book-id="row.bookId"
        boxed
        :text="dateText"
        :tone="tone === 'error' || tone === 'new' ? tone : 'plain'"
        :label="t('magazines.dates.table.dateOf', { file: row.fileName })"
        :placeholder="dateLock ? t('magazines.issue.noDate') : t('magazines.dates.table.addDate')"
        :error="dateError"
        :locked="dateLock"
        @focus="handleDateFocus"
        @blur="issue.blur"
        @type="issue.typeDate"
        @cancel="handleDateCancel"
        @move="handleMove"
      />
      <span v-if="dateHint" class="mt-1 block text-xs" :class="dateError ? 'text-destructive' : 'text-muted-foreground'">{{ dateHint }}</span>
      <Button v-if="offeredText" variant="outline" :class="[DIALOG_BUTTON, 'mt-2']" @click="issue.acceptOffer">{{
        t('magazines.dates.offer.useDate', { date: offeredText })
      }}</Button>
    </div>
    <div class="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4">
      <div>
        <span class="mb-1 block text-xs font-medium" aria-hidden="true">{{ t('magazines.dates.table.number') }}</span>
        <IssueDatesField
          :book-id="row.bookId"
          boxed
          :text="numberText"
          :tone="numberError ? 'error' : 'plain'"
          :label="t('magazines.dates.table.numberOf', { file: row.fileName })"
          :prefix="volume"
          :error="numberError"
          :locked="numberLock"
          @focus="handleNumberFocus"
          @blur="issue.blur"
          @type="issue.typeNumber"
          @cancel="handleNumberCancel"
          @move="handleMove"
        />
      </div>
      <div class="flex h-11 items-center gap-2 text-[13px] font-medium">
        <IssueDatesCheck
          special
          :checked="fields.special"
          :disabled="row.dateLocked"
          :label="t('magazines.dates.table.isSpecial', { file: row.fileName })"
          @toggle="issue.toggleSpecial"
        />
        <span aria-hidden="true">{{ t('magazines.dates.table.special') }}</span>
      </div>
      <span v-if="numberError" class="col-span-2 -mt-3 text-xs text-destructive">{{ numberError }}</span>
    </div>
    <div>
      <span class="mb-1 block text-xs font-medium" aria-hidden="true">{{ t('magazines.dates.table.label') }}</span>
      <IssueDatesField
        :book-id="row.bookId"
        boxed
        :text="labelText"
        :label="t('magazines.dates.table.labelOf', { file: row.fileName })"
        :maxlength="ISSUE_LABEL_MAX_LENGTH"
        :locked="dateLock"
        @focus="handleLabelFocus"
        @blur="issue.blur"
        @type="issue.typeLabel"
        @cancel="handleLabelCancel"
        @move="handleMove"
      />
    </div>
    <div class="flex gap-2">
      <Button
        variant="outline"
        :class="[DIALOG_BUTTON, 'size-[42px] px-0']"
        :disabled="index === 0"
        :aria-label="t('common.previous')"
        @click="handlePrevious"
      >
        <ChevronLeft class="size-4 rtl:rotate-180" aria-hidden="true" />
      </Button>
      <Button
        variant="outline"
        :class="[DIALOG_BUTTON, 'size-[42px] px-0']"
        :disabled="index + 1 >= total"
        :aria-label="t('common.next')"
        @click="handleNext"
      >
        <ChevronRight class="size-4 rtl:rotate-180" aria-hidden="true" />
      </Button>
      <Button :class="[DIALOG_MAIN_BUTTON, 'h-[42px] flex-1']" @click="handleDone">{{ t('magazines.dates.editor.done') }}</Button>
    </div>
  </div>
</template>
