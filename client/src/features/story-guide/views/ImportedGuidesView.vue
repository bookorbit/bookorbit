<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleAlert, Download, TriangleAlert, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { STORY_GUIDE_PREVIOUS_DAYS, type BookCard, type StoryGuideImport } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { Skeleton } from '@/components/ui/skeleton'
import { errorMessage } from '@/lib/api-json'
import ImportedGuideBookPicker from '../components/imports/ImportedGuideBookPicker.vue'
import ImportedGuidesDrop from '../components/imports/ImportedGuidesDrop.vue'
import ImportedGuidesGroup from '../components/imports/ImportedGuidesGroup.vue'
import ImportedGuidesProgress from '../components/imports/ImportedGuidesProgress.vue'
import ImportedGuidesQueue from '../components/imports/ImportedGuidesQueue.vue'
import { useStoryGuideImportQueue } from '../composables/useStoryGuideImportQueue'
import { useStoryGuideImports, type StoryGuideListedGroup } from '../composables/useStoryGuideImports'
import { storyGuideChangedText, storyGuideImportRow, type StoryGuideImportRowAction } from '../lib/story-guide-imports-view'

/** Story guides from files, many at once: sending them, and whatever is left to decide about them. */
const { t } = useI18n()
const imports = useStoryGuideImports()
const { upload, list, rows, counts, groups, empty, progress, loading, failed, acting } = imports
const { sending, reading, unsent, problems, nothing } = upload
const queue = useStoryGuideImportQueue(reload)

type Asking = { kind: 'use' | 'keep' | 'remove'; count: number }

const asking = ref<Asking | null>(null)
const picking = ref<StoryGuideImport | null>(null)
const actingOn = ref<number | null>(null)
/** What opened a dialog gets the focus back. */
let opener: HTMLElement | null = null

const confirmTitle = computed(() => (asking.value ? t(`storyGuideImports.confirm.${asking.value.kind}Title`, { count: asking.value.count }) : ''))
const confirmBody = computed(() =>
  asking.value ? t(`storyGuideImports.confirm.${asking.value.kind}Body`, { count: STORY_GUIDE_PREVIOUS_DAYS }) : '',
)
const confirmLabel = computed(() => {
  if (!asking.value) return ''
  return t(`storyGuideImports.${{ use: 'useAll', keep: 'keepAll', remove: 'removeAll' }[asking.value.kind]}`)
})
const confirming = computed(() => acting.value !== null)
const notices = computed(() => [
  ...problems.value.map(({ kind, name }) => t(`storyGuideImports.problems.${kind}`, { name })),
  ...(nothing.value ? [t('storyGuideImports.problems.nothing')] : []),
])

function reload() {
  void imports.load()
}

function rememberOpener() {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
}

function returnFocus(): HTMLElement | null {
  return opener
}

function handleFiles(files: File[]) {
  void upload.send(files)
}

async function handleStop() {
  try {
    await imports.stop()
  } catch (reason) {
    toast.error(errorMessage(reason, 'storyGuideImports.failed.stop'))
  }
}

function handleMore(group: StoryGuideListedGroup) {
  void imports.more(group)
}

function handleChoose() {
  rememberOpener()
  void queue.start()
}

function handleDecideAll(use: boolean) {
  asking.value = { kind: use ? 'use' : 'keep', count: counts.value?.choose ?? 0 }
}

function handleRemoveAll(group: StoryGuideListedGroup) {
  if (group === 'waiting') asking.value = { kind: 'remove', count: counts.value?.waiting ?? 0 }
  else void removeAll(group)
}

async function removeAll(group: StoryGuideListedGroup) {
  try {
    await imports.removeAll(group)
  } catch (reason) {
    toast.error(errorMessage(reason, 'storyGuideImports.failed.remove'))
  }
}

async function handleConfirm() {
  const asked = asking.value
  if (!asked) return
  try {
    if (asked.kind === 'remove') {
      const changed = await imports.removeAll('waiting')
      if (changed) toast.success(storyGuideChangedText('removed', changed))
    } else {
      const changed = await imports.decideAll(asked.kind === 'use')
      if (changed) toast.success(storyGuideChangedText(asked.kind === 'use' ? 'used' : 'kept', changed))
    }
  } catch (reason) {
    toast.error(errorMessage(reason, `storyGuideImports.failed.${asked.kind === 'remove' ? 'remove' : 'decide'}`))
  }
  asking.value = null
}

function handleCancel() {
  asking.value = null
}

/** One thing about one import, with its button saying so meanwhile. */
async function actOn(item: StoryGuideImport, work: () => Promise<unknown>, failedKey: string) {
  actingOn.value = item.id
  try {
    await work()
  } catch (reason) {
    toast.error(errorMessage(reason, failedKey))
  } finally {
    actingOn.value = null
  }
}

async function putBack(item: StoryGuideImport) {
  const { title } = storyGuideImportRow(item)
  const done = await imports.putBack(item)
  if (done) toast.success(t('storyGuideImports.putBack.done', { title }))
  else if (done === false) toast.error(t('storyGuideImports.putBack.refused', { title }))
}

function handleAct(action: StoryGuideImportRowAction, item: StoryGuideImport) {
  rememberOpener()
  if (action === 'compare' || action === 'review') void queue.start(item.id)
  else if (action === 'pick') picking.value = item
  else if (action === 'putBack') void actOn(item, () => putBack(item), 'book.detail.storyGuide.failed.restore')
  else if (item.book) {
    const { bookId, fileId } = item.book
    void actOn(item, () => imports.moveTo(item, bookId, fileId), 'storyGuideImports.failed.move')
  }
}

