<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NotebookPen } from '@lucide/vue'
import type { ReadingTimelineJournalEntry } from '@bookorbit/types'
import { useTimelineContext } from '../lib/timeline-context'

const props = defineProps<{ entry: ReadingTimelineJournalEntry }>()

const { t } = useI18n()
const { bookOf, isOpen, toggle } = useTimelineContext()

const openKey = computed(() => `journal/${props.entry.id}`)
const open = computed(() => isOpen(openKey.value))
const title = computed(() => bookOf(props.entry.bookId)?.title ?? t('readingTimeline.row.untitled'))

function handleToggle() {
  toggle(openKey.value)
}
</script>

<template>
  <button
    type="button"
    class="grid w-full grid-cols-[38px_minmax(0,1fr)] items-start gap-2.5 rounded-lg px-1 py-[9px] text-start hover:bg-muted/45 focus-visible:outline-2 focus-visible:outline-ring @xl:grid-cols-[62px_minmax(0,1fr)] @xl:px-2.5 @xl:py-2"
    :aria-expanded="open"
    @click="handleToggle"
  >
    <NotebookPen class="mt-0.5 size-3.5 justify-self-end text-muted-foreground" aria-hidden="true" />
    <span class="text-[12.5px] leading-[18px] text-muted-foreground" :class="open ? 'whitespace-pre-line' : 'line-clamp-2'">
      <span class="sr-only">{{ t('readingTimeline.row.journal') }}</span>
      <b class="me-1.5 font-semibold text-foreground">{{ title }}</b>{{ entry.body }}
    </span>
  </button>
</template>
