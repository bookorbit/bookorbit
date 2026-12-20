import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IssueDateQuestion, IssueDateRow, IssueDatesPage, IssueNameTwoWay } from '@bookorbit/types'
import { toast } from 'vue-sonner'
import { setI18nLocale } from '@/i18n'
import { ApiError } from '@/lib/api-json'
import * as seriesApi from '../../../api/series'
import IssueDatesDialog from '../IssueDatesDialog.vue'

const media = vi.hoisted(() => ({ stacked: false }))
const leave = vi.hoisted(() => ({ guard: null as null | (() => boolean) }))
vi.mock('@vueuse/core', async (original) => {
  const { computed } = await import('vue')
  return { ...(await original<typeof import('@vueuse/core')>()), useMediaQuery: () => computed(() => media.stacked) }
})
vi.mock('vue-router', async (original) => ({
  ...(await original<typeof import('vue-router')>()),
  onBeforeRouteLeave: (guard: () => boolean) => {
    leave.guard = guard
  },
}))
vi.mock('@tanstack/vue-virtual', async () => {
  const { computed } = await import('vue')
  return {
    defaultRangeExtractor: vi.fn<() => number[]>(() => []),
    useVirtualizer: (options: { value: { count: number } }) =>
      computed(() => ({
        getVirtualItems: () => Array.from({ length: options.value.count }, (_, index) => ({ index, key: index, start: index * 46, size: 46 })),
        getTotalSize: () => options.value.count * 46,
        scrollToIndex: vi.fn<() => void>(),
        measure: vi.fn<() => void>(),
      })),
  }
})
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<() => void>(), info: vi.fn<() => void>() } }))
vi.mock('../../../api/series')
const api = vi.mocked(seriesApi)

const PLAIN = { number: null, numberEnd: null, volume: null, label: null, special: false }
const twoWay = (month: number): IssueNameTwoWay => ({
  shape: 'NN-YYYY',
  token: `0${month}`,
  applied: null,
  readings: {
    month: { ...PLAIN, date: { date: `1928-0${month}-01`, precision: 'month', endDate: null } },
    issue: { ...PLAIN, number: String(month), date: { date: '1928-01-01', precision: 'year', endDate: null } },
  },
})
const issueRow = (bookId: number, fileName: string, rest: Partial<IssueDateRow> = {}): IssueDateRow => ({
  bookId,
  coverVersion: null,
  hasCover: false,
  fileName,
  issue: { date: null, precision: null, endDate: null, ...PLAIN },
  dateLocked: false,
  numberLocked: false,
  twoWay: null,
  suggestion: null,
  ...rest,
})
const QUESTION: IssueDateQuestion = {
  shape: 'NN-YYYY',
  example: '04-1928',
  asked: '04',
  count: 2,
  options: [
    { answer: 'month', reading: twoWay(4).readings.month! },
    { answer: 'issue', reading: twoWay(4).readings.issue! },
  ],
  answer: null,
}
const UNDATED = [
  issueRow(1, 'Amazing 04-1928.pdf', { twoWay: twoWay(4) }),
  issueRow(2, 'Amazing 05-1928.pdf', { twoWay: twoWay(5) }),
  issueRow(3, 'scan_01.pdf'),
  issueRow(4, 'scan_02.pdf'),
  issueRow(5, 'scan_03.pdf', { dateLocked: true, numberLocked: true }),
]

let wrapper: VueWrapper | null = null
let undated: IssueDateRow[] = []
const page = () => new DOMWrapper(document.body)
const dialog = () => page().get('[role="dialog"]')
const words = (text: string) => text.replace(/\s+/g, ' ').trim()
const button = (name: string) =>
  page()
    .findAll('button, [role="checkbox"]')
    .find((item) => item.attributes('aria-label') === name || words(item.text()) === name)!
const input = (label: string) => page().get<HTMLInputElement>(`input[aria-label="${label}"]`)
const footer = () => words(page().get('footer').text())
const isShown = (text: string) => words(document.body.textContent ?? '').includes(text)

async function type(label: string, text: string) {
  const field = input(label)
  await field.trigger('focus')
  await field.setValue(text)
}
async function typeAndLeave(label: string, text: string) {
  await type(label, text)
  await input(label).trigger('blur')
}
async function press(name: string) {
  await button(name).trigger('click')
  await flushPromises()
}

async function open(rows = UNDATED, questions: IssueDateQuestion[] = [QUESTION]) {
  undated = rows
  api.fetchIssueDates.mockImplementation(async (_, { page: index, size }): Promise<IssueDatesPage> => ({
    items: undated.slice(index * size, (index + 1) * size),
    total: undated.length,
    allCount: 60,
    undatedCount: undated.length,
    page: index,
    size,
    ...(index === 0 ? { questions } : {}),
  }))
  wrapper = mount(IssueDatesDialog, {
    attachTo: document.body,
    props: {
      open: true,
      seriesId: 7,
      seriesName: 'Amazing Stories',
      libraryId: 3,
      'onUpdate:open': (value: boolean) => void wrapper?.setProps({ open: value }),
    },
  })
  await flushPromises()
  return wrapper
}

