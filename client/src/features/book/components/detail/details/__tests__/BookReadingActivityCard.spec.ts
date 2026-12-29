import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { BookReadingSessionStats } from '@bookorbit/types'
import BookReadingActivityCard from '../BookReadingActivityCard.vue'

const RouterLinkStub = {
  name: 'RouterLink',
  props: { to: { type: [String, Object], required: true } },
  template: '<a :data-to="JSON.stringify(to)"><slot /></a>',
}

function stats(overrides: Partial<BookReadingSessionStats> = {}): BookReadingSessionStats {
  return {
    totalSessions: 14,
    totalSeconds: 22320,
    avgDurationSeconds: 1620,
    firstSessionAt: '2026-10-24T10:00:00.000Z',
    lastSessionAt: '2026-11-10T10:00:00.000Z',
    lastReadAt: '2026-11-10T10:00:00.000Z',
    dailySummary: [
      { day: '2026-11-08', totalMinutes: 30 },
      { day: '2026-11-10', totalMinutes: 2 },
    ],
    paceProgressDelta: 0,
    paceDurationSeconds: 0,
    progressSummary: [],
    latestEndProgress: 64,
    bySource: [
      { bucket: 'ios', totalSeconds: 16740, totalSessions: 10 },
      { bucket: 'bookorbit', totalSeconds: 5580, totalSessions: 4 },
    ],
    longestSessionSeconds: 3900,
    longestSessionAt: '2026-11-05T10:00:00.000Z',
    backtrackCount: 0,
    ...overrides,
  }
}

type Props = InstanceType<typeof BookReadingActivityCard>['$props']

function mountCard(props: Partial<Props> = {}) {
  return mount(BookReadingActivityCard, {
    props: { bookId: 7, stats: stats(), ...props },
    global: { stubs: { RouterLink: RouterLinkStub } },
    attachTo: document.body,
  })
}

