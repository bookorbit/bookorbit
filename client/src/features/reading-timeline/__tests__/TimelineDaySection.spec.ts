import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ReadingTimelineDay } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import TimelineDaySection from '../components/TimelineDaySection.vue'
import { book, button, dayOf, findButton, milestone, mountInTimeline, nameOf, sitting, textOf } from './fixtures'

const DAY = '2026-12-19'
const BOOKS = [book(10, 'Dune'), book(11, 'Emma'), book(12, 'Ulysses')]

type Options = Partial<Parameters<typeof mountInTimeline>[1]>

function mountDay(day: Partial<ReadingTimelineDay> | null, { props, ...options }: Options = {}) {
  const page = mountInTimeline(TimelineDaySection, {
    props: { dayKey: DAY, day: day && dayOf(DAY, day), fullDay: null, busy: false, failed: false, lines: 3, flash: false, ...props },
    books: BOOKS,
    ...options,
  })
  return { ...page, text: () => textOf(page.wrapper), titles: () => rowTitles(page.wrapper) }
}

/** The books of the day's rows, which are the lines with a clock time, in the order they stand. */
function rowTitles(wrapper: ReturnType<typeof mountInTimeline>['wrapper']) {
  const names = wrapper.findAll('button').map((line) => nameOf(line.element))
  return names.filter((name) => /\d:\d\d/.test(name)).map((name) => ['Dune', 'Emma', 'Ulysses'].find((title) => name.includes(title)))
}

/** Sittings of the books given, an hour apart from 8:00. */
function sittingsOf(...bookIds: number[]) {
  return bookIds.map((bookId, index) => {
    const hour = String(8 + index).padStart(2, '0')
    return sitting({ key: String(index + 1), bookId, startedAt: `${DAY}T${hour}:00:00.000Z`, endedAt: `${DAY}T${hour}:48:00.000Z` })
  })
}

function brief(key: string, bookId: number, seconds: number, minute: string) {
  const at = `${DAY}T09:${minute}:00.000Z`
  return sitting({ key, bookId, seconds, startedAt: at, endedAt: at })
}

beforeEach(() => {
  activateI18nLocale('en')
  setClockFormat(null)
})

afterEach(() => setClockFormat(null))

describe('TimelineDaySection heading', () => {
  const heading = (day: string, today: string) => {
    const { wrapper } = mountDay({}, { props: { dayKey: day }, today })
    const section = wrapper.get('section')
    return textOf(wrapper.get(`[id="${section.attributes('aria-labelledby')}"]`))
  }

  it('names the day, and calls today and yesterday so', () => {
    expect(heading('2026-12-19', '2026-12-21')).toContain('Saturday, December 19')
    expect(heading('2026-12-20', '2026-12-21')).toContain('Yesterday, December 20')
    expect(heading('2026-12-21', '2026-12-21')).toContain('Today, December 21')
    expect(heading('2026-11-30', '2026-12-01')).toContain('Yesterday, November 30')
  })

  it('gives the total alone, and the split when the day has both reading and listening', () => {
    const readOnly = mountDay({ seconds: 3900, readingSeconds: 3900 }).text()
    expect(readOnly).toContain('1h 5m')
    expect(readOnly).not.toContain('Listened')

    const both = mountDay({ seconds: 5400, readingSeconds: 3900, listeningSeconds: 1500 }).text()
    expect(both).toContain('1h 30m')
    expect(both).toMatch(/Read ?1h 5m/)
    expect(both).toMatch(/Listened ?25m/)
  })

  it('says when a day has something on it but no reading time', () => {
    expect(mountDay({ milestones: [milestone()] }).text()).toContain('No reading time')
    expect(mountDay({ seconds: 45, readingSeconds: 45 }).text()).not.toContain('No reading time')
  })
})

describe('TimelineDaySection loading', () => {
  it('says it is loading until the day is there', () => {
    const { wrapper } = mountDay(null)
    expect(wrapper.get('section').attributes('aria-busy')).toBe('true')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(mountDay({}).wrapper.get('section').attributes('aria-busy')).toBe('false')
  })

  it('offers another try when the day could not be loaded', async () => {
    const { wrapper, line } = mountDay(null, { props: { failed: true } })
    expect(wrapper.get('section').attributes('aria-busy')).toBe('false')
    expect(textOf(wrapper.get('[role="alert"]'))).toContain('This day could not be loaded.')
    await button(wrapper, 'Try again').trigger('click')
    expect(line.emitted('retry')).toHaveLength(1)
  })

  it('keeps showing a day it already has when a later load failed', () => {
    const { wrapper, titles } = mountDay({ sittings: sittingsOf(10) }, { props: { failed: true } })
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(titles()).toEqual(['Dune'])
  })
})

