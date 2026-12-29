import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSessionForm, type EditableSession } from '../useSessionForm'

const NOW = '2026-12-21T14:07:30.000Z'

/** Forty-eight minutes of reading in a session that lasted 52:32.75, pauses included. */
const RECORDED: EditableSession = {
  startedAt: '2026-12-20T07:42:37.250Z',
  endedAt: '2026-12-20T08:35:10.000Z',
  durationSeconds: 2880,
  endProgress: 48.34,
}

type Options = Partial<Parameters<ReturnType<typeof useSessionForm>['load']>[0]>

function open(options: Options = {}) {
  const form = useSessionForm()
  form.load({ session: null, timeZone: 'UTC', pageCount: null, ...options })
  const type = (values: Partial<typeof form.fields>) => Object.assign(form.fields, values)
  const starts = () => form.startedAt.value?.toISOString()
  const ends = () => form.endedAt.value?.toISOString()
  return { ...form, type, starts, ends }
}

const edit = (options: Options = {}, session: Partial<EditableSession> = {}) => open({ session: { ...RECORDED, ...session }, ...options })

beforeEach(() => {
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useSessionForm on a recorded session', () => {
  it('shows the session in minutes and tenths, in the zone of the page', () => {
    expect(edit({ pageCount: 200 }).fields).toMatchObject({
      date: '2026-12-20',
      time: '07:42',
      hours: 0,
      minutes: 48,
      unit: 'percent',
      percent: 48.3,
      page: 97,
      pages: 200,
    })
    expect(edit({ timeZone: 'America/Los_Angeles' }).fields).toMatchObject({ date: '2026-12-19', time: '23:42' })
  })

  it('splits a long session into hours and minutes', () => {
    expect(edit({}, { durationSeconds: 2 * 3600 + 5 * 60 }).fields).toMatchObject({ hours: 2, minutes: 5 })
  })

  it('leaves the fields it has nothing for empty', () => {
    expect(edit({}, { endProgress: null }).fields).toMatchObject({ percent: '', page: '', pages: '' })
    expect(edit({}, { endProgress: 0 }).fields.percent).toBe(0)
  })

  it('has nothing to send, and keeps the recorded seconds, while nothing was touched', () => {
    const form = edit({ pageCount: 200 })
    expect(form.error.value).toBeNull()
    expect(form.patch()).toEqual({})
    expect(form.starts()).toBe(RECORDED.startedAt)
    expect(form.ends()).toBe(RECORDED.endedAt)
  })

  it('sends only a new start, and moves the end along by as much', () => {
    const form = edit()
    form.fields.time = '09:00'
    expect(form.patch()).toEqual({ startedAt: '2026-12-20T09:00:00.000Z' })
    expect(form.ends()).toBe('2026-12-20T09:52:32.750Z')

    form.fields.date = '2026-12-18'
    expect(form.patch()).toEqual({ startedAt: '2026-12-18T09:00:00.000Z' })
  })

  it('sends only a new length, and ends the session that long after its exact start', () => {
    const form = edit()
    form.fields.hours = 1
    form.fields.minutes = 5
    expect(form.patch()).toEqual({ durationSeconds: 3900 })
    expect(form.starts()).toBe(RECORDED.startedAt)
    expect(form.ends()).toBe('2026-12-20T08:47:37.250Z')
  })

  it('sends only a new progress', () => {
    const form = edit()
    form.type({ percent: 60.5 })
    expect(form.patch()).toEqual({ endProgress: 60.5 })
  })

  it('sends everything that changed together', () => {
    const form = edit()
    form.fields.date = '2026-12-19'
    form.fields.minutes = 30
    form.type({ percent: 40 })
    expect(form.patch()).toEqual({ startedAt: '2026-12-19T07:42:00.000Z', durationSeconds: 1800, endProgress: 40 })
  })

  it('sends null for progress that was cleared', () => {
    const form = edit()
    form.type({ percent: '' })
    expect(form.error.value).toBeNull()
    expect(form.patch()).toEqual({ endProgress: null })

    const byPage = edit({ pageCount: 200 })
    byPage.setUnit('page')
    byPage.type({ page: '' })
    expect(byPage.patch()).toEqual({ endProgress: null })
  })

  it('has nothing to send once a start and a length are typed back', () => {
    const form = edit()
    Object.assign(form.fields, { date: '2026-12-19', time: '10:00', hours: 3, minutes: 0 })
    Object.assign(form.fields, { date: '2026-12-20', time: '07:42', hours: 0, minutes: 48 })
    expect(form.patch()).toEqual({})
    expect(form.starts()).toBe(RECORDED.startedAt)
  })

  it('has nothing to send once progress is typed back', () => {
    const form = edit()
    form.type({ percent: 60 })
    form.type({ percent: 48.3 })
    expect(form.patch()).toEqual({})
  })

  it.each([
    ['20 seconds', 20],
    ['more than a day', 30 * 3600],
  ])('lets the rest of a session of %s be changed, which nobody could type', (_length, durationSeconds) => {
    const form = edit({}, { durationSeconds })
    form.fields.date = '2026-12-18'
    expect(form.error.value).toBeNull()
    expect(form.patch()).toEqual({ startedAt: '2026-12-18T07:42:00.000Z' })
  })

  it('does not judge a recorded progress the reader left alone', () => {
    expect(edit({}, { endProgress: 100.4 }).error.value).toBeNull()
  })

  it('keeps the second of two times the clock shows twice, until the start is changed', () => {
    const second = edit({ timeZone: 'America/New_York' }, { startedAt: '2026-11-01T06:30:00.000Z', endedAt: '2026-11-01T07:18:00.000Z' })
    expect(second.fields).toMatchObject({ date: '2026-11-01', time: '01:30' })
    second.fields.minutes = 20
    expect(second.patch()).toEqual({ durationSeconds: 1200 })
    expect(second.ends()).toBe('2026-11-01T06:50:00.000Z')
  })

  it('starts over when the next session is opened', () => {
    const form = edit({ pageCount: 200 })
    form.setUnit('page')
    form.type({ page: 10 })
    form.fields.time = '10:00'
    form.load({ session: { ...RECORDED, endProgress: 12 }, timeZone: 'UTC', pageCount: null })
    expect(form.fields).toMatchObject({ time: '07:42', unit: 'percent', percent: 12, page: '', pages: '' })
    expect(form.patch()).toEqual({})
  })
})

