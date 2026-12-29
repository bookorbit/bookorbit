<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown } from '@lucide/vue'
import type { Locale } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { ISSUE_INTERVALS, issueDateAfter, type IssueInterval, usualInterval } from '../../lib/issue-date-fill'
import { readTypedIssueDate } from '../../lib/issue-date-input'
import { issueDateText, issueSpanText } from '../../lib/issue-label'
import { DIALOG_BUTTON } from './styles'

const props = defineProps<{ model: IssueDatesModel }>()
const { t, locale } = useI18n()
const { selectedCount, selection, picks, work, lastFill } = props.model
const errorId = useId()

const startText = ref('')
const interval = ref<IssueInterval>('month')
const startFocused = ref(false)
/** Once someone sets the start or the interval, another selected row does not change them. */
const isOwn = ref(false)

const start = computed(() => readTypedIssueDate(startText.value, locale.value as Locale).date)
const isUnreadable = computed(() => startText.value.trim() !== '' && start.value === null && !startFocused.value)
const last = computed(() => start.value && issueDateAfter(start.value, interval.value, Math.max(0, selectedCount.value - 1)))
const range = computed(() => {
  const first = start.value && issueDateAfter(start.value, interval.value, 0)
  return first && last.value ? issueSpanText(t, first, last.value) : null
})
const problem = computed(() => {
  if (isUnreadable.value) return t('magazines.dates.errors.dateShort')
  return start.value && !last.value ? t('magazines.dates.fill.tooFar') : null
})
const loading = computed(() => (work.value?.kind === 'loading' ? work.value : null))
const fillLabel = computed(() => {
  if (loading.value) {
    return t('magazines.dates.fill.loading', { done: formatNumber(loading.value.done), total: formatNumber(loading.value.total) })
  }
  return range.value ? t('magazines.dates.fill.fill', { range: range.value }) : t('magazines.dates.fill.fillDates')
})

/** The first issue's own date, or one interval after the last date listed above it. */
function suggest() {
  const { own, before } = props.model.aroundSelection()
  const near = before.at(-1) ?? null
  interval.value = usualInterval(before, own ?? near)
  const from = near && { date: near.endDate ?? near.date, precision: near.precision, endDate: null }
  const next = own ?? (from && issueDateAfter(from, interval.value, 1))
  startText.value = next ? (issueDateText(next) ?? '') : ''
}

watch(
  [selection, picks],
  () => {
    if (selectedCount.value === 0) isOwn.value = false
    else if (!isOwn.value) suggest()
  },
  { immediate: true },
)

function changed() {
  isOwn.value = true
  props.model.forgetFill()
}

function handleStartInput(event: Event) {
  startText.value = (event.target as HTMLInputElement).value
  changed()
}

function handleStartFocus() {
  startFocused.value = true
}

function handleStartBlur() {
  startFocused.value = false
  if (start.value) startText.value = issueDateText(start.value) ?? startText.value
}

function handleInterval(event: Event) {
  interval.value = (event.target as HTMLSelectElement).value as IssueInterval
  changed()
}

function handleFill() {
  if (start.value && last.value) void props.model.fillDates(start.value, interval.value)
}

function handleUndo() {
  props.model.undoFill()
}
</script>

<template>
  <div
    class="flex w-full flex-wrap items-center gap-x-1.5 gap-y-2 text-[12.5px] whitespace-nowrap min-[850px]:ms-auto min-[850px]:w-auto min-[850px]:justify-end min-[850px]:gap-2"
    role="group"
    :aria-label="t('magazines.dates.fill.label')"
  >
    <b class="font-semibold tabular-nums" role="status">{{ t('magazines.dates.fill.selected', { count: selectedCount }) }}</b>
    <span class="text-muted-foreground" aria-hidden="true">{{ t('magazines.dates.fill.from') }}</span>
    <!-- The hidden copy of the text gives the box its width. -->
    <span
      class="relative inline-flex h-[30px] items-center rounded-[7px] border bg-background px-[9px] font-medium"
      :class="problem ? 'border-[var(--pill-source-red)]' : 'border-input'"
    >
      <span class="invisible min-w-[60px] whitespace-pre" aria-hidden="true">{{ startText || t('magazines.dates.fill.start') }}</span>
      <input
        :value="startText"
        type="text"
        autocomplete="off"
        spellcheck="false"
        enterkeyhint="done"
        :placeholder="t('magazines.dates.fill.start')"
        :aria-label="t('magazines.dates.fill.startLabel')"
        :aria-invalid="problem ? true : undefined"
        :aria-describedby="problem ? errorId : undefined"
        :title="problem ?? undefined"
        class="absolute inset-0 w-full rounded-[6px] bg-transparent px-[9px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        @input="handleStartInput"
        @focus="handleStartFocus"
        @blur="handleStartBlur"
        @keydown.enter="handleFill"
      />
    </span>
    <span class="text-muted-foreground" aria-hidden="true">{{ t('magazines.dates.fill.every') }}</span>
    <span
      class="relative inline-flex h-[30px] items-center gap-2 rounded-[7px] border border-input bg-background px-[9px] font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
    >
      <span aria-hidden="true">{{ t(`magazines.dates.fill.interval.${interval}`) }}</span>
      <ChevronDown :size="13" class="text-muted-foreground" aria-hidden="true" />
      <select
        :value="interval"
        :aria-label="t('magazines.dates.fill.intervalLabel')"
        class="absolute inset-0 w-full cursor-pointer appearance-none bg-background text-foreground opacity-0"
        @change="handleInterval"
      >
        <option v-for="value in ISSUE_INTERVALS" :key="value" :value="value">{{ t(`magazines.dates.fill.interval.${value}`) }}</option>
      </select>
    </span>
    <Button v-if="lastFill" variant="outline" :class="[DIALOG_BUTTON, 'h-[30px] w-full min-[850px]:w-auto']" @click="handleUndo">{{
      t('common.undo')
    }}</Button>
    <Button
      v-else
      variant="outline"
      :class="[DIALOG_BUTTON, 'h-[30px] w-full min-[850px]:w-auto']"
      :disabled="!range || work !== null"
      @click="handleFill"
      >{{ fillLabel }}</Button
    >
    <span v-if="problem" :id="errorId" class="sr-only" role="alert">{{ problem }}</span>
  </div>
</template>
