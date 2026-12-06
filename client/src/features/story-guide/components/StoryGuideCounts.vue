<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { StoryGuideCounts } from '@bookorbit/types'

import { STORY_GUIDE_COUNT_ICONS } from '../lib/story-guide-count-icons'
import { storyGuideCountItems } from '../lib/story-guide-counts'

const props = defineProps<{ counts: StoryGuideCounts | null | undefined }>()

const { t } = useI18n()

const items = computed(() => storyGuideCountItems(props.counts))
</script>

<template>
  <ul
    v-if="items.length > 0"
    class="mt-2.5 flex flex-wrap items-start gap-x-4 gap-y-2 border-t border-border pt-2.5"
    :class="items.length >= 5 ? 'justify-between' : ''"
    :aria-label="t('book.detail.storyGuide.counts.label')"
    data-testid="story-guide-counts"
  >
    <li v-for="item in items" :key="item.kind" class="grid gap-px" :title="item.phrase" :data-kind="item.kind">
      <span class="inline-flex items-center gap-1.5 text-[13px] font-semibold tabular-nums text-foreground">
        <component :is="STORY_GUIDE_COUNT_ICONS[item.kind]" class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        {{ item.value }}
      </span>
      <span class="text-[10.5px] leading-tight text-muted-foreground">{{ item.label }}</span>
    </li>
  </ul>
</template>
