<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import {
  BOOK_GENERATION_MAX,
  READ_ALOUD_LANGUAGES,
  STORY_GUIDE_TEXT_FORMATS,
  type ReadAloudGranularity,
  type ReadAloudOutput,
} from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { useReadAloudPreferences } from '@/features/read-aloud/composables/useReadAloudPreferences'
import { formatConjunctionList, formatLanguageName, formatNumber } from '@/i18n/formatters'
import { useBookGenerationRun, type BookGenerationSelection } from '../composables/useBookGeneration'

const props = defineProps<{ selection?: BookGenerationSelection; runId?: string }>()
const emit = defineEmits<{ close: [] }>()
const { t, te, locale } = useI18n()
const id = useId()
const opener = props.selection?.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
const { run, preview, error, submitting, queue, refresh, loadPreview } = useBookGenerationRun(props.selection, props.runId)
const preferences = useReadAloudPreferences()
const language = ref('')
const granularity = ref<ReadAloudGranularity>('sentence')
const output = ref<ReadAloudOutput>('read_along')
const syncOnly = computed(() => output.value === 'sync_only')
const isReadAloud = computed(() => (props.selection?.kind ?? run.value?.kind) === 'book-read-aloud')
const count = props.selection?.bookIds.length ?? 0
const tooMany = count > BOOK_GENERATION_MAX
const confirming = computed(() => props.selection && !run.value)
const preparing = computed(() => run.value?.status === 'queued' || run.value?.status === 'running')
const queueLabel = computed(() => {
  if (submitting.value) return 'book.generation.submitting'
  if (!isReadAloud.value) return 'book.generation.queueStoryGuide'
  return syncOnly.value ? 'book.generation.queueSyncOnly' : 'book.generation.queueReadAloud'
})
const ready = computed(() => !isReadAloud.value || preferences.loaded.value)
const fallback = computed(() => READ_ALOUD_LANGUAGES.find((code) => code === preferences.defaultLanguage.value))
const title = computed(() =>
  run.value || props.runId
    ? 'book.generation.resultsTitle'
    : isReadAloud.value
      ? 'book.generation.readAloudTitle'
      : 'book.generation.storyGuideTitle',
)
const jobsLink = { name: 'jobs-activity', query: { view: 'queue' } }
const languageOptions = computed(() =>
  READ_ALOUD_LANGUAGES.map((code) => ({ code, label: formatLanguageName(code) })).sort((a, b) => a.label.localeCompare(b.label, locale.value)),
)
const estimatedCost = computed(() => {
  const cost = preview.value?.estimatedCost
  return typeof cost === 'number'
    ? formatNumber(cost, { style: 'currency', currency: 'USD', ...(cost > 0 && cost < 0.01 ? { maximumSignificantDigits: 2 } : {}) })
    : null
})

onMounted(async () => {
  if (!props.selection || tooMany) return
  if (isReadAloud.value) {
    await preferences.load()
    granularity.value = preferences.defaultGranularity.value ?? 'sentence'
  } else {
    await loadPreview()
  }
})

function handleOpenAutoFocus(event: Event) {
  const content = event.target instanceof HTMLElement ? event.target : null
  if (!content) return
  event.preventDefault()
  ;(content.querySelector<HTMLElement>('[data-generation-close]') ?? content).focus()
}

function handleCloseAutoFocus(event: Event) {
  if (!opener?.isConnected) return
  event.preventDefault()
  opener.focus()
}

function handleClose() {
  if (!submitting.value) emit('close')
}

function handleOpenChange(open: boolean) {
  if (!open) handleClose()
}

function handleQueue() {
  if (!ready.value || tooMany) return
  void queue(
    isReadAloud.value
      ? {
          language: language.value || undefined,
          fallbackLanguage: fallback.value ?? null,
          ...(syncOnly.value ? { output: output.value } : { granularity: granularity.value }),
        }
      : {},
  )
}

function issueText(reason: string): string {
  const own = `book.generation.reasons.${reason}`
  const readAloud = `book.detail.files.readAloud.reasons.${reason}`
  if (te(own, 'en')) return t(own)
  return t(te(readAloud, 'en') ? readAloud : 'book.generation.reasons.error')
}
</script>

