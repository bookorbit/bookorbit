<script setup lang="ts">
import { computed, type Component } from 'vue'
import { Check, Clock3, Equal, Loader2, Scale, Trash2, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { StoryGuideImport } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import AiJobCover from '@/features/ai/components/AiJobCover.vue'
import { storyGuideImportRow, type StoryGuideImportRowAction, type StoryGuideImportTone } from '../../lib/story-guide-imports-view'

/** One import: its book, what came of it, and what can be done about it. */
const props = defineProps<{ item: StoryGuideImport; busy: boolean; working: boolean }>()
const emit = defineEmits<{ act: [action: StoryGuideImportRowAction, item: StoryGuideImport]; remove: [item: StoryGuideImport] }>()

const { t } = useI18n()

const ICONS: Record<StoryGuideImportTone, Component> = { ask: Scale, waiting: Clock3, refused: X, added: Check, same: Equal }
const TONES: Record<StoryGuideImportTone, string> = {
  ask: 'text-[var(--pill-source-orange)]',
  waiting: 'text-[var(--pill-source-purple)]',
  refused: 'text-[var(--pill-source-red)]',
  added: 'text-[var(--pill-success)]',
  same: 'text-muted-foreground',
}

const view = computed(() => storyGuideImportRow(props.item))
/** A choice is made or left open: it is not thrown away from here. */
const removable = computed(() => props.item.status !== 'choose')

function handleAct() {
  if (view.value.action) emit('act', view.value.action, props.item)
}

function handleRemove() {
  emit('remove', props.item)
}
</script>

<template>
  <li
    class="grid min-h-[49px] grid-cols-[minmax(0,1.05fr)_minmax(0,1.75fr)_92px_auto] items-center gap-x-4 border-t border-border ps-3.5 pe-2.5 @max-2xl/imports:min-h-[72px] @max-2xl/imports:grid-cols-[minmax(0,1fr)_auto] @max-2xl/imports:gap-x-2 @max-2xl/imports:gap-y-1 @max-2xl/imports:py-2.5 @max-2xl/imports:ps-3 @max-2xl/imports:pe-2"
    data-testid="imported-guide"
    :data-status="item.status"
  >
    <div class="flex min-w-0 items-center gap-2.5">
      <AiJobCover :src="view.image" class="h-9 w-6 rounded-[3px]" :icon-size="12" />
      <div class="min-w-0">
        <RouterLink
          v-if="view.bookId !== null"
          :to="{ name: 'book-detail', params: { bookId: view.bookId } }"
          class="block truncate rounded-[3px] text-sm leading-5 font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :title="view.title"
          >{{ view.title }}</RouterLink
        >
        <p v-else class="truncate text-sm leading-5 font-medium" :title="view.title">{{ view.title }}</p>
        <p v-if="view.byline" class="truncate text-xs leading-4 text-muted-foreground" :title="view.byline">{{ view.byline }}</p>
      </div>
    </div>
    <div class="flex min-w-0 items-center gap-2.5 @max-2xl/imports:col-start-1 @max-2xl/imports:row-start-2 @max-2xl/imports:ps-[34px]">
      <component :is="ICONS[view.tone]" class="size-[15px] shrink-0" :class="TONES[view.tone]" aria-hidden="true" />
      <span
        class="min-w-0 truncate tabular-nums @max-2xl/imports:text-[12.5px] @max-2xl/imports:leading-[17px] @max-2xl/imports:whitespace-normal"
        :title="view.hint ?? view.text"
        >{{ view.text }}</span
      >
    </div>
    <span class="text-[12.5px] whitespace-nowrap text-muted-foreground tabular-nums @max-2xl/imports:hidden">{{ view.date }}</span>
    <div
      class="flex items-center justify-end gap-0.5 @max-2xl/imports:col-start-2 @max-2xl/imports:row-span-2 @max-2xl/imports:row-start-1 @2xl/imports:min-w-[134px]"
    >
      <Button
        v-if="view.action"
        type="button"
        size="sm"
        :variant="view.action === 'compare' || view.action === 'review' ? 'outline' : 'ghost'"
        :disabled="busy"
        :aria-label="t(`storyGuideImports.row.${view.action}On`, { title: view.title })"
        data-testid="imported-guide-action"
        @click="handleAct"
      >
        <Loader2 v-if="working" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t(`storyGuideImports.row.${view.action}`) }}
      </Button>
      <Button
        v-if="removable"
        type="button"
        size="icon-sm"
        variant="ghost"
        :disabled="busy"
        :aria-label="t('storyGuideImports.row.removeOn', { title: view.title })"
        :title="t('storyGuideImports.row.remove')"
        data-testid="imported-guide-remove"
        @click="handleRemove"
      >
        <Trash2 class="size-[15px]" aria-hidden="true" />
      </Button>
    </div>
  </li>
</template>
