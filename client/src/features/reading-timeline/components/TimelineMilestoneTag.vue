<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Star } from '@lucide/vue'
import type { ReadingTimelineMilestone } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { MILESTONE_ICONS, milestoneVerbKey } from '../lib/milestones'

const props = defineProps<{ milestone: ReadingTimelineMilestone }>()

const { t } = useI18n()
const ended = computed(() => props.milestone.kind !== 'started')
const tone = computed(() => {
  if (props.milestone.kind === 'started') return 'border-border text-foreground'
  return props.milestone.kind === 'completed' ? 'border-transparent bg-primary/14 text-primary' : 'border-transparent bg-muted text-foreground'
})
const label = computed(() => t(`readingTimeline.milestone.${milestoneVerbKey(props.milestone)}`))
const longLabel = computed(() =>
  ended.value && props.milestone.days ? t(`readingTimeline.milestone.${props.milestone.kind}InDays`, { count: props.milestone.days }) : label.value,
)
</script>

<template>
  <span class="inline-flex h-[17px] shrink-0 items-center gap-1 rounded-full border px-1.5 text-[10.5px] font-[650] whitespace-nowrap" :class="tone">
    <component :is="MILESTONE_ICONS[milestone.kind]" class="hidden size-[11px] @xl:block" aria-hidden="true" />
    <span class="@xl:hidden">{{ label }}</span>
    <span class="hidden @xl:inline">{{ longLabel }}</span>
    <span v-if="milestone.rating !== null" class="ms-0.5 inline-flex items-center gap-0.5 font-bold text-foreground">
      <Star class="size-[11px] fill-current text-warning" aria-hidden="true" />{{ formatNumber(milestone.rating) }}
      <span class="sr-only">{{ t('readingTimeline.milestone.stars') }}</span>
    </span>
  </span>
</template>