describe('IssueDatesDialog', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    media.stacked = false
    await setI18nLocale('en')
    api.updateIssueDates.mockImplementation(async (_, { edits = [] }) => ({ updated: edits.length, skippedLocked: 0, undatedCount: 0 }))
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''
  })

  it('shows the magazine, its question and what waits for an answer', async () => {
    await open()
    expect(words(dialog().text())).toContain('Amazing Stories · 60 issues · 5 without a date')
    expect(words(dialog().text())).toContain('2 names end like this: 04-1928 What does the 04 mean?')
    expect(words(dialog().text())).toContain('An issue numberNo. 4 of 1928')
    expect(input('Date of Amazing 04-1928.pdf').element.placeholder).toBe('Apr 1928 or No. 4')
    expect(input('Date of scan_01.pdf').element.placeholder).toBe('Add a date')
    expect(footer()).toContain('5 issues sit under "No date" until they get one.')
    expect(button('Save').attributes('disabled')).toBeDefined()
  })

  it('previews an answer, lets it be changed and saves it', async () => {
    const opened = await open()
    await press('A monthApril 1928')
    expect(input('Date of Amazing 05-1928.pdf').element.value).toBe('May 1928')
    expect(api.updateIssueDates).not.toHaveBeenCalled()
    expect(footer()).toContain('2 dates ready to save. 3 still without one; they stay under "No date".')

    await press('Change')
    expect(input('Date of Amazing 05-1928.pdf').element.value).toBe('')
    await press('An issue numberNo. 4 of 1928')
    expect(input('Number of Amazing 05-1928.pdf').element.value).toBe('5')

    api.updateIssueDates.mockResolvedValueOnce({ updated: 2, skippedLocked: 1, undatedCount: 3 })
    await press('Save 2 dates')
    expect(api.updateIssueDates).toHaveBeenCalledExactlyOnceWith(7, { answers: { 'NN-YYYY': 'issue' } })
    expect(toast.success).toHaveBeenCalledWith('2 issues updated', { description: '1 issue is locked and stayed as it was.' })
    expect(opened.emitted('saved')).toEqual([[{ updated: 2, skippedLocked: 1, undatedCount: 3 }]])
    expect(opened.emitted('update:open')).toEqual([[false]])
  })

  it('saves typed dates, numbers and names of single issues', async () => {
    await open()
    await typeAndLeave('Date of scan_01.pdf', 'dec 4 1930')
    expect(input('Date of scan_01.pdf').element.value).toBe('Dec 4, 1930')
    await typeAndLeave('Number of scan_01.pdf', '7-8')
    await typeAndLeave('Name on the cover of scan_02.pdf', 'Christmas')
    await press('scan_02.pdf is a special issue')
    expect(footer()).toContain('1 date and 1 other change ready to save.')

    await press('Save 2 changes')
    expect(api.updateIssueDates).toHaveBeenCalledExactlyOnceWith(7, {
      edits: [
        { bookId: 3, date: { date: '1930-12-04', precision: 'day', endDate: null }, number: '7', numberEnd: '8' },
        { bookId: 4, label: 'Christmas', special: true },
      ],
    })
  })

  it('marks a date no one can read, does not save with it and leads to it', async () => {
    await open()
    await type('Date of scan_01.pdf', 'Smarch 1930')
    expect(input('Date of scan_01.pdf').attributes('aria-invalid')).toBeUndefined()
    await input('Date of scan_01.pdf').trigger('blur')

    const field = input('Date of scan_01.pdf')
    expect(field.element.value).toBe('Smarch 1930')
    expect(field.attributes('aria-invalid')).toBe('true')
    expect(document.getElementById(field.attributes('aria-describedby')!)?.textContent).toContain('This date cannot be read.')
    expect(footer()).toContain('1 entry cannot be read.')
    expect(button('Save').attributes('disabled')).toBeDefined()

    await press('Show it')
    expect(document.activeElement).toBe(field.element)
  })

  it('says why a locked issue cannot be changed', async () => {
    await open()
    const field = input('Date of scan_03.pdf')
    expect(field.element.readOnly).toBe(true)
    expect(document.getElementById(field.attributes('aria-describedby')!)?.textContent).toContain('The date is locked.')
    expect(input('Number of scan_03.pdf').element.readOnly).toBe(true)
    expect(button('scan_03.pdf is a special issue').attributes('disabled')).toBeDefined()
  })

  it('moves down the column with Enter and up with Shift and Enter', async () => {
    await open()
    await input('Date of scan_01.pdf').trigger('focus')
    await input('Date of scan_01.pdf').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(document.activeElement).toBe(input('Date of scan_02.pdf').element)
    await input('Date of scan_02.pdf').trigger('keydown', { key: 'Enter', shiftKey: true })
    await flushPromises()
    expect(document.activeElement).toBe(input('Date of scan_01.pdf').element)
  })

  it('fills the selected issues in order and takes it back', async () => {
    await open()
    await press('Select scan_01.pdf')
    await press('Select scan_02.pdf')
    const start = page().get<HTMLInputElement>('input[aria-label="Date of the first selected issue"]')
    await start.setValue('Jan 1929')
    await press('Fill January to February 1929')
    expect(input('Date of scan_02.pdf').element.value).toBe('February 1929')
    await press('Undo')
    expect(input('Date of scan_02.pdf').element.value).toBe('')
  })

  it('asks before it throws away what was entered', async () => {
    const opened = await open()
    await press('Cancel')
    expect(opened.emitted('update:open')).toEqual([[false]])

    await opened.setProps({ open: true })
    await flushPromises()
    await typeAndLeave('Date of scan_01.pdf', '1930')
    expect(leave.guard?.()).toBe(false)
    await flushPromises()
    expect(isShown('Discard these dates?')).toBe(true)
    await press('Keep editing')
    expect(input('Date of scan_01.pdf').element.value).toBe('1930')

    await press('Cancel')
    await press('Discard')
    expect(opened.emitted('update:open')).toHaveLength(2)
    expect(leave.guard?.()).toBe(true)
  })

  it('takes typing back with Escape and stays open', async () => {
    const opened = await open()
    await type('Date of scan_01.pdf', '1930')
    await input('Date of scan_01.pdf').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(input('Date of scan_01.pdf').element.value).toBe('')
    expect(opened.emitted('update:open')).toBeUndefined()
    expect(isShown('Discard these dates?')).toBe(false)
  })

  it('keeps everything when a save fails', async () => {
    const opened = await open()
    await typeAndLeave('Date of scan_01.pdf', '1930')
    api.updateIssueDates.mockRejectedValueOnce(new Error('offline'))
    await press('Save 1 date')
    expect(page().get('footer [role="alert"]').text()).toBe('The dates could not be saved. Everything entered is still here.')
    expect(input('Date of scan_01.pdf').element.value).toBe('1930')
    expect(opened.emitted('saved')).toBeUndefined()

    await press('Save 1 date')
    expect(opened.emitted('saved')).toHaveLength(1)
  })

  it('reloads when issues left the magazine meanwhile', async () => {
    await open()
    await typeAndLeave('Date of scan_01.pdf', '1930')
    await typeAndLeave('Date of scan_02.pdf', '1931')
    api.updateIssueDates.mockRejectedValueOnce(new ApiError('gone', 404, null, null))
    await press('Save 2 dates')
    expect(footer()).toContain('Some of these issues are no longer in this magazine.')

    undated = UNDATED.filter((row) => row.bookId !== 3)
    await press('Reload the list')
    expect(toast.info).toHaveBeenCalledWith('1 change was dropped because its issue is gone.')
    expect(footer()).toContain('1 date ready to save.')
  })

  it('offers to try again when the issues do not load', async () => {
    api.fetchIssueDates.mockRejectedValueOnce(new Error('offline'))
    wrapper = mount(IssueDatesDialog, {
      attachTo: document.body,
      props: { open: true, seriesId: 7, seriesName: 'Amazing Stories', libraryId: null },
    })
    await flushPromises()
    expect(isShown('The issues could not be loaded.')).toBe(true)
  })

  it('edits one issue at a time on a phone', async () => {
    media.stacked = true
    await open()
    const lines = () => page().findAll('li')
    expect(lines()).toHaveLength(5)
    expect(words(lines()[2]!.text())).toContain('No date yet')
    await lines()[2]!.get('button').trigger('click')
    await flushPromises()
    await typeAndLeave('Date of scan_01.pdf', 'May 1930')
    await press('Done')
    expect(words(lines()[2]!.text())).toContain('May 1930')

    await press('Select')
    await lines()[3]!.get('[role="checkbox"]').trigger('click')
    await flushPromises()
    expect(words(dialog().text())).toContain('1 selected')
  })

  it('keeps each issue to itself when the next one takes the field over', async () => {
    media.stacked = true
    await open()
    await page().findAll('li')[2]!.get('button').trigger('click')
    await flushPromises()
    await typeAndLeave('Date of scan_01.pdf', 'July 1928')
    await press('Next')
    await type('Date of scan_02.pdf', 'August 1928')
    await press('Previous')

    const field = input('Date of scan_01.pdf')
    await field.trigger('focus')
    await field.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(input('Date of scan_02.pdf').element).toBe(field.element)
    await field.setValue('Sep')
    await field.trigger('keydown', { key: 'Escape' })
    expect(field.element.value).toBe('August 1928')
  })

  it('gives the keyboard back to the button that opened it after a discard', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    await open()
    await typeAndLeave('Date of scan_01.pdf', 'May 1930')
    await press('Close')
    await press('Discard')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  describe('names read without anyone being asked', () => {
    const ASSUMED: IssueDateQuestion = { ...QUESTION, count: 0, answer: 'month', isAssumed: true }
    const line = () => page().find('[role="group"][aria-label="How to read 04-1928"]')

    it('are mentioned beside the list they are in, with a way to change them', async () => {
      await open(UNDATED, [ASSUMED])
      expect(line().exists()).toBe(false)

      await press('All 60')
      expect(words(line().text())).toContain('Names that look like this: 04-1928 Read as months.')

      await press('Change')
      expect(words(line().text())).toContain('What does the 04 mean?')
    })
  })
})
