import type { StoryGuideEstimate } from '@bookorbit/types'

import { quotaResetTime } from '@/features/ai/lib/ai-format'
import { i18n } from '@/i18n'
import { formatDate, formatLanguageName, formatListParts, formatNumber, formatPercent } from '@/i18n/formatters'
import type {
  StoryGuideAction,
  StoryGuideBuiltNote,
  StoryGuideNotice,
  StoryGuidePhase,
  StoryGuideProgressTitle,
  StoryGuideRow,
} from './story-guide-presentation'

const t = i18n.global.t

/** Dollars, as the server prices the AI slots. */
export function storyGuideDollars(dollars: number): string {
  return formatNumber(dollars, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** A cost the caller is shown: absent for managers without the settings permission, null when unpriced. */
function shownCost(estimate: StoryGuideEstimate): number | null {
  return typeof estimate.cost === 'number' ? estimate.cost : null
}

/** Learned minutes; null before a finished build has shown how fast the models are, or on nothing to run. */
function shownMinutes(estimate: StoryGuideEstimate): number | null {
  return typeof estimate.minutes === 'number' && estimate.minutes > 0 ? estimate.minutes : null
}

/** Beside the Build button: "About 6 minutes and $0.10", "About 6 minutes", or the cost alone until a build has finished. */
export function storyGuideEstimateLine(estimate: StoryGuideEstimate | null | undefined): string | null {
  if (!estimate || estimate.minutes === 0) return null
  const minutes = shownMinutes(estimate)
  const cost = shownCost(estimate)
  if (minutes === null) {
    return cost !== null
      ? t('book.detail.storyGuide.estimateCostNoTime', { cost: storyGuideDollars(cost) })
      : t('book.detail.storyGuide.estimateNoTime')
  }
  if (cost !== null) return t('book.detail.storyGuide.estimateWithCost', { count: minutes, cost: storyGuideDollars(cost) })
  return t('book.detail.storyGuide.estimate', { count: minutes })
}

/** Ending a confirmation: "About 6 minutes and $0.10.", "About 6 minutes.", or the cost alone until a build has finished. */
export function storyGuideEstimateSentence(estimate: StoryGuideEstimate | null | undefined): string | null {
  if (!estimate || estimate.minutes === 0) return null
  const minutes = shownMinutes(estimate)
  const cost = shownCost(estimate)
  if (minutes === null) {
    return cost !== null ? t('book.detail.storyGuide.confirm.estimateCostNoTime', { cost: storyGuideDollars(cost) }) : null
  }
  if (cost !== null) return t('book.detail.storyGuide.confirm.estimateWithCost', { count: minutes, cost: storyGuideDollars(cost) })
  return t('book.detail.storyGuide.confirm.estimate', { count: minutes })
}

export function storyGuideActionLabel(action: StoryGuideAction): string {
  switch (action) {
    case 'build':
      return t('book.detail.storyGuide.actions.build')
    case 'update':
      return t('book.detail.storyGuide.actions.update')
    case 'rebuild':
      return t('book.detail.storyGuide.actions.rebuild')
    case 'retry':
      return t('book.detail.storyGuide.actions.retry')
    case 'keepBuilding':
      return t('book.detail.storyGuide.actions.keepBuilding')
    case 'resume':
      return t('book.detail.storyGuide.actions.resume')
    case 'cancelBuild':
      return t('book.detail.storyGuide.actions.cancelBuild')
    case 'dismiss':
      return t('book.detail.storyGuide.actions.dismiss')
    case 'delete':
      return t('book.detail.storyGuide.actions.delete')
    case 'useOffer':
      return t('book.detail.storyGuide.actions.useOffer')
    case 'skipOffer':
      return t('book.detail.storyGuide.actions.skipOffer')
    case 'restore':
      return t('book.detail.storyGuide.actions.restore')
    case 'export':
      return t('book.detail.storyGuide.actions.export')
    case 'import':
      return t('book.detail.storyGuide.actions.import')
    case 'decideImport':
      return t('book.detail.storyGuide.actions.decideImport')
    case 'howItWorks':
      return t('book.detail.storyGuide.actions.howItWorks')
    case 'publish':
      return t('book.detail.storyGuide.actions.publish')
    case 'copyLink':
      return t('book.detail.storyGuide.actions.copyLink')
  }
}

export function storyGuideProgressTitle(title: StoryGuideProgressTitle): string {
  switch (title) {
    case 'storyGuide':
      return t('book.detail.storyGuide.title')
    case 'updating':
      return t('book.detail.storyGuide.updating')
    case 'rebuilding':
      return t('book.detail.storyGuide.rebuilding')
  }
}

export function storyGuidePhaseText(phase: StoryGuidePhase): string {
  switch (phase.kind) {
    case 'reading':
      return t('book.detail.storyGuide.phases.reading')
    case 'findingNames':
      return t('book.detail.storyGuide.phases.findingNames')
    case 'checkingWho':
      return t('book.detail.storyGuide.phases.checkingWho')
    case 'findingTies':
      return t('book.detail.storyGuide.phases.findingTies')
    case 'writing':
      return phase.chapter !== null && phase.total !== null
        ? t('book.detail.storyGuide.phases.writingChapter', { chapter: formatNumber(phase.chapter), total: formatNumber(phase.total) })
        : t('book.detail.storyGuide.phases.writing')
    case 'summarizing':
      return phase.chapter !== null && phase.total !== null
        ? t('book.detail.storyGuide.phases.summarizingChapter', { chapter: formatNumber(phase.chapter), total: formatNumber(phase.total) })
        : t('book.detail.storyGuide.phases.summarizing')
    case 'finishing':
      return t('book.detail.storyGuide.phases.finishing')
    case 'building':
      return t('book.detail.storyGuide.phases.building')
  }
}

/** The server's default longest-book setting, for a `too-long` that somehow came without its limit. */
const DEFAULT_WORD_LIMIT = 400_000

/** "This book is in Portuguese. Story guides support books in English and Spanish.", less what the server did not say. */
function languageSentence(language: string | null, languages: readonly string[]): string {
  if (languages.length === 0) return t('book.detail.storyGuide.reasons.languageUnsupported')
  const supported = formatListParts(languages.map(formatLanguageName))
    .map((part) => part.value)
    .join('')
  const name = language ? formatLanguageName(language) : null
  if (name && name !== language) return t('book.detail.storyGuide.reasons.languageNamed', { language: name, languages: supported })
  return t('book.detail.storyGuide.reasons.language', { languages: supported })
}

export function storyGuideNoticeSentence(notice: StoryGuideNotice): string {
  switch (notice.kind) {
    case 'pausedBudget':
      return t('book.detail.storyGuide.reasons.pausedBudget')
    case 'pausedOverEstimate':
      return t('book.detail.storyGuide.reasons.pausedOverEstimate')
    case 'pausedProviderAuth':
      return t('book.detail.storyGuide.reasons.pausedProviderAuth')
    case 'pausedProviderDown':
      return t('book.detail.storyGuide.reasons.pausedProviderDown')
    case 'pausedQuota': {
      const time = quotaResetTime(notice.until)
      return time ? t('book.detail.storyGuide.reasons.pausedQuotaUntil', { time }) : t('book.detail.storyGuide.reasons.pausedQuota')
    }
    case 'quotaGaveUp':
      return t('book.detail.storyGuide.reasons.quotaGaveUp')
    case 'pausedModelMissing':
      return t('book.detail.storyGuide.reasons.pausedModelMissing')
    case 'pausedSlotEmpty':
      return t('book.detail.storyGuide.reasons.pausedSlotEmpty')
    case 'pausedOff':
      return t('book.detail.storyGuide.reasons.pausedOff')
    case 'pausedUser':
      return t('book.detail.storyGuide.reasons.pausedUser')
    case 'turnedOff':
      return t('book.detail.storyGuide.reasons.turnedOff')
    case 'tooLarge':
      return t('book.detail.storyGuide.reasons.tooLarge')
    case 'tooLong':
      return t('book.detail.storyGuide.reasons.tooLong', { limit: formatNumber(notice.limit ?? DEFAULT_WORD_LIMIT) })
    case 'tooShort':
      return t('book.detail.storyGuide.reasons.tooShort')
    case 'language':
      return languageSentence(notice.language, notice.languages)
    case 'unreadable':
      return t('book.detail.storyGuide.reasons.unreadable')
    case 'lowCoverage':
      return t('book.detail.storyGuide.reasons.lowCoverage')
    case 'requester':
      return t('book.detail.storyGuide.reasons.requester')
    case 'sourceChanged':
      return t('book.detail.storyGuide.reasons.sourceChanged')
    case 'couldNotBuild':
      return t('book.detail.storyGuide.reasons.couldNotBuild')
  }
}

/** A file's format as a person writes it; without one, the word for any file. */
export function storyGuideFormat(format: string | null): string {
  return format ? format.toUpperCase() : t('book.detail.storyGuide.copy.file')
}

/** Chapters named in an offer before the rest are only counted. */
const MISSING_CHAPTERS_NAMED = 3

/** What using another copy's guide would mean here. */
export function storyGuideOfferDetail(offer: Pick<Extract<StoryGuideRow, { kind: 'offer' }>, 'gap' | 'missing'>): string {
  if (!offer.gap) return t('book.detail.storyGuide.offer.close')
  if (offer.missing.length === 0) return t('book.detail.storyGuide.offer.gap')
  const named = offer.missing.slice(0, MISSING_CHAPTERS_NAMED).map((title) => t('book.detail.storyGuide.offer.chapter', { title }))
  const more = offer.missing.length - named.length
  const chapters = formatListParts(more > 0 ? [...named, t('book.detail.storyGuide.offer.more', { count: more })] : named)
    .map((part) => part.value)
    .join('')
  return t('book.detail.storyGuide.offer.missing', { chapters })
}

function sameYear(date: Date, now: Date): boolean {
  return date.getFullYear() === now.getFullYear()
}

function builtDate(builtAt: Date, now: Date): string {
  return formatDate(builtAt, sameYear(builtAt, now) ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

/** A guide covering this share of the book or more is described as the whole book. */
const WHOLE_BOOK_COVERAGE = 0.995

/** "Built Nov 9 with gpt-6-luna and gpt-6.1-terra"; null without a date. */
export function storyGuideBuiltText(note: StoryGuideBuiltNote, now: Date = new Date()): string | null {
  if (!note.builtAt) return null
  const date = builtDate(note.builtAt, now)
  if (note.models.length === 0) return t('book.detail.storyGuide.builtOn', { date })
  const models = formatListParts(note.models)
    .map((part) => part.value)
    .join('')
  return t('book.detail.storyGuide.builtWith', { date, models })
}

/** "Imported Dec 2"; null for a guide that did not come from a file. */
export function storyGuideImportedLine(note: StoryGuideBuiltNote, now: Date = new Date()): string | null {
  return note.importedAt ? t('book.detail.storyGuide.importedOn', { date: builtDate(note.importedAt, now) }) : null
}

/** Which guide can be put back, and until when. */
export function storyGuidePreviousText(
  row: Pick<Extract<StoryGuideRow, { kind: 'previous' }>, 'imported' | 'until'>,
  now: Date = new Date(),
): string {
  if (!row.until) return t(row.imported ? 'book.detail.storyGuide.previous.importedKept' : 'book.detail.storyGuide.previous.earlierKept')
  const date = builtDate(row.until, now)
  return t(row.imported ? 'book.detail.storyGuide.previous.importedUntil' : 'book.detail.storyGuide.previous.earlierUntil', { date })
}

/** The card's status line: ready in the apps, and how much of the book only when it is not all of it. */
export function storyGuideReadyLine(coverage: number | null): string {
  if (coverage === null || coverage >= WHOLE_BOOK_COVERAGE) return t('book.detail.storyGuide.ready')
  return t('book.detail.storyGuide.readyPartial', { percent: formatPercent(coverage) })
}

/** "Built Nov 9": the one line about when that a manager's card keeps. Null without a date. */
export function storyGuideBuiltShort(note: StoryGuideBuiltNote, now: Date = new Date()): string | null {
  return note.builtAt ? t('book.detail.storyGuide.builtShort', { date: builtDate(note.builtAt, now) }) : null
}

/** Under the title of the dialog about the guide: the book, how much of it the guide covers, and when it was built. */
export function storyGuideHowDescription(title: string, coverage: number | null, builtAt: Date | null, now: Date = new Date()): string {
  if (!builtAt) return title
  const covers =
    coverage === null || coverage >= WHOLE_BOOK_COVERAGE
      ? t('book.detail.storyGuide.howItWorks.coversWhole')
      : t('book.detail.storyGuide.howItWorks.coversPart', { percent: formatPercent(coverage) })
  return t('book.detail.storyGuide.howItWorks.description', { title, covers, date: builtDate(builtAt, now) })
}

/** The date and coverage of a built guide, with coverage first in the compact card. */
export function storyGuideBuiltLine(note: StoryGuideBuiltNote, now: Date = new Date(), layout: 'standard' | 'compact' = 'standard'): string | null {
  if (!note.builtAt) return null
  const date = builtDate(note.builtAt, now)
  if (note.coverage === null) return t('book.detail.storyGuide.builtOn', { date })
  if (note.coverage >= WHOLE_BOOK_COVERAGE) {
    return t(layout === 'compact' ? 'book.detail.storyGuide.cardWholeBook' : 'book.detail.storyGuide.builtWholeBook', { date })
  }
  return t(layout === 'compact' ? 'book.detail.storyGuide.cardPartOfBook' : 'book.detail.storyGuide.builtPartOfBook', {
    date,
    percent: formatPercent(note.coverage),
  })
}
