import { type IssueDate, type Locale, parseIssueDate } from '@bookorbit/types'

/** What a typed date turned out to be. Two dates for one such as "04/03/1928", which nothing in the text settles. */
export type TypedIssueDate = { date: IssueDate } | { date: null; between: [IssueDate, IssueDate] | null }

type Vocabulary = { months: ReadonlyMap<string, number>; fillers: ReadonlySet<string>; dayFirst: boolean | null }

const ENGLISH_MONTHS = 'January February March April May June July August September October November December'.split(' ')
const WORD = /\p{L}[\p{L}\p{M}]*/gu
const TWO_NUMBERS_AND_YEAR = /^(\d{1,2})[./\s-]+(\d{1,2})[./\s-]+(\d{4})\.?$/

const vocabularies = new Map<Locale, Vocabulary>()

/** One spelling for a word, whatever its capitals and accents. Turkish has its own lower case for I. */
function fold(word: string, locale: Locale): string {
  return word.toLocaleLowerCase(locale).normalize('NFD').replace(/\p{M}/gu, '')
}

/** The words the browser writes dates with in a language: its months, however they are inflected, and the words around them. */
function vocabularyOf(locale: Locale): Vocabulary {
  const known = vocabularies.get(locale)
  if (known) return known
  const months = new Map<string, number>()
  const fillers = new Set<string>()
  const styles: Intl.DateTimeFormatOptions[] = (['long', 'short'] as const).flatMap((month) => [
    { month },
    { month, year: 'numeric' },
    { month, year: 'numeric', day: 'numeric' },
  ])
  for (const style of styles) {
    const formatter = new Intl.DateTimeFormat(locale, { ...style, timeZone: 'UTC' })
    for (let month = 1; month <= 12; month++) {
      for (const { type, value } of formatter.formatToParts(Date.UTC(2001, month - 1, 5))) {
        const words = (value.match(WORD) ?? []).map((word) => fold(word, locale))
        if (type === 'month') for (const word of words) months.set(word, month)
        if (type === 'literal') for (const word of words) fillers.add(word)
      }
    }
    // Two years together can have a word of their own, such as "рр." in Ukrainian.
    for (const { type, value } of formatter.formatRangeToParts(Date.UTC(2001, 11, 29), Date.UTC(2002, 0, 4)))
      if (type === 'literal') for (const word of value.match(WORD) ?? []) fillers.add(fold(word, locale))
  }
  for (const word of months.keys()) fillers.delete(word)
  const order = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric', year: 'numeric' })
    .formatToParts(Date.UTC(2001, 10, 22))
    .filter(({ type }) => type === 'day' || type === 'month')
  // "en" stands for every English reader, and half of them write the day first.
  const vocabulary = { months, fillers, dayFirst: locale === 'en' ? null : order[0]?.type === 'day' }
  vocabularies.set(locale, vocabulary)
  return vocabulary
}

const dayOf = (year: string, month: string, day: string): IssueDate | null =>
  parseIssueDate(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`)

/** "1928年7月8日" and "15 янв. 1928 г." as the English the shared reader knows. */
function inEnglish(text: string, { months, fillers }: Vocabulary, locale: Locale): string {
  const month = (number: number) => ` ${ENGLISH_MONTHS[number - 1] ?? number} `
  let named = false
  const words = text
    .replace(/(\d{4})\s*[年년]/g, '$1 ')
    .replace(/(\d{1,2})\s*[月월]/g, (_, number: string) => {
      named = true
      return month(Number(number))
    })
    .replace(/(\d{1,2})\s*[日일]/g, '$1 ')
    .replace(/[~至]/g, ' - ')
    .replace(WORD, (word) => {
      if (ENGLISH_MONTHS.includes(word)) return word
      const key = fold(word, locale)
      const number = months.get(key)
      if (number === undefined) return fillers.has(key) ? ' ' : word
      named = true
      return month(number)
    })
  // A dot after a number or a shortened month only says so in words; between bare numbers it is the date.
  return (named ? words.replace(/\./g, ' ') : words).replace(/\s+/g, ' ').trim()
}

/** The start of a range as a date of its own: the 8 of "8.-14.1.1928" takes its month and year from the end. */
function completeStart(start: string, end: string, year: string): string {
  const [, first, second] = TWO_NUMBERS_AND_YEAR.exec(end) ?? []
  const numbers = start.match(/\d+/g) ?? []
  if (!first || !second || /\p{L}/u.test(start)) return `${start} ${year}`
  return numbers.length === 1 ? `${numbers[0]}.${second}.${year}` : `${numbers.join('.')}.${year}`
}

/** Two dates around a dash, as languages write a range that repeats the year or leaves it out on one side. */
function readEnds(text: string, read: (part: string) => IssueDate | null): IssueDate | null {
  for (let at = text.indexOf('-'); at > 0; at = text.indexOf('-', at + 1)) {
    const sides = [text.slice(0, at).trim(), text.slice(at + 1).trim()] as const
    const [startYear, endYear] = sides.map((side) => /\d{4}/.exec(side)?.[0])
    const start = read(!startYear && endYear ? completeStart(sides[0], sides[1], endYear) : sides[0])
    const end = read(!endYear && startYear ? `${startYear} ${sides[1]}` : sides[1])
    if (!start || !end || start.precision !== end.precision || start.precision === 'year' || start.endDate || end.endDate) continue
    return start.date < end.date ? { ...start, endDate: end.date } : null
  }
  return null
}

/**
 * Reads a date the way people type one, first as the server reads file names and then in the words of
 * the reader's own language. Nothing is guessed: "04/03/1928" is a date only where the language has one
 * order for it.
 */
export function readTypedIssueDate(typed: string, locale: Locale): TypedIssueDate {
  const text = typed.normalize('NFKC').trim()
  const direct = parseIssueDate(typed.trim()) ?? parseIssueDate(text)
  if (direct) return { date: direct }
  const vocabulary = vocabularyOf(locale)

  let between: [IssueDate, IssueDate] | null = null
  const readOne = (part: string): IssueDate | null => {
    const [, first, second, year] = TWO_NUMBERS_AND_YEAR.exec(part) ?? []
    if (!first || !second || !year) return parseIssueDate(part)
    const [monthFirst, dayFirst] = [dayOf(year, first, second), dayOf(year, second, first)]
    if (!monthFirst || !dayFirst || vocabulary.dayFirst !== null) return (vocabulary.dayFirst ? dayFirst : monthFirst) ?? dayFirst ?? monthFirst
    between = [monthFirst, dayFirst]
    return null
  }

  const english = inEnglish(text, vocabulary, locale)
  const date = readOne(english) ?? (between ? null : readEnds(english, readOne))
  return date ? { date } : { date: null, between }
}

export function sameIssueDate(left: IssueDate | null, right: IssueDate | null): boolean {
  if (!left || !right) return left === right
  return left.date === right.date && left.precision === right.precision && left.endDate === right.endDate
}

/** "2026-01-15" and friends from a row, whose parts are stored apart. */
export function issueDateOf({ date, precision, endDate }: { date: string | null; precision: IssueDate['precision'] | null; endDate: string | null }) {
  return date === null ? null : { date, precision: precision ?? 'day', endDate }
}
