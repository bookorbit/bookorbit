import type { IssueDate, IssueDateEdit, IssueDateRow, IssueNameAnswer, IssueNameFields, IssueNameShape, IssueNaming } from '@bookorbit/types'
import { issueDateOf, sameIssueDate } from './issue-date-input'

export type IssueNumbers = { number: string | null; numberEnd: string | null }
export const NO_NUMBER: IssueNumbers = { number: null, numberEnd: null }

/** Why a typed text is not a date or number: nothing can read it, or it names one of two days. */
export type TypedProblem = { between: [IssueDate, IssueDate] | null }

/** A field someone changed. `text` is what they typed and null for a date that was filled in. */
export type TypedField<T> = { text: string | null; value: T | null; problem: TypedProblem | null }

/** Everything changed on one issue, kept by book and not by place in the list, which pages and segments change. */
export type IssueDraft = {
  row: IssueDateRow
  date?: TypedField<IssueDate>
  number?: TypedField<IssueNumbers>
  label?: string
  special?: boolean
}

/** The parts of an issue the window edits. */
export type IssueFields = IssueNumbers & { date: IssueDate | null; label: string | null; special: boolean }

/** What the server reads these names as while nobody has answered; the other shapes stay undated until then. */
const USUAL_ANSWERS: Partial<Record<IssueNameShape, IssueNameAnswer>> = { 'YYYY-NN': 'month', 'YYYY-NN-NN': 'day' }

export function sameNumbers(left: IssueNumbers, right: IssueNumbers): boolean {
  const same = (a: string | null, b: string | null) => a === b || (a !== null && b !== null && Number(a) === Number(b))
  return same(left.number, right.number) && same(left.numberEnd, right.numberEnd)
}

export function storedFields({ issue }: IssueDateRow): IssueFields {
  return { date: issueDateOf(issue), number: issue.number, numberEnd: issue.numberEnd, label: issue.label, special: issue.special }
}

/** The answer picked in the window for the shape of this row's name, if it has one. */
function pickedReading({ twoWay }: IssueDateRow, picks: IssueNaming): { before: IssueNameFields | null; after: IssueNameFields } | null {
  const answer = twoWay && picks[twoWay.shape]
  const after = answer && twoWay.readings[answer]
  if (!after) return null
  const before = twoWay.applied ?? USUAL_ANSWERS[twoWay.shape]
  return { before: (before && twoWay.readings[before]) ?? null, after }
}

/**
 * An issue as it will be once the picked answers are saved. An answer dates an undated issue, and changes
 * a date only where it still is what an earlier reading of the name gave, as the server does.
 */
export function fieldsWithAnswers(row: IssueDateRow, picks: IssueNaming): IssueFields {
  const stored = storedFields(row)
  const picked = pickedReading(row, picks)
  if (!picked || row.dateLocked) return stored
  const { before, after } = picked
  const dateIsFree = stored.date === null ? after.date !== null : before !== null && sameIssueDate(stored.date, before.date)
  if (!dateIsFree) return stored
  const numberIsFree = !row.numberLocked && (stored.number === null ? after.number !== null : before !== null && sameNumbers(stored, before))
  return { ...stored, date: after.date, ...(numberIsFree ? { number: after.number, numberEnd: after.numberEnd } : {}) }
}

export function fieldsWithDraft(fields: IssueFields, draft: IssueDraft | undefined): IssueFields {
  if (!draft) return fields
  return {
    date: draft.date && !draft.date.problem ? draft.date.value : fields.date,
    ...(draft.number && !draft.number.problem ? (draft.number.value ?? NO_NUMBER) : { number: fields.number, numberEnd: fields.numberEnd }),
    label: draft.label === undefined ? fields.label : draft.label.trim() || null,
    special: draft.special ?? fields.special,
  }
}

/** The change a draft asks for beyond what the answers do on their own, or null when it asks for none. */
export function toIssueEdit(draft: IssueDraft, picks: IssueNaming): IssueDateEdit | null {
  const before = fieldsWithAnswers(draft.row, picks)
  const after = fieldsWithDraft(before, draft)
  const edit: IssueDateEdit = { bookId: draft.row.bookId }
  if (!sameIssueDate(before.date, after.date)) edit.date = after.date
  if (!sameNumbers(before, after)) Object.assign(edit, { number: after.number, numberEnd: after.numberEnd })
  if (before.label !== after.label) edit.label = after.label
  if (before.special !== after.special) edit.special = after.special
  return Object.keys(edit).length > 1 ? edit : null
}

/** True for a name nobody has said how to read yet, so its date waits for an answer. */
export function waitsForAnswer({ issue, twoWay, dateLocked }: IssueDateRow): boolean {
  return issue.date === null && !dateLocked && twoWay !== null && twoWay.applied === null && Object.keys(twoWay.readings).length === 2
}

/** The row once an edit of it was saved, so the list is right without loading it again. */
export function withSavedEdit(row: IssueDateRow, edit: IssueDateEdit): IssueDateRow {
  const { date, number, numberEnd, label, special } = edit
  return {
    ...row,
    issue: {
      ...row.issue,
      ...(date === undefined ? {} : { date: date?.date ?? null, precision: date?.precision ?? null, endDate: date?.endDate ?? null }),
      ...(number === undefined ? {} : { number, numberEnd: numberEnd ?? null }),
      ...(label === undefined ? {} : { label }),
      ...(special === undefined ? {} : { special }),
    },
    suggestion: date ? null : row.suggestion,
  }
}

/** The row once the answers were saved. */
export function withSavedAnswers(row: IssueDateRow, picks: IssueNaming): IssueDateRow {
  const answer = row.twoWay && picks[row.twoWay.shape]
  if (!row.twoWay || !answer) return row
  const { date, number, numberEnd } = fieldsWithAnswers(row, picks)
  return { ...withSavedEdit(row, { bookId: row.bookId, date, number, numberEnd }), twoWay: { ...row.twoWay, applied: answer } }
}
