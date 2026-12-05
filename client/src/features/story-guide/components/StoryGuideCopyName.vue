<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { storyGuideFormat } from '../lib/story-guide-copy'
import type { StoryGuideCopy } from '../lib/story-guide-presentation'

/** A sentence about another copy of the book, with a link to its book when that is not this one. */
const props = defineProps<{ copy: StoryGuideCopy; says: 'from' | 'offer' }>()

const { t } = useI18n()
const format = computed(() => storyGuideFormat(props.copy.format))
const keys = computed(() =>
  props.says === 'from'
    ? { sameBook: 'book.detail.storyGuide.copy.sameBook', otherBook: 'book.detail.storyGuide.copy.otherBook' }
    : { sameBook: 'book.detail.storyGuide.offer.sameBook', otherBook: 'book.detail.storyGuide.offer.otherBook' },
)
</script>

<template>
  <i18n-t v-if="copy.book" :keypath="`${keys.otherBook}`" tag="span" scope="global">
    <template #format>{{ format }}</template>
    <template #book>
      <RouterLink
        :to="{ name: 'book-detail', params: { bookId: copy.book.id } }"
        class="text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >{{ copy.book.title?.trim() || t('book.untitled') }}</RouterLink
      >
    </template>
  </i18n-t>
  <span v-else>{{ t(keys.sameBook, { format }) }}</span>
</template>
