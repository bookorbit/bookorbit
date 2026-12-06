import type { StoryGuideCounts } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { formatNumber } from '@/i18n/formatters'

const t = i18n.global.t

export type StoryGuideCountKind = keyof StoryGuideCounts

/** In the order the card shows them. */
export const STORY_GUIDE_COUNT_KINDS: readonly StoryGuideCountKind[] = ['people', 'places', 'terms', 'ties', 'summaries']

/** Up to this many are written in full; more are shortened so a row of counts keeps its width. */
const WRITTEN_IN_FULL_MAX = 999

export interface StoryGuideCountItem {
  kind: StoryGuideCountKind
  count: number
  /** The number as the card writes it. */
  value: string
  /** The word under it: "People", "Places". */
  label: string
  /** The whole phrase, for a tooltip and for screen readers: "29 people". */
  phrase: string
}

/**
 * What a guide holds, one item for each kind it holds any of. A kind with none is left out: "0 ties" reads
 * as a fault in the guide, when it is a short story, or one built before chapter summaries.
 */
export function storyGuideCountItems(counts: StoryGuideCounts | null | undefined): StoryGuideCountItem[] {
  if (!counts) return []
  const items: StoryGuideCountItem[] = []
  for (const kind of STORY_GUIDE_COUNT_KINDS) {
    const count = counts[kind]
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 1) continue
    items.push({
      kind,
      count,
      value: formatNumber(count, count > WRITTEN_IN_FULL_MAX ? { notation: 'compact' } : {}),
      label: t(`book.detail.storyGuide.counts.${kind}`, { count }),
      phrase: t(`book.detail.storyGuide.facts.${kind}`, { count }),
    })
  }
  return items
}
