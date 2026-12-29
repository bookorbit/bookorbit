<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BookCard, CoverAspectRatio, UserBookStatus } from '@bookorbit/types'
import BookCoverCard from '@/features/book/components/BookCoverCard.vue'
import MagazineIssueCaption from './MagazineIssueCaption.vue'

type BookActionType = 'quick-view' | 'add-to-collection' | 'move-to-library' | 'delete'

/** One issue in a magazine's grid. A component of its own, so that moving the grid's window leaves the covers that stay alone. */
const props = defineProps<{
  book: BookCard
  coverAspectRatio: CoverAspectRatio
  inYear?: boolean
  byNumber?: boolean
}>()

const emit = defineEmits<{
  action: [book: BookCard, action: BookActionType]
  'update:book': [updated: BookCard]
  'status-change': [book: BookCard, status: UserBookStatus]
}>()

const { t } = useI18n()

/** A dated special says so under its cover; an undated one has its file name there. */
const marksSpecial = computed(() => props.book.issue?.special === true && !props.book.issue.date)

function handleAction(action: BookActionType) {
  emit('action', props.book, action)
}

function handleUpdate(updated: BookCard) {
  emit('update:book', updated)
}

function handleStatusChange(status: UserBookStatus) {
  emit('status-change', props.book, status)
}
</script>

<template>
  <BookCoverCard
    :book="book"
    :cover-aspect-ratio="coverAspectRatio"
    own-caption
    @action="handleAction"
    @update:book="handleUpdate"
    @status-change="handleStatusChange"
  >
    <template v-if="marksSpecial" #badge>
      <span class="special-pill">{{ t('magazines.issue.special') }}</span>
    </template>
    <template #caption="{ to, open }">
      <MagazineIssueCaption :book="book" :to="to" :in-year="inYear" :by-number="byNumber" @activate="open" />
    </template>
  </BookCoverCard>
</template>

<style scoped>
.special-pill {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 3px 6px;
  background: var(--pill-source-purple);
  color: oklch(0.99 0 0);
  font-size: 9px;
  line-height: 1;
  font-weight: 700;
}

:global(html.dark) .special-pill {
  background: color-mix(in oklch, var(--pill-source-purple) 72%, black);
}
</style>