describe('useSessionForm progress', () => {
  it.each([
    [100, 200, 50],
    [1, 3, 33.33],
    [0, 200, 0],
    [200, 200, 100],
  ])('sends page %i of %i as %f percent, and never the page count', (page, pages, percent) => {
    const form = edit()
    form.setUnit('page')
    form.type({ page, pages })
    expect(form.error.value).toBeNull()
    expect(form.patch()).toEqual({ endProgress: percent })
  })

  it('shows the same place in the other unit', () => {
    const form = open({ pageCount: 320 })
    form.type({ percent: 25 })
    form.setUnit('page')
    expect(form.fields.page).toBe(80)

    form.type({ page: 100 })
    form.setUnit('percent')
    expect(form.fields.percent).toBe(31.3)
  })

  it('keeps an empty progress empty in the other unit', () => {
    const form = open({ pageCount: 320 })
    form.setUnit('page')
    expect(form.fields.page).toBe('')
    form.setUnit('percent')
    expect(form.fields.percent).toBe('')
  })

  it('changes nothing by only looking at the other unit', () => {
    const form = edit({ pageCount: 7 })
    form.setUnit('page')
    expect(form.patch()).toEqual({})
    form.setUnit('percent')
    expect(form.patch()).toEqual({})
  })

  it.each([
    ['a percent and then switching to pages', { percent: 60 }, {}, { endProgress: 60 }],
    ['only the number of pages', {}, { pages: 300 }, {}],
  ])('does not take the recorded progress away after typing %s', (_what, before, after, sent) => {
    const form = edit()
    if (Object.keys(before).length > 0) form.type(before)
    form.setUnit('page')
    if (Object.keys(after).length > 0) form.type(after)
    expect(form.error.value).toBeNull()
    expect(form.patch()).toEqual(sent)
  })

  it('does not drop a percent typed for a new session when pages are looked at', () => {
    const form = open()
    form.type({ percent: 60 })
    form.setUnit('page')
    expect(form.error.value).toBeNull()
    expect(form.draft().endProgress).toBe(60)
    form.setUnit('percent')
    expect(form.fields.percent).toBe(60)
  })

  it('shows a typed percent as a page once a book with a page count is chosen, and leaves a typed page alone', () => {
    const form = open()
    form.type({ percent: 25 })
    form.setUnit('page')
    form.setPageCount(320)
    expect(form.fields).toMatchObject({ page: 80, pages: 320 })
    form.type({ page: 100 })
    form.setPageCount(400)
    expect(form.fields).toMatchObject({ page: 100, pages: 400 })
    expect(form.draft().endProgress).toBe(25)
  })

  it('goes back to the last place that was one when a page has no page count and another book is chosen', () => {
    const form = open({ pageCount: 200 })
    form.type({ percent: 40 })
    form.setUnit('page')
    form.type({ pages: '' })
    form.setPageCount(300)
    expect(form.fields).toMatchObject({ page: 120, pages: 300 })
    expect(form.draft().endProgress).toBe(40)
    form.setUnit('percent')
    expect(form.fields.percent).toBe(40)
  })

  it('keeps a wrong value wrong in the other unit', () => {
    const form = edit({ pageCount: 200 })
    form.type({ percent: 150 })
    form.setUnit('page')
    expect(form.error.value).toBe('page')
    form.setUnit('percent')
    expect(form.error.value).toBe('progress')
  })
})

