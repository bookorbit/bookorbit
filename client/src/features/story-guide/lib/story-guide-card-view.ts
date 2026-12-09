import type { StoryGuideEstimate, StoryGuideStatus } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { formatDate, formatLanguageName, formatNumber, formatPercent } from '@/i18n/formatters'
import {
  storyGuideDollars,
  storyGuideEstimateLine,
  storyGuideNoticeSentence,
  storyGuidePhaseText,
  storyGuidePreviousText,
  storyGuideReadyLine,
} from './story-guide-copy'
import {
  storyGuideFraction,
  type StoryGuideAction,
  type StoryGuideNotice,
  type StoryGuidePhase,
  type StoryGuidePresentation,
  type StoryGuideProgressTitle,
  type StoryGuideReaderReady,
  type StoryGuideRow,
} from './story-guide-presentation'

const t = i18n.global.t

type Row<K extends StoryGuideRow['kind']> = Extract<StoryGuideRow, { kind: K }>

/** The tile's colour: grey for nothing yet, the accent for working or ready, amber when it needs someone, red when it failed. */
export type StoryGuideCardTone = 'neutral' | 'primary' | 'warning' | 'destructive'
export type StoryGuideCardIcon = 'galaxy' | 'sparkles' | 'download' | 'ban' | 'copy' | 'clock' | 'pause' | 'alert' | 'loader'
/** The dot before the status line: ready, building, or ready with an update waiting. */
export type StoryGuideCardDot = 'ready' | 'building' | 'update'

export type StoryGuideCardState =
  | 'checking'
  | 'notBuilt'
  | 'importOnly'
  | 'cantBuild'
  | 'offer'
  | 'waiting'
  | 'building'
  | 'paused'
  | 'failed'
  | 'importChecking'
  | 'importWaiting'
  | 'ready'
  | 'previous'
  | 'update'
  | 'readerReady'
  | 'readerBuilding'

/** The one thing under the header: what to do now, how far a build has got, or what the guide holds. */
export type StoryGuideCardStrip =
  | { kind: 'build'; row: Row<'buildCard'>; note: string | null; noteTitle: string | null }
  | { kind: 'importCard'; row: Row<'importCard'> }
  | { kind: 'notice'; row: Row<'notice'>; note: string | null; still: boolean; tryNow: boolean }
  | { kind: 'progress'; row: Row<'progress'>; phase: string; phaseFull: string; timeLeft: string | null }
  | { kind: 'update'; note: string | null; noteTitle: string | null }
  | { kind: 'offer'; row: Row<'offer'> }
  | { kind: 'pendingImport'; row: Row<'pendingImport'>; note: string }
  | { kind: 'previous'; row: Row<'previous'> }
  | { kind: 'counts' }

export interface StoryGuideCardView {
  state: StoryGuideCardState
  tone: StoryGuideCardTone
  icon: StoryGuideCardIcon
  /** The icon itself turns: something is being checked. */
  spin: boolean
  /** The ring around the tile turns: a guide is being built. */
  orbit: boolean
  /** An update is available. */
  pip: boolean
  dot: StoryGuideCardDot | null
  /** About 24 characters at most, so it never wraps beside the tile. */
  line: string
  /** Why the card needs someone; only then. */
  why: string | null
  /** The why opens the parts another copy misses. */
  whyOpensOffer: boolean
  /** The whole sentence behind the short lines, for a tooltip and for screen readers. */
  detail: string | null
  strip: StoryGuideCardStrip | null
  /** Asks of a row that lost the strip to another, so they stay in reach from the menu. */
  menuExtras: StoryGuideAction[]
  /** Changes are announced: they come from the server, not from a running build's progress. */
  live: boolean
  /** The test id the line's element had before the card had one status line. */
  lineTestId: string | null
}

export interface StoryGuideCardInput {
  presentation: StoryGuidePresentation
  status: StoryGuideStatus | null
  reader: StoryGuideReaderReady | { kind: 'building' } | null
  now?: Date
}

/** The server's default longest-book setting, for a `too-long` that came without its limit. */
const DEFAULT_WORD_LIMIT = 400_000

const DAY_MS = 86_400_000
/** A reset closer than this is named by weekday and time; anything later by its date. */
const WEEKDAY_RANGE_MS = 6 * DAY_MS

function shortDate(date: Date): string {
  return formatDate(date, { month: 'short', day: 'numeric' })
}