<template>
  <DialogRoot open @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-[70] flex max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-card shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @open-auto-focus="handleOpenAutoFocus"
        @close-auto-focus="handleCloseAutoFocus"
      >
        <header class="border-b border-border px-5 py-4">
          <DialogTitle class="text-lg font-semibold text-foreground">{{ t(title) }}</DialogTitle>
          <DialogDescription class="mt-1 text-sm text-muted-foreground">
            {{ confirming ? t('book.generation.selected', { count }) : t('book.generation.resultsDescription') }}
          </DialogDescription>
        </header>

        <div class="min-h-0 space-y-4 overflow-y-auto px-5 py-4 text-sm">
          <p v-if="tooMany" role="alert" class="text-destructive">{{ t('book.generation.max', { count: BOOK_GENERATION_MAX }) }}</p>
          <template v-else-if="confirming">
            <template v-if="isReadAloud">
              <div class="grid gap-1.5">
                <label :for="`${id}-output`" class="font-medium text-foreground">{{ t('book.detail.files.readAloud.dialog.output.legend') }}</label>
                <Select :id="`${id}-output`" v-model="output" :disabled="!ready || submitting" :aria-describedby="`${id}-output-hint`">
                  <option value="read_along">{{ t('book.detail.files.readAloud.dialog.output.readAlong') }}</option>
                  <option value="sync_only">{{ t('book.detail.files.readAloud.dialog.output.syncOnly') }}</option>
                </Select>
                <p :id="`${id}-output-hint`" class="text-xs text-muted-foreground">
                  {{
                    syncOnly
                      ? t('book.detail.files.readAloud.dialog.output.syncOnlyHint')
                      : t('book.detail.files.readAloud.dialog.output.readAlongHint')
                  }}
                </p>
              </div>
              <div class="grid gap-1.5">
                <label :for="`${id}-language`" class="font-medium text-foreground">{{ t('book.detail.files.readAloud.dialog.language') }}</label>
                <Select :id="`${id}-language`" v-model="language" :disabled="!ready || submitting">
                  <option value="">{{ t('book.generation.useBookLanguage') }}</option>
                  <option v-for="option in languageOptions" :key="option.code" :value="option.code">{{ option.label }}</option>
                </Select>
                <p v-if="language" class="text-xs text-muted-foreground">
                  {{ t('book.generation.languageOverride', { language: formatLanguageName(language) }) }}
                </p>
                <p v-else class="text-xs text-muted-foreground">
                  {{ fallback ? t('book.generation.fallback', { language: formatLanguageName(fallback) }) : t('book.generation.noFallback') }}
                </p>
              </div>
              <div v-if="!syncOnly" class="grid gap-1.5">
                <label :for="`${id}-highlighting`" class="font-medium text-foreground">{{
                  t('book.detail.files.readAloud.dialog.granularity')
                }}</label>
                <Select :id="`${id}-highlighting`" v-model="granularity" :disabled="!ready || submitting">
                  <option value="sentence">{{ t('book.detail.files.readAloud.dialog.sentence') }}</option>
                  <option value="word">{{ t('book.generation.wordHighlighting') }}</option>
                </Select>
              </div>
              <p class="text-muted-foreground">{{ syncOnly ? t('book.generation.syncOnlyDetails') : t('book.generation.readAloudDetails') }}</p>
            </template>
            <template v-else>
              <p class="text-muted-foreground">
                {{
                  t('book.generation.storyGuideDetails', {
                    formats: formatConjunctionList(STORY_GUIDE_TEXT_FORMATS.map((format) => format.toUpperCase())),
                  })
                }}
              </p>
              <p v-if="preview?.skipped" role="status" class="text-muted-foreground">
                {{ t('book.generation.previewSkipped', { count: preview.skipped }) }}
              </p>
              <ul v-if="preview?.skipped" class="list-disc space-y-1 ps-5 text-muted-foreground">
                <li v-for="(amount, reason) in preview.reasons" :key="reason">
                  {{ t('book.generation.previewReason', { count: amount, reason: issueText(reason) }) }}
                </li>
              </ul>
              <p v-if="estimatedCost" role="status" class="font-medium text-foreground">
                {{ t('book.generation.estimatedCost', { cost: estimatedCost }) }}
              </p>
              <p v-else class="text-muted-foreground">{{ t('book.generation.estimateOnQueue') }}</p>
            </template>
          </template>
          <template v-else-if="run">
            <div role="status" class="space-y-2">
              <p class="font-medium text-foreground">
                {{ t(`book.generation.status.${run.status}`) }}
                <span v-if="preparing" class="text-muted-foreground">{{
                  t('book.generation.processed', { done: formatNumber(run.processed), total: formatNumber(run.total) })
                }}</span>
              </p>
              <p class="text-muted-foreground">
                {{
                  t('book.generation.totals', {
                    queued: formatNumber(run.queued),
                    skipped: formatNumber(run.skipped),
                    failed: formatNumber(run.failed),
                  })
                }}
              </p>
            </div>
            <ul v-if="run.issues.length" class="divide-y divide-border">
              <li
                v-for="issue in run.issues"
                :key="issue.bookId"
                class="grid min-w-0 gap-0.5 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] sm:gap-4"
              >
                <RouterLink
                  :to="{ name: 'book-detail', params: { bookId: issue.bookId } }"
                  class="w-fit max-w-full rounded font-medium break-words text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {{ issue.title ?? t('book.generation.bookId', { id: formatNumber(issue.bookId, { useGrouping: false }) }) }}
                </RouterLink>
                <span class="min-w-0 break-words text-muted-foreground">{{ issueText(issue.reason) }}</span>
              </li>
            </ul>
          </template>
          <p v-else-if="!error" role="status" class="text-muted-foreground">{{ t('book.generation.loadingResult') }}</p>
          <p v-if="error" role="alert" class="text-destructive">{{ t(`book.generation.errors.${error}`) }}</p>
        </div>

        <footer class="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-4">
          <Button variant="outline" data-generation-close :disabled="submitting" @click="handleClose">{{
            t(confirming ? 'common.cancel' : 'common.close')
          }}</Button>
          <Button v-if="confirming && !tooMany" :disabled="submitting || !ready" @click="handleQueue">
            {{ t(queueLabel) }}
          </Button>
          <Button v-else-if="error === 'refresh'" variant="outline" @click="refresh">{{ t('common.retry') }}</Button>
          <Button v-if="run" as-child>
            <RouterLink :to="jobsLink">{{ t('jobsArea.bulk.openJobs') }}</RouterLink>
          </Button>
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
