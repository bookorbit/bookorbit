<script setup lang="ts">
import { computed } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { SeriesIssue } from '@bookorbit/types'
import ActivateLink from '@/components/ActivateLink.vue'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { formatPercent } from '@/i18n/formatters'
import { issueNameText, issueNumberText } from '../../lib/issue-label'

/** An issue named at the top of a magazine's page: the latest, or the one being read. */
const props = defineProps<{ kicker: string; issue: SeriesIssue }>()
const emit = defineEmits<{ open: [issue: SeriesIssue] }>()

const { t } = useI18n()
const { coverUrl } = useCoverVersions()

const number = computed(() => issueNumberText(t, props.issue.issue))
const name = computed(() => issueNameText(props.issue.issue) ?? number.value ?? props.issue.title ?? t('book.untitled'))
const status = computed(() => {
  if (props.issue.status === 'read') return t('magazines.status.read')
  if (props.issue.status === 'unread') return t('magazines.status.unread')
  return props.issue.progress ? t('magazines.status.progress', { percent: formatPercent(props.issue.progress / 100) }) : t('series.index.reading')
})
const details = computed(() => (number.value && number.value !== name.value ? `${number.value} · ${status.value}` : status.value))
const coverSrc = computed(() => (props.issue.hasCover ? coverUrl(props.issue.bookId, 'thumbnail', props.issue.coverVersion) : null))
const location = computed<RouteLocationRaw>(() => ({ name: 'book-detail', params: { bookId: props.issue.bookId } }))

function handleOpen() {
  emit('open', props.issue)
}
</script>

<template>
  <ActivateLink
    :to="location"
    class="flex min-w-0 cursor-pointer items-center gap-3 rounded-[3px] text-start focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
    @activate="handleOpen"
  >
    <span class="relative block h-[72px] w-[50px] flex-none overflow-hidden rounded-[3px] bg-surface-3 shadow-[0_1px_4px_oklch(0_0_0/0.4)]">
      <BookCoverArtwork
        :src="coverSrc"
        :has-cover="issue.hasCover"
        :title="issue.title"
        :seed="issue.title ?? String(issue.bookId)"
        alt=""
        mode="fill-crop"
        :spine="false"
      />
    </span>
    <span class="min-w-0">
      <span class="block text-[10px] font-semibold tracking-[0.18em] text-muted-foreground uppercase">{{ kicker }}</span>
      <span class="mt-1 block text-base leading-tight font-semibold text-foreground">{{ name }}</span>
      <span class="mt-1 block text-[12.5px] text-muted-foreground">{{ details }}</span>
    </span>
  </ActivateLink>
</template>
