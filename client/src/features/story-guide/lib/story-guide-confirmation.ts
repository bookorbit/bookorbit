import type { StoryGuideCopiesChoice, StoryGuideFixesChoice, StoryGuideStatus } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { storyGuideDollars, storyGuideEstimateSentence } from './story-guide-copy'
import type { StoryGuideAction, StoryGuideServerAction } from './story-guide-presentation'

const t = i18n.global.t

/** One button in a confirmation. `cancel` only closes it. */
export interface StoryGuideConfirmationChoice {
  id: string
  label: string
  variant: 'default' | 'destructive' | 'destructive-outline' | 'outline'
  /** What it sends; absent for a button that only closes the dialog. */
  action?: StoryGuideServerAction
  fixes?: StoryGuideFixesChoice
  copies?: StoryGuideCopiesChoice
}

export interface StoryGuideConfirmation {
  title: string
  message: string
  /** A whole sentence of its own under the message: the time, and dollars for admins. */
  estimate: string | null
  /** Stop and delete get the warning mark. */
  destructive: boolean
  choices: StoryGuideConfirmationChoice[]
}

function cancel(label = t('common.cancel')): StoryGuideConfirmationChoice {
  return { id: 'cancel', label, variant: 'outline' }
}

/** A copy follows the guide it came from, unless that one is out of reach: then it is built by itself. */
function rebuildMessage(status: StoryGuideStatus | null): string {
  const guide = status?.guide
  if (guide?.origin === 'copy' && !guide.source) return t('book.detail.storyGuide.confirm.rebuildBodyThisCopy')
  if (guide?.origin === 'import') return t('book.detail.storyGuide.confirm.rebuildBodyImported')
  if ((guide?.copies ?? 0) > 0) return t('book.detail.storyGuide.confirm.rebuildBodyCopies')
  return t('book.detail.storyGuide.confirm.rebuildBody')
}

function deleteMessage(status: StoryGuideStatus | null, others: number): string {
  const state = status?.job?.state
  const jobUnfinished = state !== undefined && state !== 'failed'
  if (others > 0) {
    return jobUnfinished
      ? t('book.detail.storyGuide.confirm.deleteBodyCopiesStopsBuild', { count: others })
      : t('book.detail.storyGuide.confirm.deleteBodyCopies', { count: others })
  }
  return jobUnfinished ? t('book.detail.storyGuide.confirm.deleteBodyStopsBuild') : t('book.detail.storyGuide.confirm.deleteBody')
}

/**
 * What an action asks before it is sent (`ux.md`, Confirmations). Try again and Dismiss ask
 * nothing, so they have none.
 */
export function storyGuideConfirmation(action: StoryGuideAction, status: StoryGuideStatus | null): StoryGuideConfirmation | null {
  switch (action) {
    case 'build':
      return {
        title: t('book.detail.storyGuide.confirm.buildTitle'),
        message: t('book.detail.storyGuide.confirm.buildBody'),
        estimate: storyGuideEstimateSentence(status?.estimate),
        destructive: false,
        choices: [cancel(), { id: 'build', label: t('book.detail.storyGuide.confirm.buildAction'), variant: 'default', action: 'build' }],
      }
    case 'update':
      return {
        title: t('book.detail.storyGuide.confirm.updateTitle'),
        message: t('book.detail.storyGuide.confirm.updateBody'),
        estimate: storyGuideEstimateSentence(status?.updateEstimate),
        destructive: false,
        choices: [cancel(), { id: 'update', label: t('book.detail.storyGuide.confirm.updateAction'), variant: 'default', action: 'update' }],
      }
    case 'rebuild':
      return {
        title: t('book.detail.storyGuide.confirm.rebuildTitle'),
        message: rebuildMessage(status),
        estimate: storyGuideEstimateSentence(status?.estimate),
        destructive: false,
        choices: [cancel(), { id: 'rebuild', label: t('book.detail.storyGuide.confirm.rebuildAction'), variant: 'default', action: 'rebuild' }],
      }
    case 'delete': {
      const guide = status?.guide
      const others = guide?.copies ?? 0
      const choices: StoryGuideConfirmationChoice[] = [
        cancel(),
        { id: 'delete-keep', label: t('book.detail.storyGuide.confirm.deleteKeepFixes'), variant: 'destructive', action: 'delete', fixes: 'keep' },
        {
          id: 'delete-all',
          label: t('book.detail.storyGuide.confirm.deleteWithFixes'),
          variant: 'destructive-outline',
          action: 'delete',
          fixes: 'delete',
        },
      ]
      if (guide?.origin === 'copy' && others > 0) {
        choices.push({
          id: 'delete-this',
          label: t('book.detail.storyGuide.confirm.deleteThisCopy'),
          variant: 'outline',
          action: 'delete',
          fixes: 'keep',
          copies: 'this',
        })
      }
      return {
        title: t('book.detail.storyGuide.confirm.deleteTitle'),
        message: deleteMessage(status, others),
        estimate: null,
        destructive: true,
        choices,
      }
    }
    case 'cancelBuild':
      return {
        title: t('book.detail.storyGuide.confirm.cancelTitle'),
        message:
          status?.job?.kind === 'rebuild'
            ? t('book.detail.storyGuide.confirm.cancelBodyRebuild')
            : t('book.detail.storyGuide.confirm.cancelBodyBuild'),
        estimate: null,
        destructive: true,
        choices: [
          cancel(t('book.detail.storyGuide.confirm.keepBuilding')),
          { id: 'cancel-build', label: t('book.detail.storyGuide.actions.cancelBuild'), variant: 'destructive', action: 'cancelBuild' },
        ],
      }
    case 'keepBuilding': {
      const cost = typeof status?.estimate?.cost === 'number' && status.estimate.cost > 0 ? status.estimate.cost : null
      return {
        title: t('book.detail.storyGuide.confirm.continueTitle'),
        // The pause comes at three times the estimate, and the next one as much again further on.
        message:
          cost !== null
            ? t('book.detail.storyGuide.confirm.continueBodyCost', { cost: storyGuideDollars(cost * 3) })
            : t('book.detail.storyGuide.confirm.continueBody'),
        estimate: null,
        destructive: false,
        choices: [
          { id: 'cancel-build', label: t('book.detail.storyGuide.actions.cancelBuild'), variant: 'destructive', action: 'cancelBuild' },
          { id: 'continue', label: t('book.detail.storyGuide.actions.keepBuilding'), variant: 'default', action: 'keepBuilding' },
        ],
      }
    }
    case 'retry':
    case 'resume':
    case 'dismiss':
    case 'useOffer':
    case 'skipOffer':
    case 'restore':
    case 'export':
    case 'import':
    case 'decideImport':
    case 'howItWorks':
    case 'publish':
    case 'copyLink':
      return null
  }
}
