import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IssueDateRow, IssueDateQuestion, IssueDatesPage, IssueNameTwoWay, UpdateIssueDatesRequest } from '@bookorbit/types'
import { ApiError } from '@/lib/api-json'
import * as seriesApi from '../api/series'
import { useIssueDates } from './useIssueDates'

vi.mock('../api/series')
const api = vi.mocked(seriesApi)

const NO_FIELDS = { number: null, numberEnd: null, volume: null, label: null, special: false }
const twoWay = (month: number, applied: 'month' | 'issue' | null = null): IssueNameTwoWay => ({
  shape: 'NN-YYYY',
  token: String(month).padStart(2, '0'),
  applied,
  readings: {
    month: { ...NO_FIELDS, date: { date: `1928-${String(month).padStart(2, '0')}-01`, precision: 'month', endDate: null } },
    issue: { ...NO_FIELDS, number: String(month), date: { date: '1928-01-01', precision: 'year', endDate: null } },
  },
})

function row(bookId: number, overrides: Partial<IssueDateRow> & { date?: string } = {}): IssueDateRow {
  const { date = null, ...rest } = overrides
  return {
    bookId,
    coverVersion: null,
    hasCover: false,
    fileName: `scan_${bookId}.pdf`,
    issue: { date, precision: date ? 'month' : null, endDate: null, number: null, numberEnd: null, volume: null, label: null, special: false },
    dateLocked: false,
    numberLocked: false,
    twoWay: null,
    suggestion: null,
    ...rest,
  }
}

const question = (overrides: Partial<IssueDateQuestion> = {}): IssueDateQuestion => ({
  shape: 'NN-YYYY',
  example: '04-1928',
  asked: '04',
  count: 2,
  options: [],
  answer: null,
  ...overrides,
})

let undated: IssueDateRow[] = []
let all: IssueDateRow[] = []
let questions: IssueDateQuestion[] = []

function serve() {
  api.fetchIssueDates.mockImplementation(async (_, { scope, page, size }): Promise<IssueDatesPage> => {
    const rows = scope === 'undated' ? undated : all
    return {
      items: rows.slice(page * size, (page + 1) * size),
      total: rows.length,
      allCount: all.length,
      undatedCount: undated.length,
      page,
      size,
      ...(page === 0 ? { questions } : {}),
    }
  })
  api.updateIssueDates.mockImplementation(async (_, { edits = [] }) => ({ updated: edits.length, skippedLocked: 0, undatedCount: 0 }))
}

async function open(rows: IssueDateRow[], asked: IssueDateQuestion[] = []) {
  undated = rows
  all = rows
  questions = asked
  const model = useIssueDates()
  await model.open(7, null)
  return model
}
const typed = (date: string) => ({ date: { text: date, value: { date: `${date}-01`, precision: 'month' as const, endDate: null }, problem: null } })
const sent = () => api.updateIssueDates.mock.calls.map(([, body]) => body)
const datesOf = (body: UpdateIssueDatesRequest | undefined) => body?.edits?.map((edit) => [edit.bookId, edit.date?.date ?? null])

