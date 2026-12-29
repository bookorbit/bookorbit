import type { IssueDate, IssueDateQuestion, IssueDateRow, IssueNameAnswer, IssueNameFields, IssueNameShape, IssueNameTwoWay } from '@bookorbit/types'
import { issueDateText, issueNumberText } from './issue-label'

type Translate = (key: string, values?: Record<string, unknown>) => string

/** The answers in the order a person meets them in the question: the first number, then the second. */
export const QUESTION_ANSWERS: Record<IssueNameShape, readonly [IssueNameAnswer, IssueNameAnswer]> = {
  'NN-YYYY': ['month', 'issue'],
  'YYYY-NN': ['month', 'issue'],
  'YYYY/NN': ['month', 'issue'],
  'NN-NN-YYYY': ['month-first', 'day-first'],
  'YYYY-NN-NN': ['months', 'day'],
}

export const ANSWER_KEYS: Record<IssueNameAnswer, string> = {
  month: 'month',
  issue: 'issue',
  months: 'months',
  day: 'day',
  'month-first': 'monthFirst',
  'day-first': 'dayFirst',
}

type Sample = Pick<IssueDateQuestion, 'example' | 'asked'> & { readings: Partial<Record<IssueNameAnswer, IssueNameFields>> }

const reading = (date: string, precision: IssueDate['precision'], rest: Partial<IssueNameFields> & { endDate?: string } = {}): IssueNameFields => {
  const { endDate = null, ...fields } = rest
  return { number: null, numberEnd: null, volume: null, label: null, special: false, ...fields, date: { date, precision, endDate } }
}
const oneNumber = { month: reading('1928-07-01', 'month'), issue: reading('1928-01-01', 'year', { number: '7' }) }

/** Stands in for a name of the magazine's own, which the server sends only while its question is open. */
const SAMPLES: Record<IssueNameShape, Sample> = {
  'NN-YYYY': { example: '07-1928', asked: '07', readings: oneNumber },
  'YYYY-NN': { example: '1928-07', asked: '07', readings: oneNumber },
  'YYYY/NN': { example: '1928/07', asked: '07', readings: oneNumber },
  'NN-NN-YYYY': {
    example: '03-12-1927',
    asked: null,
    readings: { 'month-first': reading('1927-03-12', 'day'), 'day-first': reading('1927-12-03', 'day') },
  },
  'YYYY-NN-NN': {
    example: '1923-07-08',
    asked: '08',
    readings: { months: reading('1923-07-01', 'month', { endDate: '1923-08-01' }), day: reading('1923-07-08', 'day') },
  },
}

/** The name to ask with, and what each answer makes of it. */
export function questionSample({ shape, example, asked, options }: IssueDateQuestion): Sample {
  if (!example || options.length === 0) return SAMPLES[shape]
  return { example, asked: asked ?? null, readings: Object.fromEntries(options.map((option) => [option.answer, option.reading])) }
}

/** "July 1928" or "No. 7 of 1928". */
export function readingText(t: Translate, fields: IssueNameFields): string {
  const date = fields.date && issueDateText(fields.date)
  const number = issueNumberText(t, fields)
  if (number && date) return t('magazines.dates.question.numberOfYear', { number, year: date })
  return date ?? number ?? ''
}

/** Both readings in the room of a date field: "Apr 1928 or No. 4", "May 2 or Feb 5". */
export function eitherText(t: Translate, { shape, readings }: IssueNameTwoWay): string {
  const isNumber = QUESTION_ANSWERS[shape][1] === 'issue'
  const [first, second] = QUESTION_ANSWERS[shape].map((answer) => {
    const fields = readings[answer]
    if (!fields) return ''
    if (answer === 'issue') return issueNumberText(t, fields) ?? ''
    return (fields.date && issueDateText(fields.date, { short: true, inYear: !isNumber })) ?? ''
  })
  return t('magazines.dates.question.either', { first, second })
}

/** Whether a name ends with its dated part, as far as the loaded rows tell. */
export function endsWithExample(example: string, rows: Iterable<Pick<IssueDateRow, 'fileName'>>): boolean {
  for (const { fileName } of rows) if (fileName.replace(/\.[^.]+$/, '').endsWith(example)) return true
  return false
}
