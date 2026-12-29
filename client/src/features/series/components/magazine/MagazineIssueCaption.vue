<script setup lang="ts">
import { computed } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { BookCard } from '@bookorbit/types'
import ActivateLink from '@/components/ActivateLink.vue'
import BookCardLabel from '@/features/book/components/BookCardLabel.vue'
import { fileNameLines } from '../../lib/issue-caption'
import { issueNameText, issueNumberText } from '../../lib/issue-label'

/** An issue's name and number under its cover, or its file's name while nothing dates it. */
const props = defineProps<{
  book: BookCard
  to: RouteLocationRaw
  /** The issue stands under its year, which it then leaves out. */
  inYear?: boolean
  /** Names an undated issue by its number first, for a magazine where no issue has a date. */
  byNumber?: boolean
}>()

const emit = defineEmits<{ activate: [] }>()

const { t } = useI18n()

const issue = computed(() => props.book.issue ?? null)
const number = computed(() => (issue.value ? issueNumberText(t, issue.value) : null))
const fallback = computed(() => props.book.issueFileName ?? props.book.title ?? t('book.untitled'))

const name = computed(() => {
  if (!issue.value) return null
  if (issue.value.date) return issueNameText(issue.value, { inYear: props.inYear })
  return props.byNumber ? (issue.value.label ?? number.value) : null
})
const fileLines = computed(() => (name.value === null ? fileNameLines(fallback.value) : null))
const numberLine = computed(() => (name.value === number.value ? null : number.value))

function handleActivate() {
  emit('activate')
}
</script>

<template>
  <div class="min-w-0 pt-[5px]">
    <ActivateLink
      v-if="fileLines"
      :to="to"
      class="block h-7 rounded-xs text-[11px]/3.5 font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      :title="fallback"
      :aria-label="fallback"
      @activate="handleActivate"
    >
      <bdi v-if="fileLines.length === 1" class="line-clamp-2 wrap-anywhere">{{ fileLines[0] }}</bdi>
      <template v-else>
        <bdi class="block truncate">{{ fileLines[0] }}</bdi>
        <bdi class="block truncate">{{ fileLines[1] }}</bdi>
      </template>
    </ActivateLink>
    <template v-else-if="name">
      <BookCardLabel :text="name" :to="to" class="w-full text-[12px]/4 font-semibold text-foreground" @activate="handleActivate" />
      <span v-if="issue?.special" class="block truncate text-[11px]/3.5 font-semibold text-(--pill-source-purple)">{{
        t('magazines.issue.special')
      }}</span>
      <span v-else-if="numberLine" class="block truncate text-[11px]/3.5 text-muted-foreground">{{ numberLine }}</span>
    </template>
  </div>
</template>
