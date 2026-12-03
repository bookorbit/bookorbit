<script setup lang="ts">
import { useI18n } from 'vue-i18n'

import type { StoryGuideCopy } from '../lib/story-guide-presentation'
import StoryGuideCopyName from './StoryGuideCopyName.vue'

/** Says that a guide was built for another copy of the book, and for which when it can be opened. */
defineProps<{ from: StoryGuideCopy | 'unknown' }>()

const { t } = useI18n()
</script>

<template>
  <span data-testid="story-guide-from">
    <template v-if="from === 'unknown'">{{ t('book.detail.storyGuide.copy.unknown') }}</template>
    <StoryGuideCopyName v-else :copy="from" says="from" />
  </span>
</template>
