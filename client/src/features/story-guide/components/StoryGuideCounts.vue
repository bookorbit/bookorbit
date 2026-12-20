<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { StoryGuideCounts } from '@bookorbit/types'

import { storyGuideCountItems } from '../lib/story-guide-counts'

const props = defineProps<{ counts: StoryGuideCounts | null | undefined }>()

const { t } = useI18n()

const items = computed(() => storyGuideCountItems(props.counts))
</script>

<template>
  <ul
    v-if="items.length > 0"
    class="mt-2.5 flex border-t border-border pt-2.5"
    :class="items.length >= 5 ? 'justify-between gap-x-1.5' : 'gap-x-4'"
    :aria-label="t('book.detail.storyGuide.counts.label')"
    data-testid="story-guide-counts"
  >
    <li v-for="item in items" :key="item.kind" class="grid min-w-0 gap-px" :title="item.phrase" :data-kind="item.kind">
      <span class="text-[13.5px] leading-4 font-semibold tabular-nums text-foreground">{{ item.value }}</span>
      <span class="text-[10.5px] leading-[13px] whitespace-nowrap text-muted-foreground">{{ item.label }}</span>
    </li>
  </ul>
</template>