describe('BookReadingActivityCard', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-11-20T12:00:00Z'), toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('says a book nobody has opened is not started, with no bar or figures', () => {
    const wrapper = mountCard({ stats: stats({ totalSessions: 0, dailySummary: [], bySource: [] }), status: 'unread' })

    const body = wrapper.get('[data-test="reading-not-started"]')
    expect(body.text()).toContain('Not started')
    expect(body.text()).toContain('Fills in once you start reading, here or in the apps.')
    expect(wrapper.text()).not.toContain('Last read')
    expect(wrapper.find('[data-test="reading-big"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="reading-bar"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="reading-figures"]').exists()).toBe(false)
  })

  it('links to the Reading Log tab of the same book', () => {
    const wrapper = mountCard()

    const link = wrapper.get('[data-test="reading-log-link"]')
    expect(JSON.parse(link.attributes('data-to')!)).toEqual({ name: 'book-detail', params: { bookId: 7 }, query: { tab: 'reading-log' } })
  })

  it('shows a book in progress as a bar with the percentage, the time left at the reader pace and four figures', () => {
    const wrapper = mountCard({ status: 'reading', dates: { startedAt: '2026-10-24', finishedAt: '' } })

    expect(wrapper.get('[data-test="reading-headline"]').text()).toBe('Reading')
    expect(wrapper.get('[data-test="reading-summary-line"]').text()).toBe('Started Oct 24')
    expect(wrapper.get('[data-test="reading-big-value"]').text()).toBe('64%')
    expect(wrapper.get('[data-test="reading-big-caption"]').text()).toBe('about 3h left')
    expect(wrapper.get<HTMLElement>('[data-test="reading-bar"] > div').element.style.width).toBe('64%')
    const figures = wrapper.get('[data-test="reading-figures"]')
    expect(figures.findAll('[data-test="reading-figure-value"]').map((value) => value.text())).toEqual(['6h 12m', '14', '2 days', 'iOS app'])
    expect(figures.findAll('dt').map((term) => term.text())).toEqual(['Time read', 'Sessions', 'Nov 8 – Nov 10', 'Mostly on · 75%'])
  })

  it('leaves the device figure out when no source is known', () => {
    const wrapper = mountCard({ status: 'reading', stats: stats({ bySource: [] }) })

    expect(
      wrapper
        .get('[data-test="reading-figures"]')
        .findAll('dt')
        .map((term) => term.text()),
    ).toEqual(['Time read', 'Sessions', 'Nov 8 – Nov 10'])
  })

  it('prefers the pace the server worked out from the sessions that moved the book forward', () => {
    const wrapper = mountCard({ status: 'reading', stats: stats({ paceProgressDelta: 10, paceDurationSeconds: 600 }) })

    expect(wrapper.get('[data-test="reading-big-caption"]').text()).toBe('about 36 min left')
    expect(wrapper.get('[data-test="reading-summary-line"]').text()).toBe('Start date not set')
  })

  it('falls back to all the time read when a session jumped back, and gives a reread no estimate', () => {
    const jumpy = stats({ paceProgressDelta: 90, paceDurationSeconds: 600, backtrackCount: 2 })
    expect(mountCard({ status: 'reading', stats: jumpy }).get('[data-test="reading-big-caption"]').text()).toBe('about 3h left')

    const reread = mountCard({ status: 'rereading', stats: jumpy })
    expect(reread.get('[data-test="reading-headline"]').text()).toBe('Rereading')
    expect(reread.get('[data-test="reading-big-caption"]').text()).toBe('read')
  })

  it('names a paused or dropped book by its status', () => {
    expect(mountCard({ status: 'on_hold' }).get('[data-test="reading-headline"]').text()).toBe('On Hold')
    expect(mountCard({ status: 'abandoned' }).get('[data-test="reading-headline"]').text()).toBe('Abandoned')
  })

  it('fills the bar for a finished book', () => {
    const wrapper = mountCard({
      status: 'read',
      dates: { startedAt: '2026-09-27', finishedAt: '2026-10-26' },
      stats: stats({ lastSessionAt: '2026-10-26T10:00:00.000Z', latestEndProgress: 100 }),
    })

    expect(wrapper.get('[data-test="reading-headline"]').text()).toBe('Finished Oct 26')
    expect(wrapper.get('[data-test="reading-summary-line"]').text()).toBe('Sep 27 – Oct 26 · read in 29 days')
    expect(wrapper.get('[data-test="reading-big-value"]').text()).toBe('100%')
    expect(wrapper.get('[data-test="reading-big-caption"]').text()).toBe('finished')
    expect(wrapper.get<HTMLElement>('[data-test="reading-bar"] > div').element.style.width).toBe('100%')
  })

  it('shows where a finished book opened again has got to', () => {
    const wrapper = mountCard({
      status: 'read',
      dates: { startedAt: '2026-09-27', finishedAt: '2026-10-26' },
      stats: stats({ latestEndProgress: 59 }),
    })

    expect(wrapper.get('[data-test="reading-headline"]').text()).toBe('Finished Oct 26')
    expect(wrapper.get('[data-test="reading-big-value"]').text()).toBe('59%')
    expect(wrapper.get('[data-test="reading-big-caption"]').text()).toBe('reading again')
    expect(wrapper.get<HTMLElement>('[data-test="reading-bar"] > div').element.style.width).toBe('59%')
  })

  it('shows a finished book marked by hand without sessions as finished, not as not started', () => {
    const wrapper = mountCard({
      status: 'read',
      dates: { startedAt: '', finishedAt: '2025-03-02' },
      stats: stats({ totalSessions: 0, dailySummary: [], bySource: [] }),
    })

    expect(wrapper.get('[data-test="reading-headline"]').text()).toBe('Finished Mar 2, 2025')
    expect(wrapper.get('[data-test="reading-summary-line"]').text()).toBe('Start date not set')
    expect(wrapper.get('[data-test="reading-big-value"]').text()).toBe('100%')
    expect(wrapper.find('[data-test="reading-figures"]').exists()).toBe(false)
  })

  it('edits both reading dates in one popover and reports a save error in place', async () => {
    const saveDates = vi.fn<(dates: { startedAt: string; finishedAt: string }) => Promise<string | null>>()
    saveDates.mockResolvedValueOnce('The finish date is before the start date.').mockResolvedValueOnce(null)
    const wrapper = mountCard({ status: 'reading', dates: { startedAt: '2026-10-24', finishedAt: '' }, maxDate: '2026-11-20', saveDates })

    await wrapper.get('[data-test="reading-dates-edit"]').trigger('click')
    await flushPromises()
    const started = document.body.querySelector<HTMLInputElement>('[data-test="reading-dates-started"]')!
    const finished = document.body.querySelector<HTMLInputElement>('[data-test="reading-dates-finished"]')!
    expect(started.value).toBe('2026-10-24')
    expect(started.max).toBe('2026-11-20')

    finished.value = '2026-10-01'
    finished.dispatchEvent(new Event('input'))
    document.body.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit'))
    await flushPromises()
    expect(saveDates).toHaveBeenLastCalledWith({ startedAt: '2026-10-24', finishedAt: '2026-10-01' })
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('The finish date is before the start date.')

    finished.value = '2026-11-02'
    finished.dispatchEvent(new Event('input'))
    document.body.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit'))
    await flushPromises()
    expect(saveDates).toHaveBeenLastCalledWith({ startedAt: '2026-10-24', finishedAt: '2026-11-02' })
    expect(document.body.querySelector('[data-test="reading-dates-started"]')).toBeNull()
  })

  it('offers no date editing without a way to save', () => {
    const wrapper = mountCard({ status: 'reading' })

    expect(wrapper.find('[data-test="reading-dates-edit"]').exists()).toBe(false)
  })
})
