import { beforeEach, describe, expect, it } from 'vitest'
import { config, mount, RouterLinkStub } from '@vue/test-utils'
import type { BookCard, BookIssue } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import MagazineIssueCaption from './MagazineIssueCaption.vue'

config.global.stubs = { ...config.global.stubs, RouterLink: RouterLinkStub }

const to = { name: 'book-detail', params: { bookId: 1 } }

function mountCaption(issue: Partial<BookIssue>, props: Record<string, unknown> = {}, book: Partial<BookCard> = {}) {
  return mount(MagazineIssueCaption, {
    props: {
      to,
      book: {
        id: 1,
        title: 'Amazing Stories 57',
        issue: { date: null, precision: null, endDate: null, number: null, numberEnd: null, volume: null, label: null, special: false, ...issue },
        ...book,
      } as BookCard,
      ...props,
    },
    global: { stubs: { Tooltip: { template: '<div><slot /></div>' }, TooltipTrigger: { template: '<div><slot /></div>' }, TooltipContent: true } },
  })
}

beforeEach(async () => {
  await activateI18nLocale('en')
})

describe('MagazineIssueCaption', () => {
  it('names an issue by its date and number', () => {
    const dated = { date: '1930-12-01', precision: 'month', number: '57' } as const
    expect(mountCaption(dated).text()).toMatch(/^December 1930\s*No\. 57$/)
    expect(mountCaption(dated, { inYear: true }).text()).toMatch(/^December\s*No\. 57$/)
  })

  it('marks a special in place of its number', () => {
    const text = mountCaption(
      { date: '1930-10-01', precision: 'month', label: 'Fall Quarterly', special: true, number: '9' },
      { inYear: true },
    ).text()
    expect(text).toMatch(/^Fall Quarterly\s*Special$/)
  })

  it('shows the file name while nothing dates the issue', () => {
    const wrapper = mountCaption({ number: '6' }, {}, { issueFileName: 'Amazing_Stories_v03n04_Experimenter_1928-07_scan.pdf' })
    expect(wrapper.get('a').attributes('aria-label')).toBe('Amazing_Stories_v03n04_Experimenter_1928-07_scan.pdf')
    expect(wrapper.text()).toMatch(/scan\.pdf$/)
  })

  it('goes by the number where no issue has a date', () => {
    expect(mountCaption({ number: '6' }, { byNumber: true }).text()).toBe('No. 6')
    expect(mountCaption({}, { byNumber: true }, { issueFileName: 'scan.pdf' }).text()).toBe('scan.pdf')
  })
})
