<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatDate, formatNumber } from '@/i18n/formatters'
import { toWallTime } from '@/lib/zoned-time'
import SessionBookLine from './SessionBookLine.vue'
import SessionBookPicker from './SessionBookPicker.vue'
import SessionDialogFrame from './SessionDialogFrame.vue'
import { SESSION_MINUTES_MAX, useSessionForm, type EditableSession } from '../../composables/useSessionForm'
import type { NewReadingSession, ReadingSessionPatch } from '../../api/reading-sessions.api'
import type { SessionBook } from '../../lib/session-book'
import { SESSION_FIELD, SESSION_INPUT, SESSION_NOTE } from './session-form-styles'

/** Adds a reading session, or changes one when `session` is given. */
const props = withDefaults(
  defineProps<{
    session?: EditableSession | null
    /** The book it belongs to, when that is already known. */
    book?: SessionBook | null
    /** Names the book on top. Pages of one book leave it out. */
    showBook?: boolean
    /** Offered before anything is typed when the reader still has to choose the book. */
    recentBooks?: SessionBook[]
    /** The day a new session starts out on. */
    day?: string | null
    timeZone: string
    /** The device a changed session came from, by name; null for one entered here. */
    device?: string | null
    /** Listening has no pages. */
    listening?: boolean
    busy: boolean
    error?: string | null
  }>(),
  { session: null, book: null, showBook: false, recentBooks: () => [], day: null, device: null, listening: false, error: null },
)
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ save: [patch: ReadingSessionPatch]; add: [bookId: number, session: NewReadingSession] }>()

const { t } = useI18n()
const form = useSessionForm()
const { fields, endedAt, endsLater } = form
const id = useId()

const chosen = ref<SessionBook | null>(null)
const format = ref('')
const refused = ref(false)

const today = computed(() => (open.value ? toWallTime(new Date(), props.timeZone).date : ''))
const formats = computed(() => (props.session ? [] : (chosen.value?.formats ?? [])))
const ends = computed(() => {
  if (!endedAt.value) return ''
  const day = endsLater.value ? ({ month: 'short', day: 'numeric' } as const) : {}
  return formatDate(endedAt.value, { timeZone: props.timeZone, ...day, hour: 'numeric', minute: '2-digit' })
})
const hint = computed(() => {
  if (fields.unit === 'page') return t('readingSession.form.pageNote')
  return props.device ? t('readingSession.form.deviceNote', { device: props.device }) : t('readingSession.form.progressNote')
})
const message = computed(() => {
  if (!refused.value || !form.error.value) return props.error
  if (form.error.value === 'duration') return t('readingSession.errors.duration', { hours: formatNumber(SESSION_MINUTES_MAX / 60) })
  return t(`readingSession.errors.${form.error.value}`)
})

watch(
  open,
  (isOpen) => {
    if (!isOpen) return
    chosen.value = props.book
    format.value = ''
    refused.value = false
    form.load({ session: props.session, timeZone: props.timeZone, pageCount: props.book?.pageCount ?? null, day: props.day })
  },
  { immediate: true },
)
watch(chosen, (book) => {
  format.value = ''
  if (!props.session) form.setPageCount(book?.pageCount ?? null)
})

function handleUnit(unit: 'percent' | 'page') {
  form.setUnit(unit)
}

function handleSubmit() {
  refused.value = true
  if (form.error.value) return
  if (!props.session) {
    if (chosen.value) emit('add', chosen.value.id, { ...form.draft(), ...(format.value ? { format: format.value } : {}) })
    return
  }
  const changes = form.patch()
  if (Object.keys(changes).length === 0) open.value = false
  else emit('save', changes)
}
</script>