describe('useIssueDates', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    serve()
  })

  it('opens on the undated issues, and on all of them when every one has a date', async () => {
    const model = await open([row(1), row(2)])
    expect(model.scope.value).toBe('undated')
    expect(model.ready.value).toBe(true)

    undated = []
    all = [row(1, { date: '1928-01-01' })]
    await model.open(7, 3)
    expect(model.scope.value).toBe('all')
    expect(model.total.value).toBe(1)
    expect(api.fetchIssueDates).toHaveBeenLastCalledWith(7, { scope: 'all', page: 0, size: 200, libraryId: 3 })
  })

  it('ignores the answer for a magazine that is no longer open', async () => {
    let finish!: (page: IssueDatesPage) => void
    api.fetchIssueDates.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const model = useIssueDates()
    const first = model.open(7, null)
    undated = all = [row(9)]
    await model.open(8, null)
    finish({ items: [row(1)], total: 1, allCount: 1, undatedCount: 1, page: 0, size: 200, questions: [] })
    await first
    expect(model.rowAt(0)?.bookId).toBe(9)
  })

  it('fails to open and opens on a second try', async () => {
    api.fetchIssueDates.mockRejectedValueOnce(new Error('offline'))
    const model = await open([row(1)])
    expect(model.failed.value).toBe(true)
    expect(model.ready.value).toBe(false)
    await model.retry()
    expect(model.ready.value).toBe(true)
  })

  it('shows what an answer makes of the names and sends only the answer', async () => {
    const model = await open([row(4, { twoWay: twoWay(4) }), row(5, { twoWay: twoWay(5) }), row(6)], [question()])
    model.answer('NN-YYYY', 'month')

    expect(model.fieldsOf(model.rowAt(0)!).date?.date).toBe('1928-04-01')
    expect(model.changes.value).toMatchObject({ dated: 2, others: 0, undated: 1 })

    model.answer('NN-YYYY', 'issue')
    expect(model.fieldsOf(model.rowAt(1)!)).toMatchObject({ date: { date: '1928-01-01', precision: 'year' }, number: '5' })

    await model.save()
    expect(sent()).toEqual([{ answers: { 'NN-YYYY': 'issue' } }])
  })

  it('counts a date typed over an answer once, and a date taken away as missing', async () => {
    const rows = [row(4, { twoWay: twoWay(4) }), row(5, { twoWay: twoWay(5) })]
    const model = await open(rows, [question()])
    model.answer('NN-YYYY', 'month')
    model.edit(rows[0]!, typed('1928-11'))
    expect(model.changes.value).toMatchObject({ dated: 2, undated: 0 })

    model.edit(rows[1]!, { date: { text: '', value: null, problem: null } })
    expect(model.changes.value).toMatchObject({ dated: 1, others: 1, undated: 1 })

    await model.save()
    expect(sent()[0]?.answers).toEqual({ 'NN-YYYY': 'month' })
    expect(datesOf(sent()[0])).toEqual([
      [4, '1928-11-01'],
      [5, null],
    ])
  })

  it('re-reads stored dates when an answer given before is changed, but not a date someone typed', async () => {
    const read = row(4, { date: '1928-04-01', twoWay: twoWay(4, 'month') })
    const corrected = row(5, { date: '1928-09-01', twoWay: twoWay(5, 'month') })
    const model = await open([read, corrected], [question({ answer: 'month', count: 0, example: '' })])
    const [stored] = model.questions.value

    expect(model.answerOf(stored!)).toBe('month')
    model.reopen('NN-YYYY')
    expect(model.answerOf(stored!)).toBeNull()
    expect(model.isDirty.value).toBe(false)

    model.answer('NN-YYYY', 'issue')
    expect(model.fieldsOf(read)).toMatchObject({ date: { date: '1928-01-01' }, number: '4' })
    expect(model.fieldsOf(corrected).date?.date).toBe('1928-09-01')
    expect(model.canSave.value).toBe(true)

    model.answer('NN-YYYY', 'month')
    expect(model.isDirty.value).toBe(false)
  })

  it('leaves locked dates and numbers as they are', async () => {
    const locked = row(4, { twoWay: twoWay(4), dateLocked: true })
    const model = await open([locked, row(5, { twoWay: twoWay(5), numberLocked: true })], [question({ count: 1 })])
    model.answer('NN-YYYY', 'issue')
    expect(model.fieldsOf(locked).date).toBeNull()
    expect(model.fieldsOf(model.rowAt(1)!)).toMatchObject({ date: { date: '1928-01-01' }, number: null })
  })

  it('drops an edit that is set back, and blocks saving while one cannot be read', async () => {
    const model = await open([row(1), row(2, { date: '1930-02-01' })])
    model.edit(model.rowAt(1)!, typed('1930-03'))
    expect(model.changes.value).toMatchObject({ dated: 1, undated: 2 })
    model.edit(model.rowAt(1)!, typed('1930-02'))
    expect(model.isDirty.value).toBe(false)

    model.edit(model.rowAt(0)!, { date: { text: 'Smarch', value: null, problem: { between: null } } })
    expect(model.changes.value.unreadable).toEqual([1])
    expect(model.canSave.value).toBe(false)
    await model.save()
    expect(api.updateIssueDates).not.toHaveBeenCalled()
  })

  it('fills the selected issues in the order shown and takes it back', async () => {
    const model = await open([row(1), row(2), row(3, { dateLocked: true }), row(4), row(5)])
    await model.toggle(3, model.rowAt(3)!)
    await model.toggle(0, model.rowAt(0)!, true)
    expect(model.selectedCount.value).toBe(4)

    await model.fillDates({ date: '1929-01-01', precision: 'month', endDate: null }, 'month')
    const dates = () => [0, 1, 2, 3, 4].map((index) => model.fieldsOf(model.rowAt(index)!).date?.date ?? null)
    expect(dates()).toEqual(['1929-01-01', '1929-02-01', null, '1929-04-01', null])

    model.edit(model.rowAt(1)!, typed('1931-06'))
    model.undoFill()
    expect(dates()).toEqual([null, '1931-06-01', null, null, null])
    expect(model.lastFill.value).toBeNull()
  })

  it('guesses the start of a fill from the date listed above', async () => {
    const model = await open([row(1), row(2), row(3)])
    model.edit(model.rowAt(0)!, typed('1928-12'))
    await model.toggle(2, model.rowAt(2)!)
    expect(model.aroundSelection()).toEqual({ own: null, before: [{ date: '1928-12-01', precision: 'month', endDate: null }] })
  })

  it('selects and fills rows nobody has scrolled to', async () => {
    const model = await open(Array.from({ length: 1_250 }, (_, index) => row(index + 1)))
    expect(api.fetchIssueDates).toHaveBeenCalledTimes(1)
    model.toggleAll()
    expect(model.selectedCount.value).toBe(1_250)
    await model.toggle(1, model.rowAt(1)!)
    expect(model.selectedCount.value).toBe(1_249)

    await model.fillDates({ date: '1900-01-01', precision: 'day', endDate: null }, 'day')
    expect(api.fetchIssueDates).toHaveBeenCalledTimes(7)
    expect(model.changes.value).toMatchObject({ dated: 1_249, undated: 1 })
    expect(model.fieldsOf(model.rowAt(2)!).date?.date).toBe('1900-01-02')
  })

  it('keeps edits while the other list is shown', async () => {
    const model = await open([row(1), row(2)])
    all = [row(8, { date: '1920-01-01' }), row(2), row(1)]
    model.edit(model.rowAt(0)!, typed('1928-12'))
    await model.show('all')
    expect(model.fieldsOf(model.rowAt(2)!).date?.date).toBe('1928-12-01')
    expect(model.selectedCount.value).toBe(0)
  })

  it('sends at most 1,000 edits at once, keeps the rest after a failure and sends only that again', async () => {
    const model = await open(
      Array.from({ length: 2_300 }, (_, index) => row(index + 1)),
      [question({ count: 0, answer: 'month' })],
    )
    model.answer('NN-YYYY', 'issue')
    model.toggleAll()
    await model.fillDates({ date: '1800-01-01', precision: 'month', endDate: null }, 'month')

    api.updateIssueDates.mockResolvedValueOnce({ updated: 1_000, skippedLocked: 2, undatedCount: 1_300 }).mockRejectedValueOnce(new Error('offline'))
    expect(await model.save()).toBeNull()
    expect(model.failure.value).toBe('save')
    expect(model.changes.value).toMatchObject({ dated: 1_300 })
    expect(model.undatedCount.value).toBe(1_300)

    expect(await model.save()).toEqual({ updated: 2_300, skippedLocked: 2, undatedCount: 0 })
    expect(sent().map((body) => [body.edits?.length, body.answers])).toEqual([
      [1_000, { 'NN-YYYY': 'issue' }],
      [1_000, undefined],
      [1_000, undefined],
      [300, undefined],
    ])
    expect(model.isDirty.value).toBe(false)
  })

  it('stops between two requests and says what was stored when the window closes', async () => {
    const model = await open(Array.from({ length: 1_500 }, (_, index) => row(index + 1)))
    model.toggleAll()
    await model.fillDates({ date: '1800-01-01', precision: 'month', endDate: null }, 'month')
    const saving = model.save()
    model.stopSaving()
    expect(await saving).toBeNull()
    expect(api.updateIssueDates).toHaveBeenCalledTimes(1)
    expect(model.changes.value.dated).toBe(500)
    expect(model.close()).toMatchObject({ updated: 1_000 })
    expect(model.close()).toBeNull()
  })

  it('drops the edits of issues that left the magazine', async () => {
    const model = await open([row(1), row(2)])
    model.edit(model.rowAt(0)!, typed('1928-12'))
    model.edit(model.rowAt(1)!, typed('1929-01'))
    api.updateIssueDates.mockRejectedValueOnce(new ApiError('gone', 404, null, null))
    await model.save()
    expect(model.failure.value).toBe('gone')

    undated = all = [row(2)]
    expect(await model.reloadAfterLoss()).toBe(1)
    expect(model.failure.value).toBeNull()
    await model.save()
    expect(datesOf(sent().at(-1))).toEqual([[2, '1929-01-01']])
  })

  it('offers the dates names already say and uses them all at once', async () => {
    const suggestion = { ...NO_FIELDS, date: { date: '1926-04-01', precision: 'month' as const, endDate: null }, number: '1' }
    const model = await open([row(1, { suggestion }), row(2), row(3, { suggestion, dateLocked: true })])
    expect(model.offered.value).toEqual({ count: 1, complete: true })
    await model.acceptAllSuggestions()
    expect(model.offered.value.count).toBe(0)
    await model.save()
    expect(sent()[0]?.edits).toEqual([{ bookId: 1, date: suggestion.date, number: '1', numberEnd: null }])
  })

  it('starts the list over when it changed on the server', async () => {
    const model = await open(Array.from({ length: 450 }, (_, index) => row(index + 1)))
    undated = undated.slice(10)
    await model.ensure(200, 210)
    expect(model.total.value).toBe(440)
    expect(model.rowAt(0)).toBeUndefined()
    expect(model.rowAt(200)?.bookId).toBe(211)
  })
})