describe('useSessionForm errors', () => {
  it.each(['date', 'time'] as const)('asks for a %s when it is empty', (field) => {
    const form = open()
    form.fields[field] = ''
    expect(form.error.value).toBe('date')
    expect(form.ends()).toBeUndefined()
    expect(form.endsLater.value).toBe(false)
  })

  it('refuses a start later than now, in the zone of the page', () => {
    const form = open()
    form.fields.time = '14:08'
    expect(form.error.value).toBe('future')
    form.fields.time = '14:07'
    expect(form.error.value).toBeNull()

    const east = open({ timeZone: 'Asia/Tokyo' })
    Object.assign(east.fields, { date: '2026-12-21', time: '23:07' })
    expect(east.error.value).toBeNull()
    east.fields.time = '23:08'
    expect(east.error.value).toBe('future')
  })

  it('refuses to move a recorded session past now', () => {
    const form = edit()
    form.fields.date = '2026-12-22'
    expect(form.error.value).toBe('future')
  })

  it.each([
    [0, 0, 'duration'],
    ['', '', 'duration'],
    [0, 0.5, 'duration'],
    [24, 1, 'duration'],
    [0, -5, 'duration'],
    [0, 1, null],
    ['', 90, null],
    [24, 0, null],
  ] as const)('judges a length of %s hours and %s minutes', (hours, minutes, expected) => {
    const added = open({ day: '2026-12-01' })
    Object.assign(added.fields, { hours, minutes })
    expect(added.error.value).toBe(expected)

    const changed = edit()
    Object.assign(changed.fields, { hours, minutes })
    expect(changed.error.value).toBe(expected)
  })

  it.each([
    [-0.1, 'progress'],
    [100.1, 'progress'],
    [0, null],
    [100, null],
    ['', null],
  ] as const)('judges a progress of %s percent', (percent, expected) => {
    const form = open()
    form.type({ percent })
    expect(form.error.value).toBe(expected)
  })

  it.each([
    [201, 200, 'page'],
    [-1, 200, 'page'],
    [10, '', 'page'],
    [0, 0, 'page'],
    [0, 200, null],
    [200, 200, null],
  ] as const)('judges page %s of %s', (page, pages, expected) => {
    const form = open()
    form.setUnit('page')
    form.type({ page, pages })
    expect(form.error.value).toBe(expected)
  })
})

