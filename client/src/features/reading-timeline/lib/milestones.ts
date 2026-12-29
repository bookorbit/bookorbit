import type { Component } from 'vue'
import { BookMinus, BookOpenCheck, Eye, Play } from '@lucide/vue'
import type { ReadingTimelineMilestone, ReadingTimelineMilestoneKind } from '@bookorbit/types'

export const MILESTONE_ICONS: Record<ReadingTimelineMilestoneKind, Component> = {
  started: Play,
  completed: BookOpenCheck,
  skimmed: Eye,
  abandoned: BookMinus,
}

/** Message key for the milestone's word: a reread is started again. */
export function milestoneVerbKey(milestone: Pick<ReadingTimelineMilestone, 'kind' | 'earlierReads'>): string {
  return milestone.kind === 'started' && milestone.earlierReads > 0 ? 'startedAgain' : milestone.kind
}
