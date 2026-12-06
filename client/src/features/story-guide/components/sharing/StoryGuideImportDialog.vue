<script setup lang="ts">
import { computed, type Component } from 'vue'
import {
  BookOpen,
  Circle,
  CircleCheck,
  Clock3,
  Equal,
  Eye,
  FileQuestion,
  FileWarning,
  FileX2,
  Languages,
  LibraryBig,
  Loader2,
  RefreshCcwDot,
  TriangleAlert,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/formatting'
import type { StoryGuideImportFlow } from '../../composables/useStoryGuideImport'
import type { StoryGuideImportAnswerIcon } from '../../lib/story-guide-import-view'
import StoryGuideCompare from './StoryGuideCompare.vue'
import StoryGuideDialog from './StoryGuideDialog.vue'
import StoryGuideImportFile from './StoryGuideImportFile.vue'
import StoryGuideImportFit from './StoryGuideImportFit.vue'

/** One story guide file, from the choice of it to what came of it. */
const props = defineProps<{ flow: StoryGuideImportFlow; bookTitle: string; returnFocus?: () => HTMLElement | null }>()

const { t } = useI18n()

const { open, step, item, file, answer, error, busy } = props.flow

const ANSWER_ICONS: Record<StoryGuideImportAnswerIcon, Component> = {
  book: BookOpen,
  box: LibraryBig,
  same: Equal,
  wait: Clock3,
  spoilers: Eye,
  language: Languages,
  damaged: FileX2,
  file: FileQuestion,
  version: RefreshCcwDot,
  size: FileWarning,
  failed: TriangleAlert,
}
const ANSWER_TONES = {
  info: 'text-[var(--pill-info)] bg-[color-mix(in_oklch,var(--pill-info)_15%,transparent)]',
  warning: 'text-[var(--pill-warning)] bg-[color-mix(in_oklch,var(--pill-warning)_15%,transparent)]',
  error: 'text-[var(--pill-source-red)] bg-[color-mix(in_oklch,var(--pill-source-red)_15%,transparent)]',
}

/** The book the guide is for, which another one than the page's can be. */
const forTitle = computed(() => item.value?.book?.title?.trim() || props.bookTitle)
const comparing = computed(() => step.value === 'choose' && item.value?.compare !== undefined && item.value.guide !== null)
const title = computed(() => t(comparing.value ? 'book.detail.storyGuide.compare.title' : 'book.detail.storyGuide.import.title'))
const description = computed(() => (comparing.value ? t('book.detail.storyGuide.compare.description', { title: forTitle.value }) : forTitle.value))
/** Opened on an import the server has, which is not here yet. */
const loading = computed(() => step.value === 'checking' && !item.value)
const working = computed(() => step.value === 'sending' || (step.value === 'checking' && !loading.value))

const ANSWER_ACTIONS = {
  there: { label: 'book.detail.storyGuide.import.there', run: () => props.flow.tryThere() },
  again: { label: 'book.detail.storyGuide.actions.retry', run: () => props.flow.tryAgain() },
  keep: { label: 'book.detail.storyGuide.import.keep', run: () => props.flow.keepForLater() },
}
const answerAction = computed(() => (answer.value?.action ? ANSWER_ACTIONS[answer.value.action] : null))
const answering = computed(() => busy.value === 'there' || busy.value === 'again' || busy.value === 'wait')

function handleAnswerAction() {
  answerAction.value?.run()
}

function handleCancel() {
  void props.flow.cancel()
}
</script>

<template>
  <StoryGuideDialog
    :open="open"
    :title="title"
    :description="description"
    :width="comparing ? 'wide' : 'medium'"
    :holds="step !== 'file' && step !== 'answer'"
    :return-focus="returnFocus"
    @close="flow.close"
  >
    <StoryGuideImportFile v-if="step === 'file'" :error="error" @choose="flow.choose" />

    <p v-else-if="loading" class="flex min-h-28 items-center justify-center gap-2 px-4 pb-5 text-muted-foreground" role="status">
      <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {{ t('common.loading') }}
    </p>

    <div v-else-if="working" class="flex flex-col gap-3.5 px-4 pt-0.5 pb-[18px] sm:px-[18px]" data-testid="story-guide-import-working">
      <ol class="rounded-[10px] border border-border" role="status">
        <li
          class="flex h-[42px] items-center gap-[11px] border-b border-border px-[13px]"
          :class="{ 'bg-primary/8 font-semibold': step === 'sending' }"
        >
          <Loader2 v-if="step === 'sending'" class="size-[17px] shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
          <CircleCheck v-else class="size-[17px] shrink-0 text-[var(--pill-success)]" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">{{
            t(step === 'sending' ? 'book.detail.storyGuide.import.reading' : 'book.detail.storyGuide.import.read')
          }}</span>
          <span v-if="file" class="shrink-0 text-muted-foreground tabular-nums">{{ formatBytes(file.size) }}</span>
        </li>
        <li
          class="flex h-[42px] items-center gap-[11px] px-[13px]"
          :class="step === 'checking' ? 'bg-primary/8 font-semibold' : 'text-muted-foreground'"
        >
          <Loader2 v-if="step === 'checking'" class="size-[17px] shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
          <Circle v-else class="size-[17px] shrink-0 p-1" aria-hidden="true" />
          <span class="min-w-0 truncate">{{ t('book.detail.storyGuide.import.comparing') }}</span>
        </li>
      </ol>
      <p v-if="error" role="alert" class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2">{{ error }}</p>
      <Button
        type="button"
        variant="outline"
        class="h-[42px] sm:h-[34px] sm:self-end"
        :disabled="busy !== null"
        data-testid="story-guide-import-cancel"
        @click="handleCancel"
      >
        <Loader2 v-if="busy === 'cancel'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('common.cancel') }}
      </Button>
    </div>

    <template v-else-if="step === 'choose' && item">
      <StoryGuideCompare
        v-if="item.compare && item.guide"
        :compare="item.compare"
        :imported="item.guide"
        :fit="item.fit"
        :moved="item.moved === true"
        :error="error"
        :busy="busy"
        @decide="flow.decide"
        @later="flow.close"
      />
      <StoryGuideImportFit v-else :fit="item.fit" :error="error" :busy="busy" @decide="flow.decide" />
    </template>

    <template v-else-if="answer">
      <div class="flex flex-col gap-3.5 overflow-y-auto px-4 pt-0.5 pb-[18px] sm:px-[18px]" data-testid="story-guide-import-answer">
        <div class="flex gap-[13px] rounded-xl border border-border px-4 py-[15px]" role="status">
          <span class="grid size-[34px] shrink-0 place-items-center rounded-[10px]" :class="ANSWER_TONES[answer.tone]">
            <component :is="ANSWER_ICONS[answer.icon]" class="size-[18px]" aria-hidden="true" />
          </span>
          <div class="min-w-0 flex-1">
            <h3 class="text-sm leading-[19px] font-bold">{{ answer.title }}</h3>
            <p class="mt-[3px] break-words text-muted-foreground">{{ answer.body }}</p>
            <Button
              v-if="answerAction"
              type="button"
              size="sm"
              variant="outline"
              class="mt-[11px]"
              :disabled="busy !== null"
              data-testid="story-guide-import-answer-action"
              @click="handleAnswerAction"
            >
              <Loader2 v-if="answering" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {{ t(answerAction.label) }}
            </Button>
          </div>
        </div>
        <p v-if="error" role="alert" class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2">{{ error }}</p>
      </div>
      <footer class="flex flex-none gap-2 border-t border-border px-4 pt-3 pb-4 sm:justify-end sm:px-[18px] sm:pb-3">
        <Button type="button" variant="outline" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" :disabled="busy !== null" @click="flow.another">
          {{ t('book.detail.storyGuide.import.another') }}
        </Button>
        <Button type="button" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" @click="flow.close">{{ t('common.close') }}</Button>
      </footer>
    </template>
  </StoryGuideDialog>
</template>