describe('TimelineDaySection sittings', () => {
  it('has a row per sitting in the order given, also when a book comes back', () => {
    expect(mountDay({ sittings: sittingsOf(10, 11, 10) }).titles()).toEqual(['Dune', 'Emma', 'Dune'])
  })

  it('shows the rest of a busy day on request, and folds it again', async () => {
    const sittings = sittingsOf(10, 11)
    const more = { sittings: 4, seconds: 4320, ended: 0, bookIds: [12] }
    const { wrapper, props, titles } = mountDay({ sittings, more })

    const show = () => button(wrapper, /^Show 4 more sittings/)
    expect(textOf(show())).toContain('1h 12m')
    expect(show().attributes('aria-expanded')).toBe('false')
    expect(titles()).toEqual(['Dune', 'Emma'])

    await show().trigger('click')
    props.busy = true
    await wrapper.vm.$nextTick()
    expect(show().attributes('aria-busy')).toBe('true')
    expect(titles()).toEqual(['Dune', 'Emma'])

    props.busy = false
    props.fullDay = dayOf(DAY, { sittings: sittingsOf(10, 11, 12, 12, 12, 12) })
    await wrapper.vm.$nextTick()
    expect(titles()).toEqual(['Dune', 'Emma', 'Ulysses', 'Ulysses', 'Ulysses', 'Ulysses'])

    await button(wrapper, 'Show fewer').trigger('click')
    expect(titles()).toEqual(['Dune', 'Emma'])
    expect(show().attributes('aria-expanded')).toBe('false')
  })

  it('says how many books were finished in the sittings it holds back, if any', () => {
    const show = (ended: number) => {
      const more = { sittings: 4, seconds: 4320, ended, bookIds: [12] }
      return nameOf(button(mountDay({ sittings: sittingsOf(10), more }).wrapper, /^Show 4 more sittings/).element)
    }
    expect(show(2)).toContain('Show 4 more sittings, 2 finished')
    expect(show(0)).not.toContain('finished')
  })
})

