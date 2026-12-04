<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Loader2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'
import AiJobCover from '@/features/ai/components/AiJobCover.vue'
import { formatNumber } from '@/i18n/formatters'
import type { StoryGuideImportQueue } from '../../composables/useStoryGuideImportQueue'
import StoryGuideCompare from '../sharing/StoryGuideCompare.vue'
import StoryGuideDialog from '../sharing/StoryGuideDialog.vue'
import StoryGuideImportFit from '../sharing/StoryGuideImportFit.vue'

/** Choosing for one book after another, with the screens the book's own page has. */
const props = defineProps<{ queue: StoryGuideImportQueue; returnFocus?: () => HTMLElement | null }>()

const { t } = useI18n()
const { open, position, item, error, busy, hasPrevious, hasNext } = props.queue

const title = computed(
  () => item.value?.book?.title?.trim() || item.value?.source?.title?.trim() || t(item.value ? 'book.untitled' : 'storyGuideImports.groups.choose'),
)
const description = computed(() => (item.value ? t(item.value.compare ? 'storyGuideImports.queue.two' : 'storyGuideImports.queue.most') : ''))
const several = computed(() => (position.value?.total ?? 0) > 1)
const laterLabel = computed(() => t(hasNext.value ? 'storyGuideImports.queue.skip' : 'book.detail.storyGuide.compare.later'))

const dialog = useTemplateRef<InstanceType<typeof StoryGuideDialog>>('dialog')

watch(item, async () => {
  await nextTick()
  dialog.value?.keepFocus()
})

function handleDecide(use: boolean) {
  void props.queue.decide(use)
}
</script>

<template>
  <StoryGuideDialog
    ref="dialog"
    :open="open"
    :title="title"
    :description="description"
    width="wide"
    holds
    :return-focus="returnFocus"
    @close="queue.close"
  >
    <template v-if="item" #picture>
      <AiJobCover :src="item.book?.image ?? null" class="mt-px h-9 w-6 rounded-[3px]" :icon-size="12" />
    </template>
    <template v-if="several && position" #tools>
      <div class="flex shrink-0 items-center gap-0.5 text-[12.5px] whitespace-nowrap text-muted-foreground">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          class="text-foreground"
          :disabled="!hasPrevious || busy !== null"
          :aria-label="t('storyGuideImports.queue.previous')"
          data-testid="imported-guides-previous"
          @click="queue.previous"
        >
          <ChevronLeft class="size-4 rtl:rotate-180" aria-hidden="true" />
        </Button>
        <span class="tabular-nums" role="status">{{
          t('storyGuideImports.queue.position', { at: formatNumber(position.at), total: formatNumber(position.total) })
        }}</span>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          class="text-foreground"
          :disabled="!hasNext || busy !== null"
          :aria-label="t('storyGuideImports.queue.next')"
          data-testid="imported-guides-next"
          @click="queue.skip"
        >
          <ChevronRight class="size-4 rtl:rotate-180" aria-hidden="true" />
        </Button>
      </div>
    </template>

    <template v-if="item">
      <StoryGuideCompare
        v-if="item.compare && item.guide"
        :key="item.id"
        :compare="item.compare"
        :imported="item.guide"
        :fit="item.fit"
        :moved="item.moved === true"
        :error="error"
        :busy="busy"
        :later-label="laterLabel"
        @decide="handleDecide"
        @later="queue.skip"
      />
      <StoryGuideImportFit
        v-else
        :key="`fit-${item.id}`"
        :fit="item.fit"
        :error="error"
        :busy="busy"
        :later-label="laterLabel"
        @decide="handleDecide"
        @later="queue.skip"
      />
    </template>
    <div v-else-if="error" class="flex min-h-40 flex-col items-center justify-center gap-3 px-4 pb-5 text-center" role="alert">
      <p>{{ error }}</p>
      <Button type="button" size="sm" variant="outline" @click="queue.retry">{{ t('common.retry') }}</Button>
    </div>
    <p v-else class="flex min-h-40 items-center justify-center gap-2 px-4 pb-5 text-muted-foreground" role="status">
      <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {{ t('common.loading') }}
    </p>
  </StoryGuideDialog>
</template>
