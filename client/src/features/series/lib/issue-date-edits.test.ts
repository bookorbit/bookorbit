import { describe, expect, it } from 'vitest'
import type { IssueDate, IssueDateRow, IssueNameTwoWay } from '@bookorbit/types'
import {
  fieldsWithAnswers,
  fieldsWithDraft,
  type IssueDraft,
  sameNumbers,
  storedFields,
  toIssueEdit,
  waitsForAnswer,
  withSavedAnswers,
  withSavedEdit,
} from './issue-date-edits'

const PLAIN = { number: null, numberEnd: null, volume: null, label: null, special: false }
const month = (date: string, endDate: string | null = null): IssueDate => ({ date, precision: 'month', endDate })
const year = (date: string): IssueDate => ({ date, precision: 'year', endDate: null })

const JULY: IssueNameTwoWay = {
  shape: 'NN-YYYY',
  token: '07',
  applied: null,
  readings: { month: { ...PLAIN, date: month('1928-07-01') }, issue: { ...PLAIN, number: '7', date: year('1928-01-01') } },
}

function row(issue: Partial<IssueDateRow['issue']> = {}, rest: Partial<IssueDateRow> = {}): IssueDateRow {
  return {
    bookId: 5,
    coverVersion: null,
    hasCover: false,
    fileName: 'Amazing Stories 07-1928.pdf',
    issue: { date: null, precision: null, endDate: null, ...PLAIN, ...issue },
    dateLocked: false,
    numberLocked: false,
    twoWay: JULY,
    suggestion: null,
    ...rest,
  }
}
const typedDate = (value: IssueDate | null): IssueDraft['date'] => ({ text: '', value, problem: null })
const typedNumber = (number: string | null, numberEnd: string | null = null): IssueDraft['number'] => ({
  text: '',
  value: number === null ? null : { number, numberEnd },
  problem: null,
})

describe('fieldsWithAnswers', () => {
  it('leaves an issue alone while its question is open', () => {
    expect(fieldsWithAnswers(row(), {})).toEqual(storedFields(row()))
    expect(fieldsWithAnswers(row(), { 'YYYY-NN-NN': 'months' })).toEqual(storedFields(row()))
  })

  it('dates an undated issue and gives it the number the answer reads', () => {
    expect(fieldsWithAnswers(row(), { 'NN-YYYY': 'month' })).toMatchObject({ date: month('1928-07-01'), number: null })
    expect(fieldsWithAnswers(row(), { 'NN-YYYY': 'issue' })).toMatchObject({ date: year('1928-01-01'), number: '7' })
  })

  it('reads a date again only while it is what the name gave before', () => {
    const read = row({ date: '1928-07-01', precision: 'month' }, { twoWay: { ...JULY, applied: 'month' } })
    const typed = row({ date: '1928-08-01', precision: 'month' }, { twoWay: { ...JULY, applied: 'month' } })
    expect(fieldsWithAnswers(read, { 'NN-YYYY': 'issue' })).toMatchObject({ date: year('1928-01-01'), number: '7' })
    expect(fieldsWithAnswers(typed, { 'NN-YYYY': 'issue' })).toEqual(storedFields(typed))
  })

  it('knows how a name without an answer is usually read', () => {
    const twoWay: IssueNameTwoWay = { ...JULY, shape: 'YYYY-NN' }
    const usual = row({ date: '1928-07-01', precision: 'month' }, { twoWay })
    expect(fieldsWithAnswers(usual, { 'YYYY-NN': 'issue' })).toMatchObject({ date: year('1928-01-01'), number: '7' })
    expect(fieldsWithAnswers(row({ date: '1928-07-01', precision: 'month' }), { 'NN-YYYY': 'issue' }).number).toBeNull()
  })

  it('keeps a number of its own, and everything that is locked', () => {
    expect(fieldsWithAnswers(row({ number: '31' }), { 'NN-YYYY': 'issue' })).toMatchObject({ date: year('1928-01-01'), number: '31' })
    expect(fieldsWithAnswers(row({}, { numberLocked: true }), { 'NN-YYYY': 'issue' })).toMatchObject({ date: year('1928-01-01'), number: null })
    expect(fieldsWithAnswers(row({}, { dateLocked: true }), { 'NN-YYYY': 'issue' })).toMatchObject({ date: null, number: null })
  })
})

