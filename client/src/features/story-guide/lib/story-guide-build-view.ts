import type { StoryGuideStatus } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { buildsStartTime } from '@/features/ai/lib/ai-hours'
import {
  storyGuideBuiltLine,
  storyGuideEstimateSentence,
  storyGuideNoticeSentence,
  storyGuideOfferDetail,
  storyGuidePhaseText,
} from './story-guide-copy'
import type { StoryGuidePresentation } from './story-guide-presentation'

const t = i18n.global.t

/**
 * What the Build story guide dialog opened from a book's menu shows. The book page's card decides
 * the same things from the same status; this only says them in one dialog.
 */
export type StoryGuideBuildView =
  /** The first answer is on its way, or the server is still reading the file. */
  | { kind: 'loading' }
  | { kind: 'confirm'; estimate: string | null }
  /** Another copy has a guide that fits most of this one: using it costs nothing, building stays possible. */
  | { kind: 'offer'; sentence: string; canBuild: boolean }
  /** The book cannot be built: too long, another language, story guides off. */
  | { kind: 'refused'; sentence: string; settingsHint: boolean }
  /** A build is queued, running, paused or failed; the book page has its controls. */
  | { kind: 'building'; line: string }
  | { kind: 'built'; line: string | null; improved: boolean }
  /** Nothing to build from: no file a guide can read, or an account the server does not let build. */
  | { kind: 'unavailable' }
  /** The status could not be read; asking again may work. */
  | { kind: 'failed' }

export function storyGuideBuildView(input: {
  answered: boolean
  status: StoryGuideStatus | null
  presentation: StoryGuidePresentation
  /** The person would rather build than use the offered guide. */
  buildInstead?: boolean
}): StoryGuideBuildView {
  const { answered, status, presentation, buildInstead = false } = input
  if (!answered) return { kind: 'loading' }
  if (!status) return { kind: 'failed' }
  if (!status.canManage) return { kind: 'unavailable' }

  if (status.job) {
    for (const row of presentation.rows) {
      if (row.kind === 'waiting') {
        const time = buildsStartTime(row.startsAt)
        return { kind: 'building', line: time ? t('book.detail.storyGuide.waitingForHours', { time }) : t('book.detail.storyGuide.waiting') }
      }
      if (row.kind === 'progress') return { kind: 'building', line: storyGuidePhaseText(row.phase) }
      if (row.kind === 'notice') return { kind: 'building', line: storyGuideNoticeSentence(row.notice) }
    }
    return { kind: 'building', line: t('book.detail.storyGuide.phases.building') }
  }

  if (status.guide) {
    const note = presentation.builtNote
    return { kind: 'built', line: note ? storyGuideBuiltLine(note) : null, improved: presentation.rows.some((row) => row.kind === 'update') }
  }

  for (const row of presentation.rows) {
    if (row.kind === 'buildCard') return { kind: 'confirm', estimate: storyGuideEstimateSentence(status.estimate) }
    if (row.kind === 'offer') {
      if (buildInstead && status.build.allowed) return { kind: 'confirm', estimate: storyGuideEstimateSentence(status.estimate) }
      return { kind: 'offer', sentence: storyGuideOfferDetail(row), canBuild: status.build.allowed }
    }
    if (row.kind === 'checking') return { kind: 'loading' }
    if (row.kind === 'notice') return { kind: 'refused', sentence: storyGuideNoticeSentence(row.notice), settingsHint: row.settingsHint }
  }
  return { kind: 'unavailable' }
}