/** "4:00 PM" today, "Tue 4:00 PM" this week, "Dec 20" later; null for a time that has passed. */
function untilTime(value: string | null, now: Date): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.getTime() <= now.getTime()) return null
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
  if (date.toDateString() === now.toDateString()) return formatDate(date, time)
  if (date.getTime() - now.getTime() < WEEKDAY_RANGE_MS) return formatDate(date, { weekday: 'short', ...time })
  return shortDate(date)
}

function shownMinutes(estimate: StoryGuideEstimate): number | null {
  return typeof estimate.minutes === 'number' && estimate.minutes > 0 ? estimate.minutes : null
}

/** "About 13 min · $0.17" beside Build, and "17 min · $0.25" beside Update. */
function estimateNote(estimate: StoryGuideEstimate | null | undefined, form: 'build' | 'update'): string | null {
  if (!estimate || estimate.minutes === 0) return null
  const minutes = shownMinutes(estimate)
  const cost = typeof estimate.cost === 'number' ? storyGuideDollars(estimate.cost) : null
  if (minutes === null) return cost !== null ? t('book.detail.storyGuide.card.estimateCost', { cost }) : null
  if (form === 'build') {
    return cost !== null
      ? t('book.detail.storyGuide.card.estimateWithCost', { count: minutes, cost })
      : t('book.detail.storyGuide.card.estimate', { count: minutes })
  }
  return cost !== null
    ? t('book.detail.storyGuide.card.updateEstimateWithCost', { count: minutes, cost })
    : t('book.detail.storyGuide.card.updateEstimate', { count: minutes })
}

/** The step a build is on, short enough to share a row with the time left. */
function phaseShort(phase: StoryGuidePhase): string {
  if (phase.kind === 'writing' && phase.chapter !== null && phase.total !== null) {
    return t('book.detail.storyGuide.card.writingChapter', { chapter: formatNumber(phase.chapter), total: formatNumber(phase.total) })
  }
  if (phase.kind === 'summarizing' && phase.chapter !== null && phase.total !== null) {
    return t('book.detail.storyGuide.card.summarizingChapter', { chapter: formatNumber(phase.chapter), total: formatNumber(phase.total) })
  }
  return storyGuidePhaseText(phase)
}

/** Why a job waits or stopped, in a few words. */
export function storyGuideNoticeShort(notice: StoryGuideNotice): string | null {
  switch (notice.kind) {
    case 'pausedBudget':
      return t('book.detail.storyGuide.card.reasons.pausedBudget')
    case 'pausedOverEstimate':
      return t('book.detail.storyGuide.card.reasons.pausedOverEstimate')
    case 'pausedProviderAuth':
      return t('book.detail.storyGuide.card.reasons.pausedProviderAuth')
    case 'pausedProviderDown':
      return t('book.detail.storyGuide.card.reasons.pausedProviderDown')
    case 'pausedQuota':
      return t('book.detail.storyGuide.card.reasons.pausedQuota')
    case 'quotaGaveUp':
      return t('book.detail.storyGuide.card.reasons.quotaGaveUp')
    case 'pausedModelMissing':
      return t('book.detail.storyGuide.card.reasons.pausedModelMissing')
    case 'pausedSlotEmpty':
      return t('book.detail.storyGuide.card.reasons.pausedSlotEmpty')
    case 'pausedOff':
      return t('book.detail.storyGuide.card.reasons.pausedOff')
    case 'pausedUser':
      return t('book.detail.storyGuide.card.reasons.pausedUser')
    case 'lowCoverage':
      return t('book.detail.storyGuide.card.reasons.lowCoverage')
    case 'requester':
      return t('book.detail.storyGuide.card.reasons.requester')
    case 'sourceChanged':
      return t('book.detail.storyGuide.card.reasons.sourceChanged')
    case 'unreadable':
      return t('book.detail.storyGuide.card.reasons.unreadable')
    case 'tooLong':
      return t('book.detail.storyGuide.card.reasons.tooLong', { limit: formatNumber(notice.limit ?? DEFAULT_WORD_LIMIT) })
    case 'language': {
      const name = notice.language ? formatLanguageName(notice.language) : null
      return name && name !== notice.language ? t('book.detail.storyGuide.card.reasons.language', { language: name }) : null
    }
    case 'turnedOff':
    case 'tooLarge':
    case 'tooShort':
      return null
    case 'couldNotBuild':
      return t('book.detail.storyGuide.card.reasons.couldNotBuild')
  }
}

