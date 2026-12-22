<script setup lang="ts">
import { computed } from 'vue'
import { BookX } from '@lucide/vue'
import StatisticsCover from '@/features/statistics/shared/components/StatisticsCover.vue'
import { useTimelineContext } from '../lib/timeline-context'

const props = defineProps<{ bookId: number | null }>()

const { bookOf } = useTimelineContext()
const book = computed(() => bookOf(props.bookId))
</script>

<template>
  <StatisticsCover
    v-if="book"
    :key="book.id"
    :book-id="book.id"
    :title="book.title"
    :has-cover="book.hasCover"
    :cover-version="book.coverVersion"
    class="shrink-0 rounded-[3px] ring-1 ring-foreground/10"
  />
  <span v-else class="grid shrink-0 place-items-center rounded-[3px] bg-muted text-muted-foreground ring-1 ring-foreground/10" aria-hidden="true">
    <BookX class="size-3.5" />
  </span>
</template>
