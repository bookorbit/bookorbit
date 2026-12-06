import {
  STORY_GUIDE_IMPORT_MAX_BYTES,
  type StoryGuideCompare,
  type StoryGuideCounts,
  type StoryGuideFacts,
  type StoryGuideImport,
  type StoryGuideImportFit,
} from '@bookorbit/types'

import { i18n } from '@/i18n'
import { formatConjunctionList, formatDate, formatLanguageName, formatNumber, formatPercent } from '@/i18n/formatters'
import { formatBytes } from '@/lib/formatting'

const t = i18n.global.t

/** What came of a file; one that was never sent has nothing but a reason. */
export type StoryGuideImportOutcome = Pick<StoryGuideImport, 'status' | 'reason'> &
  Partial<Pick<StoryGuideImport, 'detail' | 'languages' | 'source' | 'fit' | 'suggestion' | 'fixesAdded'>>

export type StoryGuideImportAnswerIcon =
  'book' | 'box' | 'same' | 'wait' | 'spoilers' | 'language' | 'damaged' | 'file' | 'version' | 'size' | 'failed'

export interface StoryGuideImportAnswer {
  icon: StoryGuideImportAnswerIcon
  tone: 'info' | 'warning' | 'error'
  title: string
  body: string
  /** `there`: import it into the suggested book. `again`: try the same book once more. `keep`: until its book arrives. */
  action: 'there' | 'again' | 'keep' | null
}

/** From this much of a guide's text in a copy on, it is the same book in other words: another edition, or a shorter one. */
const SAME_BOOK_LOCATED = 0.25
/** A guide whose text is in a copy to this extent fits the whole of it. */
const WHOLE_LOCATED = 0.995

const say = (key: string, values: Record<string, unknown> = {}) => t(`book.detail.storyGuide.import.answers.${key}`, values)

/** "It was made for Emma by Jane Austen.", as far as the file says. */
function madeFor(source: StoryGuideImport['source'] | undefined): string {
  const title = source?.title?.trim()
  if (!title) return say('noMatchUnknown')
  const authors = source!.authors.filter((author) => author.trim())
  return authors.length > 0 ? say('madeForBy', { title, authors: formatConjunctionList(authors) }) : say('madeFor', { title })
}

function noMatch({ source, fit, suggestion }: StoryGuideImportOutcome): StoryGuideImportAnswer {
  if (suggestion) {
    return { icon: 'book', tone: 'info', title: say('noMatchTitle'), body: `${madeFor(source)} ${say('suggestion')}`, action: 'there' }
  }
  if (fit && fit.located >= SAME_BOOK_LOCATED) {
    return {
      icon: 'book',
      tone: 'warning',
      title: say('otherEditionTitle'),
      body: say('otherEdition', { percent: formatPercent(fit.located) }),
      action: 'keep',
    }
  }
  return { icon: 'book', tone: 'warning', title: say('noMatchTitle'), body: madeFor(source), action: 'keep' }
}

function language({ detail, languages }: StoryGuideImportOutcome): StoryGuideImportAnswer {
  const name = detail ? formatLanguageName(detail) : null
  return {
    icon: 'language',
    tone: 'warning',
    title: name ? say('languageTitle', { language: name }) : say('languageUnknownTitle'),
    body: languages?.length ? say('language', { languages: formatConjunctionList(languages.map(formatLanguageName)) }) : say('languageUnsupported'),
    action: null,
  }
}

/** Why a guide was not imported, for a page. A reason this version does not know reads as any failure. */
export function storyGuideImportAnswer(outcome: StoryGuideImportOutcome): StoryGuideImportAnswer {
  if (outcome.status === 'unchanged') {
    const added = outcome.fixesAdded ?? 0
    return {
      icon: 'same',
      tone: 'info',
      title: say('unchangedTitle'),
      body: added > 0 ? say('unchangedFixes', { count: added }) : say('unchanged'),
      action: null,
    }
  }
  switch (outcome.reason) {
    case 'no-match':
      return noMatch(outcome)
    case 'language':
      return language(outcome)
    case 'box-set':
      return { icon: 'box', tone: 'warning', title: say('boxSetTitle'), body: say('boxSet'), action: 'keep' }
    case 'building':
      return { icon: 'wait', tone: 'info', title: say('buildingTitle'), body: say('building'), action: 'again' }
    case 'spoilers': {
      const count = Number(outcome.detail)
      return {
        icon: 'spoilers',
        tone: 'warning',
        title: say('spoilersTitle'),
        body: Number.isSafeInteger(count) && count > 0 ? say('spoilers', { count }) : say('spoilersSome'),
        action: null,
      }
    }
    case 'damaged':
      return { icon: 'damaged', tone: 'error', title: say('damagedTitle'), body: say('damaged'), action: null }
    case 'not-a-guide':
      return { icon: 'file', tone: 'error', title: say('notAGuideTitle'), body: say('notAGuide'), action: null }
    case 'newer-version':
      return {
        icon: 'version',
        tone: 'warning',
        title: say('newerTitle'),
        body: outcome.detail ? say('newer', { version: outcome.detail }) : say('newerUnknown'),
        action: null,
      }
    case 'too-large':
      return {
        icon: 'size',
        tone: 'error',
        title: say('tooLargeTitle'),
        body: say('tooLarge', { size: formatBytes(STORY_GUIDE_IMPORT_MAX_BYTES) }),
        action: null,
      }
    case 'unreadable':
      return { icon: 'failed', tone: 'warning', title: say('unreadableTitle'), body: say('unreadable'), action: 'again' }
    case 'no-access':
      return { icon: 'book', tone: 'warning', title: say('noAccessTitle'), body: say('noAccess'), action: null }
    default:
      return {
        icon: 'failed',
        tone: 'error',
        title: say('failedTitle'),
        body: say('failed'),
        action: outcome.reason === 'failed' ? 'again' : null,
      }
  }
}

