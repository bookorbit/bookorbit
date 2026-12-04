<script setup lang="ts">
import { computed } from 'vue'
import { Loader2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { StoryGuideImportFit } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import type { StoryGuideImportBusy } from '../../composables/useStoryGuideImport'
import { storyGuideOfferDetail } from '../../lib/story-guide-copy'

/** Asks whether a guide that fits most of a copy should be used there. */
const props = defineProps<{
  fit: StoryGuideImportFit | undefined
  error: string | null
  busy: StoryGuideImportBusy | null
  /** Offers to leave it open, where more than one is asked about. */
  laterLabel?: string
}>()
const emit = defineEmits<{ decide: [use: boolean]; later: [] }>()

const { t } = useI18n()

const chapters = computed(() => props.fit?.chapters ?? [])
const here = computed(() => chapters.value.filter((chapter) => chapter.here).length)
const missing = computed(() => chapters.value.length - here.value)
const detail = computed(() => storyGuideOfferDetail({ gap: props.fit?.gap === true, missing: props.fit?.missing ?? [] }))

function handleUse() {
  emit('decide', true)
}

function handleLater() {
  emit('later')
}

function handleSkip() {
  emit('decide', false)
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pt-0.5 pb-[18px] sm:px-[18px]" data-testid="story-guide-import-fit">
    <h3 class="text-[15px] leading-[21px] font-bold">{{ t('book.detail.storyGuide.import.most') }}</h3>
    <template v-if="missing > 0">
      <div
        class="flex h-[30px]"
        :class="chapters.length > 60 ? 'gap-px' : 'gap-[3px]'"
        role="img"
        :aria-label="t('book.detail.storyGuide.import.chaptersLabel', { here, total: chapters.length })"
      >
        <span
          v-for="(chapter, index) in chapters"
          :key="index"
          class="min-w-0 rounded-[5px]"
          :class="
            chapter.here
              ? 'bg-[color-mix(in_oklch,var(--pill-success)_72%,transparent)]'
              : 'border-[1.5px] border-dashed border-[var(--pill-warning)]'
          "
          :style="{ flex: `${chapter.share} 1 0%` }"
        />
      </div>
      <ul class="flex flex-wrap gap-x-[18px] gap-y-1 text-[12.5px] text-muted-foreground" aria-hidden="true">
        <li class="flex items-center gap-[7px]">
          <span class="size-3 rounded bg-[color-mix(in_oklch,var(--pill-success)_72%,transparent)]" />
          {{ t('book.detail.storyGuide.import.chaptersHere', { count: here }) }}
        </li>
        <li class="flex items-center gap-[7px]">
          <span class="size-3 rounded border-[1.5px] border-dashed border-[var(--pill-warning)]" />
          {{ t('book.detail.storyGuide.import.chaptersMissing', { count: missing }) }}
        </li>
      </ul>
    </template>
    <p class="leading-[19px]">{{ detail }}</p>
    <p v-if="error" role="alert" class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2">{{ error }}</p>
  </div>
  <footer class="flex flex-none gap-2 border-t border-border px-4 pt-3 pb-4 sm:justify-end sm:px-[18px] sm:pb-3">
    <Button
      v-if="laterLabel"
      type="button"
      variant="ghost"
      class="h-[42px] flex-1 sm:h-[34px] sm:flex-none"
      :disabled="busy !== null"
      @click="handleLater"
    >
      {{ laterLabel }}
    </Button>
    <Button type="button" variant="outline" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" :disabled="busy !== null" @click="handleSkip">
      <Loader2 v-if="busy === 'keep'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {{ t('book.detail.storyGuide.import.skip') }}
    </Button>
    <Button
      type="button"
      class="h-[42px] flex-1 sm:h-[34px] sm:flex-none"
      :disabled="busy !== null"
      data-testid="story-guide-import-use"
      @click="handleUse"
    >
      <Loader2 v-if="busy === 'use'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {{ t('book.detail.storyGuide.import.use') }}
    </Button>
  </footer>
</template>