<template>
  <SessionDialogFrame
    v-model:open="open"
    :title="session ? t('readingSession.form.editTitle') : t('readingSession.form.addTitle')"
    :submit-label="session ? t('common.save') : t('readingSession.form.add')"
    :submit-disabled="!chosen && !session"
    :busy="busy"
    :error="message"
    @submit="handleSubmit"
  >
    <SessionBookPicker v-if="!session && !book" v-model="chosen" :recent="recentBooks" />
    <SessionBookLine v-else-if="showBook && book" :book="book" />

    <div class="grid grid-cols-2 gap-3">
      <label :class="SESSION_FIELD">
        {{ t('readingSession.form.date') }}
        <input v-model="fields.date" type="date" required :max="today" :class="SESSION_INPUT" />
      </label>
      <label :class="SESSION_FIELD">
        {{ t('book.detail.addSession.startedAt') }}
        <input v-model="fields.time" type="time" required :class="SESSION_INPUT" />
      </label>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <fieldset :class="SESSION_FIELD">
        <legend class="mb-[5px]">{{ t('readingSession.form.timeSpent') }}</legend>
        <span class="flex items-center gap-[7px] font-medium text-muted-foreground">
          <input
            v-model.number="fields.hours"
            type="number"
            inputmode="numeric"
            min="0"
            max="24"
            :aria-label="t('readingSession.form.hours')"
            :class="SESSION_INPUT"
          />
          <span aria-hidden="true">{{ t('readingSession.form.hoursShort') }}</span>
          <input
            v-model.number="fields.minutes"
            type="number"
            inputmode="numeric"
            min="0"
            max="59"
            :aria-label="t('readingSession.form.minutes')"
            :class="SESSION_INPUT"
          />
          <span aria-hidden="true">{{ t('readingSession.form.minutesShort') }}</span>
        </span>
      </fieldset>
      <div :class="SESSION_FIELD">
        <span :id="`${id}-ends`">{{ t('readingSession.form.ends') }}</span>
        <output class="flex h-[42px] items-center text-[13px] font-medium tabular-nums md:h-[34px]" :aria-labelledby="`${id}-ends`">{{
          ends
        }}</output>
      </div>
    </div>

    <div :class="SESSION_FIELD">
      <span class="flex min-h-[26px] items-center justify-between gap-3">
        <span :id="`${id}-progress`">{{ t('readingSession.form.progress') }}</span>
        <span
          v-if="!listening"
          class="inline-flex h-[34px] items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5 md:h-[26px]"
          role="group"
          :aria-label="t('readingSession.form.progressAs')"
        >
          <button
            v-for="unit in ['percent', 'page'] as const"
            :key="unit"
            type="button"
            class="h-full rounded-[5px] px-2 text-[11.5px] font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :class="fields.unit === unit ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
            :aria-pressed="fields.unit === unit"
            @click="handleUnit(unit)"
          >
            {{ t(`readingSession.form.${unit}`) }}
          </button>
        </span>
      </span>
      <span v-if="fields.unit === 'percent'" class="flex items-center gap-[7px] font-medium text-muted-foreground">
        <input
          v-model.number="fields.percent"
          type="number"
          inputmode="decimal"
          min="0"
          max="100"
          step="0.1"
          :placeholder="t('book.detail.addSession.optional')"
          :aria-labelledby="`${id}-progress`"
          :aria-describedby="`${id}-hint`"
          :class="[SESSION_INPUT, 'placeholder:text-muted-foreground']"
        />
        <span aria-hidden="true">%</span>
      </span>
      <span v-else class="flex items-center gap-[7px] font-medium text-muted-foreground">
        <input
          v-model.number="fields.page"
          type="number"
          inputmode="numeric"
          min="0"
          :aria-label="t('readingSession.form.page')"
          :aria-describedby="`${id}-hint`"
          :class="SESSION_INPUT"
        />
        <span class="shrink-0" aria-hidden="true">{{ t('readingSession.form.of') }}</span>
        <input
          v-model.number="fields.pages"
          type="number"
          inputmode="numeric"
          min="1"
          :aria-label="t('readingSession.form.pages')"
          :aria-describedby="`${id}-hint`"
          :class="SESSION_INPUT"
        />
      </span>
      <span :id="`${id}-hint`" :class="SESSION_NOTE">{{ hint }}</span>
    </div>

    <label v-if="formats.length >= 2" :class="SESSION_FIELD">
      {{ t('book.detail.addSession.format') }}
      <select v-model="format" :class="SESSION_INPUT">
        <option value="">{{ t('book.detail.addSession.noFormat') }}</option>
        <option v-for="option in formats" :key="option" :value="option">{{ option.toUpperCase() }}</option>
      </select>
    </label>
  </SessionDialogFrame>
</template>
