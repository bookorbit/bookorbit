import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ReadingTimelineSitting } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import TimelineSittingRow from '../components/TimelineSittingRow.vue'
import { book, button, findButton, milestone, mountInTimeline, nameOf, session, sitting, textOf } from './fixtures'

const DAY = '2026-12-20'

function mountRow(overrides: Partial<ReadingTimelineSitting> = {}, options: Partial<Parameters<typeof mountInTimeline>[1]> = {}) {
  const page = mountInTimeline(TimelineSittingRow, { props: { sitting: sitting(overrides), day: DAY, first: true }, ...options })
  /** The control that opens the row: the first button in it. */
  const row = () => page.wrapper.get('li > button')
  return { ...page, row, name: () => nameOf(row().element) }
}

describe('TimelineSittingRow', () => {
  beforeEach(() => {
    activateI18nLocale('en')
    setClockFormat(null)
  })

  afterEach(() => setClockFormat(null))

  it('tells when, what, by whom, how far, on what and for how long', () => {
    const name = mountRow().name()
    for (const part of ['7:42 AM', 'Dune', 'Frank Herbert', '41% to 48%', 'Kobo', 'Read', '48m']) expect(name).toContain(part)
    expect(name).not.toContain('Listened')
  })

  it("shows the start on the account's clock and in its zone", () => {
    expect(mountRow({}, { timezone: 'America/New_York' }).name()).toContain('2:42 AM')
    setClockFormat('24h')
    const name = mountRow().name()
    expect(name).toContain('07:42')
    expect(name).not.toContain('AM')
  })

  it('says a listening sitting was listened to', () => {
    const name = mountRow({ medium: 'listening', devices: ['ios'] }).name()
    expect(name).toContain('Listened')
    expect(name).toContain('iPhone')
  })

  it('says so when no progress is known', () => {
    expect(mountRow({ progressFrom: null, progressTo: null }).name()).toContain('No progress')
  })

  it('names two devices and counts more', () => {
    expect(mountRow({ devices: ['kobo', 'web'] }).name()).toMatch(/Kobo, Web|Kobo Web/)
    expect(mountRow({ devices: ['kobo', 'web', 'ios'] }).name()).toContain('3 devices')
  })

  it('counts highlights only when there are some', () => {
    expect(mountRow({ highlightCount: 1 }).name()).toContain('1 highlight')
    expect(mountRow({ highlightCount: 12 }).name()).toContain('12 highlights')
    expect(mountRow().name()).not.toContain('highlight')
  })

  it('labels a finish with its stars and how long it took', () => {
    const name = mountRow({ milestones: [milestone({ days: 12, rating: 4.5 })] }).name()
    expect(name).toContain('Finished in 12 days')
    expect(name).toMatch(/4\.5 stars/)
  })

  it('labels the start of a reread, and prefers the ending when one sitting has both', () => {
    expect(mountRow({ milestones: [milestone({ kind: 'started', earlierReads: 1 })] }).name()).toContain('Started again')
    const both = mountRow({ milestones: [milestone({ kind: 'started' }), milestone({ attemptId: 2, kind: 'abandoned', days: 3 })] }).name()
    expect(both).toContain('Abandoned after 3 days')
    expect(both).not.toContain('Started')
  })

  it('calls a book without a title untitled', () => {
    expect(mountRow({}, { books: [book(10, null)] }).name()).toContain('Untitled')
  })

  it('opens and closes, and says which part it controls', async () => {
    const { row, wrapper } = mountRow()
    expect(row().attributes('aria-expanded')).toBe('false')
    expect(textOf(wrapper)).not.toContain('7:42 to 8:30 AM')

    await row().trigger('click')
    expect(row().attributes('aria-expanded')).toBe('true')
    const details = wrapper.get(`[id="${row().attributes('aria-controls')}"]`)
    for (const part of ['7:42 to 8:30 AM', 'Novels']) expect(textOf(details)).toContain(part)

    await row().trigger('click')
    expect(row().attributes('aria-expanded')).toBe('false')
    expect(textOf(wrapper)).not.toContain('7:42 to 8:30 AM')
  })

  it("adds up the title's day when it was read more than once", () => {
    const titleDay = { seconds: 57 * 60, listeningSeconds: 9 * 60, sittings: 2, progressFrom: 41, progressTo: 50 }
    const open = [`${DAY}/1`]
    const today = textOf(mountRow({ titleDay }, { open, today: DAY }).wrapper)
    expect(today).toContain('57m with this book today, in 2 sittings')
    expect(today).toContain('41% to 50%')
    expect(textOf(mountRow({ titleDay }, { open }).wrapper)).toContain('57m with this book that day, in 2 sittings')
    expect(textOf(mountRow({}, { open }).wrapper)).not.toContain('with this book')
  })

  it('lists the pieces of a sitting that has several, each cut to the day', () => {
    const pieces = [
      session({
        id: 1,
        startedAt: '2026-12-19T23:50:00.000Z',
        endedAt: '2026-12-20T00:10:00.000Z',
        secondsOnDay: 600,
        progressFrom: 41,
        progressTo: 43,
      }),
      session({
        id: 2,
        startedAt: '2026-12-20T00:15:00.000Z',
        endedAt: '2026-12-20T00:35:00.000Z',
        secondsOnDay: 1200,
        progressFrom: 43,
        progressTo: 48,
      }),
    ]
    const sat = { startedAt: '2026-12-20T00:00:00.000Z', endedAt: '2026-12-20T00:35:00.000Z', crossesMidnight: true, seconds: 1800, sessions: pieces }
    const { wrapper } = mountRow(sat, { open: [`${DAY}/1`] })
    const parts = wrapper.get('ul[aria-label="Parts of this sitting"]').findAll('li').map(textOf)
    expect(parts).toHaveLength(2)
    expect(parts[0]).toContain('12:00 to 12:10 AM')
    expect(parts[0]).toContain('10m')
    expect(parts[1]).toContain('12:15 to 12:35 AM')
    expect(parts[1]).toContain('43% to 48%')
  })

  it('narrows the page to its book on request', async () => {
    const { wrapper, shownOnly } = mountRow({}, { open: [`${DAY}/1`] })
    await button(wrapper, 'Only this book').trigger('click')
    expect(shownOnly).toEqual([10])
  })

  describe('changes', () => {
    const open = [`${DAY}/1`]
    const pieces = [
      session({ id: 7, startedAt: '2026-12-20T07:42:00.000Z', endedAt: '2026-12-20T08:00:00.000Z' }),
      session({ id: 8, startedAt: '2026-12-20T08:05:00.000Z', endedAt: '2026-12-20T08:30:00.000Z' }),
    ]

    it('are offered only once the row is open', () => {
      const { wrapper } = mountRow()
      for (const name of ['Edit', 'Move', 'Delete']) expect(findButton(wrapper, name)).toBeUndefined()
    })

    it('begin with its one session, or with the whole sitting', async () => {
      const { wrapper, props, edits } = mountRow({}, { open })
      for (const name of ['Edit', 'Move', 'Delete']) await button(wrapper, name).trigger('click')
      const whole = props.sitting as ReadingTimelineSitting
      expect(edits).toEqual([
        { kind: 'edit', sitting: whole, session: whole.sessions[0] },
        { kind: 'move', sitting: whole },
        { kind: 'delete', sitting: whole },
      ])
    })

    it('go piece by piece in a sitting that has several, each named by its time', async () => {
      const { wrapper, edits } = mountRow({ sessions: pieces }, { open })
      expect(findButton(wrapper, 'Edit')).toBeUndefined()
      await button(wrapper, 'Edit 8:05 to 8:30 AM').trigger('click')
      await button(wrapper, 'Edit 7:42 to 8:00 AM').trigger('click')
      expect(edits.map((edit) => edit.kind === 'edit' && edit.session.id)).toEqual([8, 7])
    })

    it('move and delete all pieces together', async () => {
      const { wrapper, edits } = mountRow({ sessions: pieces }, { open })
      await button(wrapper, 'Move').trigger('click')
      await button(wrapper, 'Delete').trigger('click')
      expect(edits.map((edit) => [edit.kind, edit.kind !== 'add' && edit.sitting.sessions.map(({ id }) => id)])).toEqual([
        ['move', [7, 8]],
        ['delete', [7, 8]],
      ])
    })
  })
})