describe('useSessionForm on a new session', () => {
  it.each([
    ['today', NOW, 'UTC', undefined, '2026-12-21', '13:35'],
    ['today, named', NOW, 'UTC', '2026-12-21', '2026-12-21', '13:35'],
    ['today in a zone half an hour off', NOW, 'Asia/Kolkata', undefined, '2026-12-21', '19:05'],
    ['today where it is still yesterday', '2026-12-21T03:10:00Z', 'America/Los_Angeles', undefined, '2026-12-20', '18:40'],
    ['just after midnight', '2026-12-21T00:10:00Z', 'UTC', undefined, '2026-12-21', '00:00'],
    ['half an hour after midnight', '2026-12-21T00:30:00Z', 'UTC', undefined, '2026-12-21', '00:00'],
    ['a little later', '2026-12-21T00:36:00Z', 'UTC', undefined, '2026-12-21', '00:05'],
    ['yesterday', NOW, 'UTC', '2026-12-20', '2026-12-20', '20:00'],
    ['yesterday, just after midnight', '2026-12-21T00:10:00Z', 'UTC', '2026-12-20', '2026-12-20', '20:00'],
    ['long ago', NOW, 'UTC', '2019-02-03', '2019-02-03', '20:00'],
  ])('suggests half an hour for %s', (_when, now, timeZone, day, date, time) => {
    vi.setSystemTime(now)
    const form = open({ timeZone, day })
    expect(form.fields).toMatchObject({ date, time, hours: 0, minutes: 30, percent: '' })
    expect(form.error.value).toBeNull()
  })

  it('is over by now on any time of the day later than half past midnight', () => {
    for (const now of ['2026-12-21T00:30:00Z', '2026-12-21T09:59:59Z', '2026-12-21T14:00:00Z', '2026-12-21T23:59:00Z']) {
      vi.setSystemTime(now)
      expect(open().endedAt.value!.getTime()).toBeLessThanOrEqual(Date.parse(now))
    }
  })

  it('drafts the start, the minutes, and progress only when there is some', () => {
    const form = open({ timeZone: 'America/New_York', day: '2026-12-20' })
    expect(form.draft()).toEqual({ startedAt: '2026-12-21T01:00:00.000Z', durationMinutes: 30 })

    form.fields.hours = 1
    form.type({ percent: 0 })
    expect(form.draft()).toEqual({ startedAt: '2026-12-21T01:00:00.000Z', durationMinutes: 90, endProgress: 0 })

    form.setUnit('page')
    form.type({ page: 50, pages: 400 })
    expect(form.draft()).toMatchObject({ endProgress: 12.5 })
  })

  it('starts after a gap in the clock when the typed time never came', () => {
    const form = open({ timeZone: 'America/New_York', day: '2026-03-08' })
    form.fields.time = '02:30'
    expect(form.draft().startedAt).toBe('2026-03-08T07:30:00.000Z')
    expect(form.ends()).toBe('2026-03-08T08:00:00.000Z')
  })
})

describe('useSessionForm end', () => {
  it('knows when the session ends on a later day', () => {
    const form = open({ timeZone: 'America/New_York', day: '2026-12-20' })
    expect(form.endsLater.value).toBe(false)
    form.fields.time = '23:29'
    expect(form.endsLater.value).toBe(false)
    form.fields.time = '23:45'
    expect(form.endsLater.value).toBe(true)
    expect(form.ends()).toBe('2026-12-21T05:15:00.000Z')
    form.fields.minutes = 14
    expect(form.endsLater.value).toBe(false)
  })

  it('knows it of a recorded session too', () => {
    const late = { startedAt: '2026-12-19T23:50:00.000Z', endedAt: '2026-12-20T00:10:00.000Z', durationSeconds: 1200 }
    expect(edit({}, late).endsLater.value).toBe(true)
    expect(edit({ timeZone: 'Asia/Tokyo' }, late).endsLater.value).toBe(false)
  })
})
