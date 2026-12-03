<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { Check, Download, Loader2, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { STORY_GUIDE_FILE_EXTENSION, type StoryGuideExport } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { errorMessage } from '@/lib/api-json'
import { formatBytes } from '@/lib/formatting'
import { downloadStoryGuideFile, getStoryGuideExport } from '../../api/story-guide-files.api'
import { storyGuideFactsText } from '../../lib/story-guide-import-view'
import StoryGuideDialog from './StoryGuideDialog.vue'

/** Says what leaves the server with a story guide, then hands it over as a file. */
const props = defineProps<{
  open: boolean
  bookId: number
  fileId: number | null
  bookTitle: string
  returnFocus?: () => HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const fixesId = useId()

const facts = ref<StoryGuideExport | null>(null)
const error = ref<string | null>(null)
const includeFixes = ref(true)
const downloading = ref(false)
let asked = 0

const holds = computed(() => (facts.value ? storyGuideFactsText(facts.value.guide, ['people', 'places', 'terms', 'ties', 'summaries']) : ''))
const fixes = computed(() => facts.value?.guide.fixes ?? 0)
/** The size was worked out with the fixes in it. */
const fileText = computed(() =>
  facts.value && (includeFixes.value || fixes.value === 0)
    ? t('book.detail.storyGuide.export.fileSize', { extension: STORY_GUIDE_FILE_EXTENSION, size: formatBytes(facts.value.bytes) })
    : t('book.detail.storyGuide.export.file', { extension: STORY_GUIDE_FILE_EXTENSION }),
)

async function load() {
  const current = ++asked
  facts.value = null
  error.value = null
  includeFixes.value = true
  downloading.value = false
  try {
    const answer = await getStoryGuideExport(props.bookId, props.fileId)
    if (current === asked) facts.value = answer
  } catch (reason) {
    if (current === asked) error.value = errorMessage(reason, 'book.detail.storyGuide.export.failed')
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void load()
    else asked += 1
  },
  { immediate: true },
)

function close() {
  emit('close')
}

function handleRetry() {
  void load()
}

function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

async function handleDownload() {
  if (!facts.value || downloading.value) return
  const current = asked
  downloading.value = true
  error.value = null
  try {
    const file = await downloadStoryGuideFile(props.bookId, props.fileId, includeFixes.value ? 'include' : 'skip')
    if (current !== asked) return
    save(file, facts.value.fileName)
    close()
  } catch (reason) {
    if (current !== asked) return
    error.value = errorMessage(reason, 'book.detail.storyGuide.export.failed')
  } finally {
    if (current === asked) downloading.value = false
  }
}
</script>

<template>
  <StoryGuideDialog
    :open="open"
    :title="t('book.detail.storyGuide.export.title')"
    :description="bookTitle"
    width="small"
    :return-focus="returnFocus"
    @close="close"
  >
    <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3.5 sm:px-[18px]">
      <ul v-if="facts" class="rounded-[10px] border border-border" data-testid="story-guide-export-facts">
        <li class="flex gap-2.5 border-b border-border px-3 py-2">
          <Check class="mt-px size-[17px] shrink-0 text-[var(--pill-success)]" aria-hidden="true" />
          <span class="min-w-0">{{ holds }}</span>
        </li>
        <li class="flex gap-2.5 border-b border-border px-3 py-2">
          <Check class="mt-px size-[17px] shrink-0 text-[var(--pill-success)]" aria-hidden="true" />
          <span class="min-w-0">{{ t('book.detail.storyGuide.export.about') }}</span>
        </li>
        <li class="flex gap-2.5 px-3 py-2">
          <X class="mt-px size-[17px] shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0">{{ t('book.detail.storyGuide.export.without') }}</span>
        </li>
      </ul>
      <p
        v-else-if="!error"
        class="flex min-h-[126px] items-center justify-center gap-2 rounded-[10px] border border-border text-muted-foreground"
        role="status"
      >
        <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('book.detail.storyGuide.export.preparing') }}
      </p>
      <p v-if="error" role="alert" class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2">{{ error }}</p>
      <label v-if="facts && fixes > 0" class="flex cursor-pointer items-center gap-3 rounded-[10px] border border-border px-3 py-2.5" :for="fixesId">
        <span class="min-w-0 flex-1">
          <span class="block font-semibold">{{ t('book.detail.storyGuide.export.fixes', { count: fixes }) }}</span>
          <span class="block text-[12.5px] leading-[17px] text-muted-foreground">{{ t('book.detail.storyGuide.export.fixesHint') }}</span>
        </span>
        <ToggleSwitch :id="fixesId" v-model="includeFixes" :disabled="downloading" />
      </label>
    </div>
    <footer class="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-4 pt-3 pb-4 sm:px-[18px] sm:pb-3">
      <p class="min-w-0 flex-[1_1_160px] text-[12.5px] text-muted-foreground tabular-nums">{{ fileText }}</p>
      <div class="flex w-full gap-2 sm:w-auto">
        <Button type="button" variant="outline" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" @click="close">{{ t('common.cancel') }}</Button>
        <Button v-if="!facts && error" type="button" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" @click="handleRetry">
          {{ t('common.retry') }}
        </Button>
        <Button
          v-else
          type="button"
          class="h-[42px] flex-1 sm:h-[34px] sm:flex-none"
          :disabled="!facts || downloading"
          data-testid="story-guide-export-download"
          @click="handleDownload"
        >
          <Loader2 v-if="downloading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Download v-else aria-hidden="true" />
          {{ t('book.detail.storyGuide.export.download') }}
        </Button>
      </div>
    </footer>
  </StoryGuideDialog>
</template>
