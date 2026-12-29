import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { BookIssue, SeriesIssueGroup, SeriesUndatedGroup } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import MagazineYearRow from './MagazineYearRow.vue'

vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({ coverUrl: (id: number) => `/covers/${id}` }),
}))

const issue = (date: string | null, overrides: Partial<BookIssue> = {}): BookIssue => ({
  date,
  precision: date ? 'month' : null,
  endDate: null,
  number: null,
  numberEnd: null,
  volume: null,
  label: null,
  special: false,
  ...overrides,
})

function year(overrides: Partial<SeriesIssueGroup> = {}): SeriesIssueGroup {
  return {
    year: 1929,
    bookCount: 13,
    readCount: 2,
    specialCount: 1,
    first: issue('1929-01-01'),
    last: issue('1929-12-01'),
    next: { bookId: 36, issue: issue('1929-03-01'), title: 'March', status: 'reading' },
    covers: [1, 2, 3].map((bookId) => ({ bookId, coverVersion: null })),
    runs: [
      { status: 'read', count: 2 },
      { status: 'unread', count: 11 },
    ],
    ...overrides,
  } as SeriesIssueGroup
}

function mountRow(group: SeriesIssueGroup | SeriesUndatedGroup, props: { open?: boolean; canEditDates?: boolean } = {}) {
  return mount(MagazineYearRow, { props: { group, panelId: 'panel', open: false, ...props } })
}

beforeEach(async () => {
  await activateI18nLocale('en')
})

describe('MagazineYearRow', () => {
  it('is a button that says whether it is open, what it opens and what is in it', async () => {
    const wrapper = mountRow(year())
    const button = wrapper.get('h3 button')
    expect(button.text()).toBe('1929')
    expect(button.attributes()).toMatchObject({ 'aria-expanded': 'false', 'aria-controls': 'panel' })
    const described = button.attributes('aria-describedby')!.split(' ')
    const text = described.map((id) => wrapper.get(`#${id}`).text().replace(/\s+/g, ' ')).join('; ')
    expect(text).toContain('13 issues')
    expect(text).toContain('January to December · 1 special')
    expect(text).toContain('2 of 13 read')
    expect(text).toContain('March')
    await button.trigger('click')
    expect(wrapper.emitted('toggle')).toHaveLength(1)
    await wrapper.setProps({ open: true })
    expect(button.attributes('aria-expanded')).toBe('true')
  })

  it('says what comes next for a year in progress, untouched, or done', () => {
    const next = (status: string) => ({ bookId: 1, issue: issue('1929-04-01'), title: null, status }) as unknown as SeriesIssueGroup['next']
    expect(mountRow(year()).get('#panel-next').text()).toContain('Reading')
    expect(
      mountRow(year({ next: next('unread') }))
        .get('#panel-next')
        .text(),
    ).toContain('Next')
    expect(
      mountRow(year({ next: next('unread'), readCount: 0 }))
        .get('#panel-next')
        .text(),
    ).toContain('Start')
    expect(
      mountRow(year({ next: null, readCount: 13 }))
        .get('#panel-next')
        .text(),
    ).toBe('All read')
  })

  it('dates a year of specials alone, and leaves out the months of one whose issues only know their year', () => {
    const quarterly = issue('1929-04-01', { special: true, label: 'Spring Quarterly' })
    expect(
      mountRow(year({ first: quarterly, last: quarterly, specialCount: 1, bookCount: 1 }))
        .get('#panel-about')
        .text(),
    ).toBe('April · 1 special')
    const yearOnly = issue('1929-01-01', { precision: 'year' })
    expect(
      mountRow(year({ first: yearOnly, last: yearOnly, specialCount: 0 }))
        .get('#panel-about')
        .text(),
    ).toBe('')
  })

  it('never groups the digits of a year', () => {
    const wrapper = mountRow(year({ year: 2024, bookCount: 1200, readCount: 1100 }))
    expect(wrapper.get('h3').text()).toBe('2024')
    expect(wrapper.get('#panel-read').text()).toContain('1,100 of 1,200 read')
  })

  it('sorts undated issues into questions and the rest, with the way to the dates window', async () => {
    const undated = { ...year({ year: null, bookCount: 15, next: null }), needAnswerCount: 9 } as unknown as SeriesUndatedGroup
    const wrapper = mountRow(undated, { canEditDates: true })
    expect(wrapper.get('h3').text()).toBe('No date')
    expect(wrapper.get('#panel-about').text()).toContain('9 need one answer')
    expect(wrapper.get('#panel-about').text()).toContain('6 give no date')
    await wrapper.get('#panel-next button').trigger('click')
    expect(wrapper.emitted('edit-dates')).toHaveLength(1)
    expect(wrapper.emitted('toggle')).toBeUndefined()
  })

  it('offers a reader who cannot edit neither the window nor the count of questions', () => {
    const undated = { ...year({ year: null, bookCount: 15 }), needAnswerCount: null } as unknown as SeriesUndatedGroup
    const wrapper = mountRow(undated)
    expect(wrapper.find('#panel-next button').exists()).toBe(false)
    expect(wrapper.get('#panel-about').text()).not.toContain('9')
    expect(wrapper.get('#panel-about').text()).not.toBe('')
  })

  it('drops a cover that does not load, and stands in for none at all', async () => {
    const wrapper = mountRow(year({ covers: [{ bookId: 1, coverVersion: null }] }))
    await wrapper.get('.year-covers img').trigger('error')
    expect(wrapper.find('.year-covers img').exists()).toBe(false)
    expect(wrapper.find('.year-covers__none').exists()).toBe(true)
  })
})
