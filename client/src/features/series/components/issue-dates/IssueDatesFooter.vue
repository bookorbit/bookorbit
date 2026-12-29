<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import { formatDate, formatNumber } from '@/i18n/formatters'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { DIALOG_BUTTON, DIALOG_MAIN_BUTTON } from './styles'

const props = defineProps<{ model: IssueDatesModel }>()
const emit = defineEmits<{ cancel: []; save: []; stop: []; showUnreadable: []; reload: [] }>()
const { t } = useI18n()
const { changes, canSave, isDirty, undatedCount, allCount, ready, failed, work, failure } = props.model

const EXAMPLE_DAY = Date.UTC(1930, 11, 4)

const saving = computed(() => (work.value?.kind === 'saving' ? work.value : null))
const progress = computed(() => (saving.value ? { width: `${Math.round((saving.value.done / Math.max(1, saving.value.total)) * 100)}%` } : {}))
const unreadable = computed(() => changes.value.unreadable.length)

const readyText = computed(() => {
  const { dated, others, isMinimum } = changes.value
  if (isMinimum) return t('magazines.dates.foot.readyMinimum', { count: dated })
  if (dated > 0 && others > 0) return t('magazines.dates.foot.readyBoth', { dates: dated, others })
  if (dated > 0) return t('magazines.dates.foot.ready', { count: dated })
  if (others > 0) return t('magazines.dates.foot.readyOthers', { count: others })
  return isDirty.value ? t('magazines.dates.foot.readyAnswer') : null
})
const restText = computed(() => {
  if (!ready.value || allCount.value === 0) return ''
  if (!readyText.value) {
    return undatedCount.value > 0 ? t('magazines.dates.foot.waiting', { count: undatedCount.value }) : t('magazines.dates.foot.complete')
  }
  if (changes.value.isMinimum) return ''
  return changes.value.undated > 0 ? t('magazines.dates.foot.left', { count: changes.value.undated }) : t('magazines.dates.foot.complete')
})
const hintText = computed(() =>
  t('magazines.dates.foot.unreadableHint', {
    month: formatDate(EXAMPLE_DAY, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    day: formatDate(EXAMPLE_DAY, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
  }),
)
const failureText = computed(() => {
  if (failure.value) return t(`magazines.dates.failure.${failure.value}`)
  return failed.value && ready.value ? t('magazines.dates.failure.load') : null
})
const saveText = computed(() => {
  const { dated, others, isMinimum } = changes.value
  if (isMinimum || dated + others === 0) return t('common.save')
  return others === 0 ? t('magazines.dates.foot.saveDates', { count: dated }) : t('magazines.dates.foot.saveChanges', { count: dated + others })
})

const handleCancel = () => emit('cancel')
const handleSave = () => emit('save')
const handleStop = () => emit('stop')
const handleShowUnreadable = () => emit('showUnreadable')
const handleReload = () => emit('reload')
</script>

<template>
  <footer class="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-[18px] py-3 text-[12.5px] text-muted-foreground">
    <div class="min-w-0 flex-[1_1_100%] min-[850px]:flex-[1_1_240px]">
      <div v-if="saving && saving.total > 0" class="flex max-w-[420px] flex-col gap-1.5">
        <span role="status" class="tabular-nums">{{
          t('magazines.dates.foot.saving', { done: formatNumber(saving.done), total: formatNumber(saving.total) })
        }}</span>
        <span class="block h-1.5 overflow-hidden rounded-full bg-surface-4" aria-hidden="true">
          <span class="block h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" :style="progress" />
        </span>
      </div>
      <span v-else-if="failureText" role="alert">
        <span class="text-destructive">{{ failureText }}</span>
        <button
          v-if="failure !== 'save'"
          type="button"
          class="ms-2 rounded font-medium text-foreground underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          @click="handleReload"
        >
          {{ failure === 'gone' ? t('magazines.dates.failure.reload') : t('common.retry') }}
        </button>
      </span>
      <span v-else-if="unreadable > 0" role="status">
        <b class="font-medium text-destructive">{{ t('magazines.dates.foot.unreadable', { count: unreadable }) }}</b> {{ hintText }}
        <button
          type="button"
          class="ms-1 rounded font-medium text-foreground underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          @click="handleShowUnreadable"
        >
          {{ t('magazines.dates.foot.show') }}
        </button>
      </span>
      <span v-else role="status">
        <b v-if="readyText" class="font-medium text-foreground">{{ readyText }}</b> {{ restText }}
      </span>
    </div>
    <Button
      v-if="saving && saving.total > saving.done"
      variant="outline"
      :class="[DIALOG_BUTTON, 'h-[42px] flex-1 min-[850px]:h-8 min-[850px]:flex-none']"
      @click="handleStop"
      >{{ t('magazines.dates.foot.stop') }}</Button
    >
    <Button
      v-else
      variant="outline"
      :class="[DIALOG_BUTTON, 'h-[42px] flex-1 min-[850px]:h-8 min-[850px]:flex-none']"
      :disabled="saving !== null"
      @click="handleCancel"
      >{{ t('common.cancel') }}</Button
    >
    <Button :class="[DIALOG_MAIN_BUTTON, 'h-[42px] flex-1 min-[850px]:h-8 min-[850px]:flex-none']" :disabled="!canSave" @click="handleSave">{{
      saveText
    }}</Button>
  </footer>
</template>
