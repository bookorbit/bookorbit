<script setup lang="ts">
import { computed, useId } from 'vue'
import { Loader2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { StoryGuideImport } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'
import { STORY_GUIDE_ROWS_MORE, type StoryGuideImportsAction, type StoryGuideListedGroup } from '../../composables/useStoryGuideImports'
import type { StoryGuideImportRowAction } from '../../lib/story-guide-imports-view'
import ImportedGuideRow from './ImportedGuideRow.vue'

/** The imports there is the same left to do about, under a heading with what can be done about all of them. */
const props = defineProps<{
  group: StoryGuideListedGroup
  items: readonly StoryGuideImport[]
  count: number
  /** Of those done, how many gave their book the guide. */
  attached: number
  acting: StoryGuideImportsAction | null
  /** The import something is being done about. */
  actingOn: number | null
}>()
const emit = defineEmits<{
  act: [action: StoryGuideImportRowAction, item: StoryGuideImport]
  remove: [item: StoryGuideImport]
  removeAll: [group: StoryGuideListedGroup]
  decideAll: [use: boolean]
  choose: []
  more: [group: StoryGuideListedGroup]
}>()

const { t } = useI18n()
const headingId = useId()

const COLORS: Record<StoryGuideListedGroup, string> = {
  choose: 'var(--pill-source-orange)',
  waiting: 'var(--pill-source-purple)',
  refused: 'var(--pill-source-red)',
  done: 'var(--pill-success)',
}

const note = computed(() => {
  if (props.group === 'refused' || (props.group === 'done' && props.attached === 0)) return null
  return t(`storyGuideImports.notes.${props.group}`, { added: props.attached })
})
const busy = computed(() => props.acting !== null)
const left = computed(() => Math.min(STORY_GUIDE_ROWS_MORE, props.count - props.items.length))

function isWorking(item: StoryGuideImport): boolean {
  return props.acting === 'row' && props.actingOn === item.id
}

function handleAct(action: StoryGuideImportRowAction, item: StoryGuideImport) {
  emit('act', action, item)
}

function handleRemove(item: StoryGuideImport) {
  emit('remove', item)
}

function handleRemoveAll() {
  emit('removeAll', props.group)
}

function handleUseAll() {
  emit('decideAll', true)
}

function handleKeepAll() {
  emit('decideAll', false)
}

function handleChoose() {
  emit('choose')
}

function handleMore() {
  emit('more', props.group)
}
</script>

<template>
  <section :style="{ '--group': COLORS[group] }" :aria-labelledby="headingId" :data-testid="`imported-guides-${group}`">
    <div
      class="flex min-h-[46px] flex-wrap items-center gap-x-3 gap-y-1.5 bg-[color-mix(in_oklch,var(--group)_9%,var(--card))] py-1.5 ps-3.5 pe-2.5 @max-2xl/imports:px-3 @max-2xl/imports:py-2.5"
    >
      <h3 :id="headingId" class="flex items-center gap-2 text-[13.5px] font-bold whitespace-nowrap @max-2xl/imports:flex-1">
        {{ t(`storyGuideImports.groups.${group}`) }}
        <span
          class="inline-grid h-5 min-w-5 place-items-center rounded-full bg-[color-mix(in_oklch,var(--group)_18%,transparent)] px-1.5 text-[11.5px] text-[var(--group)] tabular-nums"
          >{{ formatNumber(count) }}</span
        >
      </h3>
      <p class="min-w-0 flex-1 text-[12.5px] text-muted-foreground @max-2xl/imports:order-2 @max-2xl/imports:basis-full">{{ note }}</p>
      <div
        v-if="group === 'choose' && count > 1"
        class="flex flex-wrap gap-2 @max-2xl/imports:order-3 @max-2xl/imports:w-full @max-2xl/imports:*:h-[38px] @max-2xl/imports:*:flex-[1_1_130px]"
      >
        <Button type="button" size="sm" variant="outline" :disabled="busy" data-testid="imported-guides-use-all" @click="handleUseAll">
          <Loader2 v-if="acting === 'use'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('storyGuideImports.useAll') }}
        </Button>
        <Button type="button" size="sm" variant="outline" :disabled="busy" data-testid="imported-guides-keep-all" @click="handleKeepAll">
          <Loader2 v-if="acting === 'keep'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('storyGuideImports.keepAll') }}
        </Button>
        <Button
          type="button"
          size="sm"
          class="@max-2xl/imports:-order-1 @max-2xl/imports:basis-full!"
          :disabled="busy"
          data-testid="imported-guides-choose-each"
          @click="handleChoose"
        >
          {{ t('storyGuideImports.chooseEach') }}
        </Button>
      </div>
      <Button
        v-else-if="group !== 'choose'"
        type="button"
        size="sm"
        variant="ghost"
        :disabled="busy"
        :data-testid="`imported-guides-remove-${group}`"
        @click="handleRemoveAll"
      >
        {{ t(group === 'done' ? 'storyGuideImports.clear' : 'storyGuideImports.removeAll') }}
      </Button>
    </div>
    <ul>
      <ImportedGuideRow
        v-for="item in items"
        :key="item.id"
        :item="item"
        :busy="busy"
        :working="isWorking(item)"
        @act="handleAct"
        @remove="handleRemove"
      />
    </ul>
    <button
      v-if="left > 0"
      type="button"
      class="block h-9 w-full border-t border-border text-[12.5px] font-semibold text-primary hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      :data-testid="`imported-guides-more-${group}`"
      @click="handleMore"
    >
      {{ t('storyGuideImports.more', { count: formatNumber(left) }) }}
    </button>
  </section>
</template>
