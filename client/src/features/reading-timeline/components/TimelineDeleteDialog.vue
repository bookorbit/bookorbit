<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReadingTimelineSitting } from '@bookorbit/types'
import SessionBookLine from '@/features/book/components/session/SessionBookLine.vue'
import SessionDialogFrame from '@/features/book/components/session/SessionDialogFrame.vue'
import { SESSION_WARNING } from '@/features/book/components/session/session-form-styles'
import type { SessionBook } from '@/features/book/lib/session-book'
import { localDay } from '@/features/statistics/shared/lib/format'
import { sittingSeconds, sittingStart, sittingTime } from '../lib/sitting-time'
import { dayDate, timeText } from '../lib/timeline-format'

const props = defineProps<{
  sitting: ReadingTimelineSitting
  book: SessionBook | null
  timeZone: string
  busy: boolean
  error: string | null
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ confirm: [] }>()

const { t } = useI18n()

const facts = computed(() => {
  const values = {
    time: timeText(sittingSeconds(props.sitting)),
    span: sittingTime(props.sitting, props.timeZone, t),
    date: dayDate(localDay(sittingStart(props.sitting).toISOString(), props.timeZone), 'short'),
  }
  const count = props.sitting.sessions.length
  return count > 1 ? t('readingTimeline.delete.factsParts', { ...values, count }) : t('readingTimeline.delete.facts', values)
})

function handleSubmit() {
  emit('confirm')
}
</script>

<template>
  <SessionDialogFrame
    v-model:open="open"
    destructive
    :title="t('readingTimeline.delete.title')"
    :submit-label="t('common.delete')"
    :busy="busy"
    :error="error"
    @submit="handleSubmit"
  >
    <SessionBookLine v-if="book" :book="book" />
    <p class="text-[13px] leading-[19px] text-muted-foreground">{{ facts }} {{ t('readingTimeline.delete.effect') }}</p>
    <p v-if="sitting.crossesMidnight" :class="SESSION_WARNING">{{ t('readingTimeline.delete.midnight') }}</p>
  </SessionDialogFrame>
</template>
