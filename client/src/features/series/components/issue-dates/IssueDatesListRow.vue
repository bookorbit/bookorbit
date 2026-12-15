<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronRight, LockKeyhole } from '@lucide/vue'
import type { IssueDateRow } from '@bookorbit/types'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { type IssueDateTone, useIssueDateRow } from '../../composables/useIssueDateRow'
import IssueDatesCover from './IssueDatesCover.vue'
import IssueFileName from './IssueFileName.vue'

const props = defineProps<{ row: IssueDateRow; index: number; model: IssueDatesModel; selecting: boolean }>()
const emit = defineEmits<{ open: [index: number] }>()
const { t } = useI18n()
const { tone, dateText, dateError, numberError, offeredText, askText } = useIssueDateRow(props.model, () => props.row)

const DOTS: Record<IssueDateTone, string | null> = {
  stored: null,
  new: 'bg-success',
  ask: 'bg-volume-reading',
  offer: 'bg-volume-reading',
  none: 'bg-[var(--pill-source-red)]',
  error: 'bg-[var(--pill-source-red)]',
}

const selected = computed(() => props.selecting && props.model.isSelected(props.row.bookId))
const problem = computed(() => {
  if (dateError.value) return t('magazines.dates.errors.dateShort')
  return numberError.value ? t('magazines.dates.errors.numberShort') : null
})
const state = computed(() => {
  if (problem.value) return problem.value
  if (offeredText.value) return t('magazines.dates.offer.inName', { date: offeredText.value })
  return dateText.value || askText.value || t('magazines.dates.table.noDateYet')
})
const dot = computed(() => (problem.value ? DOTS.error : DOTS[tone.value]))

function handlePress(event: MouseEvent) {
  if (props.selecting) void props.model.toggle(props.index, props.row, event.shiftKey)
  else emit('open', props.index)
}
</script>

<template>
  <!-- The whole row is the control: a check mark while selecting, a way into the issue otherwise. -->
  <button
    type="button"
    :role="selecting ? 'checkbox' : undefined"
    :aria-checked="selecting ? selected : undefined"
    class="grid h-full w-full grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-x-[11px] px-4 text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    :class="{ 'bg-primary/11': selected, 'bg-[color-mix(in_srgb,var(--pill-source-red)_7%,transparent)]': !selected && (tone === 'none' || problem) }"
    @click="handlePress"
  >
    <IssueDatesCover :row="row" class="h-[43px] w-[30px] rounded-[3px]" />
    <span class="min-w-0">
      <IssueFileName :name="row.fileName" class="text-[13px] leading-[18px] font-semibold" />
      <span class="flex items-center gap-1.5 text-xs leading-[17px] text-muted-foreground">
        <span v-if="dot" class="size-2 shrink-0 rounded-full" :class="dot" aria-hidden="true" />
        <span class="truncate">{{ state }}</span>
        <LockKeyhole v-if="row.dateLocked" :size="12" class="shrink-0" role="img" :aria-label="t('magazines.dates.locked.short')" />
      </span>
    </span>
    <span
      v-if="selecting"
      aria-hidden="true"
      class="grid size-[17px] place-items-center rounded-[5px] border-[1.5px]"
      :class="selected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground'"
    >
      <Check v-if="selected" :size="12" />
    </span>
    <ChevronRight v-else :size="16" class="text-muted-foreground rtl:rotate-180" aria-hidden="true" />
  </button>
</template>