/** Why a book cannot be built at all, as the status line says it. */
function refusalLine(notice: StoryGuideNotice): string {
  switch (notice.kind) {
    case 'turnedOff':
      return t('book.detail.storyGuide.card.aiOff')
    case 'tooLarge':
      return t('book.detail.storyGuide.card.tooLarge')
    case 'tooLong':
      return t('book.detail.storyGuide.card.tooLong')
    case 'tooShort':
      return t('book.detail.storyGuide.card.tooShort')
    case 'language':
      return t('book.detail.storyGuide.card.language')
    case 'unreadable':
      return t('book.detail.storyGuide.card.unreadable')
    default:
      return t('book.detail.storyGuide.card.cantBuild')
  }
}

/** A refusal's reason line only adds what its status line cannot say. */
function refusalWhy(notice: StoryGuideNotice): string | null {
  return notice.kind === 'tooLong' || notice.kind === 'language' ? storyGuideNoticeShort(notice) : null
}

function pausedLine(title: StoryGuideProgressTitle, fraction: number | null): string {
  const percent = fraction !== null ? formatPercent(fraction) : null
  switch (title) {
    case 'storyGuide':
      return percent ? t('book.detail.storyGuide.card.pausedAt', { percent }) : t('book.detail.storyGuide.card.paused')
    case 'updating':
      return percent ? t('book.detail.storyGuide.card.updatePausedAt', { percent }) : t('book.detail.storyGuide.card.updatePaused')
    case 'rebuilding':
      return percent ? t('book.detail.storyGuide.card.rebuildPausedAt', { percent }) : t('book.detail.storyGuide.card.rebuildPaused')
  }
}

function failedLine(title: StoryGuideProgressTitle): string {
  switch (title) {
    case 'storyGuide':
      return t('book.detail.storyGuide.card.buildFailed')
    case 'updating':
      return t('book.detail.storyGuide.card.updateFailed')
    case 'rebuilding':
      return t('book.detail.storyGuide.card.rebuildFailed')
  }
}

function offerWhy(row: Row<'offer'>): string {
  if (!row.gap) return t('book.detail.storyGuide.card.offerClose')
  if (row.missing.length === 0) return t('book.detail.storyGuide.card.offerGap')
  return t('book.detail.storyGuide.card.offerMissing', { count: row.missing.length })
}

function previousWhy(row: Row<'previous'>): string {
  if (!row.until) return t(row.imported ? 'book.detail.storyGuide.card.importStillKept' : 'book.detail.storyGuide.card.earlierStillKept')
  const date = shortDate(row.until)
  return t(row.imported ? 'book.detail.storyGuide.card.importKeptTo' : 'book.detail.storyGuide.card.earlierKeptTo', { date })
}

function find<K extends StoryGuideRow['kind']>(rows: readonly StoryGuideRow[], kind: K): Row<K> | undefined {
  return rows.find((row): row is Row<K> => row.kind === kind)
}

const VIEW_DEFAULTS = {
  spin: false,
  orbit: false,
  pip: false,
  dot: null,
  why: null,
  whyOpensOffer: false,
  detail: null,
  strip: null,
  live: false,
} satisfies Partial<StoryGuideCardView>

type ViewParts = Omit<StoryGuideCardView, keyof typeof VIEW_DEFAULTS | 'menuExtras' | 'lineTestId'> & Partial<StoryGuideCardView>

function lineTestId(view: Pick<StoryGuideCardView, 'state' | 'dot'>): string | null {
  if (view.dot === 'ready' || view.dot === 'update') return 'story-guide-ready'
  if (view.state === 'waiting') return 'story-guide-waiting'
  if (view.state === 'readerBuilding') return 'story-guide-reader-building'
  return null
}

function view(parts: ViewParts): StoryGuideCardView {
  const built = { ...VIEW_DEFAULTS, menuExtras: [], lineTestId: null, ...parts }
  return { ...built, lineTestId: lineTestId(built) }
}

