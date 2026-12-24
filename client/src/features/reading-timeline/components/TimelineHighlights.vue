<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReadingTimelineHighlight } from '@bookorbit/types'
import { useTimelineContext } from '../lib/timeline-context'
import { TIMELINE_LINK } from '../lib/timeline-styles'

const SHOWN = 2

const props = defineProps<{ openKey: string; bookId: number; day: string; count: number; highlights: ReadingTimelineHighlight[] }>()

const { t } = useI18n()
const { isOpen, toggle } = useTimelineContext()
const all = computed(() => isOpen(props.openKey))
const shown = computed(() => (all.value ? props.highlights : props.highlights.slice(0, SHOWN)))
const route = computed(() => ({ name: 'annotations', query: { bookId: String(props.bookId), from: props.day, to: props.day } }))

function handleToggle() {
  toggle(props.openKey)
}
</script>

<template>
  <div class="grid justify-items-start gap-1.5 pt-2 pb-1">
    <figure v-for="mark in shown" :key="mark.id" class="grid w-full grid-cols-[3px_minmax(0,1fr)] gap-x-2.5">
      <span class="row-span-2 rounded-full" :style="{ backgroundColor: mark.color }" aria-hidden="true" />
      <blockquote class="text-[12.5px] leading-[18px] text-foreground" :class="count > SHOWN && !all && 'line-clamp-2'">
        {{ mark.text || t('readingTimeline.highlights.noText') }}
      </blockquote>
      <figcaption v-if="mark.note" class="text-[11.5px] leading-4 text-muted-foreground">{{ mark.note }}</figcaption>
    </figure>
    <div v-if="count > SHOWN" class="flex flex-wrap gap-x-4 gap-y-1">
      <button type="button" :class="TIMELINE_LINK" :aria-expanded="all" @click="handleToggle">
        {{ all ? t('readingTimeline.highlights.fewer') : t('readingTimeline.highlights.all', { count: highlights.length }) }}
      </button>
      <RouterLink v-if="count > highlights.length" :to="route" :class="TIMELINE_LINK">
        {{ t('readingTimeline.highlights.open', { count }) }}
      </RouterLink>
    </div>
  </div>
</template>
