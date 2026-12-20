import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnnotationImportCandidate, AnnotationImportCheck, AnnotationImportFile } from '@bookorbit/types'
import { setI18nLocale } from '@/i18n'
import * as importApi from '../../../api/annotation-import.api'
import ImportHighlightsDialog from '../ImportHighlightsDialog.vue'

const media = vi.hoisted(() => ({ width: 1440 }))
vi.mock('@vueuse/core', async (original) => {
  const { computed } = await import('vue')
  return {
    ...(await original<typeof import('@vueuse/core')>()),
    useMediaQuery: (query: string) => computed(() => media.width <= Number(/max-width: (\d+)px/.exec(query)?.[1])),
  }
})
vi.mock('@tanstack/vue-virtual', async () => {
  const { computed } = await import('vue')
  return {
    useVirtualizer: (options: { value: { count: number } }) =>
      computed(() => ({
        getVirtualItems: () => Array.from({ length: options.value.count }, (_, index) => ({ index, key: index, start: index * 46, size: 46 })),
        getTotalSize: () => options.value.count * 46,
        measure: vi.fn<() => void>(),
      })),
  }
})
vi.mock('vue-sonner', () => ({
  toast: {
    loading: vi.fn<() => string>(() => 'import'),
    success: vi.fn<() => void>(),
    error: vi.fn<() => void>(),
  },
}))
vi.mock('../../../api/annotation-import.api')
const api = vi.mocked(importApi)

const ROW = { chapter: null, text: 'A passage.', note: null, color: null, style: null, cfi: null, highlightedAt: null }
const DUNE: AnnotationImportCandidate = { bookId: 1, title: 'Dune', author: 'Frank Herbert', year: 1965, format: 'epub' }
const WAR: AnnotationImportCandidate = { bookId: 2, title: 'The Art of War', author: null, year: null, format: 'pdf' }
const ESSAYS: AnnotationImportCandidate = { bookId: 3, title: 'Dialogues and Essays', author: 'Seneca', year: 1932, format: 'epub' }
const FILE: AnnotationImportFile = {
  skippedRows: 2,
  books: [
    { title: 'Dune', author: 'Frank Herbert', isbn: null, match: 'title', candidates: [DUNE], rows: [ROW, ROW, ROW] },
    { title: 'Art of War', author: 'Sun Tzu', isbn: null, match: 'isbn', candidates: [WAR], rows: [ROW] },
    { title: 'On the Shortness of Life', author: 'Seneca', isbn: null, match: 'none', candidates: [], rows: [ROW, ROW] },
  ],
}
const CHECKS: Record<number, AnnotationImportCheck> = {
  1: { bookId: 1, format: 'epub', searchable: true, added: 2, present: 0, deleted: 1, addedPlaced: 2, deletedPlaced: 1 },
  2: { bookId: 2, format: 'pdf', searchable: false, added: 1, present: 0, deleted: 0, addedPlaced: 0, deletedPlaced: 0 },
  3: { bookId: 3, format: 'epub', searchable: true, added: 2, present: 0, deleted: 0, addedPlaced: 2, deletedPlaced: 0 },
}

let wrapper: VueWrapper | null = null
const page = () => new DOMWrapper(document.body)
const rowTexts = () =>
  page()
    .findAll('[role="row"]')
    .slice(1)
    .map((row) => row.findAll('[role="cell"]').map((cell) => cell.text().replace(/\s+/g, ' ')))
const button = (name: string) =>
  page()
    .findAll('button')
    .find((item) => item.attributes('aria-label') === name || item.text().replace(/\s+/g, ' ') === name)!