/** The header and the one strip of the book page's card for one status. */
export function storyGuideCardView({ presentation, status, reader, now = new Date() }: StoryGuideCardInput): StoryGuideCardView {
  if (reader?.kind === 'ready') {
    return view({
      state: 'readerReady',
      tone: 'primary',
      icon: 'galaxy',
      dot: 'ready',
      line: storyGuideReadyLine(reader.coverage),
      strip: { kind: 'counts' },
    })
  }
  if (reader?.kind === 'building') {
    return view({
      state: 'readerBuilding',
      tone: 'primary',
      icon: 'galaxy',
      orbit: true,
      line: t('book.detail.storyGuide.card.readerBuilding'),
      detail: t('book.detail.storyGuide.memberBuildingHint'),
      live: true,
    })
  }

  const rows = presentation.rows
  const note = presentation.builtNote
  const hasGuide = note !== null
  const job = status?.job ?? null
  const pip = find(rows, 'update') !== undefined
  const counts: StoryGuideCardStrip | null = hasGuide ? { kind: 'counts' } : null
  const pending = find(rows, 'pendingImport')
  const previous = find(rows, 'previous')

  /** The rows whose own buttons the chosen strip leaves out, for the menu. */
  const extras = (shown: StoryGuideRow | null): StoryGuideAction[] => {
    const actions: StoryGuideAction[] = []
    if (pending && !pending.checking && shown !== pending) actions.push('decideImport')
    if (previous && shown !== previous) actions.push('restore')
    return actions
  }

  if (find(rows, 'checking')) {
    return view({
      state: 'checking',
      tone: 'neutral',
      icon: 'loader',
      spin: true,
      line: t('book.detail.storyGuide.card.checking'),
      live: true,
      menuExtras: extras(null),
    })
  }

  const jobRow = job
    ? rows.find(
        (row): row is Row<'waiting'> | Row<'progress'> | Row<'notice'> => row.kind === 'waiting' || row.kind === 'progress' || row.kind === 'notice',
      )
    : undefined
  if (job && jobRow) {
    const menuExtras = extras(jobRow)
    if (jobRow.kind === 'waiting') {
      if (jobRow.title === 'storyGuide') {
        return view({
          state: 'waiting',
          tone: 'primary',
          icon: 'clock',
          line:
            jobRow.ahead !== null ? t('book.detail.storyGuide.card.queuedAhead', { count: jobRow.ahead }) : t('book.detail.storyGuide.card.queued'),
          menuExtras,
        })
      }
      return view({
        state: 'waiting',
        tone: 'primary',
        icon: 'galaxy',
        pip,
        dot: 'ready',
        line: t(jobRow.title === 'updating' ? 'book.detail.storyGuide.card.updateQueued' : 'book.detail.storyGuide.card.rebuildQueued'),
        detail: jobRow.ahead !== null ? t('book.detail.storyGuide.ahead', { count: jobRow.ahead }) : null,
        strip: counts,
        menuExtras,
      })
    }
    if (jobRow.kind === 'progress') {
      const percent = jobRow.fraction !== null ? formatPercent(jobRow.fraction) : null
      const fresh = jobRow.title === 'storyGuide'
      return view({
        state: 'building',
        tone: 'primary',
        icon: 'galaxy',
        orbit: true,
        pip,
        dot: fresh ? 'building' : 'ready',
        line: fresh
          ? percent
            ? t('book.detail.storyGuide.card.building', { percent })
            : t('book.detail.storyGuide.card.buildingStarted')
          : t(jobRow.title === 'updating' ? 'book.detail.storyGuide.card.updating' : 'book.detail.storyGuide.card.rebuilding'),
        strip: {
          kind: 'progress',
          row: jobRow,
          phase: phaseShort(jobRow.phase),
          phaseFull: storyGuidePhaseText(jobRow.phase),
          timeLeft:
            jobRow.minutesLeft !== null ? t('book.detail.storyGuide.card.minutesLeft', { count: Math.max(1, Math.round(jobRow.minutesLeft)) }) : null,
        },
        menuExtras,
      })
    }
    const notice = jobRow.notice
    const detail = storyGuideNoticeSentence(notice)
    if (job.state === 'paused') {
      const until = notice.kind === 'pausedQuota' ? untilTime(notice.until, now) : null
      const waitsByItself = notice.kind === 'pausedQuota' || notice.kind === 'pausedProviderDown'
      return view({
        state: 'paused',
        tone: 'warning',
        icon: 'pause',
        line: until ? t('book.detail.storyGuide.card.pausedUntil', { time: until }) : pausedLine(jobRow.title, storyGuideFraction(job)),
        why: storyGuideNoticeShort(notice),
        detail,
        strip: {
          kind: 'notice',
          row: jobRow,
          still: jobRow.stillTheCase,
          note: jobRow.stillTheCase
            ? t('book.detail.storyGuide.stillTheCase')
            : waitsByItself
              ? t('book.detail.storyGuide.card.resumesOnItsOwn')
              : null,
          tryNow: notice.kind === 'pausedQuota',
        },
        live: true,
        menuExtras,
      })
    }
    return view({
      state: 'failed',
      tone: 'destructive',
      icon: 'alert',
      line: failedLine(jobRow.title),
      why: storyGuideNoticeShort(notice),
      detail,
      strip: { kind: 'notice', row: jobRow, still: false, note: null, tryNow: false },
      live: true,
      menuExtras,
    })
  }

  if (pending) {
    if (pending.checking) {
      return view({
        state: 'importChecking',
        tone: 'primary',
        icon: 'loader',
        spin: true,
        pip,
        dot: hasGuide ? 'ready' : null,
        line: t(hasGuide ? 'book.detail.storyGuide.card.readyCheckingImport' : 'book.detail.storyGuide.card.checkingImport'),
        strip: counts,
        live: true,
        menuExtras: extras(pending),
      })
    }
    return view({
      state: 'importWaiting',
      tone: 'warning',
      icon: 'download',
      pip,
      line: t('book.detail.storyGuide.card.importWaiting'),
      detail: t('book.detail.storyGuide.import.waiting'),
      strip: {
        kind: 'pendingImport',
        row: pending,
        note: t(pending.hasGuide ? 'book.detail.storyGuide.card.notInUseYet' : 'book.detail.storyGuide.card.hiddenUntilChosen'),
      },
      live: true,
      menuExtras: extras(pending),
    })
  }

  const offer = find(rows, 'offer')
  if (offer) {
    return view({
      state: 'offer',
      tone: 'primary',
      icon: 'copy',
      line: t(offer.from.book ? 'book.detail.storyGuide.card.anotherCopy' : 'book.detail.storyGuide.card.anotherFile'),
      why: offerWhy(offer),
      whyOpensOffer: true,
      strip: { kind: 'offer', row: offer },
      menuExtras: extras(offer),
    })
  }

  const buildCard = find(rows, 'buildCard')
  if (buildCard) {
    return view({
      state: 'notBuilt',
      tone: 'neutral',
      icon: 'sparkles',
      line: t('book.detail.storyGuide.card.notBuilt'),
      detail: t('book.detail.storyGuide.cardSummary'),
      strip: {
        kind: 'build',
        row: buildCard,
        note: estimateNote(buildCard.estimate, 'build'),
        noteTitle: storyGuideEstimateLine(buildCard.estimate),
      },
      menuExtras: extras(buildCard),
    })
  }

  const importCard = find(rows, 'importCard')
  if (importCard) {
    return view({
      state: 'importOnly',
      tone: 'neutral',
      icon: 'download',
      line: t('book.detail.storyGuide.card.aiOff'),
      detail: t('book.detail.storyGuide.import.cardHint'),
      strip: { kind: 'importCard', row: importCard },
      menuExtras: extras(importCard),
    })
  }

  const refusal = find(rows, 'notice')
  if (refusal) {
    return view({
      state: 'cantBuild',
      tone: 'neutral',
      icon: 'ban',
      line: refusalLine(refusal.notice),
      why: refusalWhy(refusal.notice),
      detail: storyGuideNoticeSentence(refusal.notice),
      strip: refusal.actions.length > 0 ? { kind: 'notice', row: refusal, still: false, note: null, tryNow: false } : null,
      live: true,
      menuExtras: extras(refusal),
    })
  }

  if (previous && note) {
    return view({
      state: 'previous',
      tone: 'primary',
      icon: 'galaxy',
      pip,
      dot: 'ready',
      line: note.importedAt
        ? t('book.detail.storyGuide.card.readyImported', { date: shortDate(note.importedAt) })
        : storyGuideReadyLine(note.coverage),
      why: previousWhy(previous),
      detail: storyGuidePreviousText(previous, now),
      strip: { kind: 'previous', row: previous },
      menuExtras: extras(previous),
    })
  }

  if (pip && note) {
    const estimate = status?.updateEstimate
    return view({
      state: 'update',
      tone: 'primary',
      icon: 'galaxy',
      pip,
      dot: 'update',
      line: t('book.detail.storyGuide.card.readyUpdate'),
      detail: t('book.detail.storyGuide.updateAvailable'),
      strip: { kind: 'update', note: estimateNote(estimate, 'update'), noteTitle: storyGuideEstimateLine(estimate) },
      menuExtras: extras(null),
    })
  }

  if (note) {
    return view({
      state: 'ready',
      tone: 'primary',
      icon: 'galaxy',
      dot: 'ready',
      line: storyGuideReadyLine(note.coverage),
      strip: counts,
      menuExtras: extras(null),
    })
  }

  return view({ state: 'notBuilt', tone: 'neutral', icon: 'sparkles', line: t('book.detail.storyGuide.card.notBuilt'), menuExtras: extras(null) })
}
