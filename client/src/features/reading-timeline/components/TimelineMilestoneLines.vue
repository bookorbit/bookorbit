<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Star } from '@lucide/vue'
import type { ReadingTimelineMilestone, ReadingTimelineMilestoneKind } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import TimelineCover from './TimelineCover.vue'
import TimelineCoverPile from './TimelineCoverPile.vue'
import TimelineLine from './TimelineLine.vue'
import { MILESTONE_ICONS, milestoneVerbKey } from '../lib/milestones'
import { useTimelineContext } from '../lib/timeline-context'

/** Reads that began or ended on a day with no sitting to carry them. More than three of a kind share one line. */
const LINES_MAX = 3
const KINDS: ReadingTimelineMilestoneKind[] = ['completed', 'skimmed', 'abandoned', 'started']

const props = defineProps<{ milestones: ReadingTimelineMilestone[]; day: string }>()

const { t } = useI18n()
const { isOpen, bookOf } = useTimelineContext()

const groups = computed(() =>
  KINDS.map((kind) => {
    const entries = props.milestones.filter((entry) => entry.kind === kind)
    const openKey = `${props.day}/${kind}`
    return { kind, entries, openKey, folded: entries.length > LINES_MAX, open: isOpen(openKey) }
  }).filter((group) => group.entries.length > 0),
)

function titleOf(entry: ReadingTimelineMilestone): string {
  return bookOf(entry.bookId)?.title ?? entry.title ?? t('readingTimeline.row.untitled')
}

function daysOf(entry: ReadingTimelineMilestone): string {
  return entry.kind !== 'started' && entry.days ? t('readingTimeline.milestone.inDays', { count: entry.days }) : ''
}
</script>

<template>
  <template v-for="group in groups" :key="group.kind">
    <template v-if="group.folded">
      <li class="border-t border-border/55 first:border-t-0">
        <TimelineLine :icon="MILESTONE_ICONS[group.kind]" :tone="group.kind === 'completed' ? 'primary' : undefined" :open-key="group.openKey">
          <i18n-t :keypath="`readingTimeline.milestone.line.${group.kind}`" tag="span" scope="global">
            <template #title
              ><b>{{ t('readingTimeline.row.books', { count: group.entries.length }) }}</b></template
            >
          </i18n-t>
          <TimelineCoverPile :book-ids="group.entries.map((entry) => entry.bookId)" />
        </TimelineLine>
      </li>
      <li v-if="group.open" class="ps-12 pe-1 pb-2.5 @xl:ps-[82px] @xl:pe-2.5">
        <ul>
          <li v-for="entry in group.entries" :key="entry.attemptId" class="flex min-h-9 items-center gap-2.5 text-[12.5px] @xl:min-h-[30px]">
            <TimelineCover :book-id="entry.bookId" class="h-6 w-4 text-[8px]" />
            <span class="min-w-0 flex-1 text-foreground">{{ titleOf(entry) }}</span>
            <span class="flex items-center gap-2 text-[11.5px] whitespace-nowrap text-muted-foreground tabular-nums">
              <span v-if="entry.rating !== null" class="inline-flex items-center gap-0.5 font-bold text-foreground">
                <Star class="size-[11px] fill-current text-warning" aria-hidden="true" />{{ formatNumber(entry.rating)
                }}<span class="sr-only">{{ t('readingTimeline.milestone.stars') }}</span>
              </span>
              {{ daysOf(entry) }}
            </span>
          </li>
        </ul>
      </li>
    </template>
    <template v-else>
      <li v-for="entry in group.entries" :key="entry.attemptId" class="border-t border-border/55 first:border-t-0">
        <TimelineLine :icon="MILESTONE_ICONS[entry.kind]" :tone="entry.kind === 'completed' ? 'primary' : undefined">
          <i18n-t :keypath="`readingTimeline.milestone.line.${milestoneVerbKey(entry)}`" tag="span" scope="global">
            <template #title
              ><b>{{ titleOf(entry) }}</b></template
            >
          </i18n-t>
          <template #end>
            <span v-if="entry.rating !== null" class="inline-flex items-center gap-0.5 font-bold text-foreground">
              <Star class="size-[11px] fill-current text-warning" aria-hidden="true" />{{ formatNumber(entry.rating)
              }}<span class="sr-only">{{ t('readingTimeline.milestone.stars') }}</span>
            </span>
            {{ daysOf(entry) }}
          </template>
        </TimelineLine>
      </li>
    </template>
  </template>
</template>