describe('toIssueEdit', () => {
  const edit = (draft: Omit<IssueDraft, 'row'>, of = row(), picks = {}) => toIssueEdit({ row: of, ...draft }, picks)

  it('asks for nothing when everything is as it was', () => {
    expect(edit({})).toBeNull()
    expect(edit({ label: '  ', special: false, date: typedDate(null), number: typedNumber(null) })).toBeNull()
  })

  it('sends only what changed', () => {
    expect(edit({ date: typedDate(month('1929-01-01')) })).toEqual({ bookId: 5, date: month('1929-01-01') })
    expect(edit({ number: typedNumber('7', '8') })).toEqual({ bookId: 5, number: '7', numberEnd: '8' })
    expect(edit({ label: ' Fall ', special: true })).toEqual({ bookId: 5, label: 'Fall', special: true })
  })

  it('takes a date, number and name away', () => {
    const full = row({ date: '1928-07-01', precision: 'month', number: '7', numberEnd: '8', label: 'Summer' })
    expect(edit({ date: typedDate(null), number: typedNumber(null), label: '' }, full)).toEqual({
      bookId: 5,
      date: null,
      number: null,
      numberEnd: null,
      label: null,
    })
  })

  it('leaves out what the answer already gives, and sends what differs from it', () => {
    const picks = { 'NN-YYYY': 'month' } as const
    expect(edit({ date: typedDate(month('1928-07-01')) }, row(), picks)).toBeNull()
    expect(edit({ date: typedDate(null) }, row(), picks)).toEqual({ bookId: 5, date: null })
  })

  it('never sends a text no one can read', () => {
    const problem = { between: null }
    const draft: IssueDraft = { row: row(), date: { text: 'Smarch', value: null, problem }, number: { text: 'x', value: null, problem } }
    expect(toIssueEdit(draft, {})).toBeNull()
    expect(fieldsWithDraft(storedFields(draft.row), draft)).toEqual(storedFields(draft.row))
  })
})

describe('sameNumbers', () => {
  it('compares values, not the way they are written', () => {
    expect(sameNumbers({ number: '7', numberEnd: null }, { number: '07', numberEnd: null })).toBe(true)
    expect(sameNumbers({ number: '7', numberEnd: '8' }, { number: '7', numberEnd: null })).toBe(false)
    expect(sameNumbers({ number: '0', numberEnd: null }, { number: null, numberEnd: null })).toBe(false)
  })
})

describe('waitsForAnswer', () => {
  it('is true only for an undated name with two readings and no answer', () => {
    expect(waitsForAnswer(row())).toBe(true)
    expect(waitsForAnswer(row({ date: '1928-07-01' }))).toBe(false)
    expect(waitsForAnswer(row({}, { dateLocked: true }))).toBe(false)
    expect(waitsForAnswer(row({}, { twoWay: null }))).toBe(false)
    expect(waitsForAnswer(row({}, { twoWay: { ...JULY, applied: 'month' } }))).toBe(false)
    expect(waitsForAnswer(row({}, { twoWay: { ...JULY, readings: { month: JULY.readings.month } } }))).toBe(false)
  })
})

describe('rows after a save', () => {
  it('holds what was sent and nothing else', () => {
    const before = row({ number: '7', label: 'Summer' }, { suggestion: { ...PLAIN, date: month('1928-07-01') } })
    const after = withSavedEdit(before, { bookId: 5, date: month('1929-01-01', '1929-02-01') })
    expect(after.issue).toMatchObject({ date: '1929-01-01', precision: 'month', endDate: '1929-02-01', number: '7', label: 'Summer' })
    expect(after.suggestion).toBeNull()
    expect(withSavedEdit(after, { bookId: 5, date: null, number: null }).issue).toMatchObject({ date: null, precision: null, number: null })
  })

  it('remembers the answer its date was read with', () => {
    const after = withSavedAnswers(row(), { 'NN-YYYY': 'issue' })
    expect(after.issue).toMatchObject({ date: '1928-01-01', precision: 'year', number: '7' })
    expect(after.twoWay?.applied).toBe('issue')
    expect(withSavedAnswers(row(), { 'YYYY-NN-NN': 'day' })).toEqual(row())
  })
})
