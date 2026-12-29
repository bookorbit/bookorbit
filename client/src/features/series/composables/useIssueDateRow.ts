import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ISSUE_LABEL_MAX_LENGTH, type IssueDateRow, type Locale, parseIssueNumber } from '@bookorbit/types'
import { formatDate } from '@/i18n/formatters'
import { type IssueDraft, sameNumbers, storedFields, waitsForAnswer } from '../lib/issue-date-edits'
import { readTypedIssueDate, sameIssueDate } from '../lib/issue-date-input'
import { issueDateText, issueNumberValue } from '../lib/issue-label'
import { eitherText } from '../lib/issue-question'
import type { IssueDatesModel } from './useIssueDates'

/** Where an issue's date stands: stored, about to be saved, waiting for an answer, offered by its name, missing, or typed in a way no one can read. */
export type IssueDateTone = 'stored' | 'new' | 'ask' | 'offer' | 'none' | 'error'

type TextField = 'date' | 'number' | 'label'

const EXAMPLE_DAY = Date.UTC(1930, 11, 4)

/** One issue of the dates window: what its fields show and what typing in them does. */
export function useIssueDateRow(model: IssueDatesModel, row: () => IssueDateRow) {
  const { t, locale } = useI18n()
  const focused = ref<TextField | null>(null)
  let before: IssueDraft | undefined

  const draft = computed(() => model.draftOf(row().bookId))
  const fields = computed(() => model.fieldsOf(row()))
  const stored = computed(() => storedFields(row()))

  /** Half a date is no mistake while it is being typed. */
  const dateProblem = computed(() => (focused.value === 'date' ? null : (draft.value?.date?.problem ?? null)))
  const numberProblem = computed(() => (focused.value === 'number' ? null : (draft.value?.number?.problem ?? null)))
  const dateError = computed(() => {
    const { between } = dateProblem.value ?? {}
    if (between) return t('magazines.dates.errors.between', { first: issueDateText(between[0]), second: issueDateText(between[1]) })
    if (!dateProblem.value) return null
    return t('magazines.dates.errors.date', {
      month: formatDate(EXAMPLE_DAY, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      day: formatDate(EXAMPLE_DAY, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
    })
  })
  const numberError = computed(() => (numberProblem.value ? t('magazines.dates.errors.number') : null))

  const tone = computed<IssueDateTone>(() => {
    if (dateProblem.value) return 'error'
    if (fields.value.date) return sameIssueDate(fields.value.date, stored.value.date) ? 'stored' : 'new'
    if (model.offersDate(row())) return 'offer'
    return waitsForAnswer(row()) && draft.value?.date === undefined ? 'ask' : 'none'
  })

  /** A text no one can read stays as it was typed, so it can be put right. */
  const dateText = computed(() => {
    const typed = draft.value?.date
    return typed?.problem ? (typed.text ?? '') : ((fields.value.date && issueDateText(fields.value.date)) ?? '')
  })
  const numberText = computed(() => {
    const typed = draft.value?.number
    return typed?.problem ? (typed.text ?? '') : issueNumberValue(fields.value)
  })
  const labelText = computed(() => draft.value?.label ?? stored.value.label ?? '')
  const offeredText = computed(() => {
    const { suggestion } = row()
    return tone.value === 'offer' && suggestion?.date ? issueDateText(suggestion.date) : null
  })
  const askText = computed(() => {
    const { twoWay } = row()
    return tone.value === 'ask' && twoWay ? eitherText(t, twoWay) : null
  })

  const numberIsNew = computed(() => draft.value?.number !== undefined && !sameNumbers(fields.value, stored.value))
  const labelIsNew = computed(() => draft.value?.label !== undefined)

  function focus(field: TextField) {
    focused.value = field
    before = draft.value
  }

  function blur() {
    focused.value = null
  }

  // A field that another issue took over without being left was entered anew for that one.
  watch(
    () => row().bookId,
    () => {
      before = draft.value
    },
  )

  /** Takes back what was typed since the field was entered. */
  function cancel(field: TextField) {
    model.restore(row(), field, before)
  }

  function typeDate(text: string) {
    const { date, ...rest } = text.trim() === '' ? { date: null } : readTypedIssueDate(text, locale.value as Locale)
    const problem = 'between' in rest ? { between: rest.between } : null
    model.edit(row(), { date: { text, value: date, problem } })
  }

  function typeNumber(text: string) {
    const value = parseIssueNumber(text)
    model.edit(row(), { number: { text, value, problem: value || text.trim() === '' ? null : { between: null } } })
  }

  function typeLabel(text: string) {
    model.edit(row(), { label: text.slice(0, ISSUE_LABEL_MAX_LENGTH) })
  }

  function toggleSpecial() {
    model.edit(row(), { special: !fields.value.special })
  }

  function acceptOffer() {
    model.acceptSuggestion(row())
  }

  return {
    fields,
    tone,
    dateText,
    dateError,
    numberText,
    numberError,
    numberIsNew,
    labelText,
    labelIsNew,
    offeredText,
    askText,
    focus,
    blur,
    cancel,
    typeDate,
    typeNumber,
    typeLabel,
    toggleSpecial,
    acceptOffer,
  }
}
