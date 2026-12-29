import { computed, reactive, ref } from 'vue'
import { fromWallTime, toWallTime } from '@/lib/zoned-time'
import type { NewReadingSession, ReadingSessionPatch } from '../api/reading-sessions.api'

export const SESSION_MINUTES_MAX = 24 * 60
const DEFAULT_MINUTES = 30
const DEFAULT_TIME = '20:00'

/** What the form starts from when a session is changed. */
export interface EditableSession {
  startedAt: string
  endedAt: string
  durationSeconds: number
  endProgress: number | null
}

export type SessionFormError = 'date' | 'future' | 'duration' | 'progress' | 'page'
/** A cleared number field reads as an empty string. */
type NumberField = number | ''

function round(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/**
 * The fields of a reading session, for adding one and for changing one. Dates and times are typed in
 * the zone the page shows them in. A field that was not touched keeps the exact recorded value, which
 * is finer than what the form shows: seconds of a start, or tenths of a percent.
 */
export function useSessionForm() {
  const fields = reactive({
    date: '',
    time: '',
    hours: 0 as NumberField,
    minutes: 0 as NumberField,
    unit: 'percent' as 'percent' | 'page',
    percent: '' as NumberField,
    page: '' as NumberField,
    pages: '' as NumberField,
  })
  const timeZone = ref('UTC')
  const original = ref<EditableSession | null>(null)
  const shown = ref({ date: '', time: '', minutes: 0 })
  /** What the progress fields show an exact value as. While they still do, that value stands. */
  const shownProgress = ref({ value: null as number | null, percent: '' as NumberField, page: '' as NumberField, pages: '' as NumberField })

  function load(options: { session: EditableSession | null; timeZone: string; pageCount: number | null; day?: string | null }) {
    const { session, pageCount, day } = options
    timeZone.value = options.timeZone
    original.value = session
    const now = toWallTime(new Date(), options.timeZone)
    const start = session ? toWallTime(new Date(session.startedAt), options.timeZone) : defaultStart(day ?? now.date, now.date)
    const minutes = session ? Math.round(session.durationSeconds / 60) : DEFAULT_MINUTES
    shown.value = { ...start, minutes }
    Object.assign(fields, {
      ...start,
      hours: Math.floor(minutes / 60),
      minutes: minutes % 60,
      unit: 'percent',
    })
    showProgress(session?.endProgress ?? null, pageCount ?? '')
  }

  function showProgress(value: number | null, pages: NumberField) {
    const next = {
      percent: value === null ? '' : round(value, 1),
      page: value === null || Number(pages) < 1 ? '' : Math.round((value / 100) * Number(pages)),
      pages,
    } as const
    Object.assign(fields, next)
    shownProgress.value = { value, ...next }
  }

  /** Half an hour ago today, so the session is over by now; an evening on any other day. */
  function defaultStart(day: string, today: string) {
    if (day !== today) return { date: day, time: DEFAULT_TIME }
    const start = toWallTime(new Date(Date.now() - DEFAULT_MINUTES * 60_000), timeZone.value)
    if (start.date !== today) return { date: today, time: '00:00' }
    const [hour, minute] = start.time.split(':')
    return { date: today, time: `${hour}:${String(Number(minute) - (Number(minute) % 5)).padStart(2, '0')}` }
  }

  const totalMinutes = computed(() => Number(fields.hours || 0) * 60 + Number(fields.minutes || 0))
  const startMoved = computed(() => !original.value || fields.date !== shown.value.date || fields.time !== shown.value.time)
  const lengthChanged = computed(() => !original.value || totalMinutes.value !== shown.value.minutes)

  const startedAt = computed(() => {
    if (original.value && !startMoved.value) return new Date(original.value.startedAt)
    return fields.date && fields.time ? fromWallTime({ date: fields.date, time: fields.time }, timeZone.value) : null
  })
  const endedAt = computed(() => {
    if (!startedAt.value) return null
    const session = original.value
    if (!session || lengthChanged.value) return new Date(startedAt.value.getTime() + totalMinutes.value * 60_000)
    return new Date(startedAt.value.getTime() + new Date(session.endedAt).getTime() - new Date(session.startedAt).getTime())
  })
  const endsLater = computed(() => (endedAt.value ? toWallTime(endedAt.value, timeZone.value).date !== fields.date : false))

  const endProgress = computed<number | null>(() => {
    const shown = shownProgress.value
    if (fields.unit === 'percent') {
      if (fields.percent === shown.percent) return shown.value
      return fields.percent === '' ? null : Number(fields.percent)
    }
    // An empty page says nothing where none could be shown: the place is only known in percent.
    if (fields.page === shown.page && (fields.page === '' || fields.pages === shown.pages)) return shown.value
    if (fields.page === '') return null
    return Number(fields.pages) >= 1 ? round((Number(fields.page) / Number(fields.pages)) * 100, 2) : Number.NaN
  })
  const progressChanged = computed(() => endProgress.value !== (original.value?.endProgress ?? null))

  const error = computed<SessionFormError | null>(() => {
    if (!startedAt.value) return 'date'
    if (startMoved.value && startedAt.value.getTime() > Date.now()) return 'future'
    const minutes = totalMinutes.value
    if (lengthChanged.value && (!Number.isInteger(minutes) || minutes < 1 || minutes > SESSION_MINUTES_MAX)) return 'duration'
    const percent = endProgress.value
    if (!progressChanged.value || percent === null || (percent >= 0 && percent <= 100)) return null
    return fields.unit === 'page' ? 'page' : 'progress'
  })

  /** The place entered, or the one shown before when what is entered is none. */
  function validPlace(): number | null {
    return Number.isNaN(endProgress.value) ? shownProgress.value.value : endProgress.value
  }

  /** Shows the same place in the other unit, where the page count is known. */
  function setUnit(unit: 'percent' | 'page') {
    if (unit === fields.unit) return
    const place = validPlace()
    fields.unit = unit
    showProgress(place, fields.pages)
  }

  /** The page count of the book chosen for a new session. A page already typed stays as typed. */
  function setPageCount(pageCount: number | null) {
    const pages = pageCount ?? ''
    if (fields.unit === 'page' && fields.page !== shownProgress.value.page) fields.pages = pages
    else showProgress(validPlace(), pages)
  }

  /** What to send for a changed session; empty when nothing was. */
  function patch(): ReadingSessionPatch {
    const changes: ReadingSessionPatch = {}
    if (startMoved.value) changes.startedAt = startedAt.value!.toISOString()
    if (lengthChanged.value) changes.durationSeconds = totalMinutes.value * 60
    if (progressChanged.value) changes.endProgress = endProgress.value
    return changes
  }

  function draft(): NewReadingSession {
    return {
      startedAt: startedAt.value!.toISOString(),
      durationMinutes: totalMinutes.value,
      ...(endProgress.value === null ? {} : { endProgress: endProgress.value }),
    }
  }

  return { fields, startedAt, endedAt, endsLater, error, load, setUnit, setPageCount, patch, draft }
}