function handleRemove(item: StoryGuideImport) {
  void actOn(item, () => imports.remove(item), 'storyGuideImports.failed.remove')
}

function handlePicked(book: BookCard) {
  const item = picking.value
  picking.value = null
  if (item) void actOn(item, () => imports.moveTo(item, book.id), 'storyGuideImports.failed.move')
}

function handlePickClosed() {
  picking.value = null
}
</script>

<template>
  <section class="flex max-w-5xl flex-col gap-4 text-[13px] leading-[18px]" aria-labelledby="imported-guides-title">
    <h2 id="imported-guides-title" class="sr-only">{{ t('storyGuideImports.title') }}</h2>

    <ImportedGuidesDrop :reading="reading" @choose="handleFiles" />

    <div
      v-if="unsent"
      class="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border border-destructive/50 bg-destructive/10 px-4 py-[11px]"
      role="alert"
      data-testid="imported-guides-unsent"
    >
      <CircleAlert class="size-[18px] shrink-0 text-destructive" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p class="text-sm font-semibold">{{ t('storyGuideImports.unsent.title', { count: unsent.guides.length }) }}</p>
        <p>{{ t(`storyGuideImports.unsent.${unsent.reason}`) }}</p>
      </div>
      <Button type="button" size="sm" variant="outline" data-testid="imported-guides-send-again" @click="upload.sendRest">
        {{ t('storyGuideImports.unsent.again') }}
      </Button>
      <Button type="button" size="icon-sm" variant="ghost" :aria-label="t('storyGuideImports.dismiss')" @click="upload.dismiss">
        <X class="size-4" aria-hidden="true" />
      </Button>
    </div>
    <div
      v-if="notices.length > 0"
      class="flex items-start gap-3 rounded-xl border border-border bg-card px-4 py-2.5"
      role="alert"
      data-testid="imported-guides-problems"
    >
      <TriangleAlert class="mt-px size-4 shrink-0 text-[var(--pill-warning)]" aria-hidden="true" />
      <ul class="min-w-0 flex-1">
        <li v-for="(notice, index) in notices" :key="index" class="break-words">{{ notice }}</li>
      </ul>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        class="-my-1 shrink-0"
        :aria-label="t('storyGuideImports.dismiss')"
        @click="upload.dismiss"
      >
        <X class="size-4" aria-hidden="true" />
      </Button>
    </div>

    <ImportedGuidesProgress v-if="progress" v-bind="progress" :sending="sending" :stopping="acting === 'stop'" @stop="handleStop" />

    <p v-if="failed && !list" class="rounded-xl border border-border bg-card px-4 py-6 text-sm" role="alert" data-testid="imported-guides-failed">
      {{ t('storyGuideImports.loadFailed') }}
      <button
        type="button"
        class="ms-1 font-medium text-primary underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        @click="reload"
      >
        {{ t('common.retry') }}
      </button>
    </p>
    <div
      v-else-if="loading"
      class="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
      role="status"
      :aria-label="t('common.loading')"
    >
      <div v-for="index in 3" :key="index" class="flex items-center gap-2.5 px-3.5 py-2">
        <Skeleton class="h-9 w-6 shrink-0 rounded-[3px]" />
        <div class="flex-1 space-y-1.5">
          <Skeleton class="h-3.5 w-2/5" />
          <Skeleton class="h-3 w-1/4" />
        </div>
      </div>
    </div>
    <div
      v-else-if="empty"
      class="flex flex-col items-center gap-2 rounded-xl border border-border bg-card px-6 py-11 text-center text-muted-foreground"
      data-testid="imported-guides-empty"
    >
      <Download class="size-[22px] text-primary" aria-hidden="true" />
      <p class="text-sm font-bold text-foreground">{{ t('storyGuideImports.empty.title') }}</p>
      <p class="max-w-[52ch]">{{ t('storyGuideImports.empty.body') }}</p>
    </div>
    <div
      v-else-if="groups.length > 0"
      class="@container/imports overflow-hidden rounded-xl border border-border bg-card shadow-xs [&>section+section]:border-t [&>section+section]:border-border"
      data-testid="imported-guides-list"
    >
      <ImportedGuidesGroup
        v-for="group in groups"
        :key="group"
        :group="group"
        :items="rows[group]"
        :count="counts?.[group] ?? 0"
        :attached="list?.attached ?? 0"
        :acting="acting"
        :acting-on="actingOn"
        @act="handleAct"
        @remove="handleRemove"
        @remove-all="handleRemoveAll"
        @decide-all="handleDecideAll"
        @choose="handleChoose"
        @more="handleMore"
      />
    </div>

    <p class="flex gap-2.5 text-[12.5px] text-muted-foreground">
      <TriangleAlert class="mt-px size-4 shrink-0 text-[var(--pill-warning)]" aria-hidden="true" />
      <span class="min-w-0">{{ t('storyGuideImports.trust') }}</span>
    </p>

    <ImportedGuidesQueue :queue="queue" :return-focus="returnFocus" />
    <ImportedGuideBookPicker :item="picking" :return-focus="returnFocus" @choose="handlePicked" @close="handlePickClosed" />
    <ConfirmDialog
      :open="asking !== null"
      :title="confirmTitle"
      :description="confirmBody"
      :confirm-label="confirmLabel"
      :destructive="asking?.kind === 'remove'"
      :busy="confirming"
      @confirm="handleConfirm"
      @cancel="handleCancel"
    />
  </section>
</template>
