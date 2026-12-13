import { beforeEach, describe, expect, it } from 'vitest'
import type { IssueDateQuestion, IssueNameFields, IssueNameShape } from '@bookorbit/types'
import { i18n, setI18nLocale } from '@/i18n'
import { ANSWER_KEYS, eitherText, endsWithExample, QUESTION_ANSWERS, questionSample, readingText } from './issue-question'

const t = (key: string, values?: Record<string, unknown>) => i18n.global.t(key, values ?? {})
const fields = (date: string, precision: 'day' | 'month' | 'year', rest: Partial<IssueNameFields> & { endDate?: string } = {}): IssueNameFields => {
  const { endDate = null, ...more } = rest
  return { number: null, numberEnd: null, volume: null, label: null, special: false, ...more, date: { date, precision, endDate } }
}

describe('issue questions', () => {
  beforeEach(() => setI18nLocale('en'))

  it.each(Object.keys(QUESTION_ANSWERS) as IssueNameShape[])('can ask about %s without a name of the magazine', (shape) => {
    const question: IssueDateQuestion = { shape, example: '', count: 0, options: [], answer: 'month' }
    const sample = questionSample(question)
    const texts = QUESTION_ANSWERS[shape].map((answer) => readingText(t, sample.readings[answer]!))
    expect(sample.example).not.toBe('')
    expect(new Set(texts).size).toBe(2)
    for (const answer of QUESTION_ANSWERS[shape]) {
      expect(i18n.global.te(`magazines.dates.question.answers.${ANSWER_KEYS[answer]}`)).toBe(true)
      expect(i18n.global.te(`magazines.dates.question.readAs.${ANSWER_KEYS[answer]}`)).toBe(true)
    }
  })

  it('asks with a name of the magazine when there is one', () => {
    const month = fields('1928-04-01', 'month')
    const question: IssueDateQuestion = {
      shape: 'NN-YYYY',
      example: '04-1928',
      asked: '04',
      count: 9,
      options: [{ answer: 'month', reading: month }],
      answer: null,
    }
    expect(questionSample(question)).toEqual({ example: '04-1928', asked: '04', readings: { month } })
    expect(questionSample({ ...question, asked: undefined }).asked).toBeNull()
  })

  it('writes what an answer makes of a name', () => {
    expect(readingText(t, fields('1928-07-01', 'month'))).toBe('July 1928')
    expect(readingText(t, fields('1928-01-01', 'year', { number: '7' }))).toBe('No. 7 of 1928')
    expect(readingText(t, fields('1923-07-01', 'month', { endDate: '1923-08-01' }))).toBe('Jul-Aug 1923')
    expect(readingText(t, { ...fields('1928-01-01', 'year'), date: null })).toBe('')
  })

  it('writes both readings in the room of a date field', () => {
    const twoWay = { token: '', applied: null }
    expect(
      eitherText(t, {
        ...twoWay,
        shape: 'NN-YYYY',
        readings: { month: fields('1928-04-01', 'month'), issue: fields('1928-01-01', 'year', { number: '4' }) },
      }),
    ).toBe('Apr 1928 or No. 4')
    expect(
      eitherText(t, {
        ...twoWay,
        shape: 'YYYY-NN-NN',
        readings: { months: fields('1923-07-01', 'month', { endDate: '1923-08-01' }), day: fields('1923-07-08', 'day') },
      }),
    ).toBe('Jul-Aug or Jul 8')
  })

  it('tells whether names end with the example', () => {
    expect(endsWithExample('04-1928', [{ fileName: 'Amazing Stories 05-1928.pdf' }, { fileName: 'Amazing Stories 04-1928.pdf' }])).toBe(true)
    expect(endsWithExample('04-1928', [{ fileName: 'Amazing 04-1928 (scan).pdf' }])).toBe(false)
    expect(endsWithExample('04-1928', [])).toBe(false)
  })
})
