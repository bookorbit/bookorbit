<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { Check, Download, Loader2, TriangleAlert, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import {
  STORY_GUIDE_EXPORT_MAX,
  STORY_GUIDE_FILE_EXTENSION,
  type BookSelectionPayload,
  type StoryGuideExportManyRequest,
  type StoryGuideExportPreview,
} from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { errorMessage } from '@/lib/api-json'
import { triggerBlobDownload } from '@/lib/download'
import { formatBytes } from '@/lib/formatting'
import { downloadStoryGuides, previewStoryGuideExport } from '../../api/story-guide-imports.api'
import StoryGuideDialog from './StoryGuideDialog.vue'

/** Hands over the story guides of the selected books, or every one on the server, as one ZIP. */
const props = defineProps<{ open: boolean; selection: BookSelectionPayload | 'all'; returnFocus?: () => HTMLElement | null }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const fixesId = useId()

const preview = ref<StoryGuideExportPreview | null>(null)
const error = ref<string | null>(null)
const includeFixes = ref(true)
const downloading = ref(false)
let asked = 0

const all = computed(() => props.selection === 'all')
const guides = computed(() => preview.value?.guides ?? 0)
const tooMany = computed(() => guides.value + (preview.value?.unreadable ?? 0) > STORY_GUIDE_EXPORT_MAX)
const ready = computed(() => guides.value > 0 && !tooMany.value)
const found = computed(() => {
  if (!preview.value) return ''
  const { books } = preview.value
  if (books === null) {
    return guides.value > 0
      ? t('storyGuideImports.export.foundAll', { guides: guides.value, extension: STORY_GUIDE_FILE_EXTENSION })
      : t('storyGuideImports.export.noneAll')
  }
  return guides.value > 0
    ? t('storyGuideImports.export.found', { guides: guides.value, books })
    : t('storyGuideImports.export.none', { count: books })
})

function request(): StoryGuideExportManyRequest {
  return props.selection === 'all' ? { all: true } : { ...props.selection }
}

async function load() {
  const current = ++asked
  preview.value = null
  error.value = null
  includeFixes.value = true
  downloading.value = false
  try {
    const answer = await previewStoryGuideExport(request())
    if (current === asked) preview.value = answer
  } catch (reason) {
    if (current === asked) error.value = errorMessage(reason, 'storyGuideImports.export.failed')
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

async function handleDownload() {
  if (!ready.value || downloading.value) return
  const current = asked
  downloading.value = true
  error.value = null
  try {
    const { file, name } = await downloadStoryGuides({ ...request(), fixes: includeFixes.value ? 'include' : 'skip' })
    if (current !== asked) return
    triggerBlobDownload(file, name)
    close()
  } catch (reason) {
    if (current === asked) error.value = errorMessage(reason, 'storyGuideImports.export.failed')
  } finally {
    if (current === asked) downloading.value = false
  }
}
</script>

<template>
  <StoryGuideDialog
    :open="open"
    :title="t(all ? 'storyGuideImports.export.titleAll' : 'storyGuideImports.export.title')"
    :description="t(all ? 'storyGuideImports.export.descriptionAll' : 'storyGuideImports.export.description')"
    width="small"
    :holds="downloading"
    :return-focus="returnFocus"
    @close="close"
  >
    <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3.5 sm:px-[18px]">
      <ul
        v-if="preview"
        class="rounded-[10px] border border-border *:border-b *:border-border *:last:border-b-0"
        data-testid="story-guides-export-facts"
      >
        <li class="flex gap-2.5 px-3 py-2">
          <Check v-if="guides > 0" class="mt-px size-[17px] shrink-0 text-[var(--pill-success)]" aria-hidden="true" />
          <X v-else class="mt-px size-[17px] shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0">{{ found }}</span>
        </li>
        <li v-if="tooMany" class="flex gap-2.5 px-3 py-2" role="alert">
          <TriangleAlert class="mt-px size-[17px] shrink-0 text-[var(--pill-warning)]" aria-hidden="true" />
          <span class="min-w-0">{{ t('storyGuideImports.export.tooMany', { limit: STORY_GUIDE_EXPORT_MAX }) }}</span>
        </li>
        <li v-if="preview.unreadable > 0" class="flex gap-2.5 px-3 py-2">
          <TriangleAlert class="mt-px size-[17px] shrink-0 text-[var(--pill-warning)]" aria-hidden="true" />
          <span class="min-w-0">{{ t('storyGuideImports.export.unreadable', { count: preview.unreadable }) }}</span>
        </li>
        <li v-if="guides > 0" class="flex gap-2.5 px-3 py-2">
          <X class="mt-px size-[17px] shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0">{{ t('storyGuideImports.export.without') }}</span>
        </li>
      </ul>
      <p
        v-else-if="!error"
        class="flex min-h-[88px] items-center justify-center gap-2 rounded-[10px] border border-border text-muted-foreground"
        role="status"
      >
        <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('storyGuideImports.export.preparing') }}
      </p>
      <p v-if="error" role="alert" class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2">{{ error }}</p>
      <label v-if="ready" class="flex cursor-pointer items-center gap-3 rounded-[10px] border border-border px-3 py-2.5" :for="fixesId">
        <span class="min-w-0 flex-1">
          <span class="block font-semibold">{{ t('storyGuideImports.export.fixes') }}</span>
          <span class="block text-[12.5px] leading-[17px] text-muted-foreground">{{ t('storyGuideImports.export.fixesHint') }}</span>
        </span>
        <ToggleSwitch :id="fixesId" v-model="includeFixes" :disabled="downloading" />
      </label>
    </div>
    <footer class="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-4 pt-3 pb-4 sm:px-[18px] sm:pb-3">
      <p class="min-w-0 flex-[1_1_160px] text-[12.5px] text-muted-foreground tabular-nums">
        <template v-if="preview && ready">{{ t('storyGuideImports.export.fileSize', { size: formatBytes(preview.bytes) }) }}</template>
      </p>
      <div class="flex w-full gap-2 sm:w-auto">
        <Button type="button" variant="outline" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" @click="close">
          {{ t(preview && !ready ? 'common.close' : 'common.cancel') }}
        </Button>
        <Button v-if="!preview && error" type="button" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" @click="handleRetry">
          {{ t('common.retry') }}
        </Button>
        <Button
          v-else-if="!preview || ready"
          type="button"
          class="h-[42px] flex-1 sm:h-[34px] sm:flex-none"
          :disabled="!ready || downloading"
          data-testid="story-guides-export-download"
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
