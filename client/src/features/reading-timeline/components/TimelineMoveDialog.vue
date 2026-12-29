<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReadingTimelineSitting } from '@bookorbit/types'
import SessionBookLine from '@/features/book/components/session/SessionBookLine.vue'
import SessionDialogFrame from '@/features/book/components/session/SessionDialogFrame.vue'
import { SESSION_FIELD, SESSION_INPUT, SESSION_WARNING } from '@/features/book/components/session/session-form-styles'
import type { SessionBook } from '@/features/book/lib/session-book'
import { fromWallTime, toWallTime } from '@/lib/zoned-time'
import { sittingSeconds, sittingStart, sittingTime } from '../lib/sitting-time'
import { timeText } from '../lib/timeline-format'

const props = defineProps<{ sitting: ReadingTimelineSitting; book: SessionBook | null; timeZone: string; busy: boolean; error: string | null }>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ move: [startedAt: string] }>()

const { t } = useI18n()

const date = ref('')
const time = ref('')
const refused = ref<'date' | 'future' | null>(null)

const start = computed(() => sittingStart(props.sitting))
const shown = computed(() => toWallTime(start.value, props.timeZone))
const today = computed(() => (open.value ? toWallTime(new Date(), props.timeZone).date : ''))
const facts = computed(() => {
  const values = { time: timeText(sittingSeconds(props.sitting)), span: sittingTime(props.sitting, props.timeZone, t) }
  const count = props.sitting.sessions.length
  return count > 1 ? t('readingTimeline.move.factsParts', { ...values, count }) : t('readingTimeline.move.facts', values)
})
const message = computed(() => (refused.value ? t(`readingSession.errors.${refused.value}`) : props.error))

watch(
  open,
  (isOpen) => {
    if (!isOpen) return
    date.value = shown.value.date
    time.value = shown.value.time
    refused.value = null
  },
  { immediate: true },
)

function handleSubmit() {
  if (date.value === shown.value.date && time.value === shown.value.time) {
    open.value = false
    return
  }
  const target = date.value && time.value ? fromWallTime({ date: date.value, time: time.value }, props.timeZone) : null
  // Every part keeps its distance to the first, so the last one decides whether this reaches into the future.
  const lastStart = Math.max(...props.sitting.sessions.map((session) => new Date(session.startedAt).getTime()))
  const future = target !== null && target.getTime() + lastStart - start.value.getTime() > Date.now()
  refused.value = !target ? 'date' : future ? 'future' : null
  if (target && !future) emit('move', target.toISOString())
}
</script>

<template>
  <SessionDialogFrame
    v-model:open="open"
    :title="t('readingTimeline.move.title')"
    :submit-label="t('readingTimeline.move.submit')"
    :busy="busy"
    :error="message"
    @submit="handleSubmit"
  >
    <SessionBookLine v-if="book" :book="book" />
    <p class="text-[13px] leading-[19px] text-muted-foreground">{{ facts }}</p>
    <div class="grid grid-cols-2 gap-3">
      <label :class="SESSION_FIELD">
        {{ t('readingSession.form.date') }}
        <input v-model="date" type="date" required :max="today" :class="SESSION_INPUT" />
      </label>
      <label :class="SESSION_FIELD">
        {{ t('readingTimeline.move.startsAt') }}
        <input v-model="time" type="time" required :class="SESSION_INPUT" />
      </label>
    </div>
    <p v-if="sitting.crossesMidnight" :class="SESSION_WARNING">{{ t('readingTimeline.move.midnight') }}</p>
  </SessionDialogFrame>
</template>