async function choose(file = new File(['book,text'], 'mine.csv')) {
  const input = page().get('input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  Object.defineProperty(input.element, 'value', { value: '', writable: true, configurable: true })
  await input.trigger('change')
  await flushPromises()
}

async function openReview() {
  wrapper = mount(ImportHighlightsDialog, { attachTo: document.body })
  await flushPromises()
  await choose()
  return wrapper
}

describe('ImportHighlightsDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    media.width = 1440
    await setI18nLocale('en')
    api.readImportFile.mockResolvedValue(FILE)
    api.checkImportBook.mockImplementation(async ({ bookId }) => CHECKS[bookId]!)
    api.searchImportBooks.mockResolvedValue([ESSAYS])
    api.importBookHighlights.mockImplementation(async ({ bookId }) => ({ bookId, added: 1, restored: 0, unchanged: 0, unplaced: 0 }))
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('names the columns a file needs', async () => {
    wrapper = mount(ImportHighlightsDialog, { attachTo: document.body })
    await flushPromises()

    const [required, optional] = page()
      .findAll('dd')
      .map((list) => list.findAll('code').map((column) => column.text()))
    expect(required).toEqual(['book', 'text'])
    expect(optional).toEqual(['author', 'isbn', 'chapter', 'note', 'color', 'style', 'highlightedAt'])
  })

  it('shows why a file was turned down and takes another', async () => {
    wrapper = mount(ImportHighlightsDialog, { attachTo: document.body })
    await flushPromises()
    api.readImportFile.mockRejectedValueOnce(new Error('There are no highlights in this file.'))
    await choose()
    expect(page().get('[role="alert"]').text()).toBe('There are no highlights in this file.')

    await choose()
    expect(page().find('[role="alert"]').exists()).toBe(false)
    expect(page().find('[role="table"]').exists()).toBe(true)
  })

  it('lists every book of the file with what importing it would do', async () => {
    await openReview()

    expect(page().get('[role="dialog"]').text()).toContain('6 highlights in 3 books')
    expect(page().get('[role="dialog"]').text()).toContain('2 rows had no book or text')
    expect(rowTexts()).toEqual([
      ['On the Shortness of LifeSeneca', 'Choose a book', '2', '', 'Needs a book'],
      ['Art of WarSun Tzu', 'The Art of War', '1', 'Not in PDF files yet', 'No places'],
      ['DuneFrank Herbert', 'Dune', '2 new of 3', '2 of 2', 'Ready'],
    ])
    expect(page().get('footer').text().replace(/\s+/g, ' ')).toContain(
      '3 highlights from 2 books. 1 has no place in its book. 1 book without a match will be left out.',
    )
  })

  it('filters the books, and only offers filters that hold some', async () => {
    await openReview()
    const tabs = page().findAll('[role="group"] button')
    expect(tabs.map((tab) => tab.text())).toEqual(['All3', expect.stringMatching(/^Needs a book/), 'Check1', 'Ready1'])

    await tabs[3]!.trigger('click')

    expect(tabs[3]!.attributes('aria-pressed')).toBe('true')
    expect(rowTexts().map((row) => row[1])).toEqual(['Dune'])
  })

  it('takes a book from the picker and imports every book once confirmed', async () => {
    const view = await openReview()
    await button('Choose a book for On the Shortness of Life').trigger('click')
    await flushPromises()
    expect(api.searchImportBooks).toHaveBeenCalledWith('On the Shortness of Life', 'Seneca', expect.any(AbortSignal))

    const option = page()
      .findAll('li button')
      .find((item) => item.text().includes('Dialogues and Essays'))!
    expect(option.text()).toContain('Seneca, 1932')
    expect(option.text()).toContain('2 of 2 found')
    await option.trigger('click')
    await flushPromises()
    expect(rowTexts()[0]).toEqual(['On the Shortness of LifeSeneca', 'Dialogues and Essays', '2', '2 of 2', 'Ready'])

    await button('Import 5 highlights').trigger('click')
    await flushPromises()

    expect(view.emitted('close')).toHaveLength(1)
    expect(api.importBookHighlights.mock.calls.map(([request]) => [request.bookId, request.restoreDeleted])).toEqual([
      [1, false],
      [2, false],
      [3, false],
    ])
  })

  it('leaves a book out from the picker', async () => {
    await openReview()
    await button('Dune, for Dune. Change the book').trigger('click')
    await flushPromises()
    await button("Don't import these 3 highlights").trigger('click')
    await flushPromises()

    expect(rowTexts()[2]).toEqual(['DuneFrank Herbert', 'Not importing', '3', '', 'Left out'])
    expect(button('Import 1 highlight').exists()).toBe(true)
  })

  it('brings deleted highlights back only when asked', async () => {
    await openReview()
    const toggle = page().get('[role="switch"]')
    expect(toggle.element.closest('label')!.textContent).toContain('Bring back 1 deleted highlight')

    await toggle.trigger('click')

    expect(rowTexts()[2]!.slice(2, 4)).toEqual(['3', '3 of 3'])
    expect(button('Import 4 highlights').exists()).toBe(true)
  })

  it('stacks the rows on a narrow screen', async () => {
    media.width = 390
    await openReview()

    expect(page().find('[role="table"]').exists()).toBe(false)
    expect(
      page()
        .findAll('[data-testid="import-rows"] li button')
        .map((item) => item.findAll('.truncate').map((line) => line.text())),
    ).toEqual([
      ['On the Shortness of Life', '2 highlights, no match'],
      ['Art of War', '1 highlight, no place'],
      ['Dune', '2 highlights, all found'],
    ])
  })
})