describe('TimelineDaySection other lines', () => {
  it('shows reading from a removed book with its time, also as the only thing that day', () => {
    const { text } = mountDay({ seconds: 1500, removedSeconds: 1500 })
    expect(text()).toMatch(/Reading from a removed book ?25m/)
    expect(text()).not.toContain('No reading time')
    expect(mountDay({ seconds: 1500, readingSeconds: 1500 }).text()).not.toContain('removed book')
  })

  it('folds sittings under a minute into one line that opens', async () => {
    const opened = { books: 2, seconds: 70, sittings: [brief('7', 11, 40, '05'), brief('8', 12, 20, '20'), brief('9', 11, 10, '30')] }
    const { wrapper, text } = mountDay({ sittings: sittingsOf(10), brief: opened })
    const line = () => button(wrapper, /^Also opened 2 books briefly/)
    expect(textOf(line())).toContain('1m')
    expect(line().attributes('aria-expanded')).toBe('false')
    expect(text()).not.toContain('Ulysses')

    await line().trigger('click')
    expect(line().attributes('aria-expanded')).toBe('true')
    expect(text()).toMatch(/Emma ?9:05 AM ?40s/)
    expect(text()).toMatch(/Ulysses ?9:20 AM ?20s/)
    expect(text()).toMatch(/Emma ?9:30 AM ?10s/)

    await line().trigger('click')
    expect(text()).not.toContain('Ulysses')
  })

  it('does not say "also" when brief sittings are all there was', () => {
    const { wrapper } = mountDay({ brief: { books: 1, seconds: 40, sittings: [brief('7', 11, 40, '05')] } })
    expect(findButton(wrapper, /^Opened 1 book briefly/)).toBeDefined()
  })

  // The picked mock says "Also opened" under the removed book's row, which is a row like any other.
  it('says "also" when the only other thing is a removed book', () => {
    const { wrapper } = mountDay({ seconds: 1540, removedSeconds: 1500, brief: { books: 1, seconds: 40, sittings: [brief('7', 11, 40, '05')] } })
    expect(findButton(wrapper, /^Also opened 1 book briefly/)).toBeDefined()
  })

  it('leaves the name out of the brief line while one book is shown', () => {
    const once = { books: 1, seconds: 40, sittings: [brief('7', 11, 40, '05')] }
    const again = { books: 1, seconds: 60, sittings: [...once.sittings, brief('8', 11, 20, '20')] }
    expect(findButton(mountDay({ brief: once }, { oneBook: true }).wrapper, /^Opened briefly(?! \d+ times)/)).toBeDefined()
    expect(findButton(mountDay({ brief: again }, { oneBook: true }).wrapper, /^Opened briefly 2 times/)).toBeDefined()
  })

  it('says a book was started in a brief sitting', () => {
    const started = { ...brief('7', 11, 40, '05'), milestones: [milestone({ kind: 'started', bookId: 11 })] }
    const { text } = mountDay({ brief: { books: 1, seconds: 40, sittings: [started] } }, { open: [`${DAY}/brief`] })
    expect(text()).toMatch(/Emma ?Started ?9:05 AM/)
  })

  it('has lines of their own for reads whose book has no row that day', () => {
    const { text } = mountDay({ milestones: [milestone({ bookId: 11 }), milestone({ attemptId: 2, bookId: null, title: 'The Lost Book' })] })
    expect(text()).toContain('Finished Emma')
    expect(text()).toContain('Finished The Lost Book')
  })

  it('names one achievement, and counts several until the line is opened', async () => {
    const award = (key: string, name: string) => ({
      key,
      name,
      description: `How to get ${name}`,
      iconName: 'moon',
      awardedAt: `${DAY}T20:00:00.000Z`,
    })
    const one = mountDay({ achievements: [award('a', 'Night Owl')] })
    expect(one.text()).toContain('Earned Night Owl')
    expect(one.text()).toContain('How to get Night Owl')

    const { wrapper, text } = mountDay({ achievements: [award('a', 'Night Owl'), award('b', 'Marathon')] })
    expect(text()).not.toContain('Night Owl')
    await button(wrapper, 'Earned 2 achievements').trigger('click')
    for (const part of ['Night Owl', 'How to get Night Owl', 'Marathon']) expect(text()).toContain(part)
  })

  it('counts highlights in a book with no row that day, and shows them when opened', async () => {
    const mark = { id: 1, text: 'Fear is the mind-killer.', note: 'Read again', color: '#facc15', createdAt: `${DAY}T20:00:00.000Z` }
    const { wrapper, text } = mountDay({ highlights: [{ bookId: 11, highlightCount: 1, highlights: [mark] }] })
    expect(text()).not.toContain('mind-killer')
    await button(wrapper, '1 highlight in Emma').trigger('click')
    expect(text()).toContain('Fear is the mind-killer.')
    expect(text()).toContain('Read again')
  })

  it('shows a journal entry under its book and unfolds it', async () => {
    const { wrapper } = mountDay({ journal: [{ id: 5, bookId: 11, body: 'Slow start, better by the picnic.', createdAt: `${DAY}T20:00:00.000Z` }] })
    const entry = () => button(wrapper, /^Journal entry ?Emma ?Slow start, better by the picnic\.$/)
    expect(entry().attributes('aria-expanded')).toBe('false')
    await entry().trigger('click')
    expect(entry().attributes('aria-expanded')).toBe('true')
  })
})

describe('TimelineDaySection changes', () => {
  it('add a session on that day, by a button that names it', async () => {
    const { wrapper, edits } = mountDay({ sittings: sittingsOf(10) })
    await button(wrapper, 'Add a session on December 19').trigger('click')
    expect(edits).toEqual([{ kind: 'add', day: DAY }])
  })

  it.each([
    ['today', DAY, true],
    ['a day the account has not reached yet', '2026-12-18', false],
  ])('add on %s only when it has come', (_day, today, offered) => {
    const { wrapper } = mountDay({}, { today })
    expect(findButton(wrapper, /^Add a session/) !== undefined).toBe(offered)
  })

  it('wait until the day is there', () => {
    expect(findButton(mountDay(null).wrapper, /^Add a session/)).toBeUndefined()
    expect(findButton(mountDay(null, { props: { failed: true } }).wrapper, /^Add a session/)).toBeUndefined()
  })

  it('delete one brief sitting, by a button that names its book', async () => {
    const opened = [brief('7', 11, 40, '05'), brief('8', 12, 20, '20')]
    const { wrapper, edits } = mountDay({ brief: { books: 2, seconds: 60, sittings: opened } }, { open: [`${DAY}/brief`] })
    await button(wrapper, 'Delete the brief sitting with Ulysses').trigger('click')
    expect(edits).toEqual([{ kind: 'delete', sitting: opened[1] }])
  })
})
