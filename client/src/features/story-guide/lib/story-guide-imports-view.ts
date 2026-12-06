import type { StoryGuideImport, StoryGuideImportsChanged } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { formatConjunctionList, formatDate, formatNumber } from '@/i18n/formatters'
import { storyGuideImportAnswer } from './story-guide-import-view'

const t = i18n.global.t
const say = (key: string, values: Record<string, unknown> = {}) => t(`storyGuideImports.row.${key}`, values)

export type StoryGuideImportTone = 'ask' | 'waiting' | 'refused' | 'added' | 'same'
export type StoryGuideImportRowAction = 'compare' | 'review' | 'pick' | 'again' | 'putBack'

/** One import in the list of all of them. */
export interface StoryGuideImportRowView {
  title: string
  byline: string | null
  image: string | null
  /** Its page, when the book is here. */
  bookId: number | null
  tone: StoryGuideImportTone
  text: string
  /** More about it than a row has room for. */
  hint: string | null
  date: string | null
  action: StoryGuideImportRowAction | null
}

function day(value: string): string {
  const date = new Date(value)
  const year = date.getFullYear() === new Date().getFullYear() ? {} : ({ year: 'numeric' } as const)
  return formatDate(date, { month: 'short', day: 'numeric', ...year })
}

function chooseText({ compare, guide, fit }: StoryGuideImport): string {
  if (compare && guide) {
    const { current } = compare
    return say('hasGuide', {
      people: formatNumber(current.people),
      newPeople: formatNumber(guide.people),
      ties: formatNumber(current.ties),
      newTies: formatNumber(guide.ties),
    })
  }
  const [chapter] = fit?.missing ?? []
  if (!chapter) return say('fitsMost')
  const others = fit!.missing.length - 1
  const named = t('book.detail.storyGuide.offer.chapter', { title: chapter })
  return say('missing', {
    chapters: others > 0 ? formatConjunctionList([named, t('book.detail.storyGuide.offer.more', { count: others })]) : named,
  })
}

function waitingText({ reason, book }: StoryGuideImport): string {
  const title = book?.title?.trim()
  switch (reason) {
    case 'building':
      return say('building')
    case 'no-match':
    case 'box-set':
    case 'unreadable':
      return title ? say(`picked.${reason}`, { title }) : say('notHere')
    default:
      return say('notHere')
  }
}

function doneText({ status, fixesAdded = 0, previous, superseded }: StoryGuideImport): string {
  if (status === 'kept') return say('kept')
  if (status === 'unchanged') return fixesAdded > 0 ? say('unchangedFixes', { count: fixesAdded }) : say('unchanged')
  if (superseded) return say('superseded')
  if (previous) return say('replaced')
  return fixesAdded > 0 ? say('addedFixes', { count: fixesAdded }) : say('added')
}

export function storyGuideImportRow(item: StoryGuideImport): StoryGuideImportRowView {
  const { status, reason, source, guide } = item
  // While it waits, the book it was made for counts, not one that was tried for it.
  const book = status === 'waiting' && reason !== 'building' ? null : item.book
  const authors = source?.authors.filter((author) => author.trim()) ?? []
  const row = {
    title: book?.title?.trim() || source?.title?.trim() || item.fileName,
    byline: (book ? book.byline : null) ?? (authors.length > 0 ? formatConjunctionList(authors) : null),
    image: book?.image ?? null,
    bookId: book?.bookId ?? null,
    date: guide ? say('built', { date: day(guide.builtAt) }) : null,
    hint: null,
  }
  switch (status) {
    case 'choose':
      return { ...row, tone: 'ask', text: chooseText(item), action: item.compare ? 'compare' : 'review' }
    case 'waiting':
      return { ...row, tone: 'waiting', text: waitingText(item), date: say('since', { date: day(item.createdAt) }), action: 'pick' }
    case 'refused': {
      const { title, body, action } = storyGuideImportAnswer(item)
      return { ...row, tone: 'refused', text: title, hint: body, action: action === 'again' && book ? 'again' : null }
    }
    default:
      return { ...row, tone: status === 'attached' ? 'added' : 'same', text: doneText(item), action: item.previous ? 'putBack' : null }
  }
}

/** How many were changed, or that there was nothing left to change. */
export function storyGuideChangedText(what: 'used' | 'kept' | 'removed', { changed }: StoryGuideImportsChanged): string {
  return t(`storyGuideImports.changed.${what}`, { count: changed })
}