type CountedFact = 'people' | 'places' | 'terms' | 'ties' | 'summaries'

/** "29 people, 24 places and 31 ties", leaving out what there is none of. */
export function storyGuideFactsText(facts: StoryGuideCounts, counted: readonly CountedFact[]): string {
  return formatConjunctionList(
    counted.filter((fact) => facts[fact] > 0).map((fact) => t(`book.detail.storyGuide.facts.${fact}`, { count: facts[fact] })),
  )
}

/** Under "Story guide imported". */
export function storyGuideImportedText(facts: StoryGuideFacts | null): string {
  const text = facts ? storyGuideFactsText(facts, ['people', 'places', 'ties']) : ''
  return text ? t('book.detail.storyGuide.import.addedFacts', { facts: text }) : t('book.detail.storyGuide.readyInApps')
}

/** How much of a guide's book a copy has, for a cell: "The whole book", "12 of 14 chapters" or "97%". */
function fitText(located: number, fit?: StoryGuideImportFit): string {
  const chapters = fit?.chapters ?? []
  const here = chapters.filter((chapter) => chapter.here).length
  if (here < chapters.length)
    return t('book.detail.storyGuide.compare.fitChapters', { here: formatNumber(here), total: formatNumber(chapters.length) })
  if (located >= WHOLE_LOCATED) return t('book.detail.storyGuide.compare.fitWhole')
  return t('book.detail.storyGuide.compare.fitMost', { percent: formatPercent(Math.min(located, 0.99)) })
}

export interface StoryGuideCompareCell {
  text: string
  /** By how much this one is ahead of the other. */
  ahead: string | null
  note: string | null
  models: string[] | null
}

export interface StoryGuideCompareRow {
  id: 'built' | 'models' | 'fit' | CountedFact | 'fixes'
  label: string
  current: StoryGuideCompareCell
  imported: StoryGuideCompareCell
}

function cell(text: string, extra: Partial<StoryGuideCompareCell> = {}): StoryGuideCompareCell {
  return { text, ahead: null, note: null, models: null, ...extra }
}

function counts(current: number, imported: number): Pick<StoryGuideCompareRow, 'current' | 'imported'> {
  const of = (own: number, other: number) => cell(formatNumber(own), own > other ? { ahead: `+${formatNumber(own - other)}` } : {})
  return { current: of(current, imported), imported: of(imported, current) }
}

function day(value: string): string {
  return formatDate(new Date(value), { month: 'short', day: 'numeric', year: 'numeric' })
}

const COUNTED: readonly CountedFact[] = ['people', 'places', 'terms', 'ties', 'summaries']

/** Both guides of a book that has one, fact by fact. */
export function storyGuideCompareRows(compare: StoryGuideCompare, imported: StoryGuideFacts, fit?: StoryGuideImportFit): StoryGuideCompareRow[] {
  const { current } = compare
  const label = (id: StoryGuideCompareRow['id']) => t(`book.detail.storyGuide.compare.rows.${id}`)
  return [
    { id: 'built', label: label('built'), current: cell(day(current.builtAt)), imported: cell(day(imported.builtAt)) },
    { id: 'models', label: label('models'), current: cell('', { models: current.models }), imported: cell('', { models: imported.models }) },
    { id: 'fit', label: label('fit'), current: cell(fitText(compare.currentLocated)), imported: cell(fitText(fit?.located ?? 1, fit)) },
    ...COUNTED.map((id) => ({ id, label: label(id), ...counts(current[id], imported[id]) })),
    {
      id: 'fixes',
      label: label('fixes'),
      current: cell(formatNumber(current.fixes), current.fixes > 0 ? { note: t('book.detail.storyGuide.compare.fixesStay') } : {}),
      imported: cell(formatNumber(imported.fixes), imported.fixes > 0 ? { note: t('book.detail.storyGuide.compare.fixesCome') } : {}),
    },
  ]
}
