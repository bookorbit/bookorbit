import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { activateI18nLocale } from '@/i18n'
import TimelineYearPanel from '../components/TimelineYearPanel.vue'
import { button, findButton, month, textOf } from './fixtures'

const DECEMBER = month('2026-12', {
  seconds: 12 * 3600,
  readingSeconds: 9 * 3600,
  listeningSeconds: 3 * 3600,
  daysRead: 6,
  books: 4,
  finished: 2,
  highlights: 1,
  devices: [{ device: 'kobo', seconds: 9 * 3600 }],
  longestDay: { day: '2026-12-06', seconds: 9000 },
})

let panel: VueWrapper | null = null

/** An account that read from March 2025 to 21 December 2026, with the list at 20 December. */
function mountPanel(overrides: Record<string, unknown> = {}) {
  panel = mount(TimelineYearPanel, {
    attachTo: document.body,
    props: {
      seconds: new Map([
        ['2025-03-04', 600],
        ['2026-12-17', 30],
        ['2026-12-18', 0],
        ['2026-12-20', 2700],
      ]),
      months: new Map([['2026-12', DECEMBER]]),
      today: '2026-12-21',
      firstDay: '2025-03-04',
      current: '2026-12-20',
      ...overrides,
    },
  })
  return panel
}

const year = (wrapper: VueWrapper) => wrapper.get('h2').text()
const tabStops = (wrapper: VueWrapper) => wrapper.findAll('[data-calendar-day][tabindex="0"]').map((day) => day.attributes('aria-label'))
const focused = () => document.activeElement?.getAttribute('aria-label')

async function press(key: string) {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('TimelineYearPanel', () => {
  beforeEach(() => activateI18nLocale('en'))

  afterEach(() => {
    panel?.unmount()
    panel = null
  })

  it('says for each day how much was read, or that nothing was', () => {
    const wrapper = mountPanel()
    for (const name of ['December 20: 45m', 'December 17: 30s', 'December 18: no reading time', 'December 19: nothing', 'January 1: nothing']) {
      expect(findButton(wrapper, name)).toBeDefined()
    }
  })

  it('has every day of the year up to today, and none after it', () => {
    const wrapper = mountPanel()
    // 2026 has 365 days, and ten are left after 21 December.
    expect(wrapper.findAll('[data-calendar-day]')).toHaveLength(355)
    expect(findButton(wrapper, 'December 21: nothing')).toBeDefined()
    expect(findButton(wrapper, /^December 22/)).toBeUndefined()
  })

  it('jumps to a day, quiet or not, and to a month', async () => {
    const wrapper = mountPanel()
    await button(wrapper, 'December 20: 45m').trigger('click')
    await button(wrapper, 'December 19: nothing').trigger('click')
    await button(wrapper, 'Nov').trigger('click')
    expect(wrapper.emitted('jump')).toEqual([['2026-12-20'], ['2026-12-19'], ['2026-11']])
  })

  it('pages between the first year and this one', async () => {
    const wrapper = mountPanel()
    const [older, newer] = [button(wrapper, 'Previous year'), button(wrapper, 'Next year')]
    expect(year(wrapper)).toBe('2026')
    expect(newer.attributes('disabled')).toBeDefined()

    await older.trigger('click')
    expect(year(wrapper)).toBe('2025')
    expect(older.attributes('disabled')).toBeDefined()
    expect(findButton(wrapper, 'March 4: 10m')).toBeDefined()

    await newer.trigger('click')
    expect(year(wrapper)).toBe('2026')
  })

  it('marks the day the list is at and follows it, also back from a year paged to by hand', async () => {
    const wrapper = mountPanel()
    const at = () => wrapper.findAll('[aria-current="date"]').map((day) => day.attributes('aria-label'))
    expect(at()).toEqual(['December 20: 45m'])

    await button(wrapper, 'Previous year').trigger('click')
    expect(at()).toEqual([])

    await wrapper.setProps({ current: '2026-12-17' })
    expect(year(wrapper)).toBe('2026')
    expect(at()).toEqual(['December 17: 30s'])

    await wrapper.setProps({ current: '2025-03-04' })
    expect(year(wrapper)).toBe('2025')
    expect(at()).toEqual(['March 4: 10m'])
  })

  it('is one stop for the Tab key, in every year', async () => {
    const wrapper = mountPanel()
    expect(tabStops(wrapper)).toEqual(['December 20: 45m'])
    await button(wrapper, 'Previous year').trigger('click')
    expect(tabStops(wrapper)).toHaveLength(1)
    await wrapper.setProps({ current: '2025-03-04' })
    await button(wrapper, 'Next year').trigger('click')
    expect(tabStops(wrapper)).toHaveLength(1)
  })

  it('walks with the arrow keys into the year before and back, and stops at today', async () => {
    const wrapper = mountPanel({ current: '2026-01-02' })
    wrapper.get<HTMLElement>('[tabindex="0"]').element.focus()
    expect(focused()).toBe('January 2: nothing')

    await press('ArrowLeft')
    await press('ArrowLeft')
    expect(year(wrapper)).toBe('2025')
    expect(focused()).toBe('December 31: nothing')
    expect(tabStops(wrapper)).toEqual(['December 31: nothing'])

    await press('ArrowDown')
    expect(year(wrapper)).toBe('2026')
    expect(focused()).toBe('January 7: nothing')

    await wrapper.setProps({ current: '2026-12-20' })
    wrapper.get<HTMLElement>('[tabindex="0"]').element.focus()
    await press('ArrowRight')
    await press('ArrowRight')
    expect(focused()).toBe('December 21: nothing')
    expect(wrapper.emitted('jump')).toBeUndefined()
  })

  it('sums up the month in view, and leaves the summary out for a month with nothing', async () => {
    const wrapper = mountPanel()
    const facts = Object.fromEntries(wrapper.findAll('dl > div').map((fact) => [textOf(fact.get('dt')), textOf(fact.get('dd'))]))
    expect(facts).toEqual({ Time: '12h', 'Days read': '6', Books: '4', Finished: '2', Highlight: '1', 'Longest, Dec 6': '2h 30m' })
    expect(textOf(wrapper)).toMatch(/Read ?9h/)
    expect(textOf(wrapper)).toMatch(/Listened ?3h/)

    await wrapper.setProps({ current: '2026-11-20' })
    expect(wrapper.find('dl').exists()).toBe(false)
  })
})
